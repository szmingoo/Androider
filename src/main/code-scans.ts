import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicWrite } from './atomic-write';
import { redact } from './domain';
import { assertDocker, assertService, codeScanTimeout, dockerModel, findScannerImage, localDocker, OcrConfiguration, removeScannerContainer, runScannerContainer, runServiceScan, ScannerImages, serviceHealthy, testScannerModel } from './code-scan-docker';
import { GitLabConfiguration, normalizeCodeScanInput, resolveGitLabTarget } from './gitlab';
import { activeCodeScan, codeScanLabels, type CodeScanInput, type CodeScanKind, type CodeScanReport, type CodeScanRow, type OcrSettings } from '../shared/code-scan';
import type { WorkspaceModel } from '../shared/model-config';

type StoredScan = CodeScanRow & { report?: CodeScanReport; runner?: OcrSettings };
type Running = { controller: AbortController; done: Promise<void> };
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/;

export class CodeScans {
  readonly gitlab: GitLabConfiguration;
  readonly ocr: OcrConfiguration;
  private images: ScannerImages;
  private directory: string;
  private records = new Map<string, StoredScan>();
  private running = new Map<string, Running>();

  constructor(directory: string, source: string, private textModel: () => WorkspaceModel | undefined) {
    this.gitlab = new GitLabConfiguration(directory);
    this.ocr = new OcrConfiguration(directory);
    this.images = new ScannerImages(source);
    this.directory = path.join(directory, 'code-scans');
    fs.mkdirSync(this.directory, { recursive: true });
    for (const file of fs.readdirSync(this.directory)) {
      const id = file.replace(/\.json$/, '');
      if (!file.endsWith('.json') || !uuid.test(id)) continue;
      try {
        const row = JSON.parse(fs.readFileSync(this.file(id), 'utf8')) as StoredScan;
        if (row.id === id && Object.hasOwn(codeScanLabels, row.input.kind)) this.records.set(id, row);
      } catch { /* An unreadable record remains on disk. */ }
    }
  }

  async reconcile() {
    await Promise.allSettled([...this.records.values()].filter(row => activeCodeScan(row.status) || row.cleanupError).map(row => this.clean(row)));
  }

  private file(id: string) { return path.join(this.directory, `${id}.json`); }
  private get(id: string) {
    const row = this.records.get(id);
    if (!row) throw new Error('找不到这条代码扫描记录。');
    return row;
  }

  private persist(row: StoredScan) {
    atomicWrite(this.file(row.id), JSON.stringify(row, null, 2));
    this.records.set(row.id, row);
    return row;
  }

  private update(id: string, fields: Partial<StoredScan>) { return this.persist({ ...this.get(id), ...fields }); }

  async environment() {
    const config = this.ocr.state();
    const textModel = this.textModel();
    let ocrError: string | undefined;
    let ocrModelUrl: string | undefined;
    if (textModel?.model) {
      try { ocrModelUrl = dockerModel(textModel, config).url; }
      catch (error) { ocrError = (error as Error).message; }
    }
    const local = assertDocker(localDocker).then(() => true, () => false);
    const service = config.location === 'service';
    const engineReady = service ? serviceHealthy(config)
      : (config.location === 'local' ? local : assertDocker(config).then(() => true, () => false));
    const ocr = service ? engineReady
      : engineReady.then(ready => ready ? findScannerImage('review', config) : undefined);
    const staticScanner = service ? engineReady
      : local.then(ready => ready ? findScannerImage('security', localDocker) : undefined);
    const [docker, ocrReady, staticReady] = await Promise.all([local, ocr, staticScanner]);
    return { docker, ocr: Boolean(ocrReady), staticScanner: Boolean(staticReady), ocrImage: service ? 'HTTP 服务' : ocrReady,
      ocrError, ocrModelUrl, service,
      model: textModel?.model || '', deploying: this.images.deploying, gitlab: this.gitlab.state().hasToken };
  }

  async testOcr(config: OcrSettings) {
    if (config.location === 'service') {
      await assertService(config);
      const textModel = this.textModel();
      if (!textModel?.model) return '扫描服务已连接。请先在模型配置中保存文本模型，检查任务会使用它。';
      return `扫描服务 ${config.serviceUrl} 已连接，文本模型 ${textModel.model} 已配置。`;
    }
    await assertDocker(config);
    const image = await findScannerImage('review', config);
    if (!image) throw new Error('找不到兼容的 OCR 镜像。');
    const textModel = this.textModel();
    if (!textModel?.baseUrl || !textModel.model) return `Docker 已连接，找到 OCR 镜像 ${image}。请先在模型配置中保存文本模型后测试连通性。`;
    await testScannerModel(config, image, dockerModel(textModel, config));
    return `Docker、OCR 镜像 ${image} 和模型连接均通过。`;
  }

  async deployOcr(config: OcrSettings) {
    if (config.location !== 'local') throw new Error('部署 OCR 时请选择本地。');
    const image = await this.images.deploy(config);
    return this.ocr.save({ ...config, image });
  }

  /** 本机一键部署 all-in-one 扫描服务，自动切换到 HTTP 服务模式并保存地址与令牌。 */
  async deployService() {
    return this.ocr.save(await this.images.deployService());
  }

  list(kind: CodeScanKind) {
    if (!Object.hasOwn(codeScanLabels, kind)) throw new Error('代码扫描类型无效。');
    return [...this.records.values()].filter(row => row.input.kind === kind)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(publicScan);
  }

  create(input: CodeScanInput) {
    const validated = normalizeCodeScanInput(input);
    return publicScan(this.persist({ id: randomUUID(), input: validated, status: 'draft', createdAt: now(), hasReport: false }));
  }

  start(id: string) {
    const previous = this.get(id);
    if (previous.cleanupError) throw new Error('请先完成上次任务的工作区清理。');
    if (activeCodeScan(previous.status)) throw new Error('此任务正在运行。');
    const { input } = previous;
    if ([...this.records.values()].some(row => activeCodeScan(row.status) && row.input.kind === input.kind &&
      (input.kind === 'review' || (row.input.url === input.url && 'branch' in row.input && row.input.branch === input.branch)))) {
      throw new Error('已有同类目标正在扫描，请等待完成。');
    }
    const credentials = this.gitlab.current();
    const ocrConfig = this.ocr.state();
    // HTTP 服务模式下三种检查共用同一个服务；其余情况只有代码审查走 OCR 配置，静态扫描用本机 Docker。
    const runner = input.kind === 'review' || ocrConfig.location === 'service' ? ocrConfig : localDocker;
    const model = dockerModel(this.textModel(), runner);
    const start = { status: 'pulling', startedAt: now(), runner, model: model.name } as const;
    const row = previous.status === 'draft' ? this.update(id, start) : this.persist({
      id: randomUUID(), input, createdAt: now(), hasReport: false, ...start
    });
    const controller = new AbortController();
    const done = this.execute(row, runner, credentials, model, controller.signal).catch(error => {
      // A disk failure during a status update must still leave the working container recoverable.
      console.error('无法保存代码扫描状态。', (error as NodeJS.ErrnoException).code || 'WRITE_FAILED');
    }).finally(() => { this.running.delete(row.id); });
    this.running.set(row.id, { controller, done });
    return publicScan(row);
  }

  private async execute(row: StoredScan, runner: OcrSettings, credentials: ReturnType<GitLabConfiguration['current']>,
    model: ReturnType<typeof dockerModel>, signal: AbortSignal) {
    const { id, input } = row;
    const secrets = [credentials.token, model.key === 'no-auth' ? '' : model.key].filter(Boolean);
    let report: CodeScanReport | undefined;
    let error: string | undefined;
    try {
      const target = await resolveGitLabTarget(input, credentials, signal);
      signal.throwIfAborted();
      this.update(id, { targetUrl: target.url, title: redact(target.title, secrets), headSha: target.headSha, baseSha: target.baseSha });
      const service = runner.location === 'service';
      const image = service ? 'http-service' : await this.images.ensure(input.kind, runner);
      signal.throwIfAborted();
      const env = {
        REVIEW_CLONE_URL: target.cloneUrl, REVIEW_BASE_SHA: target.baseSha, REVIEW_HEAD_SHA: target.headSha,
        REVIEW_MR_IID: target.iid || '', REVIEW_MODE: target.iid ? 'mr' : 'commit', REVIEW_GITLAB_TOKEN: credentials.token,
        REVIEW_MODEL_URL: model.url, REVIEW_MODEL_NAME: model.name, REVIEW_MODEL_KEY: model.key,
        REVIEW_TIMEOUT: String(codeScanTimeout), REVIEW_WATCH_WORKER: '1',
        ...(input.kind !== 'review' ? { SCAN_KIND: input.kind, SCAN_BRANCH: input.branch } : {})
      };
      const onScan = () => { if (!signal.aborted) this.update(id, { status: 'scanning' }); };
      const output = service
        ? await runServiceScan(id, runner, input.kind, env, signal, onScan)
        : await runScannerContainer(id, runner, image, env, signal, onScan);
      if (output.result) report = normalizeReport(input.kind, output.result, secrets);
      if (output.error) error = redact(output.error, secrets).slice(0, 600);
      if (!report && !error) error = '扫描容器未生成可用报告。';
    } catch (failure) {
      if (!signal.aborted) error = redact((failure as Error).message, secrets).slice(0, 600);
    } finally {
      // Keep the report independently of Docker so a cleanup retry never loses it.
      try { this.update(id, { status: 'cleaning', report, hasReport: Boolean(report), error }); }
      finally { await this.clean(this.get(id), signal.aborted); }
    }
  }

  private async clean(row: StoredScan, stopped = false) {
    let cleanupError: string | undefined;
    if (row.runner && row.runner.location !== 'service') {
      try { await removeScannerContainer(row.id, row.runner); }
      catch { cleanupError = '无法确认临时容器和代码卷已删除。请确认对应的 Docker 在线后重试清理。'; }
    }
    const interrupted = activeCodeScan(row.status) && !row.report && !row.error && row.status !== 'cleaning' && row.status !== 'stopping';
    const wasStopped = stopped || row.status === 'stopping' || (row.status === 'cleaning' && !row.error && !row.report);
    this.update(row.id, {
      status: row.report?.status || (activeCodeScan(row.status) ? (wasStopped ? 'stopped' : 'failed') : row.status),
      error: row.error || (interrupted ? '上次任务因程序退出中断。' : undefined), cleanupError,
      runner: cleanupError ? row.runner : undefined, finishedAt: row.finishedAt || now()
    });
  }

  async retryCleanup(id: string) {
    const row = this.get(id);
    if (!row.cleanupError || this.running.has(id)) throw new Error('此任务当前无需重试清理。');
    this.update(id, { cleanupError: undefined, status: 'cleaning' });
    await this.clean(row);
    if (this.get(id).cleanupError) throw new Error(this.get(id).cleanupError);
  }

  async stop(id: string) {
    const running = this.running.get(id);
    if (!running || !['pulling', 'scanning'].includes(this.get(id).status)) throw new Error('此任务当前无法停止。');
    this.update(id, { status: 'stopping' });
    running.controller.abort();
  }

  delete(id: string) {
    const row = this.get(id);
    if (activeCodeScan(row.status) || row.cleanupError) throw new Error('请等待运行或清理完成后再删除记录。');
    fs.rmSync(this.file(id), { force: true });
    this.records.delete(id);
  }

  target(id: string) { const row = this.get(id); return row.targetUrl || row.input.url; }
  report(id: string) {
    const row = this.get(id);
    if (!row.report) throw new Error('此任务尚无可用报告。');
    return { row: publicScan(row), report: row.report };
  }

  async close() {
    for (const task of this.running.values()) task.controller.abort();
    await Promise.allSettled([...this.running.values()].map(task => task.done));
  }
}

function now() { return new Date().toISOString(); }
function publicScan({ report, runner, ...row }: StoredScan): CodeScanRow { return row; }

const asObject = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const asArray = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const count = (value: unknown): number | undefined => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

export function normalizeReport(kind: CodeScanKind, data: unknown, secrets: string[]): CodeScanReport {
  const raw = asObject(data);
  const review = kind === 'review';
  const status = raw.status;
  if (status !== 'completed' && status !== 'partial' && status !== 'failed' && status !== 'skipped') throw new Error('扫描报告的完成状态无效。');
  const text = (value: unknown, max = 800) => typeof value === 'string' ? redact(value, secrets).replaceAll('\0', '').slice(0, max) : '';
  const findings = asArray(raw.findings).slice(0, 200).map(asObject).map(hit => ({
    path: text(hit.path, 1024), line: count(review ? hit.start_line : hit.line) || null, endLine: count(hit.end_line) || null,
    severity: text(hit.severity, 20), category: text(review ? hit.category : hit.rule, 350),
    message: text(review ? hit.content : hit.message, 2000), suggestion: text(hit.suggestion, 2000)
  }));
  const notes = asArray(raw.notes).slice(0, 20).map(note => text(note));
  if (review) {
    if (raw.truncated) notes.push('报告保留前 100 条审查发现。');
    const uncovered = count(raw.failed_files);
    if (uncovered) notes.push(`${uncovered} 个文件未完成审查。`);
    if (raw.impact_status && !['complete', 'completed', 'success'].includes(String(raw.impact_status))) notes.push('变更影响分析覆盖不完整。');
    if (raw.impact_source === 'diff') notes.push('变更影响分析由差异恢复流程补充。');
  }
  const checks = asArray(raw.checks).slice(0, 10).map(asObject).map(check => ({
    name: text(check.name), files: count(check.files) || 0, hits: count(check.hits) || 0, complete: check.complete === true
  }));
  const explanations = Object.entries(asObject(raw.interpretations)).slice(0, 200).map(([rule, value]) => {
    const explanation = asObject(value);
    return { rule: text(rule, 350), title: text(explanation.标题), impact: text(explanation.影响),
      suggestion: text(explanation.建议), verification: text(explanation.验证) };
  });
  return {
    status, findings, files: count(review ? raw.reviewed_files : raw.file_count), total: count(raw.total) ?? findings.length,
    summary: text(review ? raw.impact : raw.summary, 50000), tools: review ? 'Open Code Review' : text(raw.tools), notes, checks, explanations
  };
}
