import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = process.cwd(), dataPath = path.join(root, '.test-data', `stability-repeat-${Date.now()}`);
fs.mkdirSync(dataPath, { recursive: true }); fs.writeFileSync(path.join(dataPath, 'python.exe'), '');
const bundle = path.join(dataPath, 'runner.cjs');
await build({ entryPoints: ['src/main/stability.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'cjs', packages: 'external' });
const env = { ...process.env, ANDROIDER_DATA_DIR: dataPath }; delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ executablePath: electronPath, args: ['.'], env });
const until = async check => { const end = Date.now() + 10000; while (!(await check())) { if (Date.now() > end) throw new Error('repeat regression timed out'); await new Promise(resolve => setTimeout(resolve, 50)); } };
try {
  const page = await app.firstWindow();
  await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor();
  await app.evaluate(async ({ ipcMain, BrowserWindow }, { bundle, dataPath, nodePath, fixture }) => {
    const require = process.getBuiltinModule('module').createRequire(bundle);
    const { spawn } = require('node:child_process');
    const { StabilityRunner } = require(bundle);
    const test = globalThis.repeatTest = {};
    test.runner = new StabilityRunner(dataPath, 'adb', dataPath, fixture, update => BrowserWindow.getAllWindows()[0].webContents.send('stability:update', update), { command: async () => '', launch: config => spawn(nodePath, [fixture, config], { windowsHide: true }) });
    test.runner.start({ id: 'device-b', label: 'MuMu B', state: 'device' }, 'com.test.engineerror', { exploratory: true, minutes: 2, throttleMs: 700, maxEvents: 3, monitorPerformance: false, login: { username: 'tester', password: 'secret' } });
    while (test.runner.active) await new Promise(resolve => setTimeout(resolve, 20));
    for (const channel of ['devices', 'devices:applications', 'stability:state', 'stability:read', 'stability:start', 'stability:stop']) ipcMain.removeHandler(channel);
    ipcMain.handle('devices', () => [{ id: 'device-a', state: 'device', label: 'MuMu A' }, { id: 'device-b', state: 'device', label: 'MuMu B', aliases: ['device-b-old'] }]);
    ipcMain.handle('devices:applications', () => [{ packageName: 'com.test.engineerror' }, { packageName: 'com.test.complete' }, { packageName: 'com.androider.testlab' }]);
    ipcMain.handle('stability:state', () => test.runner.state());
    ipcMain.handle('stability:read', (_event, id) => test.runner.read(id));
    ipcMain.handle('stability:start', (_event, id, pkg, options) => test.runner.start({ id, label: id, state: 'device' }, pkg, options));
    ipcMain.handle('stability:stop', (_event, id) => test.runner.stop(id));
  }, { bundle, dataPath, nodePath: process.execPath, fixture: path.join(root, 'tests/fixtures/stability-engine.mjs') });
  await page.reload();
  await page.getByRole('button', { name: '探索测试', exact: true }).click();
  await until(() => page.getByRole('button', { name: '开始测试', exact: true }).isEnabled());
  assert.equal(await page.getByLabel('探索测试设备', { exact: true }).inputValue(), 'device-b');
  assert.equal(await page.getByLabel('探索测试应用', { exact: true }).inputValue(), 'com.test.engineerror');
  assert.equal(await page.getByLabel('测试时长', { exact: true }).inputValue(), '2');
  assert.equal(await page.getByLabel('操作间隔', { exact: true }).inputValue(), '700');
  assert.equal(await page.getByLabel('探索事件上限', { exact: true }).inputValue(), '3');
  assert.equal(await page.getByLabel('逐步截图', { exact: true }).isChecked(), false);
  await page.getByLabel('探索测试应用', { exact: true }).fill('');
  await page.getByRole('status').getByText('请选择或输入要测试的应用包名').waitFor();
  assert(await page.getByRole('button', { name: '开始测试', exact: true }).isDisabled());
  await page.getByLabel('探索测试应用', { exact: true }).fill('com.test.complete');
  for (let n = 0; n < 2; n++) {
    const previous = await page.evaluate(async () => (await window.api.stabilityState()).sessions[0].id);
    await page.getByRole('button', { name: '开始测试', exact: true }).click();
    await until(() => page.evaluate(async previous => { const state = await window.api.stabilityState(); return state.sessions[0].id !== previous && !state.activeId; }, previous));
    assert.equal(await page.evaluate(async () => (await window.api.stabilityState()).sessions[0].status), 'completed');
    assert.equal(await page.evaluate(async () => (await window.api.stabilityState()).sessions[0].options.takeScreenshots), false);
    await page.reload();
    await page.getByRole('button', { name: '探索测试', exact: true }).click();
    await until(() => page.getByRole('button', { name: '开始测试', exact: true }).isEnabled());
    assert.equal(await page.getByLabel('探索测试应用', { exact: true }).inputValue(), 'com.test.complete');
  }
  await page.evaluate(() => localStorage.setItem('exploration-form', JSON.stringify({
    deviceId: 'device-b-old', packageName: ' com.appauto.testlab ', options: { minutes: '2', throttleMs: 300, maxEvents: 3, takeScreenshots: true }
  })));
  await page.reload();
  await page.getByRole('button', { name: '探索测试', exact: true }).click();
  await until(() => page.getByRole('button', { name: '开始测试', exact: true }).isEnabled());
  assert.equal(await page.getByLabel('探索测试设备', { exact: true }).inputValue(), 'device-b');
  assert.equal(await page.getByLabel('探索测试应用', { exact: true }).inputValue(), 'com.androider.testlab');
  assert.equal(await page.getByLabel('逐步截图', { exact: true }).isChecked(), true);
  console.log('PASS: failed history restores device/APK/all parameters, disabled-start reason is visible, and repeated runs work across reloads.');
} finally {
  await app.evaluate(async () => { if (globalThis.repeatTest?.runner.active) await globalThis.repeatTest.runner.stopActive(); });
  await app.close();
}
