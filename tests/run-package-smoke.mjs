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
  // 先写入用例与默认应用（用真实 IPC），然后统一注入 mock 并 reload 一次。
  await page.evaluate(async () => {
    const state = await window.api.state();
    await window.api.saveProject({ ...state.project, cases: [{ id: 1, name: '执行应用选择', steps: '检查登录', expected: '登录成功' }], nextCaseId: 2 });
    await window.api.saveSettings({ ...state.settings, packageName: 'com.androider.settings' });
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
  const closeRunModal = async () => {
    await page.locator('dialog[open]').evaluateAll(elements => elements.forEach(element => element.close()));
  };

  // 用例页不再显示工具栏的“执行应用”选择器。
  assert.equal(await page.getByLabel('执行应用', { exact: true }).count(), 0);

  // 行内“执行”打开弹窗，选择 MuMu 实例和已安装应用。
  await page.locator('.case-table').getByRole('button', { name: '执行', exact: true }).click();
  const dialog = page.locator('dialog.modal[open]');
  await dialog.getByRole('heading', { name: '执行用例', exact: true }).waitFor();
  await dialog.getByLabel('MuMu 实例', { exact: true }).selectOption('alpha');
  const appInput = dialog.getByLabel('应用（APK 包名）', { exact: true });
  await appInput.click();
  const list = page.getByRole('listbox', { name: '已安装应用包名' });
  await list.getByRole('option', { name: 'com.androider.login', exact: true }).click();
  await dialog.getByRole('button', { name: '开始执行', exact: true }).click();
  const captured = await capturedAt(0);
  assert.equal(captured.packageName, 'com.androider.login');
  assert.equal(captured.kind, 'single');
  assert.deepEqual(captured.deviceIds, ['alpha']);
  // 关闭执行结果弹窗（如果有），避免遮挡后续操作。
  await closeRunModal();

  // “运行全部”不弹窗，使用模拟器配置中保存的应用包名与勾选实例。
  await page.getByRole('button', { name: '运行全部', exact: true }).click();
  const second = await capturedAt(1);
  assert.equal(second.packageName, 'com.androider.settings');
  assert.equal(second.kind, 'batch');
  assert.deepEqual(second.deviceIds, ['alpha']);
  await closeRunModal();

  // “执行选中”同样走弹窗选择。
  await page.locator('.case-table tbody input[type=checkbox]').check();
  await page.getByRole('button', { name: /执行选中/ }).click();
  const selectedDialog = page.locator('dialog.modal[open]');
  await selectedDialog.getByRole('heading', { name: '执行选中用例', exact: true }).waitFor();
  await selectedDialog.getByLabel('MuMu 实例', { exact: true }).selectOption('alpha');
  await selectedDialog.getByLabel('应用（APK 包名）', { exact: true }).click();
  const selectedList = page.getByRole('listbox', { name: '已安装应用包名' });
  await selectedList.getByRole('option', { name: 'com.example.demo', exact: true }).click();
  await selectedDialog.getByRole('button', { name: '开始执行', exact: true }).click();
  const third = await capturedAt(2);
  assert.equal(third.packageName, 'com.example.demo');
  assert.equal(third.kind, 'batch');
  await closeRunModal();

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

  console.log('PASS: 行内执行/执行选中弹窗可选择实例与已安装应用；运行全部使用模拟器配置设置；执行设置包名框可查询并保存。');
} finally {
  await app.evaluate(({ app }) => { setTimeout(() => app.exit(0), 50); }).catch(() => {});
  await app.close();
}
