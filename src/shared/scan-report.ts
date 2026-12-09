// 报告内容生成：章节结构与中文文案严格对齐 weber 项目（frontend/src/scanReport.ts
// 与 frontend/src/scanExplanations.ts），数据适配 Androider 自己的 CodeScanReport。
import { codeScanSourceUrl, codeScanStatuses, type CodeScanFinding, type CodeScanReport, type CodeScanRow } from './code-scan';

export interface ReportLink { text: string; href: string }
export type ReportText = string | ReportLink[];
export type ReportBlock =
  | { kind: 'paragraph'; text: ReportText; label?: string }
  | { kind: 'heading'; text: string }
  | { kind: 'code'; text: string; label?: string }
  | { kind: 'table'; headers: string[]; rows: ReportText[][]; widths: number[] };
export interface ReportSection { title: string; blocks: ReportBlock[] }

const p = (text: ReportText, label?: string): ReportBlock => ({ kind: 'paragraph', text, label });
const code = (text: string, label?: string): ReportBlock => ({ kind: 'code', text, label });
const table = (headers: string[], rows: ReportText[][], widths: number[]): ReportBlock => ({ kind: 'table', headers, rows, widths });
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export const scanReportTitle = (kind: CodeScanRow['input']['kind']) =>
  kind === 'security' ? '代码安全扫描报告' : kind === 'performance' ? '代码性能扫描报告' : '代码审查报告';

// 一段完整中文句子才是可展示单元（移植自 weber scanExplanations.ts）。
export function chineseProse(value: unknown): value is string {
  return typeof value === 'string' && /\p{Script=Han}/u.test(value)
    && !/\p{Script=Latin}/u.test(value.normalize('NFKC'));
}

// 变更影响报告会引用代码文件名/符号（拉丁字母），只要含中文即可展示，不能套用 chineseProse 的纯中文要求。
const hasChinese = (value: unknown): value is string =>
  typeof value === 'string' && /\p{Script=Han}/u.test(value);

// 把模型输出的 Markdown 变更影响文本解析成结构化报告块，避免 # / | / ** 等标记直接裸露。
const inlineText = (value: string): string => value
  .replace(/`([^`]+)`/g, '$1')
  .replace(/\*\*(.+?)\*\*/g, '$1')
  .replace(/\*(.+?)\*/g, '$1')
  .trim();

// 判断是否应作为代码块展示：围栏代码、或多数行命中代码特征（diff 前缀/缩进/赋值/调用/定义/注释）。
function looksLikeCode(value: string): boolean {
  const text = value.trim();
  if (!text) return false;
  if (/^```/.test(text)) return true;
  const lines = text.split('\n').filter(line => line.trim());
  if (lines.length < 2) return /^\s*(def |class |import |from |[+#-]\s)/.test(text) && !/[\u4e00-\u9fff]{6,}/.test(text);
  const codeLine = /^(\s{2,}|[+\-]\s|#\s|\/\/|\/\*|\*|def\s|class\s|import\s|from\s|return\s|if\s|for\s|while\s|try:|except|with\s|@|\{|\}|\)|\[|\]|\.\.\.)/;
  const chinese = (value.match(/[\u4e00-\u9fff]/g) || []).length;
  const hits = lines.filter(line => codeLine.test(line) || /[=(){}\[\]<>]/.test(line)).length;
  return hits / lines.length >= 0.6 && chinese / value.length < 0.12;
}

// 去掉可能的 ``` 围栏（含语言标记），保留内部代码原文与缩进。
function stripFence(value: string): string {
  const text = value.trim();
  const match = /^```[^\n]*\n([\s\S]*?)\n?```$/.exec(text);
  return match ? match[1] : text;
}

// 把一段文本转成块：像代码就整段作为代码块（保留换行与缩进），否则普通段落。
// label 用于“修改建议”这类前缀，代码块中作为标题行渲染。
function textOrCode(value: string, label?: string): ReportBlock {
  return looksLikeCode(value) ? code(stripFence(value), label) : p(value, label);
}

function markdownImpactBlocks(summary: string): ReportBlock[] {
  const lines = summary.split('\n');
  const blocks: ReportBlock[] = [];
  const isDivider = (line: string) => /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/.test(line) && line.includes('-');
  const splitRow = (line: string): string[] => line.trim()
    .replace(/^\|/, '').replace(/\|$/, '')
    .split('|').map(cell => inlineText(cell));
  let index = 0;
  while (index < lines.length) {
    const text = lines[index].trim();
    if (!text) { index++; continue; }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(text)) { index++; continue; }
    if (/^```/.test(text)) {
      const fence: string[] = [];
      index++;
      while (index < lines.length && !/^```/.test(lines[index].trim())) { fence.push(lines[index]); index++; }
      if (index < lines.length) index++;
      blocks.push(code(fence.join('\n')));
      continue;
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(text);
    if (heading) {
      blocks.push({ kind: 'heading', text: inlineText(heading[2]) });
      index++; continue;
    }
    if (text.startsWith('|')) {
      const headers = splitRow(text);
      index++;
      while (index < lines.length && isDivider(lines[index])) index++;
      const rows: ReportText[][] = [];
      while (index < lines.length && lines[index].trim().startsWith('|')) {
        const cells = splitRow(lines[index]);
        while (cells.length < headers.length) cells.push('');
        rows.push(cells.slice(0, headers.length));
        index++;
      }
      const each = Math.max(8, Math.floor(100 / headers.length));
      blocks.push({ kind: 'table', headers, rows, widths: headers.map(() => each) });
      continue;
    }
    const list = /^\s*[-*+]\s+(.+)$/.exec(lines[index]);
    if (list) {
      blocks.push(p(inlineText(list[1])));
      index++; continue;
    }
    const ordered = /^\s*\d+[.)]\s+(.+)$/.exec(lines[index]);
    if (ordered) {
      blocks.push(p(inlineText(ordered[1])));
      index++; continue;
    }
    blocks.push(p(inlineText(text)));
    index++;
  }
  return blocks;
}

type Guide = [RegExp, string, string, string, string];
const guides: Guide[] = [
  [/eval-detected/, '动态执行表达式', '若表达式可由外部输入控制，程序可能执行超出预期的操作。',
    '沿调用链确认输入来源，优先改为结构化解析或显式分派。', '验证合法输入仍可处理，未授权的表达式会被拒绝。'],
  [/insecure-hash-algorithm-(sha1|md5)/, '使用抗碰撞能力不足的摘要算法', '用于完整性校验或签名时，不同内容可能产生相同摘要。',
    '先区分安全校验与普通标识用途，对安全校验迁移到抗碰撞能力足够的算法。', '验证新摘要能识别内容修改，并核对旧记录迁移结果。'],
  [/dynamic-urllib/, '网络请求的目标地址动态生成', '若地址来自不受信任的输入，请求可能访问预期范围以外的资源。',
    '限定协议和允许访问的目的地，并复核重定向后的地址。', '分别验证允许和禁止的目标地址，确认访问边界有效。'],
  [/disabled-cert-validation|unverified-ssl-context/, '加密连接未验证对端证书', '证书验证关闭时，客户端难以确认连接的服务身份。',
    '启用证书链和主机名验证，内部服务使用受信任的证书。', '验证受信证书可连接，未知证书或主机名不符时连接被拒绝。'],
  [/subprocess-shell-true/, '子进程通过命令解释器启动', '外部输入参与拼接时，参数可能被解释为额外的命令。',
    '采用可执行文件与参数分开传递的方式，并限制可接受的参数。', '验证特殊字符按普通参数处理，功能结果与预期一致。'],
  [/insecure-use-gets/, '读取输入时未限定缓冲区容量', '输入长度超过可用空间时，可能覆盖相邻内存。',
    '改用能显式指定剩余容量的读取方式，并检查截断和结束标记。', '验证空输入、容量边界和超长输入的处理。'],
  [/wildcard-cors/, '允许任意来源的跨域访问', '在接口允许凭据或返回敏感数据时，开放来源可能扩大数据暴露范围。',
    '将允许的来源、方法和凭据范围缩小到业务所需。', '验证受信来源可用，其他来源无法读取受限响应。'],
  [/^(PERF401|PERF403)$/, '在循环中逐项构造集合', '对较大输入，逐项追加或赋值可能增加循环开销。',
    '在保持顺序、条件和副作用一致的前提下，比较推导式与现有写法。', '用相同输入比较耗时，确认输出内容与顺序一致。'],
  [/^PERF203$/, '循环内部逐次处理异常', '在部分运行环境中，反复进入异常处理区间可能增加热点循环的开销。',
    '先确认运行环境与实际异常频率。只有允许整段循环共用处理逻辑时才调整异常边界。', '分别覆盖正常输入和中途异常，比较耗时并核对后续元素的处理行为。'],
  [/^PERF102$/, '遍历映射时读取了多余的键或值', '只使用键或值的路径仍同时取出两者，可能产生额外的迭代开销。',
    '直接遍历实际需要的键或值。', '对照新旧遍历结果，并用代表性数据量测量循环耗时。'],
  [/^PERF101$/, '遍历前复制了整个序列', '建立中间列表可能增加内存峰值和遍历前等待时间。',
    '若循环不依赖快照且不会修改原集合，直接遍历原对象。', '核对集合变更时的行为，并比较峰值内存和耗时。'],
  [/^PERF402$/, '使用逐项追加来复制序列', '逐项复制会引入循环开销。', '确认浅复制符合要求后，使用内置复制方式。',
    '核对复制后的元素顺序和引用关系，并比较不同规模输入的耗时。'],
  [/array-copy-in-reduce|object-copy-in-reduce/, '每轮迭代都复制累计结果', '随着集合变大，重复复制会增加内存分配和总处理时间。',
    '在新建的累计集合中直接追加元素或更新字段，避免反复复制已有内容。', '增加输入规模，比较总耗时和峰值内存，核对输出与原实现一致。'],
  [/regex-in-loop/, '循环内重复编译固定正则表达式', '相同模式的多次编译可能增加处理耗时。',
    '将固定模式移到循环外编译并复用。', '比较高频匹配场景的编译次数和耗时，核对匹配结果。'],
  [/cpp-vector-erase-front-in-loop/, '循环内反复移除容器首元素', '若使用顺序容器，后续元素可能在每次删除后整体搬移。',
    '确认容器类型及访问顺序，评估索引遍历或双端队列。', '扩大元素规模并比较运行耗时，验证处理顺序一致。'],
];

interface Explanation { 标题: string; 影响: string; 建议: string; 验证: string }

function explainFinding(row: CodeScanRow, report: CodeScanReport, finding: CodeScanFinding): Explanation {
  const rule = finding.category;
  const model = report.explanations.find(item => item.rule === rule);
  if (model && [model.title, model.impact, model.suggestion, model.verification].every(chineseProse)) {
    return { 标题: model.title, 影响: model.impact, 建议: model.suggestion, 验证: model.verification };
  }
  const guide = guides.find(([pattern]) => pattern.test(rule));
  if (guide) return { 标题: guide[1], 影响: guide[2], 建议: guide[3], 验证: guide[4] };
  return {
    标题: chineseProse(finding.message) ? finding.message : '静态规则命中，具体类型待复核',
    影响: '现有记录不足以确定业务影响，需结合命中位置的调用条件判断。',
    建议: '打开下方源码位置，核对触发条件、调用方和现有保护，再决定是否调整。',
    验证: row.input.kind === 'performance'
      ? '对命中路径建立基线，用相同输入和环境比较调整前后的耗时及内存。'
      : '记录复核结论，对确认的风险补充回归用例并重新扫描。',
  };
}

function diagnostics(text: string): string {
  const translated = text.replace(/Semgrep/gi, '静态规则引擎').replace(/Ruff/gi, '脚本规则引擎')
    .replace(/GitLab|\bGit\b/gi, '代码仓库').replace(/Docker|Kubernetes/gi, '容器服务')
    .replace(/CODE_SCAN_IMAGE/g, '扫描镜像').replace(/HTTP/gi, '网络请求');
  return chineseProse(translated) ? translated : '执行记录含有诊断信息，请检查执行服务和扫描覆盖范围。';
}

function repositoryBase(row: CodeScanRow): string {
  const url = row.targetUrl || row.input.url;
  if (!/^https:\/\//i.test(url)) return '';
  return url.replace(/\/$/, '').split('/-/')[0];
}

function dateText(row: CodeScanRow): string {
  const value = (row.finishedAt || row.createdAt).match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  return value ? `${value[1]}年${value[2]}月${value[3]}日 ${value[4]}时${value[5]}分` : '未记录';
}

function findingLocation(row: CodeScanRow, finding: CodeScanFinding): ReportLink {
  const path = finding.path.replace(/^\.\//, '');
  const text = finding.line ? `${path}:${finding.line}` : path;
  return { text, href: codeScanSourceUrl(row, finding) || '' };
}

const levels = ['高', '中', '低', '提示'];
const levelText = (level: string) => level === '提示' ? level : level + '风险';
function normalizeLevel(severity: string): string {
  const s = severity.toLowerCase();
  if (['critical', '严重', 'high', '高'].includes(s)) return '高';
  if (['medium', '中'].includes(s)) return '中';
  if (['low', '低'].includes(s)) return '低';
  return '提示';
}

interface Issue { number: string; level: string; explanation: Explanation; locations: ReportLink[]; hits: number }

// 安全检查 / 性能检查报告：严格对齐 weber buildScanReport 的章节与中文文案。
function buildScanReport(row: CodeScanRow, report: CodeScanReport): { title: string; sections: ReportSection[] } {
  const security = row.input.kind === 'security';
  const repo = repositoryBase(row);
  const groups = new Map<string, Issue>();
  const hits = report.findings;
  for (const finding of hits) {
    const level = normalizeLevel(finding.severity);
    const key = JSON.stringify([finding.category, level]);
    let issue = groups.get(key);
    if (!issue) {
      issue = { number: '', level, explanation: explainFinding(row, report, finding), locations: [], hits: 0 };
      groups.set(key, issue);
    }
    issue.hits++;
    if (!finding.path || finding.path.split('/').some(part => !part || part === '..' || part === '.')) continue;
    const location = findingLocation(row, finding);
    if (!issue.locations.some(item => item.text === location.text)) issue.locations.push(location);
  }
  const issues = [...groups.values()].sort((a, b) => levels.indexOf(a.level) - levels.indexOf(b.level) || b.hits - a.hits);
  issues.forEach((issue, index) => { issue.number = (security ? '安' : '性') + String(index + 1).padStart(2, '0'); });
  const total = report.total;
  const limited = total > hits.length;
  const conclusions: ReportBlock[] = [];
  if (!Number.isFinite(total) && !hits.length) conclusions.push(p('此次执行未取得可统计的扫描结果。'));
  else if (!total) conclusions.push(p(report.files && report.files > 0
    ? `已检查的代码未触发本次${security ? '安全' : '性能'}规则。` : '没有可供评估的规则命中记录。'));
  else {
    conclusions.push(p(`本次记录了 ${total} 处规则命中。${limited ? '已保留的' : '其中'} ${hits.length} 处可按规则和严重程度归为 ${issues.length} 类问题。`));
    if (issues.length) conclusions.push(p(`建议优先复核“${issues[0].explanation.标题}”，规则评定为${levelText(issues[0].level)}，涉及 ${issues[0].hits} 处命中。`));
  }
  if (chineseProse(report.summary)) conclusions.push(p(report.summary, '模型解读'));
  if (row.error) conclusions.push(p(diagnostics(row.error), '执行情况'));
  const branch = 'branch' in row.input ? row.input.branch : '';
  const metadata: ReportText[][] = [
    ['扫描对象', repo ? [{ text: repo.split('/').slice(3).join('/') || '打开代码仓库', href: repo }] : '仓库地址不可用'],
    ['扫描分支', repo && branch ? [{ text: branch, href: `${repo}/-/tree/${branch.split('/').map(encodeURIComponent).join('/')}` }] : '未记录'],
    ['扫描版本', row.headSha && repo ? [{ text: row.headSha, href: `${repo}/-/commit/${row.headSha}` }] : '未取得提交记录'],
    ['执行状态', codeScanStatuses[row.status]], ['报告时间', dateText(row)],
    ['检查方式', security ? '静态安全审计规则' : '脚本性能规则和多语言性能规则'],
    ['扫描文件', count(report.files) ? `${report.files} 个` : '未取得统计'],
    ['原始命中', Number.isFinite(total) ? `${total} 处` : '未取得统计'],
  ];
  const summary: ReportBlock[] = [...conclusions, table(['项目', '结果'], metadata, [24, 76])];
  if (hits.length || (!total && row.status === 'completed')) summary.push(table(['严重程度', '问题类别', limited ? '已保留命中' : '规则命中数'], levels.map(level => {
    const subset = issues.filter(issue => issue.level === level);
    return [levelText(level), String(subset.length), String(subset.reduce((sum, issue) => sum + issue.hits, 0))];
  }), [36, 32, 32]));
  const details: ReportBlock[] = [];
  for (const issue of issues) {
    details.push({ kind: 'heading', text: `${issue.number}　${issue.explanation.标题}` },
      p(levelText(issue.level), '严重程度'),
      p(issue.locations.length ? issue.locations : '执行记录未提供可定位的源码位置。', '代码位置'),
      p(issue.explanation.影响, '潜在影响'), p(issue.explanation.建议, '优化建议'));
    if (security) details.push(p(issue.explanation.验证, '复核方法'));
  }
  if (!issues.length) details.push(p(Number.isFinite(total) && !total ? '没有需要列出的问题明细。' : '本次未取得可展示的问题明细。'));
  const limits = [p(security
    ? '严重程度来自静态规则，实际风险还取决于输入来源、调用权限和已有保护。扫描未覆盖运行环境的安全配置。'
    : '影响来自静态代码分析。延迟、吞吐量和峰值内存需要在相同输入与运行环境下实测。')];
  for (const note of report.notes) limits.push(p(diagnostics(note)));
  if (limited) limits.push(p(`问题明细基于已保留的 ${hits.length} 处命中，剩余 ${total - hits.length} 处没有位置明细。`));
  const plan: ReportBlock[] = issues.length
    ? [table(['顺序', '问题', '优先动作'], issues.map((issue, index) =>
      [String(index + 1), `${issue.number}　${issue.explanation.标题}`, issue.explanation.建议]), [10, 36, 54])]
    : [p('目前没有可按优先级排列的事项。')];
  const sections: ReportSection[] = [];
  const add = (title: string, blocks: ReportBlock[]) => sections.push({ title, blocks });
  add('扫描摘要', summary);
  add('问题明细', details);
  if (security) {
    const clear = report.checks.filter(item => item.complete && item.files > 0 && item.hits === 0 && chineseProse(item.name));
    if (clear.length) add('已检查且未发现问题的项', clear.map(item => p(`${item.name}检查了 ${item.files} 个文件，未产生规则命中。`)));
  }
  add(security ? '修复优先级' : '建议实施顺序', plan);
  if (!security) add('验证计划', issues.length
    ? [table(['验证对象', '方法与判定依据'], issues.map(issue =>
      [`${issue.number}　${issue.explanation.标题}`, issue.explanation.验证]), [37, 63])]
    : [p('如需判断运行性能，选取代表性输入，记录响应时间及峰值内存，建立比较基线。')]);
  add(security ? '扫描范围与局限' : '扫描结论与限制', limits);
  if (security) add('复核步骤', [p('打开本次提交，按问题编号定位代码位置，核对触发条件和调用路径。修复后在目标分支重新运行安全检查，对照提交记录和命中位置复核结果。')]);
  else {
    const files = new Map<string, ReportLink>();
    for (const finding of hits) {
      if (!finding.path) continue;
      const location = findingLocation(row, finding);
      if (!files.has(location.text)) files.set(location.text, location);
    }
    if (files.size) add('关键文件索引', [p([...files.values()])]);
  }
  return { title: scanReportTitle(row.input.kind), sections };
}

// 代码审查报告：对齐 weber 代码审查的“缺陷发现 + 变更影响”中文文案与顺序。
function buildReviewReport(row: CodeScanRow, report: CodeScanReport): { title: string; sections: ReportSection[] } {
  const severityLabel = (severity: string) => ({ critical: '严重', high: '高', medium: '中', low: '低' }[severity.toLowerCase()] || '未评级');
  const rank: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
  const findings = [...report.findings].sort((a, b) => (rank[a.severity.toLowerCase()] ?? 4) - (rank[b.severity.toLowerCase()] ?? 4));
  const project = repositoryBase(row).split('/').slice(3).join('/') || row.title || '审查目标';
  const info: ReportText[][] = [
    ['审查目标', project], ['状态', codeScanStatuses[row.status]], ['创建时间', dateText(row)],
    ['审查范围', row.baseSha && row.headSha ? `${row.baseSha.slice(0, 8)} → ${row.headSha.slice(0, 8)}` : (row.headSha || '未取得提交记录')],
  ];
  if ('branch' in row.input && row.input.branch) info.push(['分支', row.input.branch]);
  if (row.headSha) info.push(['提交 SHA', row.headSha]);
  const findingBlocks: ReportBlock[] = [];
  if (report.files != null) findingBlocks.push(p(`本次审查涉及 ${report.files} 个文件`));
  if (findings.length) {
    for (const finding of findings) {
      const location = findingLocation(row, finding);
      findingBlocks.push({ kind: 'heading', text: `${severityLabel(finding.severity)}　${finding.category || '审查发现'}` });
      findingBlocks.push(p(location.text ? [{ text: location.text, href: location.href }] : '未取得源码位置'));
      if (finding.message) findingBlocks.push(textOrCode(finding.message));
      if (finding.suggestion) findingBlocks.push(textOrCode(finding.suggestion, '修改建议'));
    }
  } else findingBlocks.push(p(row.status === 'skipped' ? '无可审查变更' : '本次未取得缺陷审查结果'));
  const impactBlocks: ReportBlock[] = hasChinese(report.summary)
    ? markdownImpactBlocks(report.summary)
    : [p('本次未取得变更影响报告')];
  const sections: ReportSection[] = [
    { title: '审查概况', blocks: [table(['项目', '结果'], info, [24, 76])] },
    { title: `缺陷发现（${findings.length}）`, blocks: findingBlocks },
    { title: '变更影响', blocks: impactBlocks },
  ];
  if (report.notes.length) sections.push({ title: '审查说明', blocks: report.notes.map(note => p(diagnostics(note))) });
  return { title: '代码审查报告', sections };
}

export function buildReport(row: CodeScanRow, report: CodeScanReport): { title: string; sections: ReportSection[] } {
  return row.input.kind === 'review' ? buildReviewReport(row, report) : buildScanReport(row, report);
}
