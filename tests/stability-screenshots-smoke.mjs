import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const root = process.cwd(), dataPath = path.join(root, '.test-data', `screenshots-live-${Date.now()}`);
fs.mkdirSync(dataPath, { recursive: true });
const env = { ...process.env, ANDROIDER_DATA_DIR: dataPath }; delete env.ELECTRON_RUN_AS_NODE;
const executablePath = process.env.ANDROIDER_TEST_EXE || electronPath;
const app = await electron.launch({ executablePath, args: process.env.ANDROIDER_TEST_EXE ? [] : ['.'], env });
const until = async (check, timeout = 100000) => {
  const deadline = Date.now() + timeout;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('Screenshot test timed out');
    await new Promise(resolve => setTimeout(resolve, 250));
  }
};
function files(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(item => item.isDirectory() ? files(path.join(directory, item.name)) : [path.join(directory, item.name)]);
}
const results = [], errors = [];
try {
  const page = await app.firstWindow(); page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor();
  await page.getByRole('button', { name: '探索测试', exact: true }).click();
  await until(() => page.getByLabel('探索测试设备', { exact: true }).locator('option[value="127.0.0.1:16416"]').count());
  await page.getByLabel('探索测试设备', { exact: true }).selectOption('127.0.0.1:16416');
  await page.getByLabel('探索测试应用', { exact: true }).fill('com.androider.testlab');
  await page.getByLabel('测试时长', { exact: true }).fill('1');
  await page.getByLabel('探索事件上限', { exact: true }).fill('8');
  for (const takeScreenshots of [true, false]) {
    await page.getByLabel('逐步截图', { exact: true }).setChecked(takeScreenshots);
    await page.reload();
    await page.getByRole('button', { name: '探索测试', exact: true }).click();
    await until(() => page.getByRole('button', { name: '开始测试', exact: true }).isEnabled());
    assert.equal(await page.getByLabel('逐步截图', { exact: true }).isChecked(), takeScreenshots);
    const before = await page.evaluate(async () => (await window.api.stabilityState()).sessions[0]?.id);
    await page.getByRole('button', { name: '开始测试', exact: true }).click();
    await until(() => page.evaluate(async before => { const state = await window.api.stabilityState(); return state.sessions[0]?.id !== before && !state.activeId; }, before));
    const record = await page.evaluate(async () => { const state = await window.api.stabilityState(); return window.api.stabilityRead(state.sessions[0].id); });
    assert.equal(record.status, 'completed', record.error);
    assert.equal(record.options.takeScreenshots, takeScreenshots);
    assert(record.steps >= 8 && record.nativeReportReady);
    assert.equal(record.ruleErrors + record.ruleFailures + record.crashCount + record.anrCount, 0);
    const output = path.join(dataPath, 'stability', record.id, `res_${record.id}`), artifacts = files(output);
    const images = artifacts.filter(file => /\.png$/i.test(file));
    const stepFile = artifacts.find(file => path.basename(file) === 'steps.log');
    const steps = fs.readFileSync(stepFile, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line)).filter(step => step.Type === 'Monkey' && step.Info !== 'kill_apps');
    const report = fs.readFileSync(path.join(output, 'bug_report.html'), 'utf8');
    if (takeScreenshots) {
      assert(images.length >= 8, 'successful exploration events must have actual image files');
      assert(steps.length >= 8 && steps.every(step => step.Screenshot), 'each recorded Monkey event must reference a screenshot');
      assert.match(report, /class="screenshot-img"/, 'native report must contain screenshot timeline');
      for (const image of report.matchAll(/<img src="([^"]+)" class="screenshot-img"/g)) assert(fs.existsSync(path.resolve(output, image[1])), `missing report image ${image[1]}`);
      const reportWindow = app.waitForEvent('window');
      await app.evaluate(({ BrowserWindow }, reportFile) => { const window = new BrowserWindow({ show: false }); void window.loadFile(reportFile); }, path.join(output, 'bug_report.html'));
      const reportPage = await reportWindow;
      try {
        await reportPage.waitForFunction(() => {
          const images = [...document.querySelectorAll('img.screenshot-img')];
          return images.length >= 8 && images.every(image => image.complete && image.naturalWidth > 0);
        }, null, { timeout: 30000 });
      } finally { await reportPage.close(); }
    } else {
      assert.equal(images.length, 0, 'disabled mode must not capture images');
      assert(steps.every(step => !step.Screenshot));
      assert(!report.includes('class="screenshot-img"'));
    }
    results.push({ id: record.id, takeScreenshots, status: record.status, events: record.steps, images: images.length, report: path.join(output, 'bug_report.html') });
    console.log(JSON.stringify(results.at(-1)));
  }
  assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(dataPath, 'results.json'), JSON.stringify(results, null, 2));
  await page.getByLabel('逐步截图', { exact: true }).check();
  await page.screenshot({ path: path.join(dataPath, 'screenshot-toggle.png') });
  console.log('PASS: real MuMu screenshot on/off, all successful Monkey events captured when enabled, native report images resolve, and setting survives reload.');
} finally {
  let timer;
  try {
    await Promise.race([
      (async () => {
        try { const page = await app.firstWindow(); await page.evaluate(async () => { const state = await window.api.stabilityState(); if (state.activeId) await window.api.stabilityStop(state.activeId); }); } catch {}
        await app.close();
      })(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Test cleanup timed out')), 12000); })
    ]);
  } catch {
    const child = app.process();
    if (child.exitCode === null) execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5000, stdio: 'ignore' });
  } finally { clearTimeout(timer); }
}
