import assert from 'node:assert/strict';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';

const env = { ...process.env, ANDROIDER_DATA_DIR: path.resolve('.test-data', 'run-package-ui-' + Date.now()) };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ executablePath: electronPath, args: ['.'], env });
try {
  const page = await app.firstWindow();
  await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor();
  // 先写入用例与选中设备（用真实 IPC），然后统一注入 mock 并 reload 一次。
  await page.evaluate(async () => {
    const state = await window.api.state();
    await window.api.saveProject({ ...state.project, cases: [{ id: 1, name: '执行应用选择', steps: '检查登录', expected: '登录成功' }], nextCaseId: 2 });
    localStorage.setItem('selectedDevices', JSON.stringify(['alpha']));
  });
  await app.evaluate(({ BrowserWindow, ipcMain }) => {
    BrowserWindow.getAllWindows()[0].setSize(1580, 900);
    const handle = (channel, handler) => { ipcMain.removeHandler(channel); ipcMain.handle(channel, handler); };
    handle('devices', () => [{ id: 'alpha', label: 'MuMu alpha', state: 'device' }]);
    handle('devices:applications', () => [
      { packageName: 'com.androider.login' },
      { packageName: 'com.androider.settings' },
      { packageName: 'com.example.demo' }
    ]);
    globalThis.runPackageCaptured = [];
    handle('run:start', (_event, ids, deviceIds, kind, packageName) => {
      globalThis.runPackageCaptured.push({ ids, deviceIds, kind, packageName });
      return {
        id: 'fake-run', kind, startedAt: new Date().toISOString(), deviceIds, status: 'completed',
        results: ids.map(id => ({ id, deviceId: deviceIds[0], name: '用例', steps: '', expected: '', status: 'passed' })), logs: []
      };
    });
  });
  await page.reload();
  await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor();

  const capturedAt = async n => {
    for (let i = 0; i < 60; i++) {
      const all = await app.evaluate(() => globalThis.runPackageCaptured);
      if (all && all[n]) return all[n];
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`startRun #${n + 1} was not invoked`);
  };

  // 测试页「执行应用」选择器：模糊查询并选择已安装应用。
  const runPicker = page.getByLabel('执行应用', { exact: true });
  await runPicker.waitFor();
  await runPicker.click();
  const list = page.getByRole('listbox', { name: '已安装应用包名' });
  await list.getByRole('option', { name: 'com.androider.settings', exact: true }).click();
  assert.equal(await runPicker.inputValue(), 'com.androider.settings');

  // 点击「运行全部」应把选中的应用包名作为第 4 个参数传给 startRun。
  await page.getByRole('button', { name: '运行全部', exact: true }).click();
  const captured = await capturedAt(0);
  assert.equal(captured.packageName, 'com.androider.settings');
  assert.equal(captured.kind, 'batch');
  assert.deepEqual(captured.deviceIds, ['alpha']);
  // 关闭执行结果弹窗，避免遮挡后续操作。
  await page.locator('dialog.modal[open]').evaluate(el => el.close());

  // 清空后回退到执行设置里保存的默认应用（这里默认未设置，传空包名）。
  await page.getByLabel('清空包名').click();
  await page.getByRole('button', { name: '运行全部', exact: true }).click();
  const second = await capturedAt(1);
  assert.equal(second.packageName, '');

  // 执行设置页的包名框也是可查询选择器。
  await page.getByRole('button', { name: '模拟器配置', exact: true }).click();
  const settingsPicker = page.getByLabel('应用包名（可选）', { exact: true });
  await settingsPicker.waitFor();
  await settingsPicker.click();
  const settingsList = page.getByRole('listbox', { name: '已安装应用包名' });
  await settingsList.getByRole('option', { name: 'com.example.demo', exact: true }).click();
  assert.equal(await settingsPicker.inputValue(), 'com.example.demo');
  await page.getByRole('button', { name: '保存执行设置', exact: true }).click();
  await page.getByText('执行设置已保存', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.api.state().then(s => s.settings.packageName)), 'com.example.demo');

  console.log('PASS: 执行应用选择器可模糊查询已安装应用；执行时包名通过 IPC 传给 runner；清空回退默认；执行设置包名框可查询并保存。');
} finally {
  await app.evaluate(({ app }) => { setTimeout(() => app.exit(0), 50); }).catch(() => {});
  await app.close();
}
