import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import sharp from 'sharp';

const dataPath = path.resolve('.test-data', 'visual-smoke-' + Date.now());
fs.mkdirSync(dataPath, { recursive: true });
const token = 'test-figma-personal-token';
const link = 'https://www.figma.com/design/FakeFile/Mock?node-id=1-2';
const defaultPackage = 'com.fixture.defaultapp';
const targetPackage = 'com.fixture.login';
const otherPackage = 'com.fixture.other';
const PNG = (data, width) => sharp(Buffer.from(data), { raw: { width, height: 2, channels: 3 } }).png().toBuffer();
const design = await PNG(Array(12).fill(255), 2);
const screenshot = await PNG([0, 0, 0, 255, 255, 255, 0, 0, 0, 255, 255, 255], 2);
const worker = path.join(dataPath, 'visual-worker.cjs');
fs.writeFileSync(worker, `
  const fs = require('node:fs'), path = require('node:path');
  process.on('message', input => {
    if (input.testCase.name !== '登录页视觉检查' || input.settings.packageName !== ${JSON.stringify(targetPackage)}) process.exit(1);
    const screenshot = path.join(input.reportDir, 'fixture.png');
    fs.writeFileSync(screenshot, Buffer.from(${JSON.stringify(screenshot.toString('base64'))}, 'base64'));
    process.send({type:'result', status:'passed', screenshot}, () => process.exit(0));
  });
`);
const env = { ...process.env, ANDROIDER_DATA_DIR: dataPath };
delete env.ELECTRON_RUN_AS_NODE;
let app = await electron.launch({ executablePath: electronPath, args: ['.'], env });
try {
  let page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor();
  await app.evaluate(({ ipcMain }, { design, worker, token, defaultPackage, targetPackage, otherPackage }) => {
    const cp = process.getBuiltinModule('child_process');
    const actualExec = cp.execFile;
    cp.execFile = (file, args, options, done) => {
      if (args.join(' ') === 'devices -l') { queueMicrotask(() => done(null, 'mock-mumu device model:TestMuMu\nmock-mumu-other device model:OtherMuMu\n', '')); return; }
      if (args.slice(2).join(' ') === 'shell pm list packages') {
        const packages = args[1] === 'mock-mumu' ? [defaultPackage, targetPackage] : [otherPackage];
        queueMicrotask(() => done(null, packages.map(name => `package:${name}`).join('\n'), '')); return;
      }
      if (args.includes('/proc/sys/kernel/random/boot_id')) {
        const suffix = args[1] === 'mock-mumu' ? '0' : '1';
        queueMicrotask(() => done(null, `e12aabfd-a68b-4140-ad5a-9e10f87344a${suffix}\n`, '')); return;
      }
      if (args.includes('uiautomator')) {
        queueMicrotask(() => done(null, 'UI hierchary dumped to: /sdcard/androider-ui.xml', '')); return;
      }
      if (args.includes('/sdcard/androider-ui.xml')) {
        const xml = `<hierarchy><node package="${targetPackage}" bounds="[0,0][2,2]"><node text="登录" package="${targetPackage}" resource-id="${targetPackage}:id/login" bounds="[0,0][1,1]"/></node></hierarchy>`;
        queueMicrotask(() => done(null, xml, '')); return;
      }
      return actualExec(file, args, options, done);
    };
    const actualFork = cp.fork;
    cp.fork = (file, args, options) => actualFork(file.endsWith('worker.cjs') ? worker : file, args, options);
    ipcMain.removeHandler('devices');
    ipcMain.handle('devices', () => [
      { id: 'mock-mumu', state: 'device', label: 'MuMu Fixture' },
      { id: 'mock-mumu-other', state: 'device', label: 'MuMu Other' }
    ]);
    globalThis.figmaRequests = [];
    globalThis.figmaExports = [];
    globalThis.fetch = async (target, init) => {
      const url = new URL(target);
      if (url.hostname === 'api.figma.com' || url.hostname.endsWith('amazonaws.com')) globalThis.figmaRequests.push(url.hostname);
      if (url.hostname === 'api.figma.com' && url.pathname === '/v1/images/FakeFile' && url.searchParams.get('ids') === '1:2' && init.headers['X-Figma-Token'] === token) {
        globalThis.figmaExports.push([url.searchParams.get('version'), url.searchParams.get('use_absolute_bounds')]);
        return Response.json({ images: { '1:2': 'https://figma-alpha-api.s3.us-west-2.amazonaws.com/test' } });
      }
      if (url.hostname === 'api.figma.com' && url.pathname === '/v1/files/FakeFile/nodes' && url.searchParams.get('ids') === '1:2' && init.headers['X-Figma-Token'] === token) {
        return Response.json({ version: 'v1', nodes: { '1:2': { document: { id: '1:2', name: '登录页', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 2, height: 2 }, children: [
          { id: '2:3', name: '登录按钮', type: 'TEXT', characters: '登录', absoluteBoundingBox: { x: 0, y: 0, width: 1, height: 1 }, style: { fontSize: 14 } }
        ] } } } });
      }
      if (url.hostname === 'figma-alpha-api.s3.us-west-2.amazonaws.com' && !init.headers) return new Response(Buffer.from(design, 'base64'));
      if (url.pathname.endsWith('/chat/completions')) {
        if (globalThis.blockVisualModel) {
          await new Promise(resolve => { globalThis.failVisualModel = resolve; });
          throw new Error('Fixture model failure');
        }
        return Response.json({ choices: [{ message: { content: JSON.stringify({ comparable: true, summary: '整体还原情况良好，发现一处文案差异。', issues: [
          { category: 'content', severity: 'medium', title: '登录按钮文案不一致', location: '登录按钮', expected: '登录', actual: 'Sign in', suggestion: '将按钮文案改为设计稿文案。', design_region: { x: 0, y: 0, width: 50, height: 50 }, actual_region: { x: 0, y: 0, width: 50, height: 50 }, node_id: '2:3', metric: 'text' }
        ], warnings: [] }) } }] });
      }
      throw Error('Unexpected Figma request or credential forwarding');
    };
  }, { design: design.toString('base64'), worker, token, defaultPackage, targetPackage, otherPackage });
  await page.evaluate(async packageName => {
    const { settings } = await window.api.state();
    await window.api.saveSettings({ ...settings, packageName });
  }, defaultPackage);
  await page.reload();
  const nav = name => page.locator('.sidebar').getByRole('button', { name, exact: true });
  assert.equal(await nav('页面对比').locator('xpath=following-sibling::button[1]').getAttribute('aria-label'), '项目设置');
  await page.getByRole('button', { name: '导入用例', exact: true }).click();
  const editor = page.getByRole('dialog');
  assert.equal(await editor.locator('input,textarea').count(), 3);
  await editor.getByLabel('用例名称').fill('登录页视觉检查');
  await editor.getByLabel('操作步骤').fill('打开登录页');
  await editor.getByLabel('预期结果').fill('显示登录按钮');
  await editor.getByRole('button', { name: '确认导入' }).click();
  await page.getByText('用例已导入', { exact: true }).waitFor();
  const savedCase = (await page.evaluate(() => window.api.state())).project.cases[0];
  assert.deepEqual(savedCase, { id: 1, name: '登录页视觉检查', steps: '打开登录页', expected: '显示登录按钮' });
  await nav('Figma 连接配置').click();
  const field = page.getByLabel('Figma 个人访问令牌');
  assert.equal(await field.getAttribute('type'), 'password');
  await field.fill(token);
  await page.getByLabel('验证用画板链接').fill(link);
  await page.getByRole('button', { name: '测试连接', exact: true }).click();
  await page.getByText('连接成功，已成功读取该画板的 PNG。', { exact: true }).waitFor();
  await page.getByRole('button', { name: '保存令牌' }).click();
  await page.getByText('Figma 令牌已加密保存。', { exact: true }).waitFor();
  assert.equal(await field.inputValue(), token);
  assert.equal(await field.getAttribute('type'), 'password');
  await page.getByRole('button', { name: '显示令牌', exact: true }).click();
  assert.equal(await field.getAttribute('type'), 'text');
  await page.getByRole('button', { name: '隐藏令牌', exact: true }).click();
  assert.equal(await field.getAttribute('type'), 'password');
  assert(!fs.readFileSync(path.join(dataPath, 'figma.json'), 'utf8').includes(token));
  await nav('页面对比').click();
  await page.getByRole('heading', { name: '页面对比', exact: true }).waitFor();
  const deviceField = page.getByLabel('对比测试设备', { exact: true });
  const packageField = page.getByLabel('应用（APK 包名）', { exact: true });
  const start = page.getByRole('button', { name: '开始对比' });
  await deviceField.selectOption('mock-mumu-other');
  assert.equal(await packageField.inputValue(), defaultPackage);
  await page.getByLabel('Figma 画板链接', { exact: true }).fill(link);
  await page.getByRole('button', { name: '显示全部应用' }).click();
  await page.getByRole('option', { name: otherPackage, exact: true }).waitFor();
  assert.equal(await page.getByRole('option', { name: targetPackage, exact: true }).count(), 0);
  assert.equal(await start.isDisabled(), true);
  await assert.rejects(page.evaluate(({ link, targetPackage }) => window.api.visualStart(link, 1, 'mock-mumu-other', targetPackage), { link, targetPackage }), /所选应用未安装/);
  await deviceField.selectOption('mock-mumu');
  await page.getByRole('button', { name: '刷新应用' }).click();
  await packageField.fill('fixture.log');
  await page.getByRole('option', { name: targetPackage, exact: true }).click();
  assert.equal(await packageField.inputValue(), targetPackage);
  await page.getByLabel('Figma 画板链接', { exact: true }).fill('https://www.figma.com/design/FakeFile/Mock');
  await start.click();
  await page.getByText(/链接缺少画板节点/).waitFor();
  await page.getByLabel('Figma 画板链接', { exact: true }).fill(link);
  await start.click();
  await page.getByText('像素差异 50.00%', { exact: true }).waitFor();
  await page.getByRole('img', { name: '像素差异热力图' }).waitFor();
  await page.getByText('对比结论 · 1 项差异').waitFor();
  await page.getByRole('button', { name: /下载报告/ }).waitFor();
  await page.waitForFunction(async () => (await window.api.visualComparisons())[0]?.reportReady === true);
  const comparison = (await page.evaluate(() => window.api.visualComparisons()))[0];
  assert.equal(comparison.caseStatus, 'passed');
  assert.equal(comparison.deviceId, 'mock-mumu');
  assert.equal(comparison.packageName, targetPackage);
  assert.equal((await page.evaluate(() => window.api.state())).settings.packageName, defaultPackage);
  assert.deepEqual(await app.evaluate(() => globalThis.figmaRequests), [
    'api.figma.com', 'figma-alpha-api.s3.us-west-2.amazonaws.com',
    'api.figma.com', 'api.figma.com', 'figma-alpha-api.s3.us-west-2.amazonaws.com'
  ]);
  assert.deepEqual(await app.evaluate(() => globalThis.figmaExports), [[null, null], ['v1', 'true']]);
  assert.equal(comparison.result.issues.length, 1);
  assert.equal(comparison.result.issues[0].title, '登录按钮文案不一致');
  assert.equal(comparison.result.measurements.length, 5);
  assert.equal(comparison.result.pixel.alignment.mode, 'screen');
  assert(comparison.result.pixel.ssim !== undefined);
  assert.equal(comparison.reportReady, true);
  assert(fs.readFileSync(path.join(dataPath, 'visual-comparisons', comparison.id, 'report.html'), 'utf8').includes(targetPackage));
  await app.evaluate(() => { globalThis.blockVisualModel = true; });
  await start.click();
  await page.getByText('实测结果已保存，正在进行模型分析…', { exact: true }).waitFor();
  const pending = (await page.evaluate(() => window.api.visualComparisons()))[0];
  const storedEvidence = JSON.parse(fs.readFileSync(path.join(dataPath, 'visual-comparisons', pending.id, 'comparison.json'), 'utf8'));
  assert.equal(storedEvidence.modelStatus, 'pending');
  assert.equal(storedEvidence.result.pixel.diffPercent, 50);
  assert.equal(storedEvidence.result.measurements.length, 5);
  await app.evaluate(async () => {
    for (let tries = 0; !globalThis.failVisualModel && tries < 50; tries++) await new Promise(resolve => setTimeout(resolve, 50));
    globalThis.failVisualModel();
  });
  await page.getByText(/模型分析失败，已保留实测结果/).waitFor();
  await page.waitForFunction(async () => (await window.api.visualComparisons())[0]?.reportReady === true);
  const degraded = (await page.evaluate(() => window.api.visualComparisons()))[0];
  assert.equal(degraded.status, 'completed');
  assert.equal(degraded.modelStatus, 'failed');
  assert.deepEqual(degraded.result.pixel, storedEvidence.result.pixel);
  assert.deepEqual(degraded.result.measurements, storedEvidence.result.measurements);
  assert.deepEqual(errors, []);
  await app.close();
  const failed = { ...comparison, id: randomUUID(), caseName: '对比失败验收', status: 'failed', reportReady: false, modelStatus: undefined,
    differencePercent: 15.83, screenshotSize: '3 × 2', result: undefined, error: '模型分析失败 <诊断>' };
  const failedDirectory = path.join(dataPath, 'visual-comparisons', failed.id);
  fs.mkdirSync(failedDirectory);
  fs.writeFileSync(path.join(failedDirectory, 'comparison.json'), JSON.stringify(failed));
  for (const image of ['design.png', 'heatmap.png']) {
    fs.copyFileSync(path.join(dataPath, 'visual-comparisons', comparison.id, image), path.join(failedDirectory, image));
  }
  fs.writeFileSync(path.join(failedDirectory, 'screenshot.png'), await PNG(Array(18).fill(255), 3));
  fs.copyFileSync(path.join(failedDirectory, 'heatmap.png'), path.join(failedDirectory, 'difference.png'));
  const cachedLegacyReport = path.join(failedDirectory, 'failed-report.html');
  fs.writeFileSync(cachedLegacyReport, '<p>旧版像素差异 15.83%</p>');
  app = await electron.launch({ executablePath: electronPath, args: ['.'], env });
  page = await app.firstWindow();
  await app.evaluate(({ dialog }, directory) => {
    const path = process.getBuiltinModule('path');
    dialog.showSaveDialog = async (_window, options) => ({ canceled: false, filePath: path.join(directory, options.defaultPath) });
  }, dataPath);
  await nav('页面对比').click();
  await page.getByRole('button', { name: '历史记录', exact: true }).click();
  await page.getByRole('heading', { name: '历史记录', exact: true }).waitFor();
  const entry = page.getByRole('row').filter({ hasText: '登录页视觉检查' }).filter({ hasText: '对比完成' });
  await entry.getByText('50.00%', { exact: true }).waitFor();
  const failedEntry = page.getByRole('row').filter({ hasText: failed.caseName });
  await failedEntry.getByText('—', { exact: true }).waitFor();
  const completedDownload = entry.getByRole('button', { name: '下载报告', exact: true });
  const failedDownload = failedEntry.getByRole('button', { name: '下载报告', exact: true });
  const downloaded = id => fs.readFileSync(path.join(dataPath, `页面对比报告-${id.slice(0, 8)}.html`), 'utf8');
  await completedDownload.click();
  await entry.locator('button:enabled').filter({ hasText: '下载报告' }).waitFor();
  const exported = downloaded(comparison.id);
  assert.equal(exported, fs.readFileSync(path.join(dataPath, 'visual-comparisons', comparison.id, 'report.html'), 'utf8'));
  assert(exported.includes(`href="${comparison.figmaUrl}"`));
  await failedDownload.click();
  await failedEntry.locator('button:enabled').filter({ hasText: '下载报告' }).waitFor();
  const failedExport = downloaded(failed.id);
  assert(failedExport.includes(`href="${failed.figmaUrl}"`));
  assert.match(failedExport, /<h2>对比失败<\/h2>/);
  assert.match(failedExport, /模型分析失败 &lt;诊断&gt;/);
  assert.match(failedExport, /画板与截图尺寸不同/);
  assert.match(failedExport, /alt="Figma 设计画板" src="data:image\/png;base64,/);
  assert.match(failedExport, /alt="设备实际截图" src="data:image\/png;base64,/);
  assert.doesNotMatch(failedExport, /15\.83%|alt="(?:按比例缩放的差异图|差异热力图)"/);
  assert.equal(fs.readFileSync(cachedLegacyReport, 'utf8'), '<p>旧版像素差异 15.83%</p>');
  const degradedEntry = page.getByRole('row').filter({ hasText: '实测结束 · 模型分析失败' });
  await degradedEntry.getByRole('button', { name: '下载报告', exact: true }).click();
  await degradedEntry.locator('button:enabled').filter({ hasText: '下载报告' }).waitFor();
  const degradedExport = downloaded(degraded.id);
  assert.match(degradedExport, /模型分析失败，已保留实测结果/);
  assert.match(degradedExport, /可比区域差异 50%/);
  assert.match(degradedExport, /视图层级实测明细/);
  assert.equal(await page.locator('#visual-detail').count(), 0);
  await failedEntry.getByRole('button', { name: '查看详情', exact: true }).click();
  const detail = page.locator('#visual-detail');
  await detail.getByText(/画板与截图尺寸不同/).waitFor();
  await detail.getByRole('img', { name: 'Figma 画板' }).waitFor();
  await detail.getByRole('img', { name: '设备截图' }).waitFor();
  assert.equal(await detail.locator('.visual-images figure').count(), 2);
  assert.equal(await detail.getByText(/15\.83%/).count(), 0);
  assert.equal(await page.evaluate(id => window.api.visualImage(id, 'heatmap'), failed.id), null);
  await entry.getByRole('button', { name: '查看详情', exact: true }).click();
  await page.locator('#visual-detail').getByText(targetPackage, { exact: true }).waitFor();
  await page.getByText('像素差异 50.00%', { exact: true }).waitFor();
  await page.getByRole('img', { name: '设备截图' }).waitFor();
  assert.equal(await page.locator('#visual-detail').getByRole('button', { name: '查看用例报告' }).count(), 0);
  assert.equal(await page.locator('.visual-frame-link code').textContent(), comparison.figmaUrl);
  await page.locator('.visual-frame-link').getByRole('button', { name: '打开画板' }).waitFor();
  assert.equal((await page.evaluate(() => window.api.figmaConnection())).configured, true);
  assert.equal((await page.evaluate(() => window.api.figmaConnection())).token, undefined);
  await nav('Figma 连接配置').click();
  await page.waitForFunction(() => document.querySelector('[aria-label="Figma 个人访问令牌"]').value.length > 0);
  const stored = page.getByLabel('Figma 个人访问令牌');
  assert.equal(await stored.inputValue(), token);
  assert.equal(await stored.getAttribute('type'), 'password');
  console.log('PASS: visual comparison, model failure recovery, and history and downloads without misleading mismatched legacy heatmaps.');
} finally { await app.close(); }
