import fs from 'node:fs';
import path from 'node:path';
import { safeStorage } from 'electron';
import { defaultSettings, emptyProject, validateProject, validateSettings } from './domain';
import { writeReports, cleanOrphanReports } from './reports';
import { createHash } from 'node:crypto';
import { decryptCredential } from './credentials';
import { atomicWrite } from './atomic-write';
import type { Project, Settings, Run } from '../shared/types';
import type { WorkspaceModel } from '../shared/model-config';

type StoredModel = Partial<WorkspaceModel> & { baseUrl: string; encryptedKey?: string; family?: string };

export class Store {
  project: Project = structuredClone(emptyProject);
  settings: Settings = structuredClone(defaultSettings);
  runs: Run[] = [];
  pendingRunIds: string[] = [];
  credentialWarnings: string[] = [];
  modelMigration?: string;
  private legacyModelSettings = false;
  promptPath: string;
  constructor(public dataPath: string, promptSource: string) {
    fs.mkdirSync(dataPath, { recursive: true });
    this.promptPath = path.join(dataPath, 'prompts', 'test-cases.md');
    fs.mkdirSync(path.dirname(this.promptPath), { recursive: true });
    if (!fs.existsSync(this.promptPath)) fs.copyFileSync(promptSource, this.promptPath);
    else {
      const hash = createHash('sha256').update(fs.readFileSync(this.promptPath, 'utf8').replace(/\r\n/g, '\n').trim()).digest('hex');
      // Upgrade unchanged built-in prompts only; user-maintained Markdown stays intact.
      if (['4c3b84da0c89e7f61db4e1b5834f82722455b6afc7dbc6c1296d0d9a453be7a0', 'bf114ff5b5a8fb8503f8c73ca57c0a79d75301ce331e38ca9fe9f25a845db881'].includes(hash)) fs.copyFileSync(promptSource, this.promptPath);
    }
    const file = path.join(dataPath, 'workspace.json');
    if (fs.existsSync(file)) {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.project = validateProject(data.project);
      this.runs = data.runs || [];
      this.pendingRunIds = data.pendingRunIds || [];
      for (const run of this.runs) if (run.status === 'running') {
        run.status = 'cancelled'; run.finishedAt = new Date().toISOString(); run.error = '上次运行因程序退出而中断。';
        for (const device of run.weakNetwork?.devices ?? []) {
          if (device.setup === 'pending') device.setup = 'skipped';
          if (device.restoration === 'pending' || device.setup === 'applying') {
            if (device.setup === 'applying') device.setup = 'failed';
            device.restoration = 'unverified';
            device.restorationDetail = '执行中断，未收到实例网卡恢复确认。';
          }
        }
        for (const result of run.results) if (['running', 'pending'].includes(result.status)) result.status = result.status === 'running' ? 'cancelled' : 'skipped';
        if (/^[a-f\d-]{36}$/i.test(run.id)) {
          for (const result of run.results) {
            const directory = path.join(dataPath, 'reports', run.id, createHash('sha256').update(result.deviceId).digest('hex').slice(0, 16));
            const report = path.join(directory, 'report', `case-${result.id}.html`);
            if (fs.existsSync(report)) result.report = report;
          }
          writeReports(dataPath, run);
          const databaseFile = path.join(dataPath, 'database.json');
          if (!run.weakNetwork && fs.existsSync(databaseFile) && JSON.parse(fs.readFileSync(databaseFile, 'utf8')).enabled) this.pendingRunIds = Array.from(new Set([...this.pendingRunIds, run.id]));
        }
      }
    }
    const settingsFile = path.join(dataPath, 'settings.json');
    if (fs.existsSync(settingsFile)) {
      const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      let configured: StoredModel | undefined = settings.model;
      const text: StoredModel | undefined = settings.textModel ?? (!configured ? settings.text : undefined);
      if (!configured) {
        this.legacyModelSettings = true;
        configured = settings.vision?.baseUrl ? settings.vision : defaultSettings.model;
        if (settings.text && settings.vision) this.modelMigration = '已载入旧版用例生成和界面执行模型。保存配置时会备份旧设置。';
      }
      const loadModel = (source: StoredModel, label: string): WorkspaceModel => {
        const credential = decryptCredential(source.encryptedKey, settingsFile, label);
        if (credential.warning) this.credentialWarnings.push(credential.warning);
        return {
          baseUrl: source.baseUrl, model: source.model || '',
          legacyFamily: source.legacyFamily || source.family,
          apiKey: source.encryptedKey ? credential.value : source.apiKey || ''
        };
      };
      this.settings = validateSettings({ ...settings, model: loadModel(configured ?? defaultSettings.model, '多模态模型 API Key'),
        textModel: text?.baseUrl && text.model?.trim() ? loadModel(text, '文本模型 API Key') : undefined
      });
    }
    this.save();
    cleanOrphanReports(dataPath, this.runs);
  }
  atomic(name: string, content: string) {
    atomicWrite(path.join(this.dataPath, name), content);
  }
  save() { this.atomic('workspace.json', JSON.stringify({ project: this.project, runs: this.runs, pendingRunIds: this.pendingRunIds }, null, 2)); }
  saveSettings(settings: Settings) {
    const validated = validateSettings(settings);
    const encryptModel = ({ apiKey, ...model }: WorkspaceModel) => {
      if (apiKey && !safeStorage.isEncryptionAvailable()) throw new Error('Windows 凭据加密不可用，无法保存 API Key。');
      return { ...model, encryptedKey: apiKey ? safeStorage.encryptString(apiKey).toString('base64') : '' };
    };
    if (this.legacyModelSettings) {
      const file = path.join(this.dataPath, 'settings.json');
      try { fs.copyFileSync(file, file + '.legacy-models-backup', fs.constants.COPYFILE_EXCL); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    }
    this.atomic('settings.json', JSON.stringify({ ...validated, model: encryptModel(validated.model),
      textModel: validated.textModel ? encryptModel(validated.textModel) : undefined
    }, null, 2));
    this.settings = validated;
    this.legacyModelSettings = false;
    this.modelMigration = undefined;
    this.credentialWarnings = [];
    return validated;
  }
  prompt() { return fs.readFileSync(this.promptPath, 'utf8'); }
}
