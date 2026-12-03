import assert from 'node:assert/strict';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';

const env = { ...process.env, ANDROIDER_DATA_DIR: path.resolve('.test-data', 'exploration-ui-' + Date.now()) };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ executablePath: electronPath, args: ['.'], env });
try {
  const page = await app.firstWindow();
  await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor();
  await app.evaluate(({ BrowserWindow, ipcMain, dialog }) => {
    BrowserWindow.getAllWindows()[0].setSize(1580, 900);
    const handle = (channel, handler) => { ipcMain.removeHandler(channel); ipcMain.handle(channel, handler); };
    const devices = ['alpha', 'beta'].map(id => ({ id, label: 'MuMu ' + id, state: 'device' }));
    handle('devices', () => devices);
    handle('devices:applications', () => Array.from({ length: 180 }, (_, i) => ({ packageName: 'com.example.app' + String(i).padStart(3, '0') })));
    handle('installation:choose', () => ({ id: 'test-apk', name: 'test.apk', size: 25000 }));
    handle('installation:applications', (_, id) => (id === 'alpha' ? ['com.test.all', 'com.test.only'] : ['com.test.all']).map(packageName => ({ packageName })));
    globalThis.installs = [];
    handle('installation:install', (_, id, apk) => {
      globalThis.installs.push([id, apk]);
      if (id === 'beta') throw Error('模拟安装失败');
    });
    // Exercise the actual batch confirmation, always cancel before any device mutation.
    dialog.showMessageBox = async (_, options) => { globalThis.uninstallDialog = options; return { response: 0 }; };
  });
  await page.reload();
  const nav = name => page.locator('.sidebar').getByRole('button', { name, exact: true });
  await nav('探索测试').click();
  assert.equal(await nav('稳定性测试').count(), 0);
  const input = page.getByLabel('探索测试应用', { exact: true });
  await input.click();
  const list = page.getByRole('listbox', { name: '已安装应用包名' });
  await list.getByRole('option').last().waitFor({ state: 'attached' });
  assert.equal(await list.getByRole('option').count(), 180);
  const box = await list.boundingBox();
  const barX = box.x + box.width - 6;
  await page.mouse.move(barX, box.y + 8); await page.mouse.down();
  await page.mouse.move(barX, box.y + box.height - 5, { steps: 15 }); await page.mouse.up();
  assert(await list.evaluate(el => el.scrollTop > 0), 'dragging the scrollbar scrolls the package list');
  await list.evaluate(el => { el.scrollTop = 0; });
  await list.hover(); await page.mouse.wheel(0, 11000);
  await page.waitForFunction(() => {
    const el = document.querySelector('.package-list');
    return el && el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
  });
  const last = 'com.example.app179';
  await list.getByRole('option', { name: last, exact: true }).click();
  assert.equal(await input.inputValue(), last);
  await input.press('ArrowDown'); await input.press('End'); await input.press('Enter');
  assert.equal(await input.inputValue(), last);
  await input.fill('app17'); assert.equal(await list.getByRole('option').count(), 10);
  assert(await input.evaluate(el => el === document.activeElement));
  await page.getByRole('button', { name: '显示全部应用' }).click();
  assert.equal(await list.getByRole('option').count(), 180);
  await input.press('Escape');
  assert.equal(await page.getByLabel('测试时长', { exact: true }).inputValue(), '20');
  await page.getByText(/连续 100 个事件未发现新的页面或弹窗结构/).waitFor();
  assert.equal(await page.getByText(/测试时采集 CPU 和内存/).count(), 0);
  await page.getByLabel('逐步截图').waitFor();
  await page.getByRole('button', { name: '导入规则脚本' }).waitFor();
  const figma = page.getByRole('textbox', { name: 'Figma 链接', exact: true });
  assert.equal(await figma.inputValue(), '');
  await figma.fill('https://www.figma.com/design/AoVDistdrhXA8kBO8tPMxP/Spirit?node-id=0-1');
  await page.getByText(/全部确认覆盖后自动结束/).waitFor();
  await figma.fill('');
  await nav('安全扫描').click();
  const devicePicker = page.getByLabel('MuMu 实例', { exact: true });
  await devicePicker.selectOption('alpha');
  const securityApp = page.getByLabel('应用（APK 包名）', { exact: true });
  await securityApp.click();
  const securityList = page.getByRole('listbox');
  await securityList.getByRole('option').last().waitFor();
  await securityList.hover(); await page.mouse.wheel(0, 5000);
  await page.waitForFunction(() => document.querySelector('.package-list')?.scrollTop > 0);
  await securityList.getByRole('option', { name: last, exact: true }).click();
  assert.equal(await securityApp.inputValue(), last);
  await page.getByRole('button', { name: '刷新应用', exact: true }).waitFor();
  assert.equal(await page.getByLabel('逐步截图', { exact: true }).count(), 0);
  await nav('安装升级').click();
  await page.getByRole('checkbox', { name: /MuMu alpha/ }).check();
  await page.getByRole('checkbox', { name: /MuMu beta/ }).check();
  const uninstall = page.getByLabel('要卸载的应用');
  await uninstall.selectOption('com.test.only');
  assert.match(await uninstall.locator('option:checked').innerText(), /1\/2 台/);
  await page.getByRole('button', { name: '卸载应用', exact: true }).click();
  await page.getByRole('button', { name: '卸载应用', exact: true }).waitFor();
  await uninstall.selectOption('com.test.all'); // Wait for the first dialog to return.
  const partial = await app.evaluate(() => globalThis.uninstallDialog);
  assert.match(partial.message, /1 台实例卸载 com\.test\.only/);
  assert.match(partial.detail, /alpha/); assert.doesNotMatch(partial.detail, /beta/);
  await page.getByRole('button', { name: '卸载应用', exact: true }).click();
  await page.getByRole('button', { name: '选择 APK' }).click();
  const full = await app.evaluate(() => globalThis.uninstallDialog);
  assert.match(full.message, /2 台实例卸载 com\.test\.all/);
  assert.match(full.detail, /alpha/); assert.match(full.detail, /beta/); assert.equal(full.defaultId, 0);
  const rects = await page.locator('.installation-actions>.config-card').evaluateAll(cards => cards.map(el => ({
    top: el.offsetTop, height: el.offsetHeight, footer: el.querySelector('footer').getBoundingClientRect().bottom
  })));
  assert.deepEqual(rects[0], rects[1]);
  await page.locator('main').getByRole('button', { name: '安装升级', exact: true }).click();
  const results = page.getByLabel('操作结果');
  await results.getByText('模拟安装失败', { exact: true }).waitFor();
  assert.match(await results.locator('li').filter({ hasText: 'alpha' }).innerText(), /成功/);
  assert.deepEqual(await app.evaluate(() => globalThis.installs.sort()), [['alpha', 'test-apk'], ['beta', 'test-apk']]);
  // The synthetic IDs are disconnected. A confirmed batch must still return a row per target.
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
  await uninstall.selectOption('com.test.all');
  await page.getByRole('button', { name: '卸载应用', exact: true }).click();
  await results.getByRole('heading', { name: '卸载 · com.test.all' }).waitFor();
  assert.equal(await results.locator('li').filter({ hasText: '实例未连接' }).count(), 2);
  console.log('PASS: scroll through 180 packages, search and keyboard selection, exploration controls, equal cards, batch targets, cancel confirmation and partial failure feedback.');
} finally { await app.close(); }
