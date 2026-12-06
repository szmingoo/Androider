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
import type { DatabaseConfig, DatabaseState, Project, Run, SqlResult } from '../shared/types';

export const defaultDatabaseConfig: DatabaseConfig = { host: '127.0.0.1', port: 15432, database: 'appauto', user: 'appauto', password: '', ssl: false, enabled: false };
const missingWorkspaceTables = '当前数据库无法初始化 appauto 表，请检查账号权限或手动执行“执行 SQL”。';
const maintenanceDatabases = ['postgres', 'template1'];
type WorkspaceSchema = { name: string; position: number | null; usable: boolean; writable: boolean; tables: string[]; obsoleteCredentials: boolean };

function tablesFromSql(sql: string) {
  const tables = [...sql.matchAll(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+(appauto_[A-Za-z0-9_]+)/gi)].map(match => match[1]);
  return tables.length ? tables : ['workspace', 'test_cases', 'runs', 'results', 'latest_case', 'latest_batch'].map(name => `appauto_${name}`);
}

function databaseConnectionUnavailable(error: unknown) {
  return error instanceof pg.DatabaseError && ['3D000', '42501', '28000', '55000'].includes(error.code ?? '');
}

function hasWorkspaceTables(schema: WorkspaceSchema, tables: string[]) {
  return tables.every(table => schema.tables.includes(table));
}

function setWorkspaceSchema(client: pg.ClientBase, schema: string) {
  return client.query("SELECT pg_catalog.set_config('search_path', pg_catalog.quote_ident($1), false)", [schema]);
}

async function findWorkspaceSchema(client: pg.ClientBase, allowCreate: boolean, tables: string[]): Promise<WorkspaceSchema> {
  const { rows } = await client.query<WorkspaceSchema>(`
    SELECT n.nspname AS name, array_position(current_schemas(false), n.nspname) AS position,
           has_schema_privilege(n.oid, 'USAGE') AS usable, has_schema_privilege(n.oid, 'CREATE') AS writable,
           EXISTS(SELECT 1 FROM pg_catalog.pg_class c WHERE c.relnamespace = n.oid AND c.relname = 'appauto_service_connections' AND c.relkind = 'r') AS "obsoleteCredentials",
           ARRAY(SELECT c.relname::text FROM pg_catalog.pg_class c
                 WHERE c.relnamespace = n.oid AND c.relkind IN ('r', 'p') AND c.relname::text = ANY($1::text[])) AS tables
    FROM pg_catalog.pg_namespace n
    WHERE left(n.nspname, 3) <> 'pg_' AND n.nspname <> 'information_schema'
    ORDER BY position NULLS LAST, (n.nspname = 'public') DESC, n.nspname`, [tables]);
  const existing = rows.filter(schema => schema.tables.length > 0);
  const accessible = existing.filter(schema => schema.usable);
  const complete = accessible.filter(schema => hasWorkspaceTables(schema, tables));
  const candidates = complete.length ? complete : accessible;
  const preferred = candidates.find(schema => schema.position !== null || schema.name === 'public');
  if (preferred) return preferred;
  if (candidates.length === 1) return candidates[0];
  if (candidates.length > 1) throw new Error('数据库中有多套 appauto 表。请让管理员将要使用的 schema 加入该账号的 search_path。');
  if (existing.length) throw new Error('数据库已有 appauto 表，但当前账号无法访问对应 schema。请联系管理员授予 USAGE 和表访问权限。');
  const preferredTarget = rows.find(schema => schema.usable && (allowCreate ? schema.writable : true) && (schema.position !== null || schema.name === 'public'));
  const target = preferredTarget ?? (allowCreate ? undefined : rows.find(schema => schema.usable));
  if (!target) throw new Error(allowCreate
    ? '已连接 PostgreSQL，但当前账号无法创建 appauto 表。请在可用 schema 中授予 USAGE、CREATE 权限，或由管理员预先初始化并授权。'
    : missingWorkspaceTables);
  return target;
}

export function validateDatabaseConfig(input: DatabaseConfig): DatabaseConfig {
  if (!input || !input.host?.trim() || /[\s/\\]/.test(input.host)) throw new Error('请填写数据库主机名或 IP 地址。');
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) throw new Error('数据库端口无效。');
  if (!input.database?.trim() || !input.user?.trim()) throw new Error('请填写数据库名称和用户名。');
  if (input.database.includes('\0')) throw new Error('数据库名称无效。');
  return { host: input.host.trim(), port: input.port, database: input.database.trim(), user: input.user.trim(), password: String(input.password || ''), ssl: Boolean(input.ssl), enabled: Boolean(input.enabled) };
}

export function sameDatabaseTarget(one: DatabaseConfig, another: DatabaseConfig) {
  return one.host === another.host && one.port === another.port && one.database === another.database && one.user === another.user;
}

export class Database {
  config: DatabaseConfig = structuredClone(defaultDatabaseConfig);
  connected = false;
  initialized = false;
  error?: string;
  private pool?: pg.Pool;
  private schema?: string;
  private credentialError?: string;
  private unreadablePassword?: string;
  private workspaceTables: string[];
  constructor(private dataPath: string, public sqlPath: string) {
    this.workspaceTables = tablesFromSql(fs.readFileSync(sqlPath, 'utf8'));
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
  private options(config = this.config) { return { host: config.host, port: config.port, database: config.database, user: config.user, password: config.password, ssl: config.ssl ? { rejectUnauthorized: true } : false as const, connectionTimeoutMillis: 7000, statement_timeout: 30000, query_timeout: 35000, application_name: 'appauto' }; }
  private getPool() {
    if (!this.pool) {
      const schema = this.schema;
      if (!schema) throw new Error('数据库工作空间尚未连接，请先点击“连接并使用”或“重新连接”。');
      this.pool = new pg.Pool({ ...this.options(), max: 4, onConnect: client => setWorkspaceSchema(client, schema) });
      this.pool.on('error', error => { this.connected = false; this.error = error.message; });
    }
    return this.pool;
  }
  async save(config: DatabaseConfig) {
    const validated = validateDatabaseConfig(config);
    this.persistConfig(validated);
    if (this.pool) await this.pool.end(); this.pool = undefined;
    if (!validated.enabled || !sameDatabaseTarget(validated, this.config)) this.schema = undefined;
    this.config = validated; this.connected = false; this.initialized = false; this.error = this.credentialError;
    return this.state();
  }
  private persistConfig(validated: DatabaseConfig) {
    if (validated.password && !safeStorage.isEncryptionAvailable()) throw new Error('系统凭据加密不可用，无法保存数据库密码。');
    const keepUnreadablePassword = this.credentialError && !validated.password;
    const disk: any = { ...validated, encryptedPassword: keepUnreadablePassword ? this.unreadablePassword : validated.password ? safeStorage.encryptString(validated.password).toString('base64') : '' };
    delete disk.password;
    const file = path.join(this.dataPath, 'database.json');
    atomicWrite(file, JSON.stringify(disk, null, 2));
    if (!keepUnreadablePassword) { this.credentialError = undefined; this.unreadablePassword = undefined; }
  }
  enable() {
    const next = { ...this.config, enabled: true };
    this.persistConfig(next);
    this.config = next;
  }
  async test(config: DatabaseConfig) {
    const serverConfig = validateDatabaseConfig({ ...config, database: maintenanceDatabases[0] });
    // Some company accounts can only log in to their assigned database.
    const client = await this.connectToServer(serverConfig, config.database?.trim());
    try {
      const { rows: [server] } = await client.query<{ version: string }>("SELECT current_setting('server_version') AS version");
      return `连接成功 · PostgreSQL ${server.version}。`;
    } finally { await client.end(); }
  }
  connect() { return this.openWorkspace(false); }
  initialize() { return this.openWorkspace(true); }

  private async connectClient(config: DatabaseConfig) {
    const client = new pg.Client(this.options(config));
    try { await client.connect(); return client; }
    catch (error) { await client.end(); throw error; }
  }

  private async connectToServer(config: DatabaseConfig, fallback?: string) {
    const databases = new Set(maintenanceDatabases);
    if (fallback && !fallback.includes('\0')) databases.add(fallback);
    let failure: unknown;
    for (const database of databases) {
      try { return await this.connectClient({ ...config, database }); }
      catch (error) {
        if (!databaseConnectionUnavailable(error)) throw error;
        failure ??= error;
      }
    }
    throw failure;
  }

  private async createDatabase(config: DatabaseConfig) {
    const client = await this.connectToServer(config).catch(error => {
      if (databaseConnectionUnavailable(error)) throw new Error('当前账号无法登录 PostgreSQL 维护数据库，请由管理员创建目标数据库并授权。');
      throw error;
    });
    try {
      const { rows: [target] } = await client.query<{ exists: boolean; valid: boolean }>(`
        SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_database WHERE datname::text = $1) AS exists,
               octet_length($1::text) <= current_setting('max_identifier_length')::int AS valid`, [config.database]);
      if (target.exists) return;
      if (!target.valid) throw new Error('数据库名称超过了 PostgreSQL 服务器允许的长度。');
      await client.query(`CREATE DATABASE ${pg.escapeIdentifier(config.database)}`);
    } catch (error) {
      if (error instanceof pg.DatabaseError) {
        // The name may have been claimed by another client after the existence check.
        if (error.code === '42P04' || (error.code === '23505' && error.constraint === 'pg_database_datname_index')) return;
        if (error.code === '42501') throw new Error(`当前账号无法创建数据库「${config.database}」。请使用有 CREATEDB 权限的账号，或由管理员预先创建数据库。`);
      }
      throw error;
    } finally { await client.end(); }
  }

  private async openWorkspace(allowCreate: boolean): Promise<void> {
    if (this.credentialError) throw new Error(this.credentialError);
    const config = this.config;
    let client: pg.Client | undefined;
    try {
      try { client = await this.connectClient(config); }
      catch (error) {
        if (!(error instanceof pg.DatabaseError)) throw error;
        if (error.code !== '3D000') throw error;
        if (!allowCreate) throw new Error(`数据库「${config.database}」不存在。请检查数据库名称，或点击“执行 SQL”创建并初始化。`);
        await this.createDatabase(config);
        client = await this.connectClient(config);
      }
      let schema = await findWorkspaceSchema(client, allowCreate, this.workspaceTables);
      if (await this.workspaceNeedsSetup(client, schema)) {
        // Keep detection and any schema changes serialized across application clients.
        await client.query('SELECT pg_advisory_lock(76123581)');
        try {
          schema = await findWorkspaceSchema(client, allowCreate, this.workspaceTables);
          if (await this.workspaceNeedsSetup(client, schema)) await this.prepareWorkspace(client, schema, allowCreate);
        } finally { await client.query('SELECT pg_advisory_unlock(76123581)').catch(() => undefined); }
      }
      if (schema.obsoleteCredentials) {
        // Older releases stored encrypted service configuration in this table.
        try { await client.query(`DROP TABLE IF EXISTS ${pg.escapeIdentifier(schema.name)}.appauto_service_connections`); }
        catch { /* A legacy credential table may be owned by another role. */ }
      }
      if (this.schema !== schema.name && this.pool) { await this.pool.end(); this.pool = undefined; }
      this.schema = schema.name;
      this.connected = true; this.initialized = await this.workspaceReady(client, schema.name); this.error = undefined;
    } catch (error: any) {
      this.connected = false; this.initialized = false; this.error = error.message; throw error;
    } finally { await client?.end(); }
  }
  private async workspaceReady(client: pg.ClientBase, schema: string) {
    const { rows } = await client.query<{ count: number }>(`
      SELECT count(*)::int AS count FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') AND c.relname = ANY($2::text[])`, [schema, this.workspaceTables]);
    return rows[0].count === this.workspaceTables.length
      && await this.hasCaseNames(client, schema)
      && await this.hasDefaultWorkspace(client, schema);
  }
  private async hasCaseNames(client: pg.ClientBase, schema: string) {
    const { rows } = await client.query<{ count: number }>(`
      SELECT count(*)::int AS count FROM pg_catalog.pg_attribute a
      JOIN pg_catalog.pg_class c ON c.oid = a.attrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relname IN ('appauto_test_cases', 'appauto_results') AND a.attname = 'name' AND NOT a.attisdropped`, [schema]);
    return rows[0].count === 2;
  }
  private async hasDefaultWorkspace(client: pg.ClientBase, schema: string) {
    const result = await client.query(`SELECT 1 FROM ${pg.escapeIdentifier(schema)}.appauto_workspace WHERE id='default'`);
    return result.rows.length > 0;
  }
  private async workspaceNeedsSetup(client: pg.ClientBase, schema: WorkspaceSchema) {
    return !this.workspaceTables.every(table => schema.tables.includes(table))
      || !await this.hasCaseNames(client, schema.name) || !await this.hasDefaultWorkspace(client, schema.name);
  }
  private async prepareWorkspace(client: pg.ClientBase, schema: WorkspaceSchema, allowCreate: boolean) {
    const missingTables = !hasWorkspaceTables(schema, this.workspaceTables);
    const migration = (name: string) => fs.readFileSync(path.join(path.dirname(this.sqlPath), name), 'utf8');
    try {
      await setWorkspaceSchema(client, schema.name);
      if (missingTables) {
        // A plain connection only verifies reachability; tables stay untouched until "执行 SQL".
        if (!allowCreate) return;
        await client.query(fs.readFileSync(this.sqlPath, 'utf8'));
      } else {
        if (!await this.hasCaseNames(client, schema.name)) await client.query(migration('migrate-case-name.sql'));
        if (!await this.hasDefaultWorkspace(client, schema.name)) await client.query("INSERT INTO appauto_workspace(id) VALUES ('default') ON CONFLICT DO NOTHING");
      }
    } catch (error: any) {
      await client.query('ROLLBACK').catch(() => undefined);
      if (error.code === '42501') throw new Error(`已连接 PostgreSQL，但当前账号无法在 schema ${schema.name} 初始化或升级 appauto 表。请联系管理员授权，或由管理员执行初始化/升级 SQL。`);
      throw error;
    }
  }
  async loadProject(): Promise<Project> {
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const workspace = (await client.query("SELECT * FROM appauto_workspace WHERE id='default'")).rows[0];
      if (!workspace) throw new Error('缺少工作空间，请重新运行初始化 SQL。');
      const cases = (await client.query('SELECT id, name, steps, expected FROM appauto_test_cases ORDER BY id')).rows.map(item => ({ ...item, name: item.name?.trim() || undefined }));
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
      const current = (await client.query("SELECT revision FROM appauto_workspace WHERE id='default' FOR UPDATE")).rows[0];
      if (current?.revision !== project.revision) throw new Error('数据库用例已被其他客户端修改，请点击“同步数据”后重新编辑，避免覆盖他人的更改。');
      await client.query('DELETE FROM appauto_test_cases');
      if (project.cases.length) await client.query('INSERT INTO appauto_test_cases(id,name,steps,expected) SELECT * FROM unnest($1::int[], $2::text[], $3::text[], $4::text[])', [project.cases.map(c => c.id), project.cases.map(c => c.name), project.cases.map(c => c.steps), project.cases.map(c => c.expected)]);
      const updated = await client.query("UPDATE appauto_workspace SET name=$1, requirement_name=$2, requirement=$3, next_case_id=$4, revision=revision+1, updated_at=now() WHERE id='default' RETURNING revision", [project.name, project.requirementName, project.requirement, project.nextCaseId]);
      await client.query('DELETE FROM appauto_latest_case WHERE case_id <> ALL($1::int[])', [project.cases.map(c => c.id)]);
      await client.query('DELETE FROM appauto_runs WHERE id NOT IN (SELECT run_id FROM appauto_latest_case UNION SELECT run_id FROM appauto_latest_batch)');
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
      await client.query('INSERT INTO appauto_runs(id,kind,started_at,payload) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload', [run.id, run.kind, run.startedAt, payload]);
      for (const result of run.results) {
        const report = result.report && fs.existsSync(result.report) ? gzipSync(fs.readFileSync(result.report)) : null;
        const screenshot = result.screenshot && fs.existsSync(result.screenshot) ? fs.readFileSync(result.screenshot) : null;
        await client.query('INSERT INTO appauto_results(run_id,case_id,device_id,status,name,steps,expected,error,started_at,finished_at,report_html_gzip,screenshot_png) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT(run_id,case_id,device_id) DO UPDATE SET status=excluded.status,name=excluded.name,error=excluded.error,finished_at=excluded.finished_at,report_html_gzip=excluded.report_html_gzip,screenshot_png=excluded.screenshot_png', [run.id, result.id, result.deviceId, result.status, result.name?.trim() || `用例 ${result.id}`, result.steps, result.expected, result.error || null, result.startedAt || null, result.finishedAt || null, report, screenshot]);
      }
      for (const id of new Set(run.results.map(r => r.id))) await client.query('INSERT INTO appauto_latest_case(case_id,run_id) SELECT $1,$2 WHERE EXISTS(SELECT 1 FROM appauto_test_cases WHERE id=$1) ON CONFLICT(case_id) DO UPDATE SET run_id=excluded.run_id WHERE (SELECT started_at FROM appauto_runs WHERE id=appauto_latest_case.run_id) <= (SELECT started_at FROM appauto_runs WHERE id=excluded.run_id)', [id, run.id]);
      if (run.kind === 'batch') await client.query('INSERT INTO appauto_latest_batch(id,run_id) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET run_id=excluded.run_id WHERE (SELECT started_at FROM appauto_runs WHERE id=appauto_latest_batch.run_id) <= (SELECT started_at FROM appauto_runs WHERE id=excluded.run_id)', [run.id]);
      await client.query('DELETE FROM appauto_runs WHERE id NOT IN (SELECT run_id FROM appauto_latest_case UNION SELECT run_id FROM appauto_latest_batch)');
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }
  async loadRuns(): Promise<Run[]> {
    return (await this.getPool().query('SELECT payload FROM appauto_runs WHERE id IN (SELECT run_id FROM appauto_latest_case UNION SELECT run_id FROM appauto_latest_batch) ORDER BY started_at DESC')).rows.map(row => { const run: Run = row.payload; for (const result of run.results) result.name = result.name?.trim() || `用例 ${result.id}`; return run; });
  }
  async materialize(run: Run) {
    if (!/^[a-f\d-]{36}$/i.test(run.id)) throw new Error('数据库中的报告 ID 格式无效。');
    const rows = (await this.getPool().query('SELECT case_id,device_id,report_html_gzip,screenshot_png FROM appauto_results WHERE run_id=$1', [run.id])).rows;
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
      if (this.schema) await setWorkspaceSchema(client, this.schema);
      const raw: any = await client.query(sql);
      if ((Array.isArray(raw) ? raw : [raw]).some(result => ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'ALTER', 'DROP', 'CREATE'].includes(result.command))) {
        const schema = (await client.query("SELECT to_regclass('appauto_workspace') AS workspace, to_regclass('appauto_test_cases') AS cases")).rows[0];
        if (schema.workspace && schema.cases) await client.query("UPDATE appauto_workspace SET revision=revision+1,next_case_id=GREATEST(next_case_id,COALESCE((SELECT MAX(id)+1 FROM appauto_test_cases),1)),updated_at=now() WHERE id='default'");
      }
      return (Array.isArray(raw) ? raw : [raw]).map(result => ({ command: result.command, rowCount: result.rowCount ?? 0, columns: result.fields.map((f: any) => f.name), rows: JSON.parse(JSON.stringify(result.rows.slice(0, 200))), truncated: result.rows.length > 200 }));
    } finally { await client.end(); }
  }
}
