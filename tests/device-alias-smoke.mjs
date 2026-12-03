import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = process.cwd();
const executablePath = process.env.ANDROIDER_TEST_EXE || electronPath;
const env = { ...process.env, ANDROIDER_DATA_DIR: path.join(root, '.test-data', `device-alias-ui-${Date.now()}`) };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ executablePath, args: process.env.ANDROIDER_TEST_EXE ? [] : ['.'], env });
try {
  const page = await app.firstWindow();
  await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor();
  const devices = await page.evaluate(() => window.api.devices());
  const device = devices.find(device => device.id === '127.0.0.1:16384');
  assert(device, 'Start the local MuMu instance before running this smoke test');
  const aliases = [device.id, ...(device.aliases || [])];
  assert(aliases.includes('127.0.0.1:7555'));
  assert(aliases.includes('emulator-5554'));
  assert.equal(devices.filter(device => [device.id, ...(device.aliases || [])].some(id => aliases.includes(id))).length, 1);

  // Migrate selections saved by the previous version without duplicating cards.
  await page.evaluate(aliases => localStorage.setItem('selectedDevices', JSON.stringify(aliases)), aliases);
  await page.reload();
  await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor();
  await page.getByRole('button', { name: '模拟器配置', exact: true }).click();
  const checkbox = page.getByLabel(`选择实例 ${device.id}`, { exact: true });
  await checkbox.waitFor();
  await page.waitForFunction(id => localStorage.getItem('selectedDevices') === JSON.stringify([id]), device.id);
  assert.equal(await page.locator('.device-card').count(), devices.length);
  assert.equal(await page.locator('.device-card input:checked').count(), 1);

  await checkbox.uncheck();
  await page.getByLabel('ADB 地址').fill('127.0.0.1:7555');
  await page.getByRole('button', { name: '连接实例', exact: true }).click();
  await page.getByText('实例已连接并选中', { exact: true }).waitFor();
  assert.equal(await checkbox.isChecked(), true);
  assert.equal(await page.locator('.device-card').count(), devices.length);
  await page.getByRole('button', { name: '查看截图', exact: true }).first().click();
  await page.locator('.image-preview img').waitFor();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  // Exercise the real IPC validation and scheduler with a fake worker so the
  // regression check never sends UI actions or model requests to the user's phone.
  await app.evaluate(() => {
    const childProcess = process.getBuiltinModule('child_process');
    const { EventEmitter } = process.getBuiltinModule('events');
    globalThis.deviceAliasOriginalFork = childProcess.fork;
    globalThis.deviceAliasWorkerTargets = [];
    childProcess.fork = () => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.exitCode = null;
      child.send = input => {
        globalThis.deviceAliasWorkerTargets.push(input.deviceId);
        setTimeout(() => { child.emit('message', { type: 'result', status: 'passed' }); child.exitCode = 0; child.emit('close', 0); }, 20);
      };
      return child;
    };
  });
  const run = await page.evaluate(async aliases => {
    const state = await window.api.state();
    await window.api.saveProject({ ...state.project, cases: [{ id: 1, name: '连接去重检查', steps: '检查调度', expected: '只调度一次' }], nextCaseId: 2 });
    return window.api.startRun([1], aliases, 'batch');
  }, aliases);
  assert.deepEqual(run.deviceIds, [device.id]);
  assert.equal(run.results.length, 1);
  await page.waitForFunction(async () => (await window.api.state()).runs[0]?.status === 'completed');
  await page.evaluate(() => window.api.stopRun());
  assert.deepEqual(await app.evaluate(() => globalThis.deviceAliasWorkerTargets), [device.id]);
  await app.evaluate(() => { process.getBuiltinModule('child_process').fork = globalThis.deviceAliasOriginalFork; });
  console.log('PASS: Real MuMu aliases display once; saved selection, manual alias connection and screenshot work; real IPC schedules one fake worker for three alias targets.');
} finally {
  // This test owns an isolated profile and fake worker; exit even if a failed
  // assertion leaves an execution dialog open during teardown.
  await app.evaluate(({ app }) => { setTimeout(() => app.exit(0), 50); }).catch(() => {});
  await app.close();
}
