import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const directory = path.join(process.cwd(), '.test-data', `scan-report-${Date.now()}`);
fs.mkdirSync(directory, { recursive: true });
const bundle = path.join(directory, 'scan-report.mjs');
await build({ entryPoints: ['src/shared/scan-report.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm' });
const { buildReport, chineseProse, scanReportTitle } = await import(pathToFileURL(bundle).href);

const baseRow = (kind, extra = {}) => ({
  id: 'r1', input: kind === 'review' ? { kind, mode: 'mr', url: 'https://gitlab.example.com/group/my-repo/-/merge_requests/1' }
    : { kind, url: 'https://gitlab.example.com/group/my-repo', branch: 'main' },
  status: 'completed', createdAt: '2026-12-05T10:00:00.000Z', finishedAt: '2026-12-05T10:05:00.000Z',
  headSha: 'a'.repeat(40), targetUrl: 'https://gitlab.example.com/group/my-repo', hasReport: true, ...extra,
});
const baseReport = (extra = {}) => ({
  status: 'completed', summary: '', findings: [], total: 0, tools: 'semgrep', notes: [], checks: [], explanations: [], ...extra,
});
const flatten = built => built.sections.map(section => ({ title: section.title, blocks: section.blocks }));
const blockText = block => block.kind === 'paragraph'
  ? `${block.label || ''} ${typeof block.text === 'string' ? block.text : block.text.map(t => t.text).join('')}`
  : block.kind === 'heading' ? block.text : block.headers.concat(...block.rows.map(row => row.map(cell => typeof cell === 'string' ? cell : cell.map(t => t.text).join('')))).join(' ');

test('标题按类型对齐 weber 中文', () => {
  assert.equal(scanReportTitle('security'), '代码安全扫描报告');
  assert.equal(scanReportTitle('performance'), '代码性能扫描报告');
  assert.equal(scanReportTitle('review'), '代码审查报告');
});

test('中文句子判定：纯中文通过，含英文标识不通过', () => {
  assert.equal(chineseProse('本次记录了 3 处规则命中。'), true);
  assert.equal(chineseProse('Semgrep rule detected'), false);
  assert.equal(chineseProse('静态规则引擎 detected'), false);
});

test('安全报告章节与 weber 一致，安全专属章节齐全', () => {
  const built = buildReport(baseRow('security'), baseReport());
  const titles = built.sections.map(s => s.title);
  assert.deepEqual(titles, ['扫描摘要', '问题明细', '修复优先级', '扫描范围与局限', '复核步骤']);
  assert.equal(built.title, '代码安全扫描报告');
  const summary = built.sections[0].blocks.map(blockText).join(' ');
  assert.match(summary, /扫描对象|扫描分支|扫描版本|检查方式|静态安全审计规则/);
  assert.match(summary, /2026年12月05日/);
});

test('性能报告章节与 weber 一致，含验证计划、关键文件索引', () => {
  const built = buildReport(baseRow('performance'), baseReport());
  const titles = built.sections.map(s => s.title);
  assert.deepEqual(titles, ['扫描摘要', '问题明细', '建议实施顺序', '验证计划', '扫描结论与限制']);
  assert.equal(built.title, '代码性能扫描报告');
});

test('英文规则由内置模板转成中文标题与描述', () => {
  const built = buildReport(baseRow('security'), baseReport({
    total: 1, findings: [{ path: 'app.py', line: 10, severity: 'high', category: 'subprocess-shell-true', message: 'subprocess call with shell=True', suggestion: '' }],
  }));
  const detail = built.sections[1].blocks.map(blockText).join(' ');
  assert.match(detail, /安01/);
  assert.match(detail, /子进程通过命令解释器启动/);
  assert.match(detail, /参数可能被解释为额外的命令/);
  assert.match(detail, /可执行文件与参数分开传递/);
  assert.match(detail, /验证特殊字符按普通参数处理/);
  assert.doesNotMatch(detail, /subprocess call with shell=True/);
});

test('模型中文解释优先于内置模板', () => {
  const built = buildReport(baseRow('security'), baseReport({
    total: 1,
    findings: [{ path: 'a.py', line: 1, severity: 'medium', category: 'some-rule', message: '英文原始信息', suggestion: '' }],
    explanations: [{ rule: 'some-rule', title: '模型给出的中文标题', impact: '模型给出的中文影响', suggestion: '模型给出的中文建议', verification: '模型给出的中文复核' }],
  }));
  const detail = built.sections[1].blocks.map(blockText).join(' ');
  assert.match(detail, /模型给出的中文标题/);
  assert.match(detail, /模型给出的中文影响/);
});

test('诊断信息含英文时回退为中文提示', () => {
  const built = buildReport(baseRow('security', { error: 'Semgrep scan failed with HTTP 500' }), baseReport());
  const summary = built.sections[0].blocks.map(blockText).join(' ');
  assert.match(summary, /执行情况/);
  assert.match(summary, /静态规则引擎|网络请求|请检查执行服务和扫描覆盖范围/);
});

test('代码审查报告为缺陷发现 + 变更影响结构，文案中文', () => {
  const built = buildReport(baseRow('review'), baseReport({
    summary: '本次变更重构了登录模块，影响范围集中在鉴权流程。',
    findings: [{ path: 'login.py', line: 8, severity: 'critical', category: '硬编码凭据', message: '发现写死的口令', suggestion: '改用环境变量' }],
  }));
  assert.equal(built.title, '代码审查报告');
  assert.deepEqual(built.sections.map(s => s.title), ['审查概况', '缺陷发现（1）', '变更影响']);
  const findingText = built.sections[1].blocks.map(blockText).join(' ');
  assert.match(findingText, /严重/);
  assert.match(findingText, /硬编码凭据/);
  assert.match(findingText, /修改建议/);
  assert.match(built.sections[2].blocks.map(blockText).join(' '), /本次变更重构了登录模块/);
});

test('性能报告命中时验证计划含复核方法，严重程度统计齐全', () => {
  const built = buildReport(baseRow('performance'), baseReport({
    total: 2,
    findings: [
      { path: 'a.py', line: 1, severity: 'high', category: 'PERF102', message: 'detail', suggestion: '' },
      { path: 'b.py', line: 2, severity: 'low', category: 'regex-in-loop', message: 'detail', suggestion: '' },
    ],
  }));
  const verify = built.sections.find(s => s.title === '验证计划');
  assert.ok(verify);
  const verifyText = verify.blocks.map(blockText).join(' ');
  assert.match(verifyText, /PERF102|循环内重复编译/);
  const summary = built.sections[0].blocks.map(blockText).join(' ');
  assert.match(summary, /高强度|中风险|低风险|提示/);
});
