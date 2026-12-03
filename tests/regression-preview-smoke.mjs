import assert from 'node:assert/strict';
import path from 'node:path';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';
import sharp from 'sharp';

const dataPath = path.resolve('.test-data', 'regression-preview-' + Date.now());
const env = { ...process.env, ANDROIDER_DATA_DIR: dataPath };
delete env.ELECTRON_RUN_AS_NODE;
const image = await sharp({ create: { width: 300, height: 600, channels: 3, background: '#efecfb' } }).png().toBuffer();
const app = await electron.launch({ executablePath: electronPath, args: ['.'], env });
try {
  const page = await app.firstWindow();
  await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor();
  await app.evaluate(({ ipcMain, BrowserWindow }, imageUrl) => {
    const device = { id: 'preview-fixture', state: 'device', label: 'MuMu Fixture' };
    const alternateDevice = { id: 'other-device', state: 'device', label: 'MuMu Other' };
    const recording = { id: 'fixture', recordingDevice: device.id, recordingPackage: 'com.fixture.recorded', createdAt: new Date().toISOString() };
    const script = { ...recording, id: 'saved-fixture', name: '回放预览示例', status: 'ready', runs: [] };
    const scripts = [script, ...Array.from({ length: 20 }, (_, index) => ({
      ...script, id: `page-fixture-${index + 1}`, name: `分页脚本 ${index + 1}`, runs: []
    }))];
    const handle = (name, callback) => { ipcMain.removeHandler(name); ipcMain.handle(name, callback); };
    const window = BrowserWindow.getAllWindows()[0];
    window.setIgnoreMouseEvents(true);
    const publish = state => window.webContents.send('regression:update', state);
    globalThis.previewCommands = [];
    globalThis.previewActionOffset = 0;
    handle('devices', () => [device, alternateDevice]);
    handle('devices:applications', (_, id) => [{ packageName: id === device.id ? recording.recordingPackage : 'com.fixture.alternate' }]);
    handle('regression:state', () => ({ rows: [] }));
    handle('regression:record', (_, id, packageName) => {
      if (id !== device.id || packageName !== recording.recordingPackage) throw Error('unexpected recording target');
      publish({ activeRecording: recording, rows: [] });
      return recording;
    });
    handle('regression:cancel-recording', () => { publish({ rows: scripts }); });
    handle('regression:delete', (_, id) => {
      const index = scripts.findIndex(item => item.id === id);
      if (index < 0) throw Error('unexpected script');
      scripts.splice(index, 1);
      publish({ rows: scripts });
    });
    handle('regression:yaml', (_, id) => {
      if (id !== script.id) throw Error('unexpected script');
      const yaml = ['# Foo[A]', ...Array(50).fill('# script step'), `# ${'x'.repeat(160)} foo[a]`].join('\r\n');
      return { yaml, revision: 'fixture-revision' };
    });
    handle('regression:frame', () => ({ image: imageUrl, width: 300, height: 600, actions: globalThis.previewCommands.length + globalThis.previewActionOffset }));
    handle('regression:input', async (_, id, command) => {
      if (id !== recording.id) throw Error('unexpected recording');
      const count = globalThis.previewCommands.push(command);
      if (count === 1) await new Promise(resolve => { globalThis.completeFirstTap = resolve; });
    });
    globalThis.replayFrames = 0;
    handle('regression:run', async (_, scriptId, deviceId, packageName) => {
      if (scriptId !== script.id || deviceId !== device.id || packageName !== recording.recordingPackage) throw Error('unexpected replay target');
      await new Promise(resolve => { globalThis.continueReplay = resolve; });
      script.runs.unshift({ id: 'run', deviceId, packageName, status: 'running', message: '正在按脚本操作。', startedAt: recording.createdAt, steps: [] });
      publish({ rows: scripts });
      return script.runs[0].id;
    });
    handle('regression:replay-frame', (_, scriptId, runId) => {
      if (scriptId !== script.id || runId !== 'run') throw Error('unexpected replay frame');
      globalThis.replayFrames++;
      return { image: imageUrl, width: 300, height: 600 };
    });
    handle('regression:stop', (_, runId) => {
      if (runId !== 'run') throw Error('unexpected stop target');
      Object.assign(script.runs[0], { status: 'cancelled', message: '已停止回放。' });
      publish({ rows: scripts });
    });
  }, 'data:image/png;base64,' + image.toString('base64'));
  await page.reload();
  await page.getByRole('button', { name: '录制回放', exact: true }).click();
  const record = page.getByRole('button', { name: '开始录制', exact: true });
  assert.equal(await record.isDisabled(), true);
  await page.getByLabel('应用（APK 包名）', { exact: true }).fill('fixture.recorded');
  await page.getByRole('option', { name: 'com.fixture.recorded', exact: true }).click();
  await record.click();
  const dialog = page.getByRole('dialog', { name: '录制回归脚本' });
  const preview = dialog.getByRole('img', { name: 'MuMu 实时画面' });
  await preview.waitFor();
  const navigation = dialog.getByRole('group', { name: '设备导航' });
  const backButton = navigation.getByRole('button', { name: '返回', exact: true });
  const homeButton = navigation.getByRole('button', { name: '主页', exact: true });
  async function checkRecorderLayout() {
    const [box, back, home, counter, zoomControl, cancel, save] = await Promise.all([
      dialog.boundingBox(), backButton.boundingBox(), homeButton.boundingBox(),
      dialog.getByText(/^已录制 \d+ 个操作$/).boundingBox(),
      dialog.getByRole('group', { name: '预览缩放' }).boundingBox(),
      dialog.getByRole('button', { name: '取消录制' }).boundingBox(),
      dialog.getByRole('button', { name: '停止并保存' }).boundingBox()
    ]);
    assert.equal(back.y, home.y);
    assert(back.y + back.height < counter.y);
    assert(Math.abs((back.x + home.x + home.width) / 2 - (box.x + box.width / 2)) < 1);
    const actionCenter = counter.y + counter.height / 2;
    for (const control of [zoomControl, cancel, save]) {
      assert(Math.abs(control.y + control.height / 2 - actionCenter) < 1, 'recording controls stay on the same row');
      assert(control.x >= box.x && control.x + control.width <= box.x + box.width, 'recording controls fit inside the dialog');
      assert(control.y + control.height < box.y + box.height);
    }
  }
  await checkRecorderLayout();
  const initialWidth = (await preview.boundingBox()).width;
  await dialog.getByRole('button', { name: '放大预览' }).click();
  assert((await preview.boundingBox()).width > initialWidth * 1.20);
  async function dragCorner(corner, dx, dy) {
    const grip = await dialog.locator(`[data-corner="${corner}"]`).boundingBox();
    const x = grip.x + grip.width / 2, y = grip.y + grip.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 4 });
    await page.mouse.up();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  for (const [corner, dx, dy] of [['nw', -18, -18], ['ne', 18, -18], ['sw', -18, 18], ['se', 18, 18]]) {
    const before = await dialog.boundingBox();
    const beforePreview = await dialog.getByLabel('设备预览').boundingBox();
    await dragCorner(corner, dx, dy);
    const grown = await dialog.boundingBox();
    assert(Math.abs(grown.width - before.width - Math.abs(dx)) < 1, `${corner} width ${before.width} → ${grown.width}`);
    assert(Math.abs(grown.height - before.height - Math.abs(dy)) < 1, `${corner} height ${before.height} → ${grown.height}`);
    assert(Math.abs(grown.x - before.x - Math.min(dx, 0)) < 1, `${corner} horizontal anchor`);
    assert(Math.abs(grown.y - before.y - Math.min(dy, 0)) < 1, `${corner} vertical anchor`);
    assert((await dialog.getByLabel('设备预览').boundingBox()).height > beforePreview.height, `${corner} preview height`);
    await dragCorner(corner, -dx, -dy);
    const restored = await dialog.boundingBox();
    assert(Math.abs(restored.width - before.width) < 1 && Math.abs(restored.height - before.height) < 1,
      `${corner} shrink to ${before.width}×${before.height}, got ${restored.width}×${restored.height}`);
  }
  const originalBounds = await dialog.boundingBox();
  await dragCorner('se', -originalBounds.width + 60, -originalBounds.height + 60);
  const minimum = await dialog.boundingBox();
  assert(minimum.width < originalBounds.width);
  assert.equal(minimum.height, 320);
  await checkRecorderLayout();
  await app.evaluate(() => { globalThis.previewActionOffset = 2000; });
  await dialog.getByText('已录制 2000 个操作').waitFor();
  await page.waitForFunction(width => document.querySelector('.regression-recorder').getBoundingClientRect().width > width, minimum.width);
  await checkRecorderLayout();
  await app.evaluate(() => { globalThis.previewActionOffset = 0; });
  await dialog.getByText('已录制 0 个操作').waitFor();
  const expandedMinimum = await dialog.boundingBox();
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  await dragCorner('se', viewport.width - expandedMinimum.x - expandedMinimum.width, viewport.height - expandedMinimum.y - expandedMinimum.height);
  const maximum = await dialog.boundingBox();
  assert(Math.abs(maximum.x + maximum.width - (viewport.width - 12)) < 1);
  assert(Math.abs(maximum.y + maximum.height - (viewport.height - 12)) < 1);
  await checkRecorderLayout();
  await dragCorner('se', originalBounds.width - maximum.width, originalBounds.height - maximum.height);
  assert.equal(await dialog.getByRole('button', { name: '恢复预览比例' }).textContent(), '125%');
  assert.equal(await app.evaluate(() => globalThis.previewCommands.length), 0);
  await dialog.getByRole('button', { name: '恢复预览比例' }).click();
  assert(Math.abs((await preview.boundingBox()).width - initialWidth) < 1);
  await dialog.getByRole('button', { name: '缩小预览' }).click();
  assert((await preview.boundingBox()).width < initialWidth * 0.80);
  await dialog.getByRole('button', { name: '恢复预览比例' }).click();
  await preview.click();
  assert.equal(await dialog.getByRole('button', { name: '发送文字' }).count(), 0);
  assert.equal(await dialog.getByRole('textbox', { name: 'MuMu 预览键盘输入' }).evaluate(input => input === document.activeElement), true);

  await page.keyboard.type('AB');
  await page.keyboard.press('Backspace');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 });
  await cdp.send('Input.imeSetComposition', { text: 'zhongwen', selectionStart: 8, selectionEnd: 8 });
  await cdp.send('Input.insertText', { text: '中文' });
  await page.keyboard.press('Enter');
  assert.equal(await dialog.getByRole('button', { name: '停止并保存' }).isDisabled(), true);
  assert.equal((await app.evaluate(() => globalThis.previewCommands)).length, 1);
  await app.evaluate(() => { globalThis.completeFirstTap(); });
  await dialog.getByText('已录制 5 个操作').waitFor();
  const initial = await app.evaluate(() => globalThis.previewCommands);
  assert.equal(initial[0].type, 'gesture');
  assert.deepEqual(initial.slice(1), [
    { type: 'text', value: 'AB' }, { type: 'key', key: 'delete' },
    { type: 'text', value: '中文' }, { type: 'key', key: 'enter' }
  ]);

  await page.keyboard.insertText(' 粘贴内容🙂');
  await dialog.getByText('已录制 6 个操作').waitFor();
  assert.deepEqual(await app.evaluate(() => globalThis.previewCommands[5]), { type: 'text', value: ' 粘贴内容🙂' });
  const { x, y, width, height } = await preview.boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.wheel(0, 240);
  await dialog.getByText('已录制 7 个操作').waitFor();
  await page.mouse.move(x + width / 2, y + height / 3);
  await page.mouse.down();
  await page.mouse.move(x + width / 2, y + height * 2 / 3, { steps: 3 });
  await page.mouse.up();
  await dialog.getByText('已录制 8 个操作').waitFor();
  await page.mouse.down();
  await new Promise(resolve => setTimeout(resolve, 600));
  await page.mouse.up();
  await dialog.getByText('已录制 9 个操作').waitFor();
  await preview.click({ button: 'right' });
  await dialog.getByText('已录制 10 个操作').waitFor();
  await preview.click({ button: 'middle' });
  await dialog.getByText('已录制 11 个操作').waitFor();

  const [wheel, drag, hold, back, home] = (await app.evaluate(() => globalThis.previewCommands)).slice(6);
  assert.equal(wheel.type, 'gesture'); assert(wheel.start[1] > wheel.end[1]);
  assert.equal(drag.type, 'gesture'); assert(drag.start[1] < drag.end[1]);
  assert.equal(hold.type, 'gesture'); assert.deepEqual(hold.start, hold.end); assert(hold.duration >= 550);
  assert.deepEqual(back, { type: 'key', key: 'back' });
  assert.deepEqual(home, { type: 'key', key: 'home' });
  await backButton.click();
  await homeButton.click();
  await dialog.getByText('已录制 13 个操作').waitFor();
  assert.deepEqual((await app.evaluate(() => globalThis.previewCommands)).slice(11), [back, home]);
  await dialog.getByRole('button', { name: '取消录制' }).click();
  const scriptList = page.getByRole('region', { name: '脚本列表' });
  const pagination = scriptList.getByRole('navigation', { name: '脚本列表分页' });
  const previousPage = pagination.getByRole('button', { name: '上一页' });
  const nextPage = pagination.getByRole('button', { name: '下一页' });
  const listedScripts = scriptList.locator('tbody tr');
  await pagination.getByText('1 / 3', { exact: true }).waitFor();
  assert.equal(await listedScripts.count(), 10);
  assert(await previousPage.isDisabled());
  await nextPage.click();
  await pagination.getByText('2 / 3', { exact: true }).waitFor();
  assert.equal(await listedScripts.count(), 10);
  await nextPage.click();
  await pagination.getByText('3 / 3', { exact: true }).waitFor();
  assert.equal(await listedScripts.count(), 1);
  assert(await nextPage.isDisabled());
  await listedScripts.getByRole('button', { name: '删除', exact: true }).click();
  await page.getByRole('dialog', { name: '删除脚本' }).getByRole('button', { name: '删除脚本', exact: true }).click();
  await pagination.getByText('2 / 2', { exact: true }).waitFor();
  assert.equal(await listedScripts.count(), 10);
  await previousPage.click();
  await pagination.getByText('1 / 2', { exact: true }).waitFor();
  const row = page.getByRole('row').filter({ hasText: '回放预览示例' });
  await row.getByRole('button', { name: '查看脚本', exact: true }).click();
  const scriptDialog = page.getByRole('dialog', { name: '查看脚本' });
  const editor = scriptDialog.getByRole('textbox', { name: '编辑 YAML' });
  await editor.waitFor();
  const originalYaml = await editor.inputValue();
  const search = scriptDialog.getByRole('search', { name: '搜索脚本' });
  const keyword = search.getByRole('textbox', { name: '搜索关键词' });
  const marker = scriptDialog.locator('mark');
  await page.keyboard.press('Control+f');
  await keyword.waitFor();
  assert(await keyword.evaluate(input => input === document.activeElement));
  await keyword.fill('foo[a]');
  await search.getByText('1 / 2', { exact: true }).waitFor();
  assert.equal(await marker.textContent(), 'Foo[A]');
  await keyword.press('Enter');
  await search.getByText('2 / 2', { exact: true }).waitFor();
  assert.equal(await marker.textContent(), 'foo[a]');
  assert(await editor.evaluate(input => input.scrollTop > 0 && input.scrollLeft > 0));
  const hit = await marker.boundingBox();
  const area = await editor.boundingBox();
  assert(hit.x >= area.x && hit.x + hit.width <= area.x + area.width);
  assert(hit.y >= area.y && hit.y + hit.height <= area.y + area.height);
  const lastLine = await scriptDialog.locator('.regression-code pre span').evaluate(span => {
    const text = span.firstChild;
    const range = document.createRange();
    range.setStart(text, text.length - 2);
    range.setEnd(text, text.length);
    return range.getBoundingClientRect().y;
  });
  assert(Math.abs(lastLine - hit.y) < 2);
  await keyword.press('Shift+Enter');
  await search.getByText('1 / 2', { exact: true }).waitFor();
  await search.getByRole('button', { name: '上一个匹配', exact: true }).click();
  await search.getByText('2 / 2', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await keyword.waitFor({ state: 'hidden' });
  assert.equal(await editor.evaluate(input => input.value.slice(input.selectionStart, input.selectionEnd)), 'foo[a]');
  assert.equal(await editor.inputValue(), originalYaml);
  await editor.fill(originalYaml + '\n# 新增关键词');
  await page.keyboard.press('Control+f');
  await keyword.fill('没有这段文字');
  await search.getByText('无匹配', { exact: true }).waitFor();
  await keyword.fill('新增关键词');
  await search.getByText('1 / 1', { exact: true }).waitFor();
  await search.getByRole('button', { name: '关闭搜索' }).click();
  assert.equal(await editor.inputValue(), originalYaml + '\n# 新增关键词');
  await scriptDialog.getByRole('button', { name: '放弃修改' }).click();
  await row.getByRole('button', { name: '回放', exact: true }).click();
  const config = page.getByRole('dialog', { name: '回放脚本' });
  const instances = config.getByRole('combobox', { name: '回放实例' });
  const apps = config.getByRole('combobox', { name: '应用（APK 包名）' });
  const play = config.getByRole('button', { name: '开始回放' });
  assert.equal(await instances.inputValue(), '');
  assert.equal(await play.isDisabled(), true);
  await instances.selectOption('other-device');
  await config.getByText('所选实例未安装录制时的应用，请选择其他已安装应用。').waitFor();
  assert.equal(await apps.inputValue(), '');
  assert.equal(await play.isDisabled(), true);
  await config.getByRole('button', { name: '显示全部应用' }).click();
  await config.getByRole('option', { name: 'com.fixture.alternate', exact: true }).click();
  assert.equal(await play.isEnabled(), true);
  await instances.selectOption('preview-fixture');
  await page.waitForFunction(() => document.querySelector('dialog[open] input[aria-label="应用（APK 包名）"]')?.value === 'com.fixture.recorded');
  await play.click();
  const live = page.getByRole('dialog', { name: '实时回放' });
  await live.getByText('正在启动回放…').waitFor();
  await app.evaluate(async () => {
    for (let attempt = 0; !globalThis.continueReplay && attempt < 40; attempt++) await new Promise(resolve => setTimeout(resolve, 25));
    globalThis.continueReplay();
  });
  await live.getByRole('img', { name: 'MuMu 实时回放画面' }).waitFor();
  assert.equal(await live.getByRole('textbox').count(), 0);
  await live.getByText('正在按脚本操作。').waitFor();
  const captures = await app.evaluate(async () => {
    for (let attempt = 0; globalThis.replayFrames < 2 && attempt < 40; attempt++) await new Promise(resolve => setTimeout(resolve, 25));
    return globalThis.replayFrames;
  });
  assert(captures >= 2);
  await live.getByRole('button', { name: '停止回放' }).click();
  await live.getByText('已停止回放。').waitFor();
  await live.getByRole('button', { name: '关闭预览' }).click();
  await row.getByText('已停止', { exact: true }).waitFor();
  console.log('PASS: Recording dialog resizing and controls, script pagination and search, recording app selection, live replay and stop.');
} finally { await app.close(); }
