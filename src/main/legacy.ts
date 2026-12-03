import fs from 'node:fs';
import path from 'node:path';
import { writeReports } from './reports';
import type { DatabaseConfig, Run } from '../shared/types';

// Old names live only in compatibility code. New installations use Androider.
export const legacyDataDirectory = (parent: string, portable = false) => path.join(parent, portable ? 'AppAuto-data' : 'AppAuto');
export const legacyDataOverride = (environment: NodeJS.ProcessEnv) => environment.APP_AUTO_DATA_DIR;
export const legacySchemaQuery = "SELECT to_regclass('public.appauto_workspace') AS workspace";

export function legacyConnectionAlternative(config: DatabaseConfig, error: { code?: string }): DatabaseConfig | undefined {
  if (!['3D000', '28000', '28P01'].includes(error.code || '') || !['127.0.0.1', 'localhost'].includes(config.host) || config.port !== 15432 || config.database !== 'appauto' || config.user !== 'appauto') return;
  return { ...config, database: 'androider', user: 'androider' };
}

export function rebaseReportPaths(dataPath: string, runs: Run[]) {
  const root = path.resolve(dataPath, 'reports') + path.sep;
  for (const run of runs) {
    if (!/^[a-f\d-]{36}$/i.test(run.id)) continue;
    for (const result of run.results || []) for (const key of ['report', 'screenshot'] as const) {
      const value = result[key]; if (!value || value === 'database') continue;
      const normalized = path.normalize(value);
      const marker = `${path.sep}reports${path.sep}${run.id}${path.sep}`;
      const offset = normalized.lastIndexOf(marker); if (offset < 0) continue;
      const target = path.resolve(dataPath, normalized.slice(offset + 1));
      if (target.startsWith(root) && fs.existsSync(target)) result[key] = target;
    }
    writeReports(dataPath, run);
  }
}

export function migrateLegacyProfile(source: string, destination: string): boolean {
  const files = ['workspace.json', 'local-workspace.json', 'settings.json', 'database.json', 'figma.json'];
  const nestedFiles = ['security/config.json', 'mobsf-service.env'];
  const configFiles = [...files, ...nestedFiles];
  if (path.resolve(source) === path.resolve(destination) || !configFiles.some(file => fs.existsSync(path.join(source, file))) || configFiles.some(file => fs.existsSync(path.join(destination, file)))) return false;
  fs.mkdirSync(destination, { recursive: true });
  for (const folder of ['reports', 'prompts']) {
    const from = path.join(source, folder);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(destination, folder), { recursive: true, force: false });
  }
  const oldRuntime = path.join(source, 'runtime');
  const newRuntime = path.join(destination, 'runtime'); fs.mkdirSync(newRuntime, { recursive: true });
  for (const name of ['Local State', 'Preferences', 'Local Storage']) {
    const from = path.join(oldRuntime, name);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(newRuntime, name), { recursive: true });
  }
  if (!fs.existsSync(path.join(newRuntime, 'Local State')) && fs.existsSync(path.join(source, 'Local State'))) {
    const state = JSON.parse(fs.readFileSync(path.join(source, 'Local State'), 'utf8'));
    if (state.os_crypt) fs.writeFileSync(path.join(newRuntime, 'Local State'), JSON.stringify({ os_crypt: state.os_crypt }));
  }
  for (const file of files) {
    const from = path.join(source, file); if (!fs.existsSync(from)) continue;
    if (file === 'workspace.json' || file === 'local-workspace.json') {
      const data = JSON.parse(fs.readFileSync(from, 'utf8'));
      rebaseReportPaths(destination, data.runs || []);
      fs.writeFileSync(path.join(destination, file), JSON.stringify(data, null, 2), { flag: 'wx' });
    } else fs.copyFileSync(from, path.join(destination, file), fs.constants.COPYFILE_EXCL);
    if (fs.existsSync(from + '.encrypted-backup')) fs.copyFileSync(from + '.encrypted-backup', path.join(destination, file + '.encrypted-backup'));
  }
  for (const file of nestedFiles) {
    const from = path.join(source, file); if (!fs.existsSync(from)) continue;
    const to = path.join(destination, file);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    if (fs.existsSync(from + '.encrypted-backup')) fs.copyFileSync(from + '.encrypted-backup', to + '.encrypted-backup', fs.constants.COPYFILE_EXCL);
  }
  fs.writeFileSync(path.join(destination, 'legacy-migration.json'), JSON.stringify({ source, migratedAt: new Date().toISOString() }));
  return true;
}
