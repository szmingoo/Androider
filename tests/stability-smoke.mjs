import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const root = process.cwd();
const dataPath = path.join(root, '.test-data', `stability-live-${Date.now()}`);
fs.mkdirSync(dataPath, { recursive: true }); fs.mkdirSync(path.join(root, 'test-results'), { recursive: true });
const scriptPath = path.join(dataPath, 'plan_checks.py');
fs.writeFileSync(scriptPath, `import unittest\nfrom kea2 import precondition, max_tries\nclass PlanChecks(unittest.TestCase):\n    @max_tries(1)\n    @precondition(lambda self: True)\n    def test_report_classification(self):\n        self.assertTrue(False, '验收用预设失败：检查规则失败归类')\n`);
const env = { ...process.env, ANDROIDER_DATA_DIR: dataPath }; delete env.ELECTRON_RUN_AS_NODE;
const executablePath = process.env.ANDROIDER_TEST_EXE || electronPath;
const args = process.env.ANDROIDER_TEST_EXE ? [] : ['.'];
let app = await electron.launch({ executablePath, args, env });
const errors = [], results = [];
async function until(check, timeout = 150000) {
  const deadline = Date.now() + timeout;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for stability test');
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}
try {
  let page = await app.firstWindow(); page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor();
  await app.evaluate(({ dialog, shell }, scriptPath) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [scriptPath] });
    shell.openPath = async file => { globalThis.stabilityOpened = file; return ''; };
  }, scriptPath);
  await page.getByRole('button', { name: '探索测试', exact: true }).click();
  await page.getByRole('heading', { name: '探索测试', exact: true }).waitFor();
  await page.getByLabel('探索测试设备', { exact: true }).selectOption('127.0.0.1:16384');
  await page.getByLabel('探索测试应用', { exact: true }).click();
  await page.getByRole('option', { name: 'com.appauto.testlab', exact: true }).click();
  await page.getByLabel('测试时长', { exact: true }).fill('1');
  await page.getByLabel('探索事件上限', { exact: true }).fill('5');
  await page.getByRole('button', { name: '导入规则脚本', exact: true }).click();
  await page.getByText('plan_checks.py', { exact: true }).waitFor();
  await page.getByRole('button', { name: '开始测试', exact: true }).click();
  await page.getByRole('button', { name: '停止测试', exact: true }).waitFor();
  const mutualExclusion = await page.evaluate(async () => { try { await window.api.startRun([1], ['127.0.0.1:16384'], 'single'); return ''; } catch (error) { return error.message; } });
  assert.match(mutualExclusion, /探索测试正在运行/);
  await until(() => page.evaluate(async () => !(await window.api.stabilityState()).activeId));
  const first = await page.evaluate(async () => { const state = await window.api.stabilityState(); return window.api.stabilityRead(state.sessions[0].id); });
  results.push(first);
  assert.equal(first.status, 'completed', first.error + '\n' + first.logs.slice(-15).join('\n'));
  assert(first.steps >= 5); assert(first.ruleExecutions >= 1); assert(first.ruleFailures >= 1); assert.equal(first.exitCode & 1, 1);
  assert(first.reportReady); assert(first.nativeReportReady); assert.equal(first.options.monitorPerformance, false);
  await page.getByText('发现异常', { exact: true }).waitFor();
  await page.getByRole('button', { name: '查看报告', exact: true }).click();
  assert((await app.evaluate(() => globalThis.stabilityOpened)).endsWith('index.html'));
  await page.getByRole('button', { name: 'Kea2 报告', exact: true }).click();
  assert((await app.evaluate(() => globalThis.stabilityOpened)).endsWith('bug_report.html'));

  await page.getByRole('button', { name: '移除规则脚本', exact: true }).click();
  await page.getByLabel('探索测试设备', { exact: true }).selectOption('127.0.0.1:16416');
  await page.getByLabel('探索测试应用', { exact: true }).click();
  await page.getByRole('option', { name: 'com.androider.testlab', exact: true }).click();
  await page.getByLabel('探索事件上限', { exact: true }).fill('0');
  await page.getByLabel('测试时长', { exact: true }).fill('2');
  await page.getByRole('button', { name: '开始测试', exact: true }).click();
  await page.getByRole('button', { name: '停止测试', exact: true }).waitFor();
  await until(() => page.evaluate(async () => { const state = await window.api.stabilityState(); return state.sessions[0]?.steps >= 3; }));
  await page.getByRole('button', { name: /^测试用例/ }).click();
  await page.locator('.stability-banner').getByRole('button', { name: '查看测试进度' }).waitFor();
  const before = await page.evaluate(async () => (await window.api.stabilityState()).sessions[0].steps);
  await page.waitForTimeout(2500);
  assert((await page.evaluate(async () => (await window.api.stabilityState()).sessions[0].steps)) > before);
  await page.reload();
  await page.locator('.stability-banner').waitFor();
  await page.getByRole('button', { name: '探索测试', exact: true }).click();
  await page.getByRole('button', { name: '停止测试', exact: true }).waitFor();
  assert.equal(await page.getByLabel('测试时长', { exact: true }).inputValue(), '2', 'active configuration must survive reload');
  await page.getByLabel('探索测试实时日志', { exact: true }).waitFor();
  await page.screenshot({ path: path.join(root, 'test-results', 'stability-running.png'), fullPage: true, animations: 'disabled' });
  await page.getByRole('button', { name: '停止测试', exact: true }).click();
  await until(() => page.evaluate(async () => !(await window.api.stabilityState()).activeId), 60000);
  await page.getByRole('button', { name: '开始测试', exact: true }).waitFor();
  const stopped = await page.evaluate(async () => { const state = await window.api.stabilityState(); return window.api.stabilityRead(state.sessions[0].id); });
  results.push(stopped);
  assert.equal(stopped.status, 'stopped', stopped.error); assert(stopped.steps >= 3);
  const adb = path.join(root, 'tools/platform-tools/adb.exe');
  const stored = execFileSync(adb, ['-s', stopped.deviceId, 'shell', 'cat', `/sdcard/.androider-stability/${stopped.id}/native.stat`], { encoding: 'utf8', windowsHide: true });
  const nativePid = stored.match(/^(\d+)/)?.[1];
  assert(nativePid, 'native engine identity must be recorded');
  const current = execFileSync(adb, ['-s', stopped.deviceId, 'shell', `cat /proc/${nativePid}/stat 2>/dev/null || true`], { encoding: 'utf8', windowsHide: true });
  assert(!current.trim(), 'owned native engine must stop');
  await page.waitForTimeout(2500);
  assert.deepEqual(await page.evaluate(id => window.api.stabilityRead(id), stopped.id), stopped);
  await page.screenshot({ path: path.join(root, 'test-results', 'stability-stopped.png'), fullPage: true, animations: 'disabled' });
  fs.writeFileSync(scriptPath, 'this is not a valid Kea2 rule script\n');
  await page.getByRole('button', { name: '导入规则脚本', exact: true }).click();
  await page.getByRole('button', { name: '开始测试', exact: true }).click();
  await until(() => page.evaluate(async stoppedId => { const state = await window.api.stabilityState(); return state.sessions[0]?.id !== stoppedId && !state.activeId; }, stopped.id));
  const invalid = await page.evaluate(async () => { const state = await window.api.stabilityState(); return window.api.stabilityRead(state.sessions[0].id); });
  assert.equal(invalid.status, 'failed'); assert.equal(invalid.exitCode, 4); assert.equal(invalid.steps, 0);
  results.push(invalid);
  await app.close(); app = await electron.launch({ executablePath, args, env });
  page = await app.firstWindow(); page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: '探索测试', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#stability-record')?.options.length === 3);
  await page.getByLabel('探索测试记录', { exact: true }).selectOption(first.id);
  await page.getByText('发现异常', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(id => window.api.stabilityRead(id), stopped.id), stopped);
  assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(root, 'test-results', 'stability-live-results.json'), JSON.stringify(results, null, 2));
  console.log('PASS: real Kea2 on Android 12/15 MuMu, imported rule failure, original reports, navigation/reload, mutual exclusion, exact stop, native cleanup, and history after restart.');
} finally {
  try { const page = await app.firstWindow(); await page.evaluate(async () => { const state = await window.api.stabilityState(); if (state.activeId) await window.api.stabilityStop(state.activeId); }); } catch {}
  await app.close();
}
