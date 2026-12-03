import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
const directory = path.join(process.cwd(), '.test-data', `minicpm-${Date.now()}`);
fs.mkdirSync(directory, { recursive: true });
const bundle = path.join(directory, 'minicpm.mjs');
await build({ entryPoints: ['src/main/minicpm.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { validateMiniCpmBox, parseMiniCpmPlan, splitMiniCpmInstructions, miniCpmSegmentSchema, literalMiniCpmStep, nativeAssertionContradiction, createMiniCpmClient, executeMiniCpmSteps, MINI_CPM_LOCATE } = await import(pathToFileURL(bundle).href);
const operation = (action, target, value = '') => ({ action, target, value, direction: 'down', amount: 0, when: '' });
const uiBundle = path.join(directory, 'android-ui.mjs');
await build({ entryPoints: ['src/main/android-ui.ts'], outfile: uiBundle, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { parseUiSnapshot } = await import(pathToFileURL(uiBundle).href);

test('dialog boxes use full screenshot dimensions and XML entities are decoded', () => {
  const xml = '<hierarchy><node class="android.widget.Button" text="A &amp; B" bounds="[100,1100][300,1300]" resource-id="android:id/button1"/></hierarchy>';
  const ui = parseUiSnapshot(xml, { width: 1000, height: 2000 });
  assert.equal(ui.nodes[0].text, 'A & B');
  assert.deepEqual(ui.nodes[0].box, [100, 550, 300, 650]);
});

test('native clickable containers retain their child label and scrolling regions', () => {
  const ui = parseUiSnapshot('<hierarchy><node class="android.widget.ScrollView" scrollable="true" bounds="[0,100][1000,1800]"><node class="android.widget.LinearLayout" clickable="true" enabled="true" bounds="[0,200][1000,300]"><node class="android.widget.TextView" text="我的" bounds="[400,220][600,280]"/></node></node></hierarchy>', { width: 1000, height: 2000 });
  assert.deepEqual(ui.scrollAreas, [[0, 50, 1000, 900]]);
  const container = ui.nodes.find(node => node.clickable);
  assert.equal(container.description, '我的');
  assert.equal(container.enabled, true);
});

test('input text cannot prove that a named list item has been saved', async () => {
  const statement = '计划列表显示标题为 MiniCPM Check 的计划。';
  const nodes = [{ id: 1, text: 'MiniCPM Check', kind: 'android.widget.EditText', box: [0, 0, 100, 100] }];
  assert(nativeAssertionContradiction(statement, { nodes }));
  assert.equal(nativeAssertionContradiction(statement, { nodes: [...nodes, { ...nodes[0], id: 2, kind: 'android.widget.TextView' }] }), undefined);
  const client = await clientReturning({ StatementIsTruthy: true, evidence: 'Text appears in input' }, async () => ({ nodes }));
  const response = await client.complete([{ role: 'system', content: 'assert' }, { role: 'user', content: `<DATA_DEMAND>${JSON.stringify({ StatementIsTruthy: statement })}</DATA_DEMAND>` }]);
  assert.equal(response.choices[0].message.content, '<data-json>{"StatementIsTruthy":false}</data-json>');
});

test('missing, reversed and out-of-range boxes stop rather than invent coordinates', () => {
  for (const box of [undefined, [1, 2], [500, 500, 100, 100], [0, 0, 1001, 100], [0, 0, NaN, 100]]) assert.throws(() => validateMiniCpmBox({ bbox_2d: box }), /坐标/);
  assert.deepEqual(validateMiniCpmBox({ bbox_2d: [] }), []);
  assert.deepEqual(validateMiniCpmBox({ bbox_2d: [10, 20, 100, 200] }), [10, 20, 100, 200]);
});

test('numbered instructions remain separate and explicit clicks cannot become key presses', () => {
  assert.deepEqual(splitMiniCpmInstructions('1. 输入 test。\n2、输入 123456。\n3) 点击登录。'), ['输入 test。', '输入 123456。', '点击登录。']);
  assert.deepEqual(miniCpmSegmentSchema('点击账号输入框。').properties.steps.items.properties.action.enum, ['tap']);
  assert.deepEqual(miniCpmSegmentSchema('在密码输入框输入 123456。').properties.steps.items.properties.action.enum, ['input']);
  assert.equal(miniCpmSegmentSchema('点击登录。').properties.steps.items.properties.when.const, '');
  assert(!('const' in miniCpmSegmentSchema('如果已登录则点击退出。').properties.steps.items.properties.when));
  assert.throws(() => parseMiniCpmPlan('{"steps":[{"action":"finish"}]}'), /格式/);
  assert.throws(() => parseMiniCpmPlan('null'), /操作/);
  assert.throws(() => parseMiniCpmPlan(JSON.stringify({ steps: [operation('key', '', '点击登录按钮')] })), /按键/);
  assert.equal(literalMiniCpmStep('点击标题为 ABC 的计划的“删除”按钮。').target, '标题为 ABC 的计划的“删除”按钮');
  assert.equal(literalMiniCpmStep('在计划标题输入框输入 “ABC”。').value, 'ABC');
  assert.equal(literalMiniCpmStep('点击登录，然后输入账号。'), undefined);
});

test('quoted full stops in a checkpoint cannot turn the observation into a scroll', async () => {
  const instruction = '检查出现标题为“退出登录”的确认框，显示“退出后需要重新输入账号和密码。”，并提供“取消”和“退出”按钮。';
  assert.equal(literalMiniCpmStep(instruction).action, 'assert');
  assert.deepEqual(miniCpmSegmentSchema(instruction).properties.steps.items.properties.action.enum, ['assert']);
  assert.equal(literalMiniCpmStep('检查登录成功，然后点击“我的”。'), undefined);
  const assertions = [];
  await executeMiniCpmSteps({ recordToReport: async () => {}, aiAssert: async statement => assertions.push(statement), aiScroll: async () => assert.fail('checkpoints must never scroll') }, {}, `1. ${instruction}`, () => {});
  assert.deepEqual(assertions, [instruction.slice(2, -1)]);
});

async function clientReturning(result, captureUi) {
  let request;
  const client = { chat: { completions: { create: async body => { request = body; return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(result) } }] }; } } } };
  await createMiniCpmClient(client, () => {}, captureUi);
  return { complete: messages => client.chat.completions.create({ messages }), request: () => request };
}
test('actual user DATA_DEMAND chooses the boolean key; false stays false and string true is rejected', async () => {
  const messages = [{ role: 'system', content: 'example: "StatementIsTruthy"' }, { role: 'user', content: '<DATA_DEMAND>{"result":"boolean"}</DATA_DEMAND>' }];
  const client = await clientReturning({ result: false, evidence: 'target absent' });
  const response = await client.complete(messages);
  assert.equal(response.choices[0].message.content, '<data-json>{"result":false}</data-json>');
  assert.equal(client.request().response_format.json_schema.schema.properties.result.type, 'boolean');
  assert.deepEqual(client.request().response_format.json_schema.schema.required, ['evidence', 'result']);
  const invalid = await clientReturning({ result: 'true', evidence: '' });
  await assert.rejects(invalid.complete(messages), /布尔/);
  const conditional = await clientReturning({ Boolean: false, evidence: 'not logged in' });
  const conditionalResult = await conditional.complete([{ role: 'system', content: 'bool' }, { role: 'user', content: '<DATA_DEMAND>{"Boolean":"Boolean, 当前已登录"}</DATA_DEMAND>' }]);
  assert.equal(conditionalResult.choices[0].message.content, '<data-json>{"Boolean":false}</data-json>');
});
test('native input localization can choose only real editable nodes, never labels', async () => {
  const nodes = [{ id: 1, text: '标题', kind: 'android.widget.TextView', box: [0, 0, 100, 100] }, { id: 2, text: '', kind: 'android.widget.EditText', box: [0, 100, 200, 200] }];
  const client = await clientReturning({ node_id: 2, error: '' }, async () => ({ nodes }));
  const messages = [{ role: 'system', content: 'locate' }, { role: 'user', content: MINI_CPM_LOCATE + '_INPUT' }];
  const response = await client.complete(messages);
  assert.deepEqual(client.request().response_format.json_schema.schema.properties.node_id.enum, [0, 2]);
  assert.deepEqual(JSON.parse(response.choices[0].message.content).bbox_2d, nodes[1].box);
  const invalid = await clientReturning({ node_id: 1 }, async () => ({ nodes }));
  await assert.rejects(invalid.complete(messages), /不存在/);
});
test('native location requests enforce normalized box output', async () => {
  const client = await clientReturning({ bbox_2d: [10, 20, 30, 40], error: '' });
  const response = await client.complete([{ role: 'system', content: 'locate' }, { role: 'user', content: MINI_CPM_LOCATE }]);
  assert.deepEqual(JSON.parse(response.choices[0].message.content).bbox_2d, [10, 20, 30, 40]);
  assert.equal(client.request().reasoning_effort, 'none');
});

test('an absent button cannot be grounded to unrelated labels or another button', async () => {
  const nodes = [
    { id: 1, text: '我的计划', description: '', kind: 'android.widget.TextView', clickable: false, box: [0, 100, 1000, 150] },
    { id: 2, text: '修改密码', description: '', kind: 'android.widget.Button', clickable: true, box: [0, 800, 1000, 900] }
  ];
  const messages = [{ role: 'system', content: 'locate' }, { role: 'user', content: `${MINI_CPM_LOCATE}_TAP\n<LOCATE_TARGET>“退出登录”按钮</LOCATE_TARGET>` }];
  const client = await clientReturning({ node_id: 2, error: '' }, async () => ({ nodes }));
  assert.deepEqual(JSON.parse((await client.complete(messages)).choices[0].message.content).bbox_2d, []);
  assert.deepEqual(client.request().response_format.json_schema.schema.properties.node_id.enum, [0, 2]);
  const absent = await clientReturning({ node_id: 0, error: 'not visible' }, async () => ({ nodes }));
  assert.deepEqual(JSON.parse((await absent.complete(messages)).choices[0].message.content).bbox_2d, []);
});

test('unique visible native button labels can be located without a model guess', async () => {
  const node = { id: 1, text: '○  我的', description: '', kind: 'android.widget.Button', clickable: true, box: [500, 891, 925, 967] };
  const client = await clientReturning({}, async () => ({ nodes: [node] }));
  const response = await client.complete([{ role: 'user', content: `${MINI_CPM_LOCATE}_TAP\n<LOCATE_TARGET>底部“我的”导航</LOCATE_TARGET>` }]);
  assert.deepEqual(JSON.parse(response.choices[0].message.content).bbox_2d, node.box);
  assert.equal(client.request(), undefined);
});
test('all numbered operations execute through Midscene in order without a completion loop', async () => {
  const plans = [operation('input', '账号', 'test'), operation('input', '密码', '123456'), operation('tap', '登录')];
  const calls = []; const progress = []; let requests = 0;
  const server = http.createServer(async (request, response) => {
    let raw = ''; for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    const plan = plans[requests++];
    assert(body.messages[1].content[0].text.includes(['账号', '密码', '登录'][requests - 1]));
    response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ steps: [plan] }) } }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const agent = { interface: { screenshotBase64: async () => 'aGVsbG8=' }, recordToReport: async () => {},
      aiInput: async (target, options) => calls.push(['input', target, options.value]), aiTap: async target => calls.push(['tap', target]) };
    await executeMiniCpmSteps(agent, { model: { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'minicpm', apiKey: '' }, packageName: '' }, '1. 填写账号为 test。\n2. 填写密码为 123456。\n3. 按一下登录按钮。', () => {}, undefined, (step, total, message) => {
      assert.equal(calls.length, step - 1, 'publish the current step before executing it');
      progress.push([step, total, message]);
    });
    assert.deepEqual(calls, [['input', '账号', 'test'], ['input', '密码', '123456'], ['tap', '登录']]);
    assert.equal(requests, 3);
    assert.deepEqual(progress, [[1, 3, '填写账号为 test。'], [2, 3, '填写密码为 123456。'], [3, 3, '按一下登录按钮。']]);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
