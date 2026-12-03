import { chromium } from 'playwright';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFile } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version;
const dataPath = path.join(process.cwd(), '.test-data', `portable-${Date.now()}`);
const env = { ...process.env, ANDROIDER_DATA_DIR: dataPath }; delete env.ELECTRON_RUN_AS_NODE;
const figmaLink = 'https://www.figma.com/design/Portable?node-id=1%3A2';
for (let launchIndex = 0; launchIndex < 2; launchIndex++) {
const socket = net.createServer(); await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
const port = socket.address().port; await new Promise(resolve => socket.close(resolve));
// The portable launcher does not forward the Node inspector's stderr pipe.
// Attach to this app's Chromium endpoint instead of the launcher's process.
const child = spawn(path.join(process.cwd(), 'release', `Androider-${version}-win-x64.exe`), [`--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1'], { env, stdio: 'ignore', windowsHide: true });
let browser;
try {
  let ready = false;
  const deadline = Date.now() + 150000;
  while (Date.now() < deadline && child.exitCode === null) {
    try { const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(300) }); if (response.ok) { ready = true; break; } } catch {}
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert(ready, 'Portable application must expose its own test endpoint after extraction');
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const page = browser.contexts()[0].pages()[0];
  await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor();
  const state = await page.evaluate(() => window.api.state()); assert.equal(state.dataPath, dataPath);
  if (launchIndex === 0) {
    await page.evaluate(async figmaLink => {
      const current = await window.api.state();
      await window.api.saveSettings({ ...current.settings, model: { ...current.settings.model, apiKey: 'portable-test-key' } });
      await window.api.databaseSave({ ...current.database.config, password: 'portable-test-password', enabled: false });
      await window.api.securitySaveConfig({ baseUrl: 'http://127.0.0.1:18000', apiKey: 'portable-mobsf-key' });
      await window.api.figmaSaveToken('portable-figma-token', figmaLink);
    }, figmaLink);
  } else {
    assert.equal(state.settings.model.apiKey, 'portable-test-key', 'API key must survive a second extraction and launch');
    assert.equal(state.database.config.password, 'portable-test-password', 'Database password must survive a second extraction and launch');
    assert.equal(state.credentialWarnings.length, 0);
    assert.equal(state.database.error, undefined);
    const security = await page.evaluate(() => window.api.securityState());
    assert.equal(security.config.apiKey, 'portable-mobsf-key', 'MobSF key must load from Androider-data after an update');
    assert.equal(security.credentialWarning, undefined);
    const figma = await page.evaluate(() => window.api.figmaConnection(true));
    assert.equal(figma.token, 'portable-figma-token', 'Figma token must load from Androider-data after an update');
    assert.equal(figma.verificationLink, figmaLink);
  }
  const devices = await page.evaluate(() => window.api.devices()); assert(Array.isArray(devices), 'Startup must also work when no emulator is running');
  if (launchIndex === 1) console.log('PASS: Portable EXE self-extracts twice and preserves database, model, MobSF and Figma settings; startup does not require a running emulator.');
  // Let Electron flush the safeStorage key to Local State before the next launch.
  await page.evaluate(() => window.close()).catch(() => undefined);
} finally {
  if (browser) await browser.close().catch(() => undefined);
  if (child.exitCode === null) {
    await new Promise(resolve => {
      const timer = setTimeout(() => execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, resolve), 15000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  }
}
}
