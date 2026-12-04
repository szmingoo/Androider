import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = process.cwd();
const dataPath = path.join(root, '.test-data', `device-logs-ui-${Date.now()}`);
fs.mkdirSync(dataPath, { recursive: true });
fs.mkdirSync(path.join(root, 'test-results'), { recursive: true });
const env = { ...process.env, ANDROIDER_DATA_DIR: dataPath }; delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ executablePath: electronPath, args: ['.'], env });
try {
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false));
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor();
  await app.evaluate(({ ipcMain }) => {
    globalThis.logTest = { calls: [], fail: false, delayFirst: false };
    ipcMain.removeHandler('devices:mumu-instances');
    ipcMain.handle('devices:mumu-instances', () => []);
    ipcMain.removeHandler('devices');
    ipcMain.handle('devices', () => [
      { id: '127.0.0.1:16384', label: 'MuMu 实例一', state: 'device' },
      { id: '127.0.0.1:16416', label: 'MuMu 实例二', state: 'device' },
      { id: 'offline-device', label: '离线实例', state: 'offline' }
    ]);
    ipcMain.removeHandler('devices:logs');
    ipcMain.handle('devices:logs', async (_event, id, buffer) => {
      const test = globalThis.logTest;
      test.calls.push({ id, buffer });
      const version = test.calls.length;
      if (test.delayFirst && id.endsWith('16384')) await new Promise(resolve => setTimeout(resolve, 1500));
      if (test.fail) throw new Error('实例已断开连接');
      return { deviceId: id, buffer, capturedAt: new Date().toISOString(), truncated: false,
        text: buffer === 'crash' ? '' : `${id} READY refresh-${version}\n${id} ERROR login failed\n` + Array.from({ length: 60 }, (_, i) => `${id} INFO message ${i}`).join('\n') };
    });
  });
  await page.reload();
  await page.getByRole('button', { name: '模拟器配置', exact: true }).click();
  await page.locator('.device-card').nth(2).waitFor();
  const card = index => page.locator('.device-card').nth(index);
  assert(await card(2).getByRole('button', { name: '查看运行日志', exact: true }).isDisabled());
  await page.screenshot({ path: path.join(root, 'test-results', 'device-log-cards.png'), animations: 'disabled' });
  await card(0).getByRole('button', { name: '查看运行日志', exact: true }).click();
  const log = page.getByLabel('实例运行日志', { exact: true });
  await log.getByText('127.0.0.1:16384 READY', { exact: false }).waitFor();
  assert(!(await log.textContent()).includes('16416'));
  await page.waitForFunction(() => document.querySelector('.device-log-view')?.textContent.includes('refresh-2'));
  await page.getByLabel('自动刷新', { exact: true }).uncheck();
  const paused = await app.evaluate(() => globalThis.logTest.calls.length);
  await page.waitForTimeout(2300);
  assert.equal(await app.evaluate(() => globalThis.logTest.calls.length), paused);
  await page.getByLabel('搜索运行日志').fill('ERROR');
  assert.equal((await log.textContent()).trim(), '127.0.0.1:16384 ERROR login failed');
  await page.getByLabel('搜索运行日志').fill('missing-keyword');
  await log.getByText('没有匹配的日志。', { exact: true }).waitFor();
  await page.getByLabel('搜索运行日志').fill('');
  await page.getByRole('button', { name: '刷新日志', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.device-log-view')?.getAttribute('aria-busy') === 'false');
  await page.getByLabel('日志范围').selectOption('crash');
  await log.getByText('当前崩溃日志缓冲区为空。', { exact: true }).waitFor();
  assert.equal(await app.evaluate(() => globalThis.logTest.calls.at(-1).buffer), 'crash');
  await page.getByLabel('日志范围').selectOption('recent');
  await log.getByText('127.0.0.1:16384 READY', { exact: false }).waitFor();
  await page.bringToFront();
  await page.screenshot({ path: path.join(root, 'test-results', 'device-log-viewer.png'), animations: 'disabled' });
  await app.evaluate(() => { globalThis.logTest.fail = true; });
  await page.getByLabel('自动刷新', { exact: true }).check();
  await page.getByRole('alert').getByText('实例已断开连接', { exact: false }).waitFor();
  assert(!(await page.getByLabel('自动刷新', { exact: true }).isChecked()));
  await app.evaluate(() => { globalThis.logTest.fail = false; });
  await page.getByRole('button', { name: '刷新日志', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('[role="alert"]'));
  await page.getByRole('button', { name: '关闭日志', exact: true }).click();
  await app.evaluate(() => { globalThis.logTest.delayFirst = true; });
  await card(0).getByRole('button', { name: '查看运行日志', exact: true }).click();
  await page.getByRole('button', { name: '关闭日志', exact: true }).click();
  await card(1).getByRole('button', { name: '查看运行日志', exact: true }).click();
  await log.getByText('127.0.0.1:16416 READY', { exact: false }).waitFor();
  const firstCalls = await app.evaluate(() => globalThis.logTest.calls.filter(call => call.id.endsWith('16384')).length);
  await page.waitForTimeout(2300);
  assert(!(await log.textContent()).includes('16384'), 'late response from a closed device window must not replace the selected instance logs');
  assert.equal(await app.evaluate(() => globalThis.logTest.calls.filter(call => call.id.endsWith('16384')).length), firstCalls, 'closed windows must not schedule more reads');
  await page.getByRole('button', { name: '关闭日志', exact: true }).click();
  const closed = await app.evaluate(() => globalThis.logTest.calls.length);
  await page.waitForTimeout(2300);
  assert.equal(await app.evaluate(() => globalThis.logTest.calls.length), closed);
  assert.deepEqual(errors, []);
  console.log('PASS: per-instance logs, offline states, auto/manual refresh, keyword filtering, empty crash logs, connection recovery and close cleanup.');
} finally { await app.close(); }
