import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';

const root = process.cwd();
const data = path.resolve('.test-data', `apk-diff-ui-${Date.now()}`);
const baseline = path.join(root, 'release', 'Androider-TestLab-1.0.2.apk');
const target = path.join(root, 'release', 'Androider-TestLab-1.0.3.apk');
const destination = path.join(data, '版本差异.html');
assert(fs.existsSync(baseline) && fs.existsSync(target), 'This smoke test requires the two TestLab releases.');
const env = { ...process.env, ANDROIDER_DATA_DIR: data };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ executablePath: electronPath, args: ['.'], env });
try {
  const page = await app.firstWindow();
  await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor();
  await app.evaluate(({ dialog, BrowserWindow }, { baseline, target, destination }) => {
    BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true);
    dialog.showOpenDialog = async (_window, options) => ({ canceled: false, filePaths: [options.title.includes('基准') ? baseline : target] });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: destination });
  }, { baseline, target, destination });

  const navigation = page.locator('.sidebar nav');
  const names = await navigation.locator(':scope > button').evaluateAll(items => items.map(item => item.getAttribute('aria-label')));
  assert.equal(names[names.indexOf('录制回放') + 1], '版本差异');
  const link = navigation.getByRole('button', { name: '版本差异', exact: true });
  await link.click();
  await page.getByRole('heading', { name: '版本差异', exact: true }).waitFor();
  const start = page.getByRole('button', { name: '开始对比', exact: true });
  assert(await start.isDisabled());
  await page.getByRole('button', { name: '选择基准 APK', exact: true }).click();
  assert(await start.isDisabled());
  await page.getByRole('button', { name: '选择新版 APK', exact: true }).click();
  await start.click();

  const output = page.getByRole('region', { name: '差异报告' });
  await output.waitFor({ timeout: 60_000 });
  const report = await page.evaluate(async () => (await window.api.apkDiffState()).report);
  assert(report.methods.some(method => method.kind === 'added'));
  assert(report.methods.some(method => method.kind === 'removed'));
  assert(report.methods.some(method => method.kind === 'changed'));
  assert.equal(report.baselineMethods, report.unchanged + report.methods.filter(item => item.kind !== 'added').length);
  assert.equal(report.targetMethods, report.unchanged + report.methods.filter(item => item.kind !== 'removed').length);

  const signature = 'Lcom/androider/testlab/AccountStore;-><init>(Landroid/content/Context;)V';
  const search = output.getByRole('textbox', { name: '搜索差异' });
  await search.fill(signature);
  await output.getByRole('combobox', { name: '差异类型' }).selectOption('changed');
  const method = output.getByRole('listitem').filter({ hasText: signature });
  await method.getByRole('button', { name: '查看差异', exact: true }).click();
  const before = method.locator('pre').first();
  const after = method.locator('pre').last();
  await before.getByText(/test_account/).waitFor();
  assert((await after.textContent()).includes('testlab_server'));
  assert(await method.locator('.code-add').count());
  await method.getByRole('button', { name: '反编译代码', exact: true }).click();
  await before.getByText(/AccountStore\(Context context\)/).waitFor({ timeout: 30_000 });
  assert((await after.textContent()).includes('testlab_server'));

  await page.getByRole('button', { name: '下载差异报告', exact: true }).click();
  await page.getByText('差异报告已保存。', { exact: true }).waitFor();
  const html = fs.readFileSync(destination, 'utf8');
  assert.match(html, /Androider-TestLab-1\.0\.2\.apk/);
  assert.match(html, /AccountStore;-&gt;&lt;init&gt;/);
  assert.match(html, /class="code-add"/);
  assert.match(html, /testlab_server/);

  await navigation.getByRole('button', { name: '录制回放', exact: true }).click();
  await link.click();
  assert(await output.isVisible());
  await page.reload();
  await link.click();
  await output.waitFor();
  console.log(`PASS: Real APK method comparison, JADX evidence, saved HTML and navigation. Report: ${destination}`);
} finally { await app.close(); }
