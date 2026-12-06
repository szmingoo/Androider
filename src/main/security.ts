import { atomicWrite } from './atomic-write';
import fs, { openAsBlob } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { Device, SecurityApk, SecurityConfig, SecurityFinding, SecurityScan, SecurityScanDetail, SecuritySeverity } from '../shared/types';
import { chineseMobSF } from '../shared/mobsf-chinese';

const validId = (id: string) => typeof id === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id);
const mobsfCategories = {
  manifest: 'Manifest 配置',
  code: '代码安全',
  certificate: '签名与证书',
  network: '网络安全配置',
  file: '文件安全',
  binary: '原生库安全',
  secrets: '疑似敏感信息',
  firebase: 'Firebase 配置',
  permissions: '敏感权限'
};
const mobsfCategoryNames = new Set(Object.values(mobsfCategories));
const counts = (): SecurityScan['counts'] => ({ high: 0, warning: 0, info: 0, secure: 0, unknown: 0 });
const text = (value: unknown) => String(value ?? '').replace(/<br\s*\/?\s*>/gi, '\n').replace(/<[^>]*>/g, '').replace(/&(?:lt|gt|amp|quot|#39);/g, entity => ({ '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&#39;': "'" })[entity]!).trim();
const escape = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
const severity = (value: unknown): SecuritySeverity => ({ high: 'high', critical: 'high', warning: 'warning', medium: 'warning', low: 'info', info: 'info', informational: 'info', good: 'secure', secure: 'secure' } as const)[String(value).toLowerCase()] || 'unknown';
export const securitySeverityLabels: Record<SecuritySeverity, string> = { high: '高风险', warning: '警告', low: '低风险', info: '提示', secure: '安全项', unknown: '待确认' };

export function validateSecurityConfig(input: SecurityConfig, requireKey = true): SecurityConfig {
  if (!input || typeof input.baseUrl !== 'string' || typeof input.apiKey !== 'string') throw new Error('MobSF 连接配置无效。');
  let url: URL;
  try { url = new URL(input.baseUrl.trim()); } catch { throw new Error('请填写完整的 MobSF 服务地址。'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('MobSF 地址仅支持 HTTP/HTTPS，不能包含账号、查询参数或片段。');
  const apiKey = input.apiKey.trim();
  if ((requireKey && !apiKey) || apiKey.length > 4096 || /[\r\n]/.test(apiKey)) throw new Error('请填写有效的 MobSF API Key。');
  return { baseUrl: url.toString().replace(/\/+$/, ''), apiKey };
}

export function securityFindings(report: any): SecurityFinding[] {
  if (!report || typeof report !== 'object' || !report.package_name || !/^[a-f\d]{32}$/i.test(report.md5 || '')) throw new Error('MobSF 返回的 APK 报告不完整或格式无效。');
  const result: SecurityFinding[] = [];
  function add(category: string, key: string, level: unknown, title: unknown, description: unknown, evidence: unknown[] = [], references: unknown[] = []) {
    const detail = text(description), heading = text(title) || detail.split('\n')[0] || key;
    result.push({ id: createHash('sha256').update(`${category}:${key}`).digest('hex').slice(0, 20), category, severity: severity(level), title: heading.slice(0, 240), description: detail, evidence: evidence.map(text).filter(Boolean), references: references.map(text).filter(Boolean) });
  }
  const manifest = report.manifest_analysis?.manifest_findings || (Array.isArray(report.manifest_analysis) ? report.manifest_analysis : []);
  manifest.forEach((item: any, i: number) => add(mobsfCategories.manifest, String(i), item.severity, item.title || item.name, item.description, [], [item.rule]));
  for (const [key, item] of Object.entries<any>(report.code_analysis?.findings || {})) {
    const meta = item.metadata || item;
    add(mobsfCategories.code, key, meta.severity, meta.description || meta.title || key, meta.description, Object.entries(item.files || {}).map(([file, lines]) => `${file}${lines ? `：${lines}` : ''}`), [meta.cwe, meta.owasp, meta.owasp_mobile, meta.masvs, meta.ref]);
  }
  (report.certificate_analysis?.certificate_findings || []).forEach((item: any, i: number) => add(mobsfCategories.certificate, String(i), item[0] ?? item.severity, item[1] ?? item.title, item[2] ?? item.description));
  (report.network_security?.network_findings || []).forEach((item: any, i: number) => add(mobsfCategories.network, String(i), item.severity, item.title || item.description, item.description, Array.isArray(item.scope) ? item.scope : [item.scope]));
  (report.file_analysis || []).forEach((item: any, i: number) => add(mobsfCategories.file, String(i), item.severity || 'warning', item.finding, item.finding, (item.files || []).map((file: any) => typeof file === 'string' ? file : file.file_path || file.path || JSON.stringify(file))));
  function binaryFindings(item: any, location: string, depth = 0) {
    if (!item || typeof item !== 'object' || depth > 8) return;
    if (item.severity && (item.description || item.title)) {
      add(mobsfCategories.binary, location, item.severity, item.title || location.split('/').at(-1), item.description, [location]); return;
    }
    for (const [key, value] of Object.entries(item)) binaryFindings(value, location ? `${location}/${key}` : key, depth + 1);
  }
  binaryFindings(report.binary_analysis, '');
  (report.secrets || []).forEach((item: any, i: number) => add(mobsfCategories.secrets, String(i), 'warning', '疑似硬编码敏感信息', typeof item === 'string' ? item : JSON.stringify(item), [], ['需要结合业务确认，匹配结果不等同于已确认漏洞']));
  (report.firebase_urls || []).forEach((item: any, i: number) => add(mobsfCategories.firebase, String(i), item.severity, item.description || 'Firebase 检查项', item.description, [item.url || (typeof item === 'string' ? item : JSON.stringify(item))]));
  for (const [permission, detail] of Object.entries<any>(report.permissions || {})) {
    if (detail.status === 'dangerous') add(mobsfCategories.permissions, permission, 'info', `申请敏感权限：${permission}`, [detail.info, detail.description, '需结合应用功能核对必要性，申请权限本身不等同于漏洞。'].filter(Boolean).join('\n'));
  }
  const rank: Record<SecuritySeverity, number> = { high: 0, warning: 1, low: 2, unknown: 3, info: 4, secure: 5 };
  return result.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

export class MobSFRequestError extends Error { constructor(message: string, readonly status?: number) { super(message); } }
type Active = { record: SecurityScan; controller: AbortController; done?: Promise<void>; timer?: ReturnType<typeof setInterval>; polling: boolean; seen: Set<string>; config: SecurityConfig };
type Options = { fetch?: typeof fetch; requestTimeout?: number; scanTimeout?: number; pollMs?: number };
type CombinedStages = {
  captureApk(file: string, signal: AbortSignal): Promise<boolean>;
};
const apkSize = (file: string) => {
  const stat = fs.statSync(file);
  if (!/\.apk$/i.test(file) || !stat.isFile() || stat.size < 4 || stat.size > 1024 ** 3) throw new Error('请选择不超过 1 GB 的 APK 文件。');
  const fd = fs.openSync(file, 'r'), header = Buffer.alloc(4);
  try { fs.readSync(fd, header, 0, 4, 0); } finally { fs.closeSync(fd); }
  if (!header.equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) throw new Error('所选文件不是有效的 APK/ZIP 格式。');
  return stat.size;
};
export class SecurityScanner {
  private directory: string;
  private records = new Map<string, SecurityScan>();
  private selected?: SecurityApk & { file: string };
  private current?: Active;
  private fetcher: typeof fetch;
  constructor(dataPath: string, private notify: (record: SecurityScanDetail) => void, private options: Options = {}) {
    this.directory = path.join(dataPath, 'security', 'scans'); fs.mkdirSync(this.directory, { recursive: true });
    this.fetcher = options.fetch || fetch;
    for (const name of fs.readdirSync(this.directory)) {
      if (!validId(name)) continue;
      try {
        const record: SecurityScan = JSON.parse(fs.readFileSync(path.join(this.directory, name, 'session.json'), 'utf8'));
        if (record.id !== name || !record.serviceUrl) continue;
        if (record.status === 'running') {
          record.status = 'interrupted'; record.phase = 'finished'; record.finishedAt = new Date().toISOString();
          record.error = '上次扫描等待因程序退出而中断，MobSF 服务端可能仍在分析。';
          try { fs.rmSync(path.join(this.directory, name, 'input.apk'), { force: true }); } catch { /* Keep history if the temporary APK is still locked. */ }
        }
        this.records.set(name, record); this.save(record);
      } catch { /* Preserve valid history even if a different record is damaged. */ }
    }
  }
  get activeDevice() { return this.current?.record.deviceId; }
  state() { const { file, ...apk } = this.selected || {} as any; return { activeId: this.current?.record.id, scans: [...this.records.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).map(record => structuredClone(record)), selectedApk: this.selected ? apk as SecurityApk : undefined }; }
  select(file: string): SecurityApk {
    if (this.current) throw new Error('扫描正在进行，请等待结束或取消等待。');
    const apk = { id: randomUUID(), name: path.basename(file).slice(0, 200), size: apkSize(file) };
    this.selected = { ...apk, file }; return apk;
  }
  read(id: string): SecurityScanDetail {
    const record = this.record(id), folder = this.folder(id);
    const stored: SecurityFinding[] = fs.existsSync(path.join(folder, 'findings.json')) ? JSON.parse(fs.readFileSync(path.join(folder, 'findings.json'), 'utf8')) : [];
    const findings = stored.filter(item => mobsfCategoryNames.has(item.category));
    const logs = fs.existsSync(path.join(folder, 'execution.log')) ? fs.readFileSync(path.join(folder, 'execution.log'), 'utf8').split('\n').filter(Boolean).slice(-300) : [];
    const snapshot = structuredClone(record);
    if (findings.length !== record.findingCount) {
      snapshot.findingCount = findings.length;
      snapshot.counts = counts();
      snapshot.counts.low = 0;
      for (const { severity } of findings) snapshot.counts[severity] = (snapshot.counts[severity] ?? 0) + 1;
    }
    return { ...snapshot, findings, logs };
  }
  async test(input: SecurityConfig) {
    const config = validateSecurityConfig(input);
    let reply;
    try { reply = await this.json(config, 'scans?page=1&page_size=1', undefined, undefined, 'GET'); }
    catch (error: any) { throw new Error(String(error.message).split(config.apiKey).join('***')); }
    if (!Array.isArray(reply.content) || typeof reply.count !== 'number') throw new Error('服务响应不是 MobSF 静态扫描 API，请检查服务地址。');
    return 'MobSF 连接成功，API Key 验证通过。';
  }
  start(apkId: string, input: SecurityConfig) {
    if (this.current) throw new Error('已有安全扫描正在进行，请等待结束或取消等待。');
    if (!this.selected || this.selected.id !== apkId) throw new Error('请重新选择要扫描的 APK。');
    const config = validateSecurityConfig(input), selected = this.selected;
    const record: SecurityScan = { id: randomUUID(), fileName: selected.name, size: selected.size, startedAt: new Date().toISOString(), status: 'running', phase: 'preparing', serviceUrl: config.baseUrl, counts: counts(), findingCount: 0, reportReady: false, pdfReady: false };
    return this.begin(record, config, async active => {
      await this.runStatic(active, selected.file);
      record.status = 'completed';
      this.log(active, '安全扫描完成，结果和报告已保存在本机。');
    });
  }
  startCombined(input: SecurityConfig, device: Device, packageName: string, stages: CombinedStages) {
    const config = validateSecurityConfig(input);
    const record: SecurityScan = {
      id: randomUUID(), fileName: `${packageName}.apk`, packageName, size: 0, startedAt: new Date().toISOString(),
      status: 'running', phase: 'preparing', serviceUrl: config.baseUrl, counts: counts(), findingCount: 0,
      reportReady: false, pdfReady: false, deviceId: device.id, deviceLabel: device.label
    };
    return this.begin(record, config, async active => {
      const { signal } = active.controller;
      const folder = this.folder(record.id);
      try {
        this.log(active, '正在从所选设备读取 APK…'); this.publish(active);
        const split = await stages.captureApk(path.join(folder, 'input.apk'), signal);
        if (split) record.reportWarning = '该应用包含拆分 APK。MobSF 静态分析仅覆盖基础 APK。';
        await this.runStatic(active);
      } catch (error) {
        signal.throwIfAborted();
        record.staticError = this.clean(active, error instanceof Error ? error.message : String(error));
        this.log(active, `MobSF 静态分析失败。${record.staticError}`);
      }
      clearInterval(active.timer);
      signal.throwIfAborted();
      if (!record.reportReady) {
        const { findings } = this.read(record.id);
        fs.writeFileSync(path.join(folder, 'report.json'), JSON.stringify({ source: 'mobsf', packageName, staticError: record.staticError }, null, 2));
        fs.writeFileSync(path.join(folder, 'report.html'), this.html(record, findings));
        record.reportReady = true;
      }
      record.status = record.staticError ? 'failed' : 'completed';
    });
  }
  private begin(record: SecurityScan, config: SecurityConfig, run: (active: Active) => Promise<void>) {
    if (this.current) throw new Error('已有安全扫描正在进行，请等待结束或取消等待。');
    fs.mkdirSync(path.join(this.directory, record.id)); this.records.set(record.id, record);
    const active: Active = { record, controller: new AbortController(), polling: false, seen: new Set(), config }; this.current = active;
    this.publish(active);
    active.done = run(active).catch(error => {
      record.status = active.controller.signal.aborted ? 'cancelled' : 'failed';
      record.error = active.controller.signal.aborted ? '已取消本机等待，MobSF 服务端可能继续分析。' : this.clean(active, error.message || String(error));
      this.log(active, record.error);
    }).finally(() => {
      clearInterval(active.timer); active.controller.abort(); record.phase = 'finished'; record.finishedAt = new Date().toISOString();
      const snapshot = path.join(this.folder(record.id), 'input.apk'); try { fs.unlinkSync(snapshot); } catch {}
      if (this.current === active) this.current = undefined;
      this.publish(active);
    });
    return this.read(record.id);
  }
  async cancel(id: string) { this.record(id); const active = this.current; if (active?.record.id === id) { active.controller.abort(); await active.done; } return this.read(id); }
  close() { this.current?.controller.abort(); }
  report(id: string, format: 'html' | 'json' | 'pdf') {
    const record = this.record(id);
    const ready = ['html', 'json', 'pdf'].includes(format) && record.reportReady && (format !== 'pdf' || record.pdfReady);
    if (!ready) throw new Error('报告尚未生成或此格式暂不可用。');
    const file = path.join(this.folder(id), `report.${format}`);
    if (!fs.existsSync(file)) throw new Error('本地报告文件不存在。');
    return file;
  }
  private async runStatic(active: Active, file?: string) {
    const { record, config, controller } = active, signal = controller.signal, folder = this.folder(record.id);
    if (file) this.log(active, '正在准备 APK 文件…');
    const snapshot = path.join(folder, 'input.apk');
    if (file) await fs.promises.copyFile(file, snapshot);
    signal.throwIfAborted();
    record.size = apkSize(snapshot);
    const digest = createHash('md5'); for await (const chunk of fs.createReadStream(snapshot)) { signal.throwIfAborted(); digest.update(chunk); }
    record.hash = digest.digest('hex');
    record.phase = 'uploading'; this.log(active, '正在上传 APK 到配置的 MobSF 服务…'); this.publish(active);
    const form = new FormData(); form.set('file', await openAsBlob(snapshot, { type: 'application/vnd.android.package-archive' }), record.fileName);
    const uploaded = await this.json(config, 'upload', form, signal, 'POST', 120000);
    if (uploaded.hash !== record.hash || uploaded.scan_type !== 'apk') throw new Error('MobSF 返回的文件标识与所选 APK 不一致。');
    record.phase = 'scanning'; this.log(active, 'MobSF 正在分析 APK，进度以服务端日志为准…'); this.publish(active);
    // MobSF only updates an existing database row when re_scan=1. First scans must use 0.
    let existing = false;
    try { const old = await this.json(config, 'report_json', { hash: record.hash }, signal); existing = old.md5 === record.hash; }
    catch (error) { if (!(error instanceof MobSFRequestError && error.status === 404)) throw error; }
    active.timer = setInterval(() => void this.poll(active), this.options.pollMs || 2000);
    const scan = await this.json(config, 'scan', { hash: record.hash, re_scan: existing ? '1' : '0' }, signal, 'POST', this.options.scanTimeout || 20 * 60000);
    if ('task_id' in scan) await this.waitTask(active, scan.task_id);
    await this.poll(active); signal.throwIfAborted();
    record.phase = 'reporting'; this.log(active, '分析完成，正在保存报告…'); this.publish(active);
    const report = await this.json(config, 'report_json', { hash: record.hash }, signal, 'POST', 120000);
    if (report.md5 !== record.hash) throw new Error('报告与本次 APK 标识不一致。');
    const findings = securityFindings(report);
    if (record.deviceId && text(report.package_name) !== record.packageName) throw new Error('MobSF 报告中的包名与所选应用不一致。');
    record.packageName = text(report.package_name); record.appName = text(report.app_name); record.versionName = text(report.version_name);
    record.findingCount = findings.length; for (const { severity } of findings) record.counts[severity] = (record.counts[severity] ?? 0) + 1;
    fs.writeFileSync(path.join(folder, 'report.json'), JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(folder, 'findings.json'), JSON.stringify(findings));
    fs.writeFileSync(path.join(folder, 'report.html'), this.html(record, findings));
    record.reportReady = true;
    try {
      const pdf = await this.request(config, 'download_pdf', new URLSearchParams({ hash: record.hash }), signal, 'POST', 120000);
      const bytes = await this.bytes(pdf, 150 * 1024 ** 2);
      if (bytes.subarray(0, 5).toString() !== '%PDF-') throw new Error('MobSF 未返回有效的 PDF 文件。');
      fs.writeFileSync(path.join(folder, 'report.pdf'), bytes); record.pdfReady = true;
    } catch (error: any) {
      signal.throwIfAborted();
      const warning = 'PDF 下载未完成，HTML 与 JSON 报告已保留：' + this.clean(active, error.message);
      record.reportWarning = [record.reportWarning, warning].filter(Boolean).join(' '); this.log(active, warning);
    }
    clearInterval(active.timer);
    if (record.reportWarning) fs.writeFileSync(path.join(folder, 'report.html'), this.html(record, findings));
  }
  private async waitTask(active: Active, taskId: string | null) {
    const deadline = Date.now() + (this.options.scanTimeout || 20 * 60000);
    while (Date.now() < deadline) {
      active.controller.signal.throwIfAborted();
      const tasks = await this.json(active.config, 'tasks', {}, active.controller.signal);
      const task = Array.isArray(tasks) && tasks.find(item => taskId ? item.task_id === taskId : item.checksum === active.record.hash);
      if (task?.completed_at) {
        if (/fail|timeout|error/i.test(task.status || '')) throw new Error(`MobSF 异步分析失败：${text(task.status)}`);
        return;
      }
      if (!task && !taskId) return;
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => { clearTimeout(timer); reject(new Error('已取消等待')); };
        const timer = setTimeout(() => { active.controller.signal.removeEventListener('abort', onAbort); resolve(); }, this.options.pollMs || 2000);
        active.controller.signal.addEventListener('abort', onAbort, { once: true });
      });
    }
    throw new Error('MobSF 分析等待超过 20 分钟，请查看服务状态后重试。');
  }
  private async poll(active: Active) {
    if (active.polling || active.controller.signal.aborted || this.current !== active) return;
    active.polling = true;
    try {
      const data = await this.json(active.config, 'scan_logs', { hash: active.record.hash! }, active.controller.signal, 'POST', 8000);
      if (this.current !== active || active.controller.signal.aborted || active.record.phase !== 'scanning') return;
      for (const entry of Array.isArray(data.logs) ? data.logs : []) {
        const line = typeof entry === 'string' ? entry : [entry.timestamp, entry.status, entry.exception].filter(Boolean).join(' · ');
        if (!line || active.seen.has(line)) continue;
        active.seen.add(line); this.log(active, line);
      }
      this.publish(active);
    } catch { /* A delayed log endpoint must not terminate the main scan request. */ }
    finally { active.polling = false; }
  }
  private async json(config: SecurityConfig, endpoint: string, values?: Record<string, string> | FormData, signal?: AbortSignal, method = 'POST', timeout?: number): Promise<any> {
    const body = values instanceof FormData ? values : values ? new URLSearchParams(values) : undefined;
    const response = await this.request(config, endpoint, body, signal, method, timeout);
    const raw = (await this.bytes(response, 100 * 1024 ** 2)).toString('utf8');
    let result; try { result = JSON.parse(raw); } catch { throw new Error('MobSF 返回了非 JSON 响应，请检查服务地址。'); }
    if (result?.error) throw new MobSFRequestError(text(result.error));
    return result;
  }
  private async bytes(response: Response, limit: number) {
    const reader = response.body?.getReader();
    if (!reader) throw new Error('MobSF 返回了空响应。');
    const chunks: Uint8Array[] = []; let length = 0;
    try {
      while (true) {
        const { value, done } = await reader.read(); if (done) break;
        length += value.length;
        if (length > limit) { await reader.cancel(); throw new Error(`MobSF 响应超过 ${limit / 1024 ** 2} MB，无法载入。`); }
        chunks.push(value);
      }
      return Buffer.concat(chunks, length);
    } catch (error: any) {
      if (['AbortError', 'TimeoutError'].includes(error.name)) throw new Error('MobSF 响应读取超时或已取消，请检查服务状态。');
      throw error;
    } finally { reader.releaseLock(); }
  }
  private async request(config: SecurityConfig, endpoint: string, body?: BodyInit, signal?: AbortSignal, method = 'POST', timeout = this.options.requestTimeout || 15000) {
    try {
      const response = await this.fetcher(`${config.baseUrl}/api/v1/${endpoint}`, { method, body, redirect: 'error', headers: { Authorization: config.apiKey }, signal: AbortSignal.any([AbortSignal.timeout(timeout), ...(signal ? [signal] : [])]) });
      if (!response.ok) {
        const message = response.status === 401 || response.status === 403 ? 'MobSF API Key 验证失败，请检查连接配置。' : `MobSF 请求失败（HTTP ${response.status}）。`;
        await response.body?.cancel(); throw new MobSFRequestError(message, response.status);
      }
      return response;
    } catch (error: any) {
      if (error instanceof MobSFRequestError) throw error;
      if (signal?.aborted) throw error;
      throw new Error(error.name === 'TimeoutError' ? 'MobSF 请求超时，请检查服务状态。' : '无法连接 MobSF，请确认服务已启动、地址可访问。');
    }
  }
  private record(id: string) { const record = this.records.get(id); if (!validId(id) || !record) throw new Error('安全扫描记录不存在。'); return record; }
  private folder(id: string) { this.record(id); return path.join(this.directory, id); }
  private clean(active: Active, value: string) { return String(value).split(active.config.apiKey).join('***').slice(0, 6000); }
  private log(active: Active, line: string) { fs.appendFileSync(path.join(this.folder(active.record.id), 'execution.log'), this.clean(active, line).replace(/\x1b\[[0-9;]*m/g, '') + '\n'); }
  private save(record: SecurityScan) { const file = path.join(this.directory, record.id, 'session.json'); atomicWrite(file, JSON.stringify(record)); }
  private publish(active: Active) { this.save(active.record); this.notify(this.read(active.record.id)); }
  private html(record: SecurityScan, findings: SecurityFinding[]) {
    const title = 'APK 安全扫描报告';
    const riskLabel = (level: SecuritySeverity) => securitySeverityLabels[level];
    const rows = findings.map(item => {
      const zh = chineseMobSF(item);
      const evidence = (zh?.evidence.length ? zh.evidence : item.evidence).join('\n');
      const references = (zh?.references.length ? zh.references : item.references).join('\n');
      return `<article><h3>${escape(riskLabel(item.severity))} · ${escape(zh?.title || item.title)}</h3><p>${escape(item.category)}</p><pre>${escape(zh?.original || item.description || zh?.summary || '')}</pre>${evidence ? `<pre>${escape(evidence)}</pre>` : ''}${references ? `<pre>${escape(references)}</pre>` : ''}</article>`;
    }).join('');
    const summary = `<p>${escape(record.fileName)} · ${escape(record.packageName)} · ${escape(record.versionName)}</p><p>APK MD5：${escape(record.hash)} · 开始时间：${escape(record.startedAt)}</p><p>以下为 MobSF 静态分析发现项。敏感权限、特征匹配与疑似密钥需结合业务确认；完整原始结果保存在 JSON 和 MobSF PDF 报告中。</p>`;
    const totals = Object.entries(record.counts).map(([key, count]) => `${riskLabel(key as SecuritySeverity)} ${count}`).join(' · ');
    const staticResults = record.staticError ? `<p>MobSF 静态分析失败。${escape(record.staticError)}</p>` : `<p>${totals}</p>${rows || '<p>报告中没有告警。</p>'}`;
    return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${title}</title><style>body{font:14px/1.8 'Microsoft YaHei',sans-serif;max-width:1080px;margin:40px auto;padding:20px;color:#44384d}h1{color:#7354d8}article{border:1px solid #e9e0f2;padding:18px;margin:15px 0;border-radius:8px}pre{white-space:pre-wrap;overflow-wrap:anywhere}h3{margin:0}p{color:#80698e}</style><h1>${title}</h1>${summary}${record.reportWarning ? `<p>${escape(record.reportWarning)}</p>` : ''}${staticResults}</html>`;
  }
}
