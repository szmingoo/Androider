import { atomicWrite } from './atomic-write';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { validatePackageName } from './performance-probe';
import { validateStabilityOptions } from './stability';
import type { SavedStabilityScript, StabilityOptions } from '../shared/types';

type Script = NonNullable<StabilityOptions['script']>;
type LibraryEntry = SavedStabilityScript & { script: Script };
export class StabilityRules {
  private directory: string;
  private library: string;
  constructor(dataPath: string) {
    this.directory = path.join(dataPath, 'stability', 'rules');
    this.library = path.join(this.directory, 'library');
    fs.mkdirSync(this.library, { recursive: true });
    // Retain scripts saved by older versions before an APK default is replaced or disabled.
    for (const name of fs.readdirSync(this.directory)) {
      if (!name.endsWith('.json')) continue;
      try {
        const packageName = name.slice(0, -5), script = this.read(packageName);
        if (script) this.remember(packageName, script);
      } catch { /* A damaged default must not prevent other scripts from loading. */ }
    }
  }
  read(packageName: string): Script | null | undefined {
    const file = this.file(packageName);
    if (!fs.existsSync(file)) return undefined;
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value === null ? null : this.validate(value);
  }
  save(packageName: string, script: Script | null) {
    const file = this.file(packageName), value = script === null ? null : this.validate(script);
    if (value) this.remember(packageName, value);
    atomicWrite(file, JSON.stringify(value));
    return value;
  }
  list(): SavedStabilityScript[] {
    return fs.readdirSync(this.library).filter(name => /^[a-f\d]{64}\.json$/.test(name)).flatMap(name => {
      try {
        const { script, ...metadata } = this.entry(name.slice(0, -5));
        return [metadata];
      } catch { return []; }
    }).sort((a, b) => b.importedAt.localeCompare(a.importedAt) || a.id.localeCompare(b.id));
  }
  apply(packageName: string, scriptId: string): Script {
    validatePackageName(packageName);
    const { script } = this.entry(scriptId);
    this.save(packageName, script);
    return script;
  }
  private remember(packageName: string, script: Script) {
    const id = this.id(script), file = this.libraryFile(id);
    if (fs.existsSync(file)) return;
    const entry: LibraryEntry = { id, name: script.name, packageName, importedAt: new Date().toISOString(), script };
    atomicWrite(file, JSON.stringify(entry));
  }
  private entry(id: string): LibraryEntry {
    const file = this.libraryFile(id);
    if (!fs.existsSync(file)) throw new Error('所选规则脚本不存在，请重新选择或导入。');
    const value = JSON.parse(fs.readFileSync(file, 'utf8')), script = this.validate(value.script);
    validatePackageName(value.packageName);
    if (value.id !== id || this.id(script) !== id || typeof value.importedAt !== 'string' || !Number.isFinite(Date.parse(value.importedAt))) throw new Error('所选规则脚本已损坏，请重新导入。');
    return { id, name: script.name, packageName: value.packageName, importedAt: value.importedAt, script };
  }
  private id(script: Script) { return createHash('sha256').update(script.name).update('\0').update(script.content).digest('hex'); }
  private libraryFile(id: string) {
    if (typeof id !== 'string' || !/^[a-f\d]{64}$/.test(id)) throw new Error('规则脚本标识无效。');
    return path.join(this.library, `${id}.json`);
  }
  private file(packageName: string) { validatePackageName(packageName); return path.join(this.directory, `${packageName}.json`); }
  private validate(script: Script) { return validateStabilityOptions({ minutes: 1, throttleMs: 300, maxEvents: 0, monitorPerformance: false, script }).script!; }
}
