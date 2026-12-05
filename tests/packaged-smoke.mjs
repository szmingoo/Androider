import { _electron as electron } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
const root = process.cwd();
const dataPath = path.join(root, '.test-data', `packaged-${Date.now()}`);
const env = { ...process.env, ANDROIDER_DATA_DIR: dataPath }; delete env.ELECTRON_RUN_AS_NODE;
env.Path = `${process.env.SystemRoot}\\System32;${process.env.SystemRoot}`;
delete env.NODE_PATH; delete env.JAVA_HOME; delete env.ANDROID_HOME; delete env.ANDROID_SDK_ROOT;
const app = await electron.launch({ executablePath: path.join(root, 'release', 'win-unpacked', 'Androider.exe'), args: [], env });
try {
  const page = await app.firstWindow(); await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor();
  const state = await page.evaluate(() => window.api.state()); assert(state.prompt.includes('测试工程师'));
  assert.equal(state.settings.model.model, 'minicpm-v-4.6');
  assert.equal(state.settings.model.baseUrl, 'http://localhost:1234/v1');
  assert.equal(state.settings.model.apiKey, '');
  assert.equal(state.database.config.enabled, false); assert.equal(state.database.config.password, '');
  assert.equal(state.project.cases.length, 0);
  const sql = await page.evaluate(() => window.api.databaseInitSql()); assert(sql.includes('androider_results'));
  const devices = await page.evaluate(() => window.api.devices());
  const device = devices.find(d => d.state === 'device'); assert(Array.isArray(devices));
  if (device) { const image = await page.evaluate(id => window.api.screenshot(id), device.id); assert(image.startsWith('data:image/png;base64,')); }
  const sdk = await app.evaluate(() => {
    const require = process.getBuiltinModule('module').createRequire(process.resourcesPath + '/app.asar/package.json');
    const android = require('@midscene/android'); const sharp = require('sharp');
    return { sdk: typeof android.agentFromAdbDevice, sharp: sharp.versions.vips };
  });
  assert.equal(sdk.sdk, 'function'); assert(sdk.sharp);
  const fixtures = fs.readdirSync(path.join(root, '.test-data')).filter(name => name.startsWith('documents-')).sort();
  for (const filename of ['需求.pdf', '需求.docx']) {
    const file = path.join(root, '.test-data', fixtures.at(-1), filename);
    await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, file);
    const parsed = await page.evaluate(() => window.api.importRequirement());
    assert(parsed.text.length > 0);
  }
  await page.screenshot({ path: path.join(root, 'test-results', 'packaged-startup.png') });
  console.log(`PASS: Packaged startup, UI, bundled prompt/SQL/ADB, native Midscene/sharp and PDF/DOCX readers; ${device ? 'real MuMu screenshot captured' : 'startup succeeds without a running emulator'}.`);
} finally { await app.close(); }
