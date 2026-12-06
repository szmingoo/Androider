import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import assert from 'node:assert/strict';
const root = process.cwd();
const databaseName = 'androider_live_' + Date.now();
const password = fs.readFileSync('.env', 'utf8').match(/ANDROIDER_DB_PASSWORD=(.+)/)[1].trim();
const connection = { host: '127.0.0.1', port: 15432, user: 'androider', password };
const admin = new pg.Client({ ...connection, database: 'androider' }); await admin.connect(); await admin.query(`CREATE DATABASE ${databaseName}`);
const dataPath = path.join(root, '.test-data', databaseName);
const env = { ...process.env, ANDROIDER_DATA_DIR: dataPath }; delete env.ELECTRON_RUN_AS_NODE;
const development = process.env.ANDROIDER_SYSTEM_DEV === '1';
const app = await electron.launch({ executablePath: development ? electronPath : path.join(root, 'release', 'win-unpacked', 'Androider.exe'), args: development ? ['.'] : [], env });
try {
  const page = await app.firstWindow(); await page.waitForFunction(() => !!window.api);
  await page.evaluate(async config => {
    await window.api.databaseSave(config); await window.api.databaseSql(await window.api.databaseInitSql()); await window.api.databaseConnect();
    const state = await window.api.state();
    await window.api.saveSettings({ ...state.settings, model: { provider: 'local', baseUrl: 'http://localhost:1234/v1', model: 'minicpm-v-4.6', apiKey: '' },
      textModel: { provider: 'local', baseUrl: 'http://localhost:1234/v1', model: 'qwen3-4b-instruct-2507', apiKey: '' },
      packageName: 'com.androider.testlab', caseTimeout: 150, maxConcurrency: 1 });
  }, { ...connection, database: databaseName, ssl: false, enabled: false });
  const requirement = '被测应用为计划测试台，包名com.androider.testlab。登录页的账号和密码为空时，点击登录，页面显示“请输入账号和密码”。只生成这一条校验用例。';
  const generated = await page.evaluate(requirement => window.api.generate(requirement), requirement);
  assert(generated.length > 0); console.log(`Real LM Studio generated ${generated.length} cases.`);
  // Generation is checked independently; execution uses fixed data so a change
  // in the generated wording cannot hide a regression in packaged execution.
  const item = { id: 1, steps: '1. 在账号输入框输入 ""。\n2. 在密码输入框输入 ""。\n3. 点击登录按钮。', expected: '登录页显示“请输入账号和密码”。' };
  await page.evaluate(async ({ requirement, item }) => { const state = await window.api.state(); await window.api.saveProject({ ...state.project, requirement, requirementName: '计划测试台联调需求', cases: [item], nextCaseId: 2 }); localStorage.setItem('selectedDevices', JSON.stringify(['127.0.0.1:16384'])); }, { requirement, item });
  await page.reload(); await page.locator('.case-table tbody tr').waitFor();
  const devices = await page.evaluate(() => window.api.devices()); assert(devices.some(d => d.state === 'device'));
  await page.waitForFunction(() => document.querySelectorAll('.stat-card strong')[1]?.textContent.startsWith('1'));
  await page.locator('.case-table').getByRole('button', { name: '执行', exact: true }).click();
  const runDialog = page.locator('dialog.modal[open]');
  await runDialog.getByRole('heading', { name: '执行用例', exact: true }).waitFor();
  const onlineId = devices.find(item => item.state === 'device').id;
  await runDialog.getByLabel('MuMu 实例', { exact: true }).selectOption(onlineId);
  await runDialog.getByLabel('应用（APK 包名）', { exact: true }).click();
  await page.getByRole('listbox', { name: '已安装应用包名' })
    .getByRole('option', { name: 'com.androider.testlab', exact: true }).click();
  await runDialog.getByRole('button', { name: '开始执行', exact: true }).click();
  await page.getByRole('heading', { name: '正在执行测试', exact: true }).waitFor();
  await page.getByRole('heading', { name: '最近一次执行', exact: true }).waitFor({ timeout: 180000 });
  let state = await page.evaluate(() => window.api.state()); const first = state.runs[0];
  assert.equal(first.kind, 'single'); assert.equal(first.results[0].status, 'passed', first.results[0].error);
  assert(first.results[0].report && fs.existsSync(first.results[0].report));
  assert(fs.existsSync(path.join(dataPath, 'reports', first.id, 'case-1.html')));
  console.log(`Real single-case outcome: ${first.results[0].status}; report captured.`);
  await page.getByLabel('关闭', { exact: true }).click();
  await page.getByRole('button', { name: '运行全部', exact: true }).click();
  await page.getByRole('heading', { name: '正在执行测试', exact: true }).waitFor();
  await page.getByRole('heading', { name: '最近一次执行', exact: true }).waitFor({ timeout: 180000 });
  state = await page.evaluate(() => window.api.state()); const last = state.runs[0];
  assert.equal(last.kind, 'batch'); assert.equal(state.runs.length, 1);
  assert.equal(last.results[0].status, 'passed', last.results[0].error);
  assert(!fs.existsSync(path.join(dataPath, 'reports', first.id)), 'Old real execution files must be removed');
  assert(fs.existsSync(path.join(dataPath, 'reports', last.id, 'index.html')));
  const client = new pg.Client({ ...connection, database: databaseName }); await client.connect();
  const db = (await client.query('SELECT (SELECT count(*)::int FROM androider_test_cases) AS cases, (SELECT count(*)::int FROM androider_runs) AS runs, (SELECT count(*)::int FROM androider_results) AS results, (SELECT bool_and(octet_length(report_html_gzip)>0 AND octet_length(screenshot_png)>0) FROM androider_results) AS attachments')).rows[0];
  await client.end(); assert.deepEqual(db, { cases: 1, runs: 1, results: 1, attachments: true });
  await page.screenshot({ path: path.join(root, 'test-results', 'real-run-result.png') });
  fs.writeFileSync(path.join(root, 'test-results', 'system-smoke.json'), JSON.stringify({ generatedCount: generated.length, single: first.results[0].status, batch: last.results[0].status, error: last.results[0].error, database: db, oldFilesCleaned: true }, null, 2));
  console.log(`PASS: Real LM generation, packaged single/batch execution, actual MuMu/Midscene report capture, DB result/report storage, and old file/row cleanup. Test outcomes: ${first.results[0].status}, ${last.results[0].status}.`);
} finally { await app.close(); await admin.query(`DROP DATABASE ${databaseName} WITH (FORCE)`); await admin.end(); }
