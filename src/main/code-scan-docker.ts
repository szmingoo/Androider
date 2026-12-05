import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { atomicWrite } from './atomic-write';
import type { CodeScanKind, OcrSettings } from '../shared/code-scan';
import type { WorkspaceModel } from '../shared/model-config';

const exec = promisify(execFile);
const localEngine = process.platform === 'win32' ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock';
const ocrImage = 'androider-ocr:1.14.6';
const staticImage = 'androider-code-scan:1';
const blank: OcrSettings = { location: 'local', context: '', sshHost: '', image: '', sshKeyPath: '' };
export const codeScanTimeout = 600;
export const localDocker = { ...blank };

function modelUrl(input: string) {
  const url = URL.canParse(input) ? new URL(input) : undefined;
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('请输入有效的 OpenAI 兼容模型地址。');
  }
  return url;
}

export function normalizeOcrSettings(input: OcrSettings): OcrSettings {
  if (!input || !['local', 'remote'].includes(input.location)) throw new Error('请选择 OCR 的部署位置。');
  for (const key of ['context', 'sshHost', 'image'] as const) {
    if (typeof input[key] !== 'string' || input[key].length > 1024 || /[\r\n\0]/.test(input[key])) throw new Error('OCR 配置格式无效。');
  }
  // Older saved configs have no sshKeyPath; treat a missing value as empty instead of rejecting the whole config.
  const rawKey = typeof input.sshKeyPath === 'string' && !/[\r\n\0]/.test(input.sshKeyPath) && input.sshKeyPath.length <= 1024 ? input.sshKeyPath : '';
  const remote = input.location === 'remote';
  const context = remote ? input.context.trim() : '';
  const sshHost = remote ? input.sshHost.trim() : '';
  const image = input.image.trim();
  const sshKeyPath = remote ? rawKey.trim() : '';
  if (remote && Boolean(context) === Boolean(sshHost)) throw new Error('请填写一个 Docker Context 或 SSH 地址。');
  if (context && !/^[\w][\w.-]{0,127}$/.test(context)) throw new Error('Docker Context 名称无效。');
  if (sshHost && !/^ssh:\/\/[a-z\d_.-]+@(?:[a-z\d][a-z\d.-]*|\[[a-f\d:]+\])(?::[1-9]\d{0,4})?$/i.test(sshHost)) {
    throw new Error('SSH 地址格式为 ssh://用户名@服务器，可包含端口。');
  }
  const remoteSshPort = /:(\d+)$/.exec(sshHost)?.[1];
  if (remoteSshPort && Number(remoteSshPort) > 65535) throw new Error('SSH 端口无效。');
  if (image && !/^[a-z\d][a-z\d._/:@-]{0,254}$/i.test(image)) throw new Error('Docker 镜像名称无效。');
  if (sshKeyPath && !/^[A-Za-z]:[\\/][^\r\n\0]{1,1000}$|^[^\r\n\0]{1,1000}$/.test(sshKeyPath)) throw new Error('SSH 私钥路径无效。');
  return { location: input.location, context, sshHost, image, sshKeyPath };
}

export class OcrConfiguration {
  private file: string;
  private value = blank;

  constructor(directory: string) {
    this.file = path.join(directory, 'ocr.json');
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.value = normalizeOcrSettings(data);
    } catch { /* The local engine is the default for a new workspace. */ }
  }

  state(): OcrSettings { return { ...this.value }; }
  save(input: OcrSettings): OcrSettings {
    const normalized = normalizeOcrSettings(input);
    atomicWrite(this.file, JSON.stringify(normalized, null, 2));
    this.value = normalized;
    return this.state();
  }
}

export function dockerModel(model: WorkspaceModel | undefined, config: OcrSettings) {
  // OCR 统一使用「模型配置」中的文本模型，不再单独配置。
  if (!model?.baseUrl || !model.model) throw new Error('请先在模型配置中保存文本模型。');
  const url = modelUrl(model.baseUrl);
  // 本地 Docker 容器需要访问宿主机上的模型服务，把本机地址映射为 host.docker.internal。
  // 非本地部署时容器在服务器上，保持模型地址原样（由服务器侧配置可访问的地址）。
  if (config.location === 'local' && (['localhost', '[::1]', '0.0.0.0', 'host.docker.internal'].includes(url.hostname) || /^127\./.test(url.hostname))) {
    url.hostname = 'host.docker.internal';
  }
  const value = url.href.replace(/\/+$/, '');
  return { url: /\/chat\/completions$/i.test(value) ? value : `${value}/chat/completions`, name: model.model, key: model.apiKey || 'no-auth' };
}

const sshMarker = '# >>> androider-ocr >>>';
const sshMarkerEnd = '# <<< androider-ocr <<<';

/** Docker CLI's ssh:// helper calls the system ssh, which only reads IdentityFile from ~/.ssh/config. */
export function configureSshIdentity(config: OcrSettings) {
  if (config.location !== 'remote' || config.context || !config.sshHost || !config.sshKeyPath) return;
  if (!fs.existsSync(config.sshKeyPath)) throw new Error('SSH 私钥文件不存在，请重新选择私钥文件。');
  const host = /^ssh:\/\/[^@]+@([\w.-]+|\[[a-f\d:]+\])/i.exec(config.sshHost)?.[1];
  if (!host) throw new Error('SSH 地址无效。');
  const dir = path.join(os.homedir(), '.ssh');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'config');
  const original = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const start = original.indexOf(sshMarker);
  const end = start < 0 ? -1 : original.indexOf(sshMarkerEnd, start);
  const kept = end < 0 ? original : original.slice(0, start) + original.slice(end + sshMarkerEnd.length).replace(/^\r?\n/, '');
  const base = kept.replace(/^\s+/, '');
  const escaped = config.sshKeyPath.replace(/\\/g, '/').replace(/"/g, '\\"');
  const block = `${sshMarker}\nHost ${host}\n  HostName ${host}\n  IdentityFile "${escaped}"\n  IdentitiesOnly yes\n${sshMarkerEnd}`;
  // OpenSSH uses the first occurrence of each keyword, so our block must stay at the top.
  atomicWrite(file, base ? `${block}\n\n${base.trimEnd()}\n` : `${block}\n`);
  try { fs.chmodSync(file, 0o600); } catch { /* Windows ignores POSIX mode. */ }
}

function engineArgs(config: OcrSettings) {
  if (config.location === 'local') return ['--host', localEngine];
  if (config.context) return ['--context', config.context];
  configureSshIdentity(config);
  return ['--host', config.sshHost];
}

async function docker(config: OcrSettings, args: string[], timeout = 9000) {
  return exec('docker', [...engineArgs(config), ...args], { timeout, windowsHide: true, maxBuffer: 1024 * 1024 });
}

export async function dockerContexts() {
  try {
    const { stdout } = await exec('docker', ['context', 'ls', '--format', '{{.Name}}'], { timeout: 8000, windowsHide: true });
    return stdout.split(/\r?\n/).map(name => name.trim()).filter(Boolean);
  } catch { throw new Error('无法读取 Docker Context，请检查 Docker CLI。'); }
}

export async function assertDocker(config: OcrSettings) {
  try {
    const { stdout } = await docker(config, ['info', '--format', '{{.OSType}}']);
    if (stdout.trim() === 'linux') return;
  } catch { throw new Error(config.location === 'local' ? '无法连接本地 Docker，请启动 Docker Desktop。' : '无法连接非本地 Docker，请检查 Docker Context 或 SSH 权限。'); }
  throw new Error('代码扫描需要 Linux 容器引擎。');
}

export async function findScannerImage(kind: CodeScanKind, config: OcrSettings) {
  const images = kind === 'review' ? (config.image ? [config.image] : [ocrImage]) : [staticImage];
  for (const image of images) {
    const result = await docker(config, ['image', 'inspect', '--format', '{{json .Config.Entrypoint}}', image]).catch(() => null);
    if (!result) continue;
    const entry = JSON.parse(result.stdout.trim()) as string[] | null;
    const runner = kind === 'review' ? '/app/run_review.py' : '/app/run_scan.py';
    if (Array.isArray(entry) && entry.includes(runner)) return image;
  }
  return undefined;
}

const modelProbe = `
import json, subprocess, sys, urllib.request
model = json.load(sys.stdin)
subprocess.run(['ocr', '--version'], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5)
headers = {'Content-Type': 'application/json'}
if model['key'] != 'no-auth': headers['Authorization'] = 'Bearer ' + model['key']
data = json.dumps({'model': model['name'], 'messages': [{'role': 'user', 'content': 'Reply with OK.'}],
                   'max_tokens': 12, 'stream': False}).encode()
class RejectRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        return None
request = urllib.request.Request(model['url'], data=data, headers=headers)
with urllib.request.build_opener(RejectRedirect()).open(request, timeout=35) as response:
    result = json.loads(response.read(1024 * 1024))
    if not result.get('choices'): sys.exit(1)
`;

export async function testScannerModel(config: OcrSettings, image: string, model: ReturnType<typeof dockerModel>) {
  const task = exec('docker', [...engineArgs(config), 'run', '--rm', '--interactive', '--read-only', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges:true', '--log-driver', 'none', '--mount', 'type=volume,destination=/work',
    '--entrypoint', 'python', image, '-c', modelProbe], { timeout: 50000, windowsHide: true });
  task.child.stdin?.on('error', () => undefined);
  task.child.stdin?.end(JSON.stringify(model));
  try { await task; }
  catch { throw new Error('OCR 镜像已找到，但容器内的文本模型连接测试失败。请检查访问地址、模型名称和 API Key。'); }
}

export class ScannerImages {
  deploying = false;
  private preparingStatic?: Promise<void>;

  constructor(private source: string) {}

  async ensure(kind: CodeScanKind, config: OcrSettings) {
    await assertDocker(config);
    const installed = await findScannerImage(kind, config);
    if (installed) return installed;
    if (kind === 'review') throw new Error('找不到兼容的 OCR 镜像，请在 OCR 配置中部署或指定已有镜像。');
    this.preparingStatic ??= this.build(kind, config).finally(() => { this.preparingStatic = undefined; });
    await this.preparingStatic;
    return staticImage;
  }

  async deploy(config: OcrSettings) {
    if (this.deploying) throw new Error('OCR 正在部署。');
    this.deploying = true;
    try {
      await assertDocker(config);
      const installed = await findScannerImage('review', config);
      if (installed) return installed;
      if (config.image && config.image !== ocrImage) throw new Error(`找不到兼容的指定镜像。清空镜像名称后可部署 ${ocrImage}。`);
      await this.build('review', config);
      return ocrImage;
    } finally { this.deploying = false; }
  }

  private async build(kind: CodeScanKind, config: OcrSettings) {
    const ocr = kind === 'review';
    const dockerfile = path.join(this.source, ocr ? 'Dockerfile' : 'Dockerfile.scan');
    if (!fs.existsSync(dockerfile)) throw new Error('找不到打包附带的代码扫描运行器。');
    try { await docker(config, ['build', '--tag', ocr ? ocrImage : staticImage, '--file', dockerfile, this.source], 20 * 60 * 1000); }
    catch (error) {
      const details = String((error as { stderr?: string }).stderr || '').split(/\r?\n/).filter(line => /^ERROR:/.test(line)).at(-1);
      throw new Error(`${ocr ? 'OCR' : '静态扫描'}镜像构建失败，请检查 Docker 与镜像下载网络。${details ? ` ${details.slice(0, 260)}` : ''}`);
    }
  }
}

const nameOf = (id: string) => `androider-code-scan-${id}`;
const label = 'cn.androider.code-scan.task';
const eventPrefix = 'AUTOTEST_CODE_REVIEW ';
type RunnerEvent = { stage?: string; result?: unknown; error?: string };

export async function removeScannerContainer(id: string, config: OcrSettings) {
  const name = nameOf(id);
  const filter = ['--filter', `label=${label}=${id}`, '--filter', `name=^/${name}$`];
  const list = async () => (await docker(config, ['ps', '--all', '--quiet', ...filter])).stdout.trim().split(/\s+/).filter(Boolean);
  const ids = await list();
  if (!ids.length) return;
  if (ids.some(container => !/^[a-f\d]{12,64}$/.test(container))) throw new Error('Docker 返回了无效的容器标识。');
  await docker(config, ['rm', '--force', '--volumes', ...ids]).catch(async error => { if ((await list()).length) throw error; });
}

export async function runScannerContainer(id: string, config: OcrSettings, image: string, variables: NodeJS.ProcessEnv,
  signal: AbortSignal, onScan: () => void): Promise<{ result?: unknown; error?: string }> {
  signal.throwIfAborted();
  const name = nameOf(id);
  const args = [
    ...engineArgs(config), 'run', '--rm', '--interactive', '--name', name, '--label', `${label}=${id}`,
    '--network', 'bridge', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
    '--pids-limit', '128', '--memory', '2g', '--cpus', '2', '--log-driver', 'none', '--user', '10001:10001',
    '--mount', 'type=volume,destination=/work', ...Object.keys(variables).flatMap(key => ['--env', key]), image
  ];
  const child = spawn('docker', args, { windowsHide: true, env: { ...process.env, ...variables }, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.on('error', () => { /* Docker may close its pipe when the task exits. */ });
  child.stderr.resume();
  let output = '';
  let result: RunnerEvent | undefined;
  let failure: Error | undefined;
  let detach: ReturnType<typeof setTimeout> | undefined;
  const abort = () => {
    child.stdin.end();
    void removeScannerContainer(id, config).catch(() => undefined);
    detach ??= setTimeout(() => child.kill(), 7000);
  };
  signal.addEventListener('abort', abort, { once: true });
  // The reference runner watches this pipe and exits if the desktop process disappears.
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    output += chunk;
    if (output.length > 4 * 1024 * 1024) {
      failure = new Error('扫描容器返回的报告过大。');
      output = '';
      abort();
      return;
    }
    const lines = output.split('\n');
    output = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith(eventPrefix)) continue;
      try {
        const event = JSON.parse(line.slice(eventPrefix.length)) as RunnerEvent;
        if (event.stage === 'reviewing') onScan();
        if (event.result || event.error) result = event;
      } catch { failure = new Error('扫描容器返回的报告格式无效。'); }
    }
  });
  const deadline = setTimeout(() => { failure = new Error('代码拉取或扫描超时。'); abort(); }, (codeScanTimeout + 15) * 1000);
  try {
    const { code, spawnError } = await new Promise<{ code: number | null; spawnError?: Error }>(resolve => {
      let spawnError: Error | undefined;
      child.once('error', error => { spawnError = error; });
      child.once('close', code => resolve({ code, spawnError }));
    });
    signal.throwIfAborted();
    if (failure) throw failure;
    if (spawnError) throw new Error('无法启动 Docker，请检查 Docker CLI。');
    if (result) return { result: result.result, error: result.error };
    throw new Error(`扫描容器退出时未返回报告（退出码 ${code ?? '未知'}）。`);
  } finally {
    signal.removeEventListener('abort', abort);
    clearTimeout(deadline);
    clearTimeout(detach);
  }
}
