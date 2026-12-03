import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { mkdtemp, open, readFile, rename, rm, stat, type FileHandle } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { apkChangeLabel, type ApkDiffFile, type ApkDiffInput, type ApkDiffReport, type ApkMethodChange, type ApkMethodEvidence } from '../shared/apk-diff';
import { compareCode } from '../shared/apk-diff-code';

const inputs: Record<ApkDiffInput, string> = { baseline: '.apk', target: '.apk', baselineMapping: '.txt', targetMapping: '.txt' };
const libraries = ['dexlib2.jar', 'baksmali.jar', 'smali-util.jar', 'jadx.jar'];
type SelectedFile = ApkDiffFile & { path: string; modified: number };
type IndexedMethod = ApkMethodChange & { offset: number; length: number };
type StoredReport = { report: ApkDiffReport; records: IndexedMethod[]; directory: string; before: SelectedFile; after: SelectedFile };

function inputExtension(input: ApkDiffInput) {
  if (!Object.hasOwn(inputs, input)) throw new Error('无法识别 APK 对比文件类型。');
  return inputs[input];
}

function discard(directory: string) {
  return rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
}

export class ApkDiff {
  private selections: Partial<Record<ApkDiffInput, SelectedFile>> = {};
  private current?: StoredReport;
  private comparing?: AbortController;
  private decompiling?: AbortController;
  private exporting = false;
  private closed = false;

  constructor(private runtime: string) {}

  state() {
    const selection: Partial<Record<ApkDiffInput, ApkDiffFile>> = {};
    for (const input of Object.keys(inputs) as ApkDiffInput[]) {
      const file = this.selections[input];
      if (file) selection[input] = { name: file.name, bytes: file.bytes };
    }
    return { selection, report: this.current?.report };
  }

  async select(input: ApkDiffInput, file: string): Promise<ApkDiffFile> {
    this.assertEditable();
    const extension = inputExtension(input);
    if (path.extname(file).toLowerCase() !== extension) throw new Error(`请选择 ${extension} 文件。`);
    const info = await stat(file);
    if (!info.isFile() || info.size === 0) throw new Error('所选文件为空或无法读取。');
    if (info.size > (extension === '.apk' ? 1024 : 64) * 1024 * 1024) throw new Error(`所选 ${extension} 文件过大。`);
    this.assertEditable();
    const selection = { path: file, name: path.basename(file), bytes: info.size, modified: info.mtimeMs };
    this.selections[input] = selection;
    return { name: selection.name, bytes: selection.bytes };
  }

  clear(input: ApkDiffInput) {
    this.assertEditable();
    inputExtension(input);
    delete this.selections[input];
  }

  private assertEditable() {
    if (this.closed || this.comparing || this.exporting) throw new Error('请等待当前版本差异任务结束。');
  }

  private async verify(file: SelectedFile) {
    const info = await stat(file.path).catch(() => undefined);
    if (!info?.isFile() || info.size !== file.bytes || info.mtimeMs !== file.modified) {
      throw new Error(`文件 ${file.name} 已更改或移走，请重新选择。`);
    }
  }

  private async java(args: string[], signal: AbortSignal, cwd: string) {
    const exe = path.join(this.runtime, 'bin', 'java.exe');
    try { await stat(exe); }
    catch { throw new Error('APK 分析运行环境缺失，请重新构建或安装 Androider。'); }
    const lib = path.join(this.runtime, 'androider');
    const classpath = [lib, ...libraries.map(name => path.join(lib, name))].join(path.delimiter);
    await new Promise<void>((resolve, reject) => {
      execFile(exe, ['-Xmx1536m', '-Dfile.encoding=UTF-8', '-Dstderr.encoding=UTF-8', '-cp', classpath, 'ApkDiff', ...args],
        { cwd, signal, timeout: 240_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, _stdout, stderr) => {
          if (!error) return resolve();
          if (signal.aborted) return reject(new Error('已取消对比。'));
          if (error.killed) return reject(new Error('APK 分析超时，请尝试体积较小的 APK。'));
          reject(new Error(stderr.trim().slice(-1800) || 'APK 分析进程异常退出。'));
        });
    });
  }

  async compare(): Promise<ApkDiffReport> {
    this.assertEditable();
    const { baseline, target, baselineMapping, targetMapping } = this.selections;
    if (!baseline || !target) throw new Error('请选择基准 APK 和新版 APK。');
    if (Boolean(baselineMapping) !== Boolean(targetMapping)) throw new Error('使用混淆映射时，请同时为两版选择对应的 mapping.txt。');
    const controller = new AbortController();
    this.comparing = controller;
    let directory: string | undefined;
    try {
      const files = [baseline, target, baselineMapping, targetMapping].filter((file): file is SelectedFile => Boolean(file));
      await Promise.all(files.map(file => this.verify(file)));
      directory = await mkdtemp(path.join(os.tmpdir(), 'androider-apk-diff-'));
      await this.java(['compare', baseline.path, target.path, baselineMapping?.path ?? '', targetMapping?.path ?? '', directory], controller.signal, directory);
      await Promise.all(files.map(file => this.verify(file)));
      if (controller.signal.aborted) throw new Error('已取消对比。');
      const { methods, ...summary } = JSON.parse(await readFile(path.join(directory, 'report.json'), 'utf8')) as
        Omit<ApkDiffReport, 'id' | 'baseline' | 'target' | 'methods'> & { methods: IndexedMethod[] };
      if (controller.signal.aborted) throw new Error('已取消对比。');
      const report = {
        ...summary, id: randomUUID(), baseline: { name: baseline.name, bytes: baseline.bytes }, target: { name: target.name, bytes: target.bytes },
        methods: methods.map(({ offset, length, ...method }) => method)
      };
      const previous = this.current;
      this.current = { report, records: methods, directory, before: baseline, after: target };
      directory = undefined;
      if (previous) void discard(previous.directory);
      return report;
    } finally {
      if (directory) await discard(directory);
      this.comparing = undefined;
    }
  }

  cancel() { this.comparing?.abort(); }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.cancel();
    this.decompiling?.abort();
    if (this.current) await discard(this.current.directory);
  }

  private getReport(id: string) {
    if (!this.current || this.current.report.id !== id) throw new Error('找不到该差异报告，请重新对比。');
    return this.current;
  }

  async evidence(id: string, index: number, format: 'smali' | 'java'): Promise<ApkMethodEvidence> {
    const selected = this.getReport(id);
    const record = selected.records[index];
    if (!Number.isSafeInteger(index) || !record) throw new Error('找不到该方法。');
    if (format === 'smali') {
      const file = await open(path.join(selected.directory, 'methods.bin'), 'r');
      try { return await readEvidence(file, record); }
      finally { await file.close(); }
    }
    if (format !== 'java') throw new Error('无法识别代码查看格式。');
    this.decompiling?.abort();
    const controller = new AbortController();
    this.decompiling = controller;
    let directory: string | undefined;
    try {
      await Promise.all([this.verify(selected.before), this.verify(selected.after)]);
      directory = await mkdtemp(path.join(os.tmpdir(), 'androider-apk-source-'));
      const output = path.join(directory, 'source.json');
      await this.java(['source', selected.before.path, selected.after.path, record.baseline?.raw ?? '', record.target?.raw ?? '', output], controller.signal, directory);
      await Promise.all([this.verify(selected.before), this.verify(selected.after)]);
      return JSON.parse(await readFile(output, 'utf8')) as ApkMethodEvidence;
    } finally {
      if (directory) await discard(directory);
      if (this.decompiling === controller) this.decompiling = undefined;
    }
  }

  async export(id: string, destination: string) {
    this.assertEditable();
    const result = this.getReport(id);
    this.exporting = true;
    const temporary = `${destination}.${randomUUID()}.tmp`;
    try {
      await pipeline(htmlReport(result), fs.createWriteStream(temporary, { flags: 'wx' }));
      await rename(temporary, destination);
    } finally {
      this.exporting = false;
      await rm(temporary, { force: true }).catch(() => undefined);
    }
  }
}

async function readEvidence(file: FileHandle, method: IndexedMethod): Promise<ApkMethodEvidence> {
  const buffer = Buffer.alloc(method.length);
  let read = 0;
  while (read < buffer.length) {
    const { bytesRead } = await file.read(buffer, read, buffer.length - read, method.offset + read);
    if (!bytesRead) throw new Error('差异报告的代码证据读取不完整。');
    read += bytesRead;
  }
  return JSON.parse(buffer.toString('utf8'));
}

function html(text: string | number) {
  return String(text).replace(/[&<>"']/g, value => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[value]!);
}

async function* htmlReport({ report, records, directory }: StoredReport) {
  const counts = { added: 0, removed: 0, changed: 0 };
  for (const method of records) counts[method.kind]++;
  yield `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>APK 版本差异</title>
<style>body{margin:32px auto;padding:0 20px;max-width:1360px;color:#28233a;font:15px/1.55 system-ui,sans-serif}h1,h2{line-height:1.25}summary{padding:10px;cursor:pointer;overflow-wrap:anywhere}details{border:1px solid #ddd7ea;border-radius:7px;margin:8px 0}p{margin:8px 0 15px}.pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;padding:12px}.pair p{margin:0}.pair code{overflow-wrap:anywhere}pre{background:#f5f3fa;padding:12px;overflow:auto;max-height:520px}.code-add{background:#d4f2df}.code-remove{background:#f9dae4}table{border-collapse:collapse;width:100%}th,td{padding:8px;text-align:left;border-bottom:1px solid #e5deee;overflow-wrap:anywhere}@media(max-width:700px){.pair{grid-template-columns:1fr}}</style>
<h1>APK 版本差异</h1><p>基准 APK：${html(report.baseline.name)}（${report.baselineMethods} 个方法，${report.baselineDex} 个 DEX）<br>新版 APK：${html(report.target.name)}（${report.targetMethods} 个方法，${report.targetDex} 个 DEX）</p>
<p>${report.mapped ? '已使用两版 mapping.txt 对齐方法签名。' : '按 APK 内的 DEX 签名匹配。混淆改名或内联可能使方法无法对齐。'} 编译优化可能改变 DEX 指令。原生库按文件内容对比。</p>
<h2>方法差异</h2><p>新增 ${counts.added} · 删除 ${counts.removed} · 修改 ${counts.changed} · 相同 ${report.unchanged}</p>`;
  if (!records.length) yield '<p>两个 APK 的 DEX 方法未发现差异。</p>';
  const file = await open(path.join(directory, 'methods.bin'), 'r');
  try {
    for (const method of records) {
      const evidence = await readEvidence(file, method);
      const code = compareCode(evidence);
      const panel = (side: 'baseline' | 'target', label: string) => {
        const raw = method[side]?.raw;
        const segments = code?.[side];
        const contents = evidence[side] && segments ? segments.map(item => {
          const escaped = html(item.value);
          return item.added || item.removed ? `<span class="${item.added ? 'code-add' : 'code-remove'}">${escaped}</span>` : escaped;
        }).join('') : html(evidence[side] ?? '此版本无此方法');
        return `<div><p>${label} ${html(method[side]?.dex ?? '')}</p>${raw && raw !== method.signature ? `<code>${html(raw)}</code>` : ''}<pre>${contents}</pre></div>`;
      };
      yield `<details><summary>${apkChangeLabel[method.kind]} · <code>${html(method.signature)}</code>${method.uncertain ? ' · 映射不唯一' : ''}</summary>`
        + `<div class="pair">${panel('baseline', '基准版本')}${panel('target', '新版')}</div>`
        + `${evidence.truncated ? '<p>代码较长，证据仅展示开头。</p>' : ''}</details>`;
    }
  } finally { await file.close(); }
  yield `<h2>其他包内文件（${report.files.length}）</h2>`;
  if (report.files.length) {
    yield '<table><thead><tr><th>文件</th><th>差异</th><th>基准字节数</th><th>新版字节数</th></tr></thead><tbody>';
    for (const file of report.files) {
      yield `<tr><td>${html(file.path)}</td><td>${apkChangeLabel[file.kind]}</td><td>${file.baselineBytes ?? '—'}</td><td>${file.targetBytes ?? '—'}</td></tr>`;
    }
    yield '</tbody></table>';
  }
  yield '</html>';
}
