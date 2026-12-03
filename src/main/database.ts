import { atomicWrite } from './atomic-write';
import pg from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { safeStorage } from 'electron';
import { decryptCredential } from './credentials';
import { validateProject } from './domain';
import { writeReports } from './reports';
import { legacyConnectionAlternative, legacySchemaQuery } from './legacy';
import type { DatabaseConfig, DatabaseState, Project, Run, SqlResult } from '../shared/types';

export const defaultDatabaseConfig: DatabaseConfig = { host: '127.0.0.1', port: 15432, database: 'androider', user: 'androider', password: '', ssl: false, enabled: false };
export function validateDatabaseConfig(input: DatabaseConfig): DatabaseConfig {
  if (!input || !input.host?.trim() || /[\s/\\]/.test(input.host)) throw new Error('请填写数据库主机名或 IP 地址。');
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) throw new Error('数据库端口无效。');
  if (!input.database?.trim() || !input.user?.trim()) throw new Error('请填写数据库名称和用户名。');
  return { host: input.host.trim(), port: input.port, database: input.database.trim(), user: input.user.trim(), password: String(input.password || ''), ssl: Boolean(input.ssl), enabled: Boolean(input.enabled) };
}
export class Database {
  config: DatabaseConfig = structuredClone(defaultDatabaseConfig);
  connected = false;
  initialized = false;
  error?: string;
  private pool?: pg.Pool;
  private credentialError?: string;
  private unreadablePassword?: string;
  constructor(private dataPath: string, public sqlPath: string) {
    const file = path.join(dataPath, 'database.json');
    if (fs.existsSync(file)) {
      const config = JSON.parse(fs.readFileSync(file, 'utf8'));
      const credential = decryptCredential(config.encryptedPassword, file, '数据库密码');
      config.password = credential.value;
      this.credentialError = credential.warning;
      this.error = credential.warning;
      if (credential.warning) this.unreadablePassword = config.encryptedPassword;
      this.config = validateDatabaseConfig(config);
    }
  }
  state(): DatabaseState { return { config: this.config, connected: this.connected, initialized: this.initialized, error: this.error }; }
  private options(config = this.config) { return { host: config.host, port: config.port, database: config.database, user: config.user, password: config.password, ssl: config.ssl ? { rejectUnauthorized: true } : false as const, connectionTimeoutMillis: 7000, statement_timeout: 30000, query_timeout: 35000, application_name: 'Androider' }; }
  private getPool() {
    if (!this.pool) {
      this.pool = new pg.Pool({ ...this.options(), max: 4 });
      this.pool.on('error', error => { this.connected = false; this.error = error.message; });
    }
    return this.pool;
  }
  async save(config: DatabaseConfig) {
    const validated = validateDatabaseConfig(config);
    if (this.pool) await this.pool.end(); this.pool = undefined;
    if (validated.password && !safeStorage.isEncryptionAvailable()) throw new Error('Windows 凭据加密不可用，无法保存数据库密码。');
    const keepUnreadablePassword = this.credentialError && !validated.password;
    const disk: any = { ...validated, encryptedPassword: keepUnreadablePassword ? this.unreadablePassword : validated.password ? safeStorage.encryptString(validated.password).toString('base64') : '' };
    delete disk.password;
    const file = path.join(this.dataPath, 'database.json');
    atomicWrite(file, JSON.stringify(disk, null, 2));
    if (!keepUnreadablePassword) { this.credentialError = undefined; this.unreadablePassword = undefined; }
    this.config = validated; this.connected = false; this.initialized = false; this.error = this.credentialError;
    return this.state();
  }
  async test(config: DatabaseConfig) {
    const client = new pg.Client(this.options(validateDatabaseConfig(config)));
    try { await client.connect(); const result = await client.query('SELECT current_database() AS database, version() AS version'); return `连接成功：${result.rows[0].database} · ${result.rows[0].version.split(' on ')[0]}`; }
    finally { await client.end(); }
  }
  async connect(): Promise<void> {
    if (this.credentialError) throw new Error(this.credentialError);
    try {
      await this.upgradeLegacyTables();
      const result = await this.getPool().query("SELECT to_regclass('public.androider_workspace') AS workspace, to_regclass('public.androider_results') AS results");
      this.connected = true; this.initialized = Boolean(result.rows[0].workspace && result.rows[0].results); this.error = undefined;
      if (!this.initialized) throw new Error('数据库尚未初始化，请在“项目设置 → 数据库配置”点击“执行 SQL”。');
      // Older builds copied encrypted service credentials here. Remove them on upgrade.
      try { await this.getPool().query('DROP TABLE IF EXISTS androider_service_connections'); }
      catch { /* Best effort: a remote database may not grant DROP privileges. */ }
      const columns = await this.getPool().query("SELECT count(*)::int AS count FROM information_schema.columns WHERE table_schema='public' AND table_name IN ('androider_test_cases','androider_results') AND column_name='name'");
      if (columns.rows[0].count !== 2) {
        const client = await this.getPool().connect();
        try { await client.query(fs.readFileSync(path.join(path.dirname(this.sqlPath), 'migrate-case-name.sql'), 'utf8')); }
        catch (error: any) { await client.query('ROLLBACK'); throw new Error(`数据库需升级用例名称字段，请在“项目设置 → 数据库配置”点击“执行 SQL”。${error.message}`); }
        finally { client.release(); }
      }
    } catch (error: any) {
      if (await this.recoverLegacyConnection(error)) return this.connect();
      this.connected = false; this.error = error.message; throw error;
    }
  }
  private async recoverLegacyConnection(error: { code?: string }) {
    const alternative = legacyConnectionAlternative(this.config, error); if (!alternative) return false;
    try { await this.test(alternative); } catch { return false; }
    await this.save(alternative); return true;
  }
  private async upgradeLegacyTables() {
    const legacy = await this.getPool().query(legacySchemaQuery);
    if (!legacy.rows[0].workspace) return;
    const client = await this.getPool().connect();
    try { await client.query(fs.readFileSync(path.join(path.dirname(this.sqlPath), 'migrate-legacy-names.sql'), 'utf8')); }
    catch (error: any) { await client.query('ROLLBACK'); throw new Error(`旧数据库表名升级失败：${error.message}`); }
    finally { client.release(); }
  }
  async initialize() {
    if (this.credentialError) throw new Error(this.credentialError);
    try { await this.test(this.config); } catch (error: any) { if (!await this.recoverLegacyConnection(error)) throw error; }
    await this.upgradeLegacyTables();
    await this.executeSql(fs.readFileSync(this.sqlPath, 'utf8'));
    await this.connect();
  }
  async loadProject(): Promise<Project> {
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const workspace = (await client.query("SELECT * FROM androider_workspace WHERE id='default'")).rows[0];
      if (!workspace) throw new Error('缺少工作空间，请重新运行初始化 SQL。');
      const cases = (await client.query('SELECT id, name, steps, expected FROM androider_test_cases ORDER BY id')).rows.map(item => ({ ...item, name: item.name?.trim() || undefined }));
      await client.query('COMMIT');
      return validateProject({ name: workspace.name, requirementName: workspace.requirement_name, requirement: workspace.requirement, nextCaseId: workspace.next_case_id, revision: workspace.revision, cases });
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }
  async saveProject(input: Project) {
    const project = validateProject(input);
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      const current = (await client.query("SELECT revision FROM androider_workspace WHERE id='default' FOR UPDATE")).rows[0];
      if (current?.revision !== project.revision) throw new Error('数据库用例已被其他客户端修改，请点击“同步数据”后重新编辑，避免覆盖他人的更改。');
      await client.query('DELETE FROM androider_test_cases');
      if (project.cases.length) await client.query('INSERT INTO androider_test_cases(id,name,steps,expected) SELECT * FROM unnest($1::int[], $2::text[], $3::text[], $4::text[])', [project.cases.map(c => c.id), project.cases.map(c => c.name), project.cases.map(c => c.steps), project.cases.map(c => c.expected)]);
      const updated = await client.query("UPDATE androider_workspace SET name=$1, requirement_name=$2, requirement=$3, next_case_id=$4, revision=revision+1, updated_at=now() WHERE id='default' RETURNING revision", [project.name, project.requirementName, project.requirement, project.nextCaseId]);
      await client.query('DELETE FROM androider_latest_case WHERE case_id <> ALL($1::int[])', [project.cases.map(c => c.id)]);
      await client.query('DELETE FROM androider_runs WHERE id NOT IN (SELECT run_id FROM androider_latest_case UNION SELECT run_id FROM androider_latest_batch)');
      await client.query('COMMIT');
      return { ...project, revision: updated.rows[0].revision };
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }
  async persistRun(run: Run) {
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      // Serialize retention updates between clients, independent of case editing.
      await client.query('SELECT pg_advisory_xact_lock(76123581)');
      const payload: Run = structuredClone(run);
      for (const result of payload.results) { result.name = result.name?.trim() || `用例 ${result.id}`; if (result.report) result.report = 'database'; if (result.screenshot) result.screenshot = 'database'; }
      await client.query('INSERT INTO androider_runs(id,kind,started_at,payload) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload', [run.id, run.kind, run.startedAt, payload]);
      for (const result of run.results) {
        const report = result.report && fs.existsSync(result.report) ? gzipSync(fs.readFileSync(result.report)) : null;
        const screenshot = result.screenshot && fs.existsSync(result.screenshot) ? fs.readFileSync(result.screenshot) : null;
        await client.query('INSERT INTO androider_results(run_id,case_id,device_id,status,name,steps,expected,error,started_at,finished_at,report_html_gzip,screenshot_png) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT(run_id,case_id,device_id) DO UPDATE SET status=excluded.status,name=excluded.name,error=excluded.error,finished_at=excluded.finished_at,report_html_gzip=excluded.report_html_gzip,screenshot_png=excluded.screenshot_png', [run.id, result.id, result.deviceId, result.status, result.name?.trim() || `用例 ${result.id}`, result.steps, result.expected, result.error || null, result.startedAt || null, result.finishedAt || null, report, screenshot]);
      }
      for (const id of new Set(run.results.map(r => r.id))) await client.query('INSERT INTO androider_latest_case(case_id,run_id) SELECT $1,$2 WHERE EXISTS(SELECT 1 FROM androider_test_cases WHERE id=$1) ON CONFLICT(case_id) DO UPDATE SET run_id=excluded.run_id WHERE (SELECT started_at FROM androider_runs WHERE id=androider_latest_case.run_id) <= (SELECT started_at FROM androider_runs WHERE id=excluded.run_id)', [id, run.id]);
      if (run.kind === 'batch') await client.query('INSERT INTO androider_latest_batch(id,run_id) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET run_id=excluded.run_id WHERE (SELECT started_at FROM androider_runs WHERE id=androider_latest_batch.run_id) <= (SELECT started_at FROM androider_runs WHERE id=excluded.run_id)', [run.id]);
      await client.query('DELETE FROM androider_runs WHERE id NOT IN (SELECT run_id FROM androider_latest_case UNION SELECT run_id FROM androider_latest_batch)');
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }
  async loadRuns(): Promise<Run[]> {
    return (await this.getPool().query('SELECT payload FROM androider_runs WHERE id IN (SELECT run_id FROM androider_latest_case UNION SELECT run_id FROM androider_latest_batch) ORDER BY started_at DESC')).rows.map(row => { const run: Run = row.payload; for (const result of run.results) result.name = result.name?.trim() || `用例 ${result.id}`; return run; });
  }
  async materialize(run: Run) {
    if (!/^[a-f\d-]{36}$/i.test(run.id)) throw new Error('数据库中的报告 ID 格式无效。');
    const rows = (await this.getPool().query('SELECT case_id,device_id,report_html_gzip,screenshot_png FROM androider_results WHERE run_id=$1', [run.id])).rows;
    if (!rows.length) throw new Error('数据库中的最近报告已被其他客户端更新，请同步数据。');
    for (const row of rows) {
      const result = run.results.find(r => r.id === row.case_id && r.deviceId === row.device_id);
      if (!result) continue;
      const directory = path.join(this.dataPath, 'reports', run.id, createHash('sha256').update(row.device_id).digest('hex').slice(0, 16));
      fs.mkdirSync(directory, { recursive: true });
      if (row.report_html_gzip) { result.report = path.join(directory, `case-${row.case_id}.html`); fs.writeFileSync(result.report, gunzipSync(row.report_html_gzip)); }
      if (row.screenshot_png) { result.screenshot = path.join(directory, `case-${row.case_id}.png`); fs.writeFileSync(result.screenshot, row.screenshot_png); }
    }
    writeReports(this.dataPath, run);
  }
  async executeSql(sql: string): Promise<SqlResult[]> {
    if (!sql.trim() || sql.length > 100000) throw new Error('SQL 不能为空，且不能超过 10 万字符。');
    const client = new pg.Client(this.options());
    try {
      await client.connect();
      const raw: any = await client.query(sql);
      if ((Array.isArray(raw) ? raw : [raw]).some(result => ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'ALTER', 'DROP', 'CREATE'].includes(result.command))) {
        const schema = (await client.query("SELECT to_regclass('public.androider_workspace') AS workspace, to_regclass('public.androider_test_cases') AS cases")).rows[0];
        if (schema.workspace && schema.cases) await client.query("UPDATE androider_workspace SET revision=revision+1,next_case_id=GREATEST(next_case_id,COALESCE((SELECT MAX(id)+1 FROM androider_test_cases),1)),updated_at=now() WHERE id='default'");
      }
      return (Array.isArray(raw) ? raw : [raw]).map(result => ({ command: result.command, rowCount: result.rowCount ?? 0, columns: result.fields.map((f: any) => f.name), rows: JSON.parse(JSON.stringify(result.rows.slice(0, 200))), truncated: result.rows.length > 200 }));
    } finally { await client.end(); }
  }
}
