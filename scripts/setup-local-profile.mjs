import { _electron as electron } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
const root = process.cwd();
const dataPath = path.join(root, 'release', 'Androider-data');
const existing = fs.existsSync(path.join(dataPath, 'database.json'));
{
  const password = existing ? undefined : fs.readFileSync('.env', 'utf8').match(/ANDROIDER_DB_PASSWORD=(.+)/)[1].trim();
  const env = { ...process.env, ANDROIDER_DATA_DIR: dataPath }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ executablePath: path.join(root, 'release', 'win-unpacked', 'Androider.exe'), args: [], env });
  try {
    const page = await app.firstWindow(); await page.waitForFunction(() => !!window.api);
    await page.evaluate(async ({ password, existing }) => {
      const current = await window.api.state();
      const local = { baseUrl: 'http://localhost:1234/v1', model: 'minicpm-v-4.6', apiKey: '' };
      await window.api.saveSettings({ ...current.settings, text: local, vision: { ...local, family: 'minicpm-v' }, packageName: current.settings.packageName || 'com.androider.testlab' });
      if (!existing) {
        await window.api.databaseSave({ host: '127.0.0.1', port: 15432, database: 'androider', user: 'androider', password, ssl: false, enabled: false });
        await window.api.databaseConnect();
      }
    }, { password, existing });
    console.log('Configured local MiniCPM text and visual models; existing database configuration and project preserved.');
  } finally { await app.close(); }
}
