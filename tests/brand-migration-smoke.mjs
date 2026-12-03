import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const root = process.cwd(); const parent = path.join(root, '.test-data', `brand-crypto-${Date.now()}`);
fs.mkdirSync(parent, { recursive: true });
const bundle = path.join(parent, 'legacy.mjs');
await build({ entryPoints: ['src/main/legacy.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { migrateLegacyProfile } = await import(pathToFileURL(bundle).href);
const source = path.join(parent, 'AppAuto'); const destination = path.join(parent, 'Androider');
const packaged = process.env.ANDROIDER_CREDENTIALS_PACKAGED === '1';
const executablePath = packaged ? path.join(root, 'release', 'win-unpacked', 'Androider.exe') : electronPath;
const launch = dataPath => { const env = { ...process.env, ANDROIDER_DATA_DIR: dataPath }; delete env.ELECTRON_RUN_AS_NODE; return electron.launch({ executablePath, args: packaged ? [] : ['.'], env }); };
let app = await launch(source);
try {
  let page = await app.firstWindow(); await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor();
  await page.evaluate(async () => {
    const state = await window.api.state();
    await window.api.saveSettings({ ...state.settings, model: { ...state.settings.model, apiKey: 'brand-migration-key' } });
    await window.api.databaseSave({ ...state.database.config, password: 'brand-migration-password' });
    await window.api.saveProject({ ...state.project, cases: [{ id: 7, name: '旧项目登录用例', steps: '登录', expected: '成功' }], nextCaseId: 8 });
    await window.api.savePrompt('用户维护的提示词');
  });
  await app.close();
  assert(migrateLegacyProfile(source, destination));
  app = await launch(destination);
  page = await app.firstWindow(); await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor();
  const state = await page.evaluate(() => window.api.state());
  assert.equal(state.settings.model.apiKey, 'brand-migration-key');
  assert.equal(state.database.config.password, 'brand-migration-password');
  assert.equal(state.project.cases[0].name, '旧项目登录用例');
  assert.equal(state.project.nextCaseId, 8);
  assert.equal(state.prompt, '用户维护的提示词');
  assert.equal(state.credentialWarnings.length, 0);
  console.log('PASS: renamed profile decrypts original Windows-encrypted keys/passwords and preserves cases and custom prompt.');
} finally { await app.close(); }
