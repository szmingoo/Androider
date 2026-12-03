import { fork, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const root = process.cwd();
const cases = [
  { id: 1, steps: '1. 在账号输入框输入 ""。\n2. 在密码输入框输入 ""。\n3. 点击登录按钮。', expected: '登录页显示“请输入账号和密码”。' },
  { id: 2, steps: '1. 在账号输入框输入 test。\n2. 在密码输入框输入 123456。\n3. 点击登录按钮。', expected: '进入计划页面，顶部显示“计划”，页面有“新建计划”按钮和底部“我的”导航。' },
  { id: 3, steps: '1. 点击“新建计划”。\n2. 在计划标题输入框输入 MiniCPM Check。\n3. 点击“保存计划”。', expected: '计划列表显示标题为 MiniCPM Check 的计划。' },
  { id: 4, steps: '1. 点击标题为 MiniCPM Check 的计划的“删除”按钮。\n2. 在删除确认框中点击“删除”。', expected: '计划列表不再包含 MiniCPM Check，显示“还没有计划”。' },
  { id: 5, steps: '1. 点击底部“我的”。\n2. 点击“退出登录”。\n3. 在确认框中点击“退出”。', expected: '返回登录页，显示“欢迎回来”、账号和密码输入框以及登录按钮。' },
  { id: 6, steps: '1. 检查当前是登录页面。', expected: '当前页面显示“UNIQUE_MISSING_TEXT_729481”和“支付完成”。', want: 'failed' },
  { id: 7, steps: '1. 点击“新建计划”。\n2. 在计划内容输入框输入 MiniCPM Check。\n3. 检查当前是新建计划页面。', expected: '计划列表显示标题为 MiniCPM Check 的计划。', want: 'failed' }
];
// Case 7 has a separate unsaved-editor fixture; the default flow is login → CRUD → logout.
const selected = process.argv[2] ? cases.filter(testCase => testCase.id === Number(process.argv[2])) : cases.filter(testCase => testCase.id <= 6);
const results = [];
for (const testCase of selected) {
  const reportDir = path.join(root, 'test-results', 'minicpm-adapter', `case-${testCase.id}`); fs.mkdirSync(reportDir, { recursive: true });
  const child = fork(path.join(root, 'dist', 'worker.cjs'), [], { cwd: reportDir, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true });
  let result;
  child.stdout.on('data', chunk => { for (const line of String(chunk).split(/\r?\n/)) if (line && !line.startsWith('dbug ADB')) console.log(line); });
  child.stderr.on('data', chunk => process.stderr.write(chunk));
  child.on('message', message => { if (message.type === 'log') console.log(`[${testCase.id}] ${message.message}`); else if (message.type === 'result') result = message; });
  const timer = setTimeout(() => child.kill(), 180000);
  child.send({ testCase, deviceId: '127.0.0.1:16384', adbPath: path.join(root, 'tools', 'platform-tools', 'adb.exe'), reportDir,
    settings: { model: { provider: 'local', baseUrl: 'http://localhost:1234/v1', model: 'minicpm-v-4.6', apiKey: '' }, packageName: 'com.androider.testlab', caseTimeout: 150, continueOnFailure: true, maxConcurrency: 1 }
  });
  await new Promise(resolve => child.once('close', resolve)); clearTimeout(timer);
  if (result?.status === 'passed') {
    const checks = { 1: "assert u.find(resource='login_error').get('text') == '请输入账号和密码'", 2: "u.screen('计划'); u.find(resource='add_plan_button')", 3: "u.screen('计划'); u.find(text='MiniCPM Check')", 4: "u.screen('计划'); u.find(text='还没有计划'); assert u.find(text='MiniCPM Check', optional=True) is None", 5: "u.find(resource='login_button')" };
    if (checks[testCase.id]) execFileSync('python', ['-c', "import sys; sys.path.insert(0, 'test-apk'); import ui_driver as u; " + checks[testCase.id]], { cwd: root, stdio: 'pipe', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
  }
  results.push({ id: testCase.id, ...result });
  fs.writeFileSync(path.join(root, 'test-results', 'minicpm-adapter', 'result.json'), JSON.stringify(results, null, 2));
  fs.writeFileSync(path.join(reportDir, 'result.json'), JSON.stringify({ id: testCase.id, ...result }, null, 2));
  console.log(`CASE ${testCase.id}: ${result?.status} ${result?.error || ''}`);
  if (testCase.want === 'failed' && !result?.error?.startsWith('Assertion failed:')) { console.error('Negative control did not reach its assertion.'); process.exitCode = 1; break; }
  if (result?.status !== (testCase.want || 'passed')) { process.exitCode = 1; break; }
}
