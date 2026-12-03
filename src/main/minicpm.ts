import type { AndroidAgent } from '@midscene/android';
import type { Settings } from '../shared/types';
import { modelRequest } from './models';
import type { UiSnapshot } from './android-ui';
import { actWithAutoScroll } from './auto-scroll';

export const MINI_CPM_LOCATE = 'ANDROIDER_MINICPM_LOCATE';

export interface MiniCpmStep {
  action: 'tap' | 'input' | 'scroll' | 'back' | 'home' | 'key' | 'wait' | 'assert' | 'launch';
  target: string;
  value: string;
  direction: 'up' | 'down' | 'left' | 'right';
  amount: number;
  when: string;
}
const allowedActions = ['tap', 'input', 'scroll', 'back', 'home', 'key', 'wait', 'assert', 'launch'];
export const miniCpmPlanSchema = {
  type: 'object', properties: { steps: { type: 'array', minItems: 1, maxItems: 60, items: {
    type: 'object', properties: {
      action: { type: 'string', enum: allowedActions }, target: { type: 'string', maxLength: 240 },
      value: { type: 'string', maxLength: 10000 }, direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
      amount: { type: 'integer', minimum: 0, maximum: 3000 }, when: { type: 'string', maxLength: 400 }
    }, required: ['action', 'target', 'value', 'direction', 'amount', 'when'], additionalProperties: false
  } } }, required: ['steps'], additionalProperties: false
};
const boxSchema = {
  type: 'object', properties: {
    bbox_2d: { anyOf: [
      { type: 'array', items: { type: 'integer', minimum: 0, maximum: 1000 }, minItems: 4, maxItems: 4 },
      { type: 'array', maxItems: 0, items: { type: 'integer' } }
    ] }, error: { type: 'string', maxLength: 240 }
  }, required: ['bbox_2d', 'error'], additionalProperties: false
};
const parseJson = (content: string) => JSON.parse(content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));

export function parseMiniCpmPlan(content: string): MiniCpmStep[] {
  let data: any;
  try { data = parseJson(content); } catch { throw new Error('MiniCPM 没有返回有效的执行计划 JSON。'); }
  if (!Array.isArray(data?.steps) || !data.steps.length || data.steps.length > 60) throw new Error('MiniCPM 执行计划须包含 1–60 个操作。');
  return data.steps.map((step: any, index: number) => {
    if (!step || !allowedActions.includes(step.action) || ['target', 'value', 'when'].some(key => typeof step[key] !== 'string')) throw new Error(`MiniCPM 第 ${index + 1} 个操作格式无效。`);
    if (['tap', 'input'].includes(step.action) && !step.target.trim()) throw new Error(`MiniCPM 第 ${index + 1} 个操作缺少目标控件。`);
    if (['assert', 'key', 'launch'].includes(step.action) && !step.value.trim()) throw new Error(`MiniCPM 第 ${index + 1} 个操作缺少参数。`);
    if (step.action === 'key' && !/^(enter|backspace|tab|escape|esc|home|end|arrow(up|down|left|right)|up|down|left|right|[a-z])$/i.test(step.value)) throw new Error('MiniCPM 返回了不支持的键盘按键。');
    if (step.action === 'scroll' && (!['up', 'down', 'left', 'right'].includes(step.direction) || !Number.isFinite(step.amount) || step.amount < 1 || step.amount > 3000)) throw new Error('MiniCPM 滑动参数无效。');
    if (step.action === 'wait' && (!Number.isFinite(step.amount) || step.amount < 0 || step.amount > 3000)) throw new Error('MiniCPM 等待时间无效。');
    return { action: step.action, target: step.target.trim(), value: step.value, direction: step.direction, amount: step.amount, when: step.when.trim() };
  });
}

export function validateMiniCpmBox(value: any): number[] {
  const box = value?.bbox_2d;
  if (Array.isArray(box) && box.length === 0) return box;
  if (!Array.isArray(box) || box.length !== 4 || box.some((n: unknown) => typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1000) || box[0] >= box[2] || box[1] >= box[3]) throw new Error('MiniCPM 没有给出有效的 0–1000 归一化坐标框，已停止本次操作。');
  return box;
}
function messageText(message: any): string {
  return typeof message?.content === 'string' ? message.content : Array.isArray(message?.content) ? message.content.filter((part: any) => part.type === 'text').map((part: any) => part.text).join('\n') : '';
}

export function nativeAssertionContradiction(statement: string, ui?: UiSnapshot): string | undefined {
  // Text entered into a field is evidence of input, never evidence that a named
  // list item was saved. This check can reject a model verdict, never pass one.
  const title = statement.match(/(?:列表|清单)[^\n。；]*?(?:标题|名称)(?:为|是)\s*[“"']?(.+?)[”"']?\s*的/)?.[1]?.trim();
  if (!title || /不再|不包含|不存在|没有/.test(statement)) return;
  const matches = ui?.nodes.filter(node => node.text.trim() === title) || [];
  if (matches.length && matches.every(node => /EditText/.test(node.kind))) return `预期的列表项“${title}”只出现在输入框内，不能证明已保存至列表。`;
}

/** Midscene's public client hook normalizes only the MiniCPM wire format. */
export async function createMiniCpmClient(client: any, log: (message: string) => void, captureUi?: () => Promise<UiSnapshot>) {
  const create = client.chat.completions.create.bind(client.chat.completions);
  client.chat.completions.create = async (request: any, options: any) => {
    const allText = request.messages.map(messageText).join('\n');
    const locate = allText.includes(MINI_CPM_LOCATE);
    const userText = request.messages.filter((message: any) => message.role === 'user').map(messageText).join('\n');
    const demand = [...userText.matchAll(/<DATA_DEMAND>([\s\S]*?)<\/DATA_DEMAND>/g)].at(-1)?.[1] || '';
    const booleanKey = demand.includes('"StatementIsTruthy"') ? 'StatementIsTruthy' : demand.includes('"Boolean"') ? 'Boolean' : /"result"[\s\S]*boolean/i.test(demand) ? 'result' : undefined;
    if (!locate && !booleanKey) return create({ ...request, reasoning_effort: 'none' }, options);
    let ui: UiSnapshot | undefined;
    if (captureUi) { try { ui = await captureUi(); } catch { log('当前页面无法读取 Android 控件信息，使用截图识别。'); } }
    const tapping = allText.includes(`${MINI_CPM_LOCATE}_TAP`);
    const target = [...userText.matchAll(/<LOCATE_TARGET>([\s\S]*?)<\/LOCATE_TARGET>/g)].at(-1)?.[1]?.trim() || '';
    const label = tapping ? target.match(/[“"]([^”"]+)[”"](?:按钮|导航|入口|选项|标签|选项卡)?[。.]?$/)?.[1] : undefined;
    const candidates = ui?.nodes.filter(node => node.enabled !== false && (allText.includes(`${MINI_CPM_LOCATE}_INPUT`) ? /EditText/.test(node.kind) : tapping ? node.clickable || /Button|CheckBox|RadioButton|Switch/.test(node.kind) : true));
    // A native tree with no actionable controls is evidence of absence, rather
    // than permission to ground the requested button to an unrelated text label.
    const nativeNodes = locate && ui?.nodes.length ? candidates : undefined;
    const simpleLabel = tapping ? target.match(/^(?:(?:底部|顶部)(?:的)?|(?:确认框|弹窗|对话框)(?:中|内|中的))?\s*[“"]([^”"]+)[”"](?:按钮|导航|入口|选项|标签|选项卡)?[。.]?$/)?.[1]
      || target.match(/^([\p{L}\p{N} ]+?)(?:按钮|导航|入口|选项|标签|选项卡)$/u)?.[1] : undefined;
    const direct = simpleLabel ? nativeNodes?.filter(node => [node.text, node.description].some(text => text?.trim().replace(/^[^\p{L}\p{N}]+/u, '') === simpleLabel)) : undefined;
    if (direct?.length === 1) {
      log(`原生控件匹配：${simpleLabel}`);
      return { id: 'native-control', object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: request.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ bbox_2d: direct[0].box, error: '' }) } }],
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } };
    }
    const nativeSchema = { type: 'object', properties: { node_id: { type: 'integer', enum: [0, ...(nativeNodes || []).map(node => node.id)] }, error: { type: 'string', maxLength: 240 } }, required: ['node_id', 'error'], additionalProperties: false };
    const assertionSchema = { type: 'object', properties: { evidence: { type: 'string', maxLength: 1200 }, [booleanKey || 'StatementIsTruthy']: { type: 'boolean' } }, required: ['evidence', booleanKey || 'StatementIsTruthy'], additionalProperties: false };
    let messages = request.messages.map((message: any) => message.role === 'system' ? {
      ...message, content: (locate
        ? nativeNodes ? 'Locate the requested Android control using the screenshot and the CURRENT_ANDROID_NODES list. Return the node_id of the actual requested input/button, not its label. Match resource ID, text, type and surrounding labels. Preserve the exact target meaning (title is not content; delete is not the plan card). If the requested control is absent return node_id 0. Never choose an unrelated control.' : 'Return JSON with bbox_2d [left,top,right,bottom], all normalized to 0–1000 relative to the whole image. Locate the actual requested control, not merely its label. Return an empty bbox_2d and an error when absent; never guess a fallback location.'
        : `Verify the user's DATA_DEMAND against the current screenshot and Android controls. Return ${booleanKey} as a real JSON boolean. EVERY part must hold. Quoted text must be visible exactly. An edit form containing text does not establish successful saving or returning to a list. Error messages contradicting success mean false. Use false if uncertain. evidence must describe the actual current page; never infer success from planned actions.`)
    } : message);
    let assertionStatement = '';
    if (booleanKey) {
      let statement = demand;
      try { statement = String(JSON.parse(demand)[booleanKey]); } catch {}
      statement = statement.replace(/^[\s\S]*?whether the following statement is true:\s*/i, '');
      assertionStatement = statement;
    }
    if (ui?.nodes.length) messages.push({ role: 'user', content: `CURRENT_ANDROID_NODES (current visible UI; box is normalized 0–1000):\n${JSON.stringify(ui.nodes)}` });
    const response = await create({ ...request, messages, stream: false, temperature: 0, reasoning_effort: 'none', max_tokens: 2048,
      response_format: { type: 'json_schema', json_schema: { name: locate ? 'ui_location' : 'ui_assertion', strict: true, schema: locate ? nativeNodes ? nativeSchema : boxSchema : assertionSchema } }
    }, options);
    if (response.choices?.[0]?.finish_reason === 'length') throw new Error('MiniCPM 界面识别输出被截断。');
    const content = response.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new Error('MiniCPM 没有返回界面识别结果。');
    let parsed: any;
    try { parsed = parseJson(content); } catch { throw new Error('MiniCPM 界面识别没有返回有效 JSON。'); }
    if (locate) {
      let node = nativeNodes?.find(node => node.id === parsed.node_id);
      if (nativeNodes && parsed.node_id !== 0 && !node) throw new Error('MiniCPM 返回了不存在的 Android 控件。');
      if (node && label && ![node.text, node.description].some(text => text?.includes(label))) node = undefined;
      const box = validateMiniCpmBox(nativeNodes ? { bbox_2d: node?.box || [] } : parsed);
      response.choices[0].message.content = JSON.stringify({ bbox_2d: box, error: String(parsed.error || '') });
      log(`MiniCPM 定位：${box.length ? box.join(', ') : '未找到目标'}`);
    } else {
      if (typeof parsed[booleanKey!] !== 'boolean') throw new Error('MiniCPM 断言必须返回布尔值。');
      const contradiction = nativeAssertionContradiction(assertionStatement, ui);
      if (contradiction && parsed[booleanKey!]) { parsed[booleanKey!] = false; parsed.evidence = contradiction; }
      response.choices[0].message.content = `<data-json>${JSON.stringify({ [booleanKey!]: parsed[booleanKey!] })}</data-json>`;
      log(`MiniCPM 断言：${parsed[booleanKey!] ? '通过' : '不通过'}；${parsed.evidence || ''}`);
    }
    return response;
  };
  return client;
}

const planPrompt = `你是 Android UI 测试用例的操作编译器。将用户的操作步骤逐项转换为有限的执行计划，只返回符合 JSON Schema 的 JSON。
不得添加用户没有要求的操作，不得为了让预期结果成功而改变测试数据，不得捏造账号、密码或应用包名。保持用户步骤的先后顺序。
action: tap 点击；input 将文本框内容替换成 value；scroll 滚动；back 系统返回；home 系统主页；key 按键；wait 等待；assert 验证中间检查点；launch 打开明确指定的应用包名。
target 是控件的清晰中文描述，input 必须指向实际输入框。输入前不需要单独点击输入框。value 是逐字保留的输入内容、按键名、包名或检查断言。
when 仅用于用户明确要求的条件操作（如“若已登录则退出”），写出界面上可观察到的执行条件；普通操作填空字符串。
amount 为 scroll 的屏幕像素距离或 wait 的毫秒数，范围 0–3000；没有要求等待就不要添加 wait。其他操作填 0。direction 默认 down。
按实际 UI 操作拆分步骤，例如“输入账号和密码再登录”必须分别生成两次 input 和一次 tap。不要包含完成、解释、规划或重复执行操作。最多 60 项。
用户只要求观察界面且无操作时，生成一项 assert，其 value 为要求观察的内容。
仅根据当前截图确定起始状态，不能把将来的截图或预期结果当作已经发生的事实。`;

export function splitMiniCpmInstructions(text: string): string[] {
  const parts = text.split(/(?:^|\r?\n)\s*\d+[.、．)]\s*/).map(part => part.trim()).filter(Boolean);
  if (!parts.length || parts.length > 60) throw new Error('用例须包含 1–60 个编号步骤。');
  return parts;
}

// An explicit button click must not become a keyboard key merely because the
// model calls both of them “press”. Restrict only unambiguous atomic commands.
function isObservationOnly(instruction: string) {
  const unquoted = instruction.replace(/“[^”]*”|"[^"]*"|'[^']*'/g, '');
  return /^(?:检查|验证|断言)/.test(instruction.trim()) && !/(?:然后|之后|随后|接着|再|并|[。；;\n])\s*(?:点击|轻点|单击|输入|填写|填入|滑动|滚动|打开|启动|按下|返回)/.test(unquoted);
}

export function miniCpmSegmentSchema(instruction: string) {
  const schema = structuredClone(miniCpmPlanSchema);
  const properties = schema.properties.steps.items.properties;
  if (isObservationOnly(instruction)) properties.action.enum = ['assert'];
  if (!/如果|若|当.{0,60}时|\bif\b|\bwhen\b/i.test(instruction)) (properties as any).when = { type: 'string', const: '' };
  const verbs = instruction.replace(/输入框/g, '文本框');
  const actions = new Set<string>();
  if (/点击|轻点|单击|\btap\b|\bclick\b/i.test(verbs)) actions.add('tap');
  if (/输入|填写|填入|\btype\b|\binput\b/i.test(verbs)) actions.add('input');
  if (/滑动|滚动|\bscroll\b|\bswipe\b/i.test(verbs)) actions.add('scroll');
  if (/返回|主页|键盘|按键|等待|检查|验证|断言|打开|启动|清空|保持|\b(back|home|key|wait|assert|launch)\b/i.test(verbs)) return schema;
  if (actions.size === 1) properties.action.enum = [...actions];
  return schema;
}

export function literalMiniCpmStep(instruction: string): MiniCpmStep | undefined {
  const text = instruction.trim().replace(/[。；;]$/, '');
  const defaults = { value: '', direction: 'down' as const, amount: 0, when: '' };
  const assertion = text.match(/^(?:检查|验证|断言)\s*(.+)$/s);
  if (assertion && isObservationOnly(text)) return { ...defaults, action: 'assert', target: '', value: assertion[1] };
  if (/[。；;\n]/.test(text.replace(/“[^”]*”|"[^"]*"|'[^']*'/g, ''))) return;
  const tap = text.match(/^(?:点击|轻点|单击)\s*(.+)$/);
  if (tap && !/然后|之后|并且|再点击|并输入|再输入/.test(tap[1])) return { ...defaults, action: 'tap', target: tap[1] };
  const scopedTap = text.match(/^在(.+?)(?:中|内)点击\s*(.+)$/);
  if (scopedTap && !/然后|之后|并且|再点击|并输入|再输入/.test(scopedTap[2])) return { ...defaults, action: 'tap', target: `${scopedTap[1]}中的${scopedTap[2]}` };
  const input = text.match(/^(?:在)?(.+?(?:输入框|文本框|字段))(?:中)?(?:输入|填写|填入)\s*(.+)$/);
  if (input && !/然后|之后|再点击|并点击/.test(input[2])) {
    const value = input[2].trim().replace(/^(?:“([\s\S]*)”|"([\s\S]*)"|'([\s\S]*)')$/, (_, chinese, double, single) => chinese ?? double ?? single);
    return { ...defaults, action: 'input', target: input[1], value };
  }
}

export async function executeMiniCpmSteps(agent: AndroidAgent, settings: Settings, instructions: string, log: (message: string) => void, captureUi?: () => Promise<UiSnapshot>, onStep?: (step: number, totalSteps: number, message: string) => void) {
  const segments = splitMiniCpmInstructions(instructions);
  let total = 0;
  for (const [segmentIndex, steps] of segments.entries()) {
    onStep?.(segmentIndex + 1, segments.length, steps);
    log(`MiniCPM 正在解析步骤 ${segmentIndex + 1}/${segments.length}：${steps}`);
    const literal = literalMiniCpmStep(steps);
    let plan: MiniCpmStep[];
    if (literal) plan = [literal];
    else {
      const screenshot = await agent.interface.screenshotBase64();
      const ui = captureUi ? await captureUi().catch(() => undefined) : undefined;
      const schema = miniCpmSegmentSchema(steps);
      const data = await modelRequest(settings.model, '/chat/completions', {
        model: settings.model.model, stream: false, temperature: 0, reasoning_effort: 'none', max_tokens: 6000,
        messages: [{ role: 'system', content: planPrompt }, { role: 'user', content: [
          { type: 'text', text: `当前配置的应用包名：${settings.packageName || '未指定'}。应用已由框架打开；只有步骤明确需要重新打开时才生成 launch。\n本轮只编译并执行下面这一步，不要执行后续步骤，target 保留原始控件中文名称和限定词，不要生成 HTML 标签：\n${steps}\n${ui?.nodes.length ? '当前控件：' + JSON.stringify(ui.nodes) : ''}` },
          { type: 'image_url', image_url: { url: screenshot.startsWith('data:') ? screenshot : `data:image/png;base64,${screenshot}` } }
        ] }],
        response_format: { type: 'json_schema', json_schema: { name: 'test_operations', strict: true, schema } }
      });
      if (data.choices?.[0]?.finish_reason === 'length') throw new Error('MiniCPM 执行计划被截断，请拆分过长的用例。');
      const content = data.choices?.[0]?.message?.content;
      if (typeof content !== 'string') throw new Error('MiniCPM 没有返回执行计划。');
      plan = parseMiniCpmPlan(content);
      if (plan.some(step => !schema.properties.steps.items.properties.action.enum.includes(step.action) || ('const' in schema.properties.steps.items.properties.when && step.when))) throw new Error('MiniCPM 返回的动作或条件不符合当前操作步骤，已停止执行。');
    }
    log(`MiniCPM 已生成 ${plan.length} 个操作，逐项通过 Midscene 执行。`);
    await agent.recordToReport('MiniCPM 执行计划', { content: JSON.stringify(plan, null, 2) });
    for (const [index, step] of plan.entries()) {
      if (++total > 60) throw new Error('MiniCPM 执行计划超过 60 个操作，请拆分用例。');
      if (step.when && !await agent.aiBoolean(`判断当前截图是否满足：${step.when}。仅在有明确界面证据时为真。`)) { log(`跳过条件不满足的操作 ${index + 1}：${step.when}`); continue; }
      log(`操作 ${index + 1}/${plan.length}：${step.action} ${step.target || step.value}`);
      const locateOptions = { context: `${MINI_CPM_LOCATE}${step.action === 'input' ? '_INPUT' : step.action === 'tap' ? '_TAP' : ''}\n原始操作步骤：${steps}` };
      const searchLog = (message: string) => { log(message); onStep?.(segmentIndex + 1, segments.length, message); };
      if (step.action === 'tap') await actWithAutoScroll(agent, step.target, () => agent.aiTap(step.target, locateOptions), searchLog, captureUi);
      else if (step.action === 'input') await actWithAutoScroll(agent, step.target, () => agent.aiInput(step.target, { ...locateOptions, value: step.value, mode: 'replace' }), searchLog, captureUi);
      else if (step.action === 'scroll') await agent.aiScroll(/^(?:up|down|left|right|\{area\}|页面|屏幕)$/i.test(step.target) ? undefined : step.target || undefined, { ...locateOptions, direction: step.direction, distance: step.amount, scrollType: 'singleAction' });
      else if (step.action === 'back') await agent.back();
      else if (step.action === 'home') await agent.home();
      else if (step.action === 'key') await agent.aiKeyboardPress(undefined, { keyName: step.value });
      else if (step.action === 'wait') { await new Promise(resolve => setTimeout(resolve, step.amount)); await agent.recordToReport('等待', { content: `${step.amount} ms` }); }
      else if (step.action === 'assert') await agent.aiAssert(step.value);
      else if (step.action === 'launch') await agent.launch(step.value);
    }
  }
}
