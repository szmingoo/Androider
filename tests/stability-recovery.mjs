import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
const root = process.cwd(), dataPath = path.join(root, '.test-data', `stability-recovery-${Date.now()}`);
fs.mkdirSync(dataPath, { recursive: true });
const env = { ...process.env, ANDROIDER_DATA_DIR: dataPath }; delete env.ELECTRON_RUN_AS_NODE;
const config = { executablePath: process.env.ANDROIDER_TEST_EXE || electronPath, args: process.env.ANDROIDER_TEST_EXE ? [] : ['.'], env };
const until = async (check, timeout = 90000) => { const end = Date.now() + timeout; while (!(await check())) { if (Date.now() > end) throw new Error('recovery timed out'); await new Promise(resolve => setTimeout(resolve, 250)); } };
let app = await electron.launch(config), killed = false;
function cleanBrowserChildren() {
  const script = "Get-CimInstance Win32_Process | Where-Object { $_.Name -in @('electron.exe','Androider.exe') -and $_.CommandLine -and $_.CommandLine.Contains($env:ANDROIDER_TEST_PROFILE) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
  execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { env: { ...process.env, ANDROIDER_TEST_PROFILE: dataPath }, windowsHide: true });
  try { execFileSync('taskkill.exe', ['/PID', String(app.process().pid), '/F'], { windowsHide: true, stdio: 'ignore' }); } catch {}
}
try {
  let page = await app.firstWindow(); await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor();
  const record = await page.evaluate(() => window.api.stabilityStart('127.0.0.1:16416', 'com.androider.testlab', { minutes: 1, throttleMs: 300, maxEvents: 0, monitorPerformance: false }));
  await until(() => page.evaluate(async () => (await window.api.stabilityState()).sessions[0].steps >= 2));
  const mainPid = await app.evaluate(() => process.pid);
  console.log('Terminating test main process', mainPid, 'launcher', app.process().pid);
  execFileSync('taskkill.exe', ['/PID', String(mainPid), '/F'], { windowsHide: true }); killed = true;
  await until(() => {
    const adb = path.join(root, 'tools/platform-tools/adb.exe');
    const stored = execFileSync(adb, ['-s', record.deviceId, 'shell', 'cat', `/sdcard/.androider-stability/${record.id}/native.stat`], { encoding: 'utf8', windowsHide: true });
    const pid = stored.match(/^(\d+)/)?.[1];
    assert(pid, 'native engine must publish its process identity');
    const current = execFileSync(adb, ['-s', record.deviceId, 'shell', `cat /proc/${pid}/stat 2>/dev/null || true`], { encoding: 'utf8', windowsHide: true });
    return !current.trim();
  }, 15000);
  cleanBrowserChildren();
  app = await electron.launch(config); killed = false;
  page = await app.firstWindow(); await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor();
  const restored = await page.evaluate(id => window.api.stabilityRead(id), record.id);
  assert.equal(restored.status, 'interrupted'); assert(restored.reportReady); assert(restored.steps >= 2);
  console.log('PASS: main-process termination stops the owned native engine; restart restores the interrupted session and report.');
} finally {
  if (!killed) {
    try { const page = await app.firstWindow(); await page.evaluate(async () => { const state = await window.api.stabilityState(); if (state.activeId) await window.api.stabilityStop(state.activeId); }); } catch {}
    await app.close();
  } else cleanBrowserChildren();
}
