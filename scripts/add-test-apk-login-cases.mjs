import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
const root = process.cwd();
const profile = path.join(process.env.APPDATA, 'Androider');
const database = JSON.parse(fs.readFileSync(path.join(profile, 'database.json'), 'utf8'));
assert(database.enabled && database.host === '127.0.0.1' && database.port === 15432 && database.database === 'androider' && database.user === 'androider', 'Refusing to write anywhere except the currently configured local Androider database');
const password = fs.readFileSync(path.join(root, '.env'), 'utf8').match(/ANDROIDER_DB_PASSWORD=(.+)/)[1].trim();
const cases = JSON.parse(fs.readFileSync(path.join(root, 'test-apk', 'login-cases.json'), 'utf8')).cases;
const dataPath = path.join(root, '.test-data', `write-login-cases-${Date.now()}`);
const env = { ...process.env, ANDROIDER_DATA_DIR: dataPath }; delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ executablePath: electronPath, args: ['.'], env });
try {
  const page = await app.firstWindow(); await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor();
  const result = await page.evaluate(async ({ database, password, cases }) => {
    await window.api.databaseSave({ host: database.host, port: database.port, database: database.database, user: database.user, ssl: database.ssl, password, enabled: false });
    await window.api.databaseConnect();
    for (let attempt = 0; attempt < 2; attempt++) {
      const state = await window.api.state();
      const missing = cases.filter(item => !state.project.cases.some(existing => existing.name === item.name && existing.steps === item.steps && existing.expected === item.expected));
      const added = missing.map((item, index) => ({ ...item, id: state.project.nextCaseId + index }));
      try {
        if (added.length) await window.api.saveProject({ ...state.project, cases: [...state.project.cases, ...added], nextCaseId: state.project.nextCaseId + added.length });
        const saved = await window.api.databaseRefresh();
        return saved.project.cases.filter(existing => cases.some(item => existing.name === item.name && existing.steps === item.steps && existing.expected === item.expected)).map(item => ({ id: item.id, name: item.name }));
      } catch (error) { if (attempt === 1 || !String(error).includes('其他客户端')) throw error; await window.api.databaseRefresh(); }
    }
  }, { database, password, cases });
  assert.equal(result.length, 5);
  await page.reload(); await page.locator('.case-table tbody tr').first().waitFor();
  await page.screenshot({ path: path.join(root, 'test-results', 'test-apk-login-cases-1.0.3.png'), fullPage: true });
  fs.writeFileSync(path.join(root, 'test-results', 'added-login-cases.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ savedInCurrentAndroiderDatabase: true, cases: result }));
} finally { await app.close(); }
