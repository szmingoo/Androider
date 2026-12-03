import { fork, execFile, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { mkdir, readFile, lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { atomicWrite } from './atomic-write';
import { redact } from './domain';
import { maxRegressionYamlBytes, minioStorage } from './minio-config';
import { validateRegressionYaml } from './regression-yaml';
import { captureRegressionImage, RegressionRecorder } from './regression-recorder';
import type { Device, Settings } from '../shared/types';
import type { MinioConfig, RegressionInput, RegressionRecording, RegressionRow, RegressionRun, RegressionState, RegressionStep } from '../shared/regression';

type ObjectReference = { endpoint: string; bucket: string; key: string; digest: string };
type SavedRun = RegressionRun & { reportPath?: string };
type Recording = Omit<RegressionRow, 'revision' | 'runs'> & {
  folder: string;
  recordingHash?: string;
  reference?: ObjectReference;
  runs: SavedRun[];
};
type Workspace = { rows: Recording[] };
type PreviousRecording = Omit<Recording, 'status'> & { status: Recording['status'] | 'recording' | 'cancelled' };
type Running = { row: Recording; run: SavedRun; cancelled: boolean; child?: ChildProcess; done?: Promise<void> };

const hash = (content: string) => createHash('sha256').update(content).digest('hex');
const noFile = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
function recordingName(value: string) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 100) throw new Error('请填写 1–100 个字符的脚本名称。');
  return value.trim();
}
const within = (root: string, file: string) => {
  const relative = path.relative(root, file);
  return relative.length > 0 && !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative);
};

export class Regressions {
  private root: string;
  private file: string;
  private data: Workspace = { rows: [] };
  private scanning = false;
  private uploading = new Set<string>();
  private active?: Running;
  private recording?: { details: RegressionRecording; recorder: RegressionRecorder; starting: boolean };
  private closed = false;
  private timer: NodeJS.Timeout;
  private readonly recordingDirectory: string;

  constructor(directory: string, private options: {
    adbPath: string;
    workerPath: string;
    storage: () => MinioConfig;
    settings: () => Settings;
    notify: (state: RegressionState) => void;
  }) {
    this.root = path.join(directory, 'regression');
    this.file = path.join(this.root, 'recordings.json');
    this.recordingDirectory = path.join(this.root, 'inbox');
    fs.mkdirSync(this.recordingDirectory, { recursive: true });
    let savedRows: PreviousRecording[] = [];
    try { savedRows = JSON.parse(fs.readFileSync(this.file, 'utf8')).rows; }
    catch (error) { if (!noFile(error)) throw new Error('无法读取录制回放记录。请检查 ' + this.file); }
    if (!Array.isArray(savedRows)) throw new Error('录制回放记录格式无效。');
    this.data.rows = savedRows.filter((row): row is Recording => row.status !== 'recording' && row.status !== 'cancelled');
    let interrupted = savedRows.length !== this.data.rows.length;
    for (const row of this.data.rows) {
      for (const run of row.runs) {
        if (run.status === 'running') {
          Object.assign(run, { status: 'failed', message: '上次回放因 Androider 退出而中断。', finishedAt: new Date().toISOString() });
          interrupted = true;
        }
      }
    }
    if (interrupted) this.persist();
    this.timer = setInterval(() => void this.reconcile().catch(() => undefined), 1200);
    this.timer.unref();
  }

  state(): RegressionState {
    return {
      activeRecording: this.recording && !this.recording.starting ? this.recording.details : undefined,
      rows: this.data.rows.map(row => ({
        id: row.id, name: row.name, createdAt: row.createdAt, recordingDevice: row.recordingDevice, recordingPackage: row.recordingPackage,
        status: row.status, error: row.error, revision: row.reference?.key,
        runs: row.runs.map(({ reportPath, ...run }) => ({ ...run, report: Boolean(reportPath) }))
      }))
    };
  }

  isUsingDevice(device: Device) {
    const ids = [device.id, ...(device.aliases ?? [])];
    return Boolean((this.active && ids.includes(this.active.run.deviceId))
      || (this.recording && ids.includes(this.recording.details.recordingDevice)));
  }

  private row(id: string) {
    const row = this.data.rows.find(item => item.id === id);
    if (!row) throw new Error('找不到这条录制回放记录。');
    return row;
  }

  private persist() { atomicWrite(this.file, JSON.stringify(this.data)); }
  private publish() { this.options.notify(this.state()); }
  private checkpoint() { this.persist(); this.publish(); }
  private error(error: unknown) {
    const config = this.options.storage();
    return redact(String((error as Error)?.message || error), [config.secretKey, this.options.settings().model.apiKey]).slice(0, 1600);
  }

  async record(device: Device, packageName: string) {
    if (this.recording) throw new Error('有一条回归脚本正在录制。');
    const details: RegressionRecording = {
      id: randomUUID(), createdAt: new Date().toISOString(), recordingDevice: device.id, recordingPackage: packageName
    };
    const recorder = new RegressionRecorder(this.options.adbPath, device.id);
    const session = { details, recorder, starting: true };
    this.recording = session;
    try {
      await recorder.launch(packageName);
      if (this.closed) throw new Error('录制已结束。');
      session.starting = false;
    } catch (error) {
      this.recording = undefined;
      await recorder.close().catch(() => undefined);
      throw error;
    }
    this.publish();
    return details;
  }

  private currentRecording(id: string) {
    if (!this.recording || this.recording.starting || this.recording.details.id !== id) throw new Error('录制已结束。');
    return this.recording;
  }

  frame(id: string) { return this.currentRecording(id).recorder.frame(); }
  input(id: string, input: RegressionInput) { return this.currentRecording(id).recorder.input(input); }

  async finishRecording(id: string, name: string) {
    const session = this.currentRecording(id);
    const { details, recorder } = session;
    const scriptName = recordingName(name);
    const yaml = recorder.yaml(scriptName, details.recordingPackage);
    validateRegressionYaml(yaml);
    const folder = path.join(this.recordingDirectory, id);
    const file = path.join(folder, 'recording.yaml');
    const row: Recording = { ...details, name: scriptName, folder, status: 'uploading', recordingHash: hash(yaml), runs: [] };
    try {
      fs.mkdirSync(folder, { recursive: true });
      atomicWrite(file, yaml);
      this.data.rows.unshift(row);
      this.persist();
    } catch (error) {
      this.data.rows = this.data.rows.filter(item => item !== row);
      try { fs.rmSync(file, { force: true }); fs.rmdirSync(folder); }
      catch { /* No entry is published when the save fails. */ }
      throw error;
    }
    this.recording = undefined;
    this.publish();
    await recorder.close().catch(() => undefined);
    void this.reconcile().catch(() => undefined);
  }

  async cancelRecording(id: string) {
    const { recorder } = this.currentRecording(id);
    recorder.assertIdle();
    this.recording = undefined;
    this.publish();
    await recorder.close().catch(() => undefined);
  }

  async reconcile() {
    if (this.closed || this.scanning) return;
    this.scanning = true;
    try {
      for (const row of this.data.rows.filter(item => item.status === 'uploading')) {
        try { await this.uploadRecording(row); }
        catch (error) {
          Object.assign(row, { status: 'failed', error: this.error(error) });
          this.checkpoint();
        }
      }
    } finally { this.scanning = false; }
  }

  private async uploadRecording(row: Recording) {
    if (this.uploading.has(row.id)) return;
    if (row.status !== 'uploading' || !row.recordingHash) throw new Error('未找到 Androider 生成的录制文件。');
    this.uploading.add(row.id);
    try {
      const yaml = await this.readRecording(row.folder, path.join(row.folder, 'recording.yaml'), maxRegressionYamlBytes);
      if (hash(yaml) !== row.recordingHash) throw new Error('本地 YAML 与原始录制不一致。');
      validateRegressionYaml(yaml);
      const storage = minioStorage(this.options.storage());
      const key = [storage.config.prefix, row.id, 'original.yaml'].filter(Boolean).join('/');
      await storage.upload(key, yaml);
      const reference = { endpoint: storage.config.endpoint, bucket: storage.config.bucket, key, digest: row.recordingHash };
      this.replaceReference(row, reference);
    } finally { this.uploading.delete(row.id); }
  }

  private async readRecording(folder: string, file: string, limit: number) {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.size > limit || !within(await realpath(folder), await realpath(file))) throw new Error('录制文件无效或超过允许大小。');
    const contents = await readFile(file);
    if (contents.length > limit) throw new Error('录制文件超过允许大小。');
    return contents.toString('utf8');
  }

  async retryUpload(id: string) {
    const row = this.row(id);
    if (row.status !== 'failed' || !row.recordingHash) throw new Error('只有已完成并上传失败的录制可以重试。');
    Object.assign(row, { status: 'uploading', error: undefined });
    this.checkpoint();
    await this.reconcile();
  }

  private reference(row: Recording) {
    if (row.status !== 'ready' || !row.reference) throw new Error('该脚本尚未同步到 MinIO。');
    return row.reference;
  }

  private boundStorage(reference: ObjectReference) {
    const storage = minioStorage(this.options.storage());
    if (storage.config.endpoint !== reference.endpoint || storage.config.bucket !== reference.bucket) {
      throw new Error('这条脚本保存在另一个 MinIO 服务或存储桶。请切换到对应的 MinIO 连接。');
    }
    return storage;
  }

  private async download(reference: ObjectReference) {
    const yaml = await this.boundStorage(reference).download(reference.key);
    if (hash(yaml) !== reference.digest) throw new Error('MinIO 中的脚本与 Androider 保存的版本不一致。');
    return yaml;
  }

  async yaml(id: string) {
    const reference = this.reference(this.row(id));
    return { yaml: await this.download(reference), revision: reference.key };
  }

  delete(id: string) {
    const row = this.row(id);
    if (this.active?.row === row || this.uploading.has(id) || row.status === 'uploading') {
      throw new Error('脚本正在同步或回放，请等待完成后删除。');
    }
    const previous = this.data.rows;
    this.data.rows = previous.filter(item => item !== row);
    try { this.persist(); } catch (error) { this.data.rows = previous; throw error; }
    this.publish();
  }

  rename(id: string, name: string) {
    const row = this.row(id);
    const previous = row.name;
    row.name = recordingName(name);
    try { this.checkpoint(); } catch (error) { row.name = previous; throw error; }
    return this.state().rows.find(item => item.id === id)!;
  }

  private replaceReference(row: Recording, reference: ObjectReference) {
    const previous = { reference: row.reference, status: row.status };
    Object.assign(row, { reference, status: 'ready' });
    try { this.checkpoint(); } catch (error) { Object.assign(row, previous); throw error; }
  }

  async save(id: string, yaml: string, revision: string) {
    const row = this.row(id);
    const previous = this.reference(row);
    if (previous.key !== revision || this.uploading.has(id)) throw new Error('该脚本版本已更新，请重新打开后再编辑。');
    validateRegressionYaml(yaml);
    const digest = hash(yaml);
    if (digest === previous.digest) return this.state().rows.find(item => item.id === id)!;
    this.uploading.add(id);
    try {
      const key = path.posix.join(path.posix.dirname(previous.key), randomUUID() + '.yaml');
      await this.boundStorage(previous).upload(key, yaml);
      this.replaceReference(row, { ...previous, key, digest });
      return this.state().rows.find(item => item.id === id)!;
    } finally { this.uploading.delete(id); }
  }

  run(id: string, device: Device, packageName: string) {
    if (this.active) throw new Error('已有录制回放正在运行。');
    if (this.uploading.has(id)) throw new Error('脚本正在同步，请稍后运行。');
    const row = this.row(id);
    const reference = this.reference(row);
    const run: SavedRun = {
      id: randomUUID(), deviceId: device.id, packageName, startedAt: new Date().toISOString(),
      status: 'running', message: '正在从 MinIO 下载脚本…', revision: reference.key, steps: []
    };
    const active: Running = { row, run, cancelled: false };
    this.active = active;
    row.runs.unshift(run);
    try { this.checkpoint(); }
    catch (error) { row.runs.shift(); this.active = undefined; throw error; }
    active.done = this.execute(active, reference, structuredClone(this.options.settings()));
    return run.id;
  }

  replayFrame(id: string, runId: string) {
    const run = this.row(id).runs.find(item => item.id === runId);
    if (!run) throw new Error('找不到这次回放。');
    return captureRegressionImage(this.options.adbPath, run.deviceId);
  }

  private async execute(active: Running, reference: ObjectReference, settings: Settings) {
    const { row, run } = active;
    try {
      const yaml = await this.download(reference);
      if (active.cancelled) return;
      const validated = validateRegressionYaml(yaml, run.packageName);
      const reportDir = path.join(this.root, 'reports', run.id);
      await mkdir(reportDir, { recursive: true });
      if (active.cancelled) return;
      run.message = '正在连接 MuMu 实例…';
      this.publish();
      const child = fork(this.options.workerPath, [], { execPath: process.execPath, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, cwd: reportDir, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true });
      active.child = child;
      await new Promise<void>((resolve, reject) => {
        let result: { status: string; error?: string; report?: string } | undefined;
        let steps: RegressionStep[] = [];
        let timedOut = false;
        const timer = setTimeout(() => { timedOut = true; this.kill(child); }, settings.caseTimeout * 1000);
        child.on('message', (message: any) => {
          if (message.type === 'result') result = message;
          if (message.type === 'regression-steps') steps = message.steps;
          if (message.type === 'progress') { run.message = this.error(message.progress.message); this.publish(); }
        });
        child.once('error', reject);
        child.once('close', () => {
          clearTimeout(timer);
          run.steps = steps;
          if (result?.report && within(reportDir, result.report) && fs.existsSync(result.report)) run.reportPath = result.report;
          if (active.cancelled) return resolve();
          if (timedOut) return reject(new Error('回放超过 ' + settings.caseTimeout + ' 秒。'));
          if (!result) return reject(new Error('回放进程异常退出。'));
          if (result.status !== 'passed') return reject(new Error(result.error || '脚本回放失败。'));
          resolve();
        });
        child.send({ testCase: { id: 0, name: row.name, steps: '', expected: '' }, settings, deviceId: run.deviceId,
          adbPath: this.options.adbPath, reportDir, yaml: validated.playback, yamlLaunch: validated.launch }, error => { if (error) reject(error); });
      });
      if (!active.cancelled) Object.assign(run, { status: 'passed', message: '回放通过。' });
    } catch (error) {
      if (!active.cancelled) Object.assign(run, { status: 'failed', message: this.error(error) });
    } finally {
      if (active.cancelled) Object.assign(run, { status: 'cancelled', message: '已停止回放。' });
      run.finishedAt = new Date().toISOString();
      this.active = undefined;
      try { this.checkpoint(); } catch { run.message += ' 运行记录暂时无法保存。'; this.publish(); }
    }
  }

  private kill(child: ChildProcess) {
    if (!child.pid || child.exitCode !== null) return;
    if (process.platform === 'win32') execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => undefined);
    else child.kill('SIGKILL');
  }

  async stop(runId?: string) {
    if (!this.active || (runId !== undefined && this.active.run.id !== runId)) return;
    this.active.cancelled = true;
    if (this.active.child) this.kill(this.active.child);
    await this.active.done;
  }

  report(id: string, runId: string) {
    const run = this.row(id).runs.find(item => item.id === runId);
    const reportDir = path.join(this.root, 'reports', runId);
    if (!run?.reportPath || !within(reportDir, run.reportPath) || !fs.existsSync(run.reportPath)) throw new Error('Midscene 详细报告不存在。');
    return run.reportPath;
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    return Promise.all([this.stop(), this.recording?.recorder.close().catch(() => undefined)]).then(() => undefined);
  }
}
