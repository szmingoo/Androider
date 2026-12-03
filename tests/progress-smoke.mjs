// Exercise real Electron IPC and renderer updates with deterministic execution events.
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

const root = process.cwd();
const dataPath = path.join(root, '.test-data', `progress-ui-${Date.now()}`);
const output = path.join(root, 'test-results');
fs.mkdirSync(dataPath, { recursive: true });
fs.mkdirSync(output, { recursive: true });
const cases = [
  { id: 1, name: '账号登录', steps: '1. 输入账号。\n2. 输入密码。\n3. 点击登录。', expected: '显示首页' },
  { id: 2, name: '查看计划列表', steps: '1. 点击计划。\n2. 查看列表。', expected: '显示计划列表' }
];
fs.writeFileSync(path.join(dataPath, 'workspace.json'), JSON.stringify({ project: { name: '进度测试', requirement: '', requirementName: '', cases, nextCaseId: 3 }, runs: [] }));
const env = { ...process.env, ANDROIDER_DATA_DIR: dataPath };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ executablePath: electronPath, args: ['.'], env });
const errors = [];
try {
  let page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor();
  const state = await page.evaluate(() => window.api.state());
  state.settings.model.model = 'progress-test';
  const run = {
    id: randomUUID(), kind: 'batch', startedAt: new Date().toISOString(), status: 'running', deviceIds: ['device-a', 'device-b'],
    results: ['device-a', 'device-b'].flatMap(deviceId => cases.map((c, index) => ({ ...c, deviceId, status: index ? 'pending' : 'running', ...(index ? {} : { startedAt: new Date().toISOString(), progress: { phase: 'executing', message: '正在输入账号', step: 1, totalSteps: 3 } }) }))),
    logs: ['开始执行用例']
  };
  await app.evaluate(({ ipcMain, BrowserWindow }, { state, run }) => {
    globalThis.progressTest = { state, run, stops: 0 };
    const publish = () => {
      const test = globalThis.progressTest;
      test.state.runs = [test.run];
      BrowserWindow.getAllWindows()[0].webContents.send('run:update', test.run);
    };
    for (const name of ['state', 'devices', 'run:start', 'run:stop']) ipcMain.removeHandler(name);
    ipcMain.handle('state', () => globalThis.progressTest.state);
    ipcMain.handle('devices', () => ['device-a', 'device-b'].map(id => ({ id, state: 'device', label: id })));
    ipcMain.handle('run:start', (_event, ids, devices) => {
      globalThis.progressTest.started = { ids, devices };
      publish();
      return globalThis.progressTest.run;
    });
    ipcMain.handle('run:stop', () => {
      const test = globalThis.progressTest;
      test.stops++;
      test.run.status = 'cancelled'; test.run.finishedAt = new Date().toISOString();
      for (const result of test.run.results) {
        if (result.status === 'running') { result.status = 'cancelled'; result.error = '用户已停止执行。'; }
        else if (result.status === 'pending') result.status = 'skipped';
      }
      publish();
    });
  }, { state, run });
  await page.evaluate(() => localStorage.setItem('selectedDevices', JSON.stringify(['device-a', 'device-b'])));
  await page.reload();
  await page.getByRole('button', { name: '运行全部', exact: true }).click();
  await page.getByRole('heading', { name: '正在执行测试', exact: true }).waitFor();
  const progressBar = () => page.locator('dialog').getByRole('progressbar', { name: '执行进度' });
  assert.equal(await progressBar().getAttribute('aria-valuenow'), '0');
  assert((await page.locator('dialog .current-activity').allTextContents()).every(text => text.includes('第 1/3 步')));
  assert.deepEqual(await app.evaluate(() => globalThis.progressTest.started), { ids: [1, 2], devices: ['device-a', 'device-b'] });

  run.results[0].status = 'passed';
  run.results[0].finishedAt = new Date().toISOString();
  run.results[1].status = 'running';
  run.results[1].startedAt = new Date().toISOString();
  run.results[1].progress = { phase: 'executing', message: '正在查看列表', step: 2, totalSteps: 2 };
  run.results[2].progress = { phase: 'asserting', message: '正在检查首页是否显示' };
  run.logs = Array.from({ length: 80 }, (_, i) => `执行日志 ${i + 1}`);
  const publish = next => app.evaluate(({ BrowserWindow }, next) => {
    globalThis.progressTest.run = next;
    globalThis.progressTest.state.runs = [next];
    BrowserWindow.getAllWindows()[0].webContents.send('run:update', next);
  }, next);
  await publish(run);
  await page.waitForFunction(() => document.querySelector('dialog [role="progressbar"]')?.getAttribute('aria-valuenow') === '1');
  assert.equal(await progressBar().getAttribute('aria-valuetext'), '已处理 1 / 4 项，25%');
  await page.locator('dialog').getByText('执行步骤 · 第 2/2 步 · 正在查看列表', { exact: true }).waitFor();
  await page.locator('dialog').getByText('验证结果 · 正在检查首页是否显示', { exact: true }).waitFor();
  await page.screenshot({ path: path.join(output, 'progress-details.png') });
  await page.getByRole('button', { name: '实时日志', exact: true }).click();
  await page.waitForFunction(() => { const log = document.querySelector('.log-view'); return log && log.scrollTop > 0; });
  await page.locator('.log-view').evaluate(log => { log.scrollTop = 0; log.dispatchEvent(new Event('scroll')); });
  run.logs.push('新的执行日志');
  await publish(run);
  await page.locator('.log-view').getByText('新的执行日志', { exact: false }).waitFor();
  assert.equal(await page.locator('.log-view').evaluate(log => log.scrollTop), 0, 'reading older logs must not jump to the bottom');
  await page.getByRole('button', { name: '收起', exact: true }).click();
  assert.equal(await app.evaluate(() => globalThis.progressTest.stops), 0);
  assert.equal(await page.locator('.run-banner [role="progressbar"]').getAttribute('aria-valuenow'), '1');
  await page.getByRole('button', { name: '模型配置', exact: true }).click();
  await page.locator('.run-banner').getByRole('button', { name: '查看执行进度', exact: true }).click();
  await page.getByRole('heading', { name: '正在执行测试', exact: true }).waitFor();
  await page.getByRole('button', { name: '收起', exact: true }).click();
  await page.reload();
  await page.locator('.run-banner').waitFor();
  assert(await page.getByRole('button', { name: '运行全部', exact: true }).isDisabled(), 'reloaded running state must disable starting another run');
  await page.screenshot({ path: path.join(output, 'progress-banner.png') });
  await page.locator('.run-banner').getByRole('button', { name: '查看执行进度', exact: true }).click();
  await page.getByRole('button', { name: '停止全部', exact: true }).click();
  await page.getByRole('heading', { name: '最近一次执行', exact: true }).waitFor();
  assert.equal(await page.locator('.run-banner').count(), 0);
  assert.equal(await progressBar().getAttribute('aria-valuetext'), '已处理 4 / 4 项，100%');
  assert((await page.locator('.run-progress-meta').textContent()).includes('未执行 1 · 已停止 2'));
  assert.equal(await app.evaluate(() => globalThis.progressTest.stops), 1);
  assert.deepEqual(errors, []);
  console.log('PASS: live task/step progress, per-device stages, logs, collapse/reopen, page switching, reload recovery and cancellation counts.');
} finally { await app.close(); }
