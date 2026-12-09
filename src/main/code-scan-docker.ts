import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { atomicWrite } from './atomic-write';
import type { CodeScanKind, OcrSettings } from '../shared/code-scan';
import type { WorkspaceModel } from '../shared/model-config';

const exec = promisify(execFile);
const localEngine = process.platform === 'win32' ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock';
const ocrImage = 'appauto-ocr:1.14.6';
const staticImage = 'appauto:1';
const serviceImage = 'appauto-service:1';
const serviceContainer = 'appauto-service';
const servicePort = 8090;
const blank: OcrSettings = { location: 'local', context: '', sshHost: '', image: '', sshKeyPath: '', serviceUrl: '', serviceToken: '' };
// 扫描服务固定为 HTTP 模式；本机 Docker 常量仍需 local 位置用于镜像构建。
const serviceBlank: OcrSettings = { ...blank, location: 'service' };
export const codeScanTimeout = 14400;
const serviceTaskTimeout = 14600; // 服务端任务硬超时（> App 轮询上限 14500），4 小时兜底释放槽位
export const localDocker = { ...blank };

function modelUrl(input: string) {
  const url = URL.canParse(input) ? new URL(input) : undefined;
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('请输入有效的 OpenAI 兼容模型地址。');
  }
  return url;
}

export function normalizeOcrSettings(input: OcrSettings): OcrSettings {
  // 固定 HTTP 模式。旧的 local/remote 配置（可能没有 serviceUrl）平滑迁移，不因旧字段报错。
  if (!input || typeof input !== 'object') throw new Error('扫描服务配置无效。');
  const text = (key: 'sshKeyPath' | 'serviceUrl' | 'serviceToken') =>
    typeof input[key] === 'string' && !/[\r\n\0]/.test(input[key]) && input[key].length <= 2048 ? input[key].trim() : '';
  const serviceUrl = text('serviceUrl').replace(/\/+$/, '');
  const serviceToken = text('serviceToken');
  if (serviceUrl) {
    if (!/^https?:\/\/[a-z\d][a-z\d.-]*(?::\d{1,5})?(?:\/[^\s?#]*)?$/i.test(serviceUrl) || serviceUrl.includes('@')) {
      throw new Error('HTTP 服务地址格式为 http://服务器:端口，例如 http://192.168.53.1:8090。');
    }
    const port = Number(/:(\d{1,5})(?:\/|$)/.exec(serviceUrl)?.[1] || (/^https:/.test(serviceUrl) ? 443 : 80));
    if (!port || port > 65535) throw new Error('HTTP 服务端口无效。');
  }
  if (/\s/.test(serviceToken)) throw new Error('HTTP 服务令牌不能包含空白字符。');
  return { ...serviceBlank, serviceUrl, serviceToken };
}

export class OcrConfiguration {
  private file: string;
  private value = serviceBlank;

  constructor(directory: string) {
    this.file = path.join(directory, 'ocr.json');
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.value = normalizeOcrSettings(data);
    } catch { /* HTTP scan service is the default for a new workspace. */ }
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
  // 本地 Docker / 本机一键部署的 HTTP 服务都在本机容器内运行，需要访问宿主机上的模型服务，
  // 把本机地址映射为 host.docker.internal。非本地 Docker 保持原样（由服务器侧配置可访问的地址）。
  const inContainer = config.location === 'local' || config.location === 'service';
  if (inContainer && (['localhost', '[::1]', '0.0.0.0', 'host.docker.internal'].includes(url.hostname) || /^127\./.test(url.hostname))) {
    url.hostname = 'host.docker.internal';
  }
  const value = url.href.replace(/\/+$/, '');
  return { url: /\/chat\/completions$/i.test(value) ? value : `${value}/chat/completions`, name: model.model, key: model.apiKey || 'no-auth' };
}

const sshMarker = '# >>> appauto-ocr >>>';
const sshMarkerEnd = '# <<< appauto-ocr <<<';

/** Copy the user-picked key into ~/.ssh and lock it down. Windows OpenSSH refuses keys
 *  whose ACL grants other accounts access (UNPROTECTED PRIVATE KEY FILE); keys picked from
 *  Desktop/ Downloads usually inherit such ACLs. Operating on our own copy avoids touching
 *  the user's original file (which we may lack permission to chmod) and keeps permissions stable. */
function managedIdentity(keyPath: string): string {
  const dir = path.join(os.homedir(), '.ssh');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = path.join(dir, 'appauto-ocr-identity');
  fs.copyFileSync(keyPath, target);
  if (process.platform === 'win32') {
    // Reset inherited ACLs (the usual cause of "too open"), then grant only current user + SYSTEM.
    // icacls /inheritance:r strips all inherited entries; explicit grants we add afterwards remain.
    const user = process.env.USERNAME || os.userInfo().username;
    for (const [args, label] of [
      [['/inheritance:r'], '移除继承权限'],
      [['/grant', `${user}:F`], '授予当前用户'],
      [['/grant', 'SYSTEM:F'], '授予 SYSTEM'],
    ] as const) {
      try { execFileSync('icacls', [target, ...args], { windowsHide: true, stdio: 'ignore' }); }
      catch { throw new Error(`无法设置 SSH 私钥权限（${label}失败）。请检查私钥文件是否被其他程序占用。`); }
    }
  } else {
    try { fs.chmodSync(target, 0o600); } catch { /* best effort */ }
  }
  return target;
}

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
  const identity = managedIdentity(config.sshKeyPath);
  const escaped = identity.replace(/\\/g, '/').replace(/"/g, '\\"');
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

/** 扫描服务（HTTP 模式）的请求前缀与鉴权头。地址只来自已校验的 OcrSettings。 */
function serviceRequest(config: OcrSettings, path: string, body?: unknown, signal?: AbortSignal) {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (config.serviceToken) headers.Authorization = `Bearer ${config.serviceToken}`;
  return fetch(`${config.serviceUrl}${path}`, {
    method: body === undefined ? 'GET' : 'POST', headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal, cache: 'no-store'
  });
}

export async function assertService(config: OcrSettings) {
  let response: Response;
  try {
    response = await serviceRequest(config, '/health', undefined, AbortSignal.timeout(9000));
  } catch (error) {
    const detail = (error as Error).message?.slice(0, 200) || '网络不可达';
    throw new Error(`无法连接扫描服务，请检查服务地址与网络：${detail}`);
  }
  if (!response.ok) throw new Error(`扫描服务返回异常状态 ${response.status}。`);
  let data: unknown;
  try { data = await response.json(); } catch { throw new Error('扫描服务返回的内容不是有效 JSON。'); }
  const health = data as { ok?: unknown; service?: unknown };
  if (health.ok !== true || String(health.service) !== 'appauto') throw new Error('目标地址不是兼容的 appauto 扫描服务。');
}

export function serviceHealthy(config: OcrSettings) {
  return assertService(config).then(() => true, () => false);
}

const servicePollInterval = 1500;

/** 旧版同步服务直接在 /scan 响应里返回结果；新版异步服务返回 taskId 后用 /result 轮询。 */
function serviceScanResponse(data: { result?: unknown; error?: string; taskId?: string; accepted?: boolean }):
  { taskId?: string; result?: unknown; error?: string } {
  if (data.accepted === true && typeof data.taskId === 'string') return { taskId: data.taskId };
  if (data.result !== undefined) return { result: data.result };
  return { error: data.error || '扫描服务未返回报告。' };
}

export async function runServiceScan(id: string, config: OcrSettings, kind: CodeScanKind,
  variables: NodeJS.ProcessEnv, signal: AbortSignal, onScan: () => void): Promise<{ result?: unknown; error?: string }> {
  signal.throwIfAborted();
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(variables)) if (typeof value === 'string') env[key] = value;
  // The service owns its own timeout; our deadline is slightly longer so it answers first.
  const controller = new AbortController();
  const relay = () => controller.abort();
  signal.addEventListener('abort', relay, { once: true });
  const deadline = setTimeout(() => controller.abort(), (codeScanTimeout + 100) * 1000);
  const cancel = () => {
    void serviceRequest(config, '/cancel', { id }).catch(() => undefined);
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const response = await serviceRequest(config, '/scan', { kind, id, env }, controller.signal);
    if (!response.ok) {
      let detail = '';
      try { detail = String((await response.json() as { error?: string }).error || ''); } catch { /* ignore */ }
      throw new Error(detail || `扫描服务返回异常状态 ${response.status}。`);
    }
    let data: { result?: unknown; error?: string; taskId?: string; accepted?: boolean };
    try { data = await response.json(); } catch { throw new Error('扫描服务返回的内容不是有效 JSON。'); }
    const submitted = serviceScanResponse(data);
    if (submitted.taskId) {
      // 异步模式：任务已由服务端后台线程接管，连接断开不影响它；这里只轮询状态。
      onScan();
      let notFound = 0;
      while (true) {
        await new Promise<void>(resolve => setTimeout(resolve, servicePollInterval));
        controller.signal.throwIfAborted();
        const polled = await serviceRequest(config, `/result?id=${encodeURIComponent(submitted.taskId)}`, undefined, controller.signal);
        if (!polled.ok) {
          if (polled.status === 404 || polled.status === 400) { if (++notFound < 5) continue; }
          let detail = '';
          try { detail = String((await polled.json() as { error?: string }).error || ''); } catch { /* ignore */ }
          throw new Error(detail || `扫描服务返回异常状态 ${polled.status}。`);
        }
        const status = await polled.json() as { status?: string; result?: unknown; error?: string };
        if (status.status === 'completed') return { result: status.result };
        if (status.status === 'failed' || status.status === 'cancelled') {
          return { error: status.error || '扫描服务未返回报告。' };
        }
        if (status.status !== 'running' && status.status !== 'not_found') {
          throw new Error('扫描服务返回了未知的任务状态。');
        }
        if (status.status === 'not_found' && ++notFound >= 5) throw new Error('扫描服务丢失了任务状态。');
      }
    }
    if (submitted.result !== undefined) {
      onScan();
      return { result: submitted.result };
    }
    return { error: submitted.error || '扫描服务未返回报告。' };
  } catch (error) {
    if (signal.aborted) throw error;
    if (controller.signal.aborted) throw new Error('扫描服务请求超时。');
    const detail = (error as Error).message?.slice(0, 300) || '未知错误';
    throw new Error(`无法调用扫描服务：${detail}`);
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener('abort', relay);
    signal.removeEventListener('abort', cancel);
  }
}

/** Turn a raw docker/SSH failure into an actionable Chinese message for the OCR settings UI. */
export function describeDockerFailure(raw: string): string {
  if (/UNPROTECTED PRIVATE KEY|Bad permissions|too open/i.test(raw)) return 'SSH 私钥权限过宽，Androider 已尝试自动修复；若仍失败请重新选择私钥文件。';
  if (/Permission denied \(publickey/i.test(raw)) return 'SSH 公钥认证失败，请确认公钥已加入宿主机授权文件。';
  if (/could not resolve hostname|name or service not known/i.test(raw)) return 'SSH 主机地址无法解析，请检查地址填写。';
  if (/connection refused|connection timed out|no route to host/i.test(raw)) return 'SSH 连接失败，请检查宿主机 SSH 服务与网络。';
  if (/not found|ENOENT|not recognized/i.test(raw)) return '未找到 docker 命令，请在虚拟机安装 Docker CLI。';
  return '';
}

function dockerFailure(config: OcrSettings, error: unknown): Error {
  const err = error as Error & { stderr?: string; stdout?: string; code?: string };
  const raw = [err?.stderr, err?.stdout, err?.message, err?.code].filter(Boolean).join('\n');
  const detail = raw.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean)
    .filter(line => !/^\s*at\s|node:|internal\//i.test(line)).slice(-3).join(' / ');
  const hint = describeDockerFailure(raw);
  const prefix = config.location === 'local' ? '无法连接本地 Docker' : '无法连接非本地 Docker';
  const message = [prefix, hint || '请检查 Docker Context 或 SSH 权限。', detail ? `详情：${detail}` : ''].filter(Boolean).join('：');
  return new Error(message);
}

export async function assertDocker(config: OcrSettings) {
  try {
    const { stdout } = await docker(config, ['info', '--format', '{{.OSType}}']);
    if (stdout.trim() === 'linux') return;
  } catch (error) { throw dockerFailure(config, error); }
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

  /** 本机一键部署 HTTP 扫描服务：构建 all-in-one 镜像、启动常驻容器、生成令牌并回填配置。 */
  async deployService(): Promise<OcrSettings> {
    if (this.deploying) throw new Error('扫描环境正在部署。');
    this.deploying = true;
    try {
      await assertDocker(localDocker);
      const dockerfile = path.join(this.source, 'Dockerfile.service');
      if (!fs.existsSync(dockerfile)) throw new Error('找不到打包附带的扫描服务镜像定义。');
      try {
        await docker(localDocker, ['build', '--tag', serviceImage, '--file', dockerfile, this.source], 20 * 60 * 1000);
      } catch (error) {
        const details = String((error as { stderr?: string }).stderr || '').split(/\r?\n/).filter(line => /^ERROR:/.test(line)).at(-1);
        throw new Error(`扫描服务镜像构建失败，请检查 Docker 与镜像下载网络。${details ? ` ${details.slice(0, 260)}` : ''}`);
      }
      await docker(localDocker, ['rm', '--force', serviceContainer], 30000).catch(() => undefined);
      const token = randomBytes(24).toString('hex');
      try {
        await docker(localDocker, [
          'run', '--detach', '--name', serviceContainer, '--restart', 'unless-stopped',
          '--publish', `0.0.0.0:${servicePort}:8090`,
          '--env', `SCAN_SERVICE_TOKEN=${token}`, '--env', `SCAN_SERVICE_TASK_TIMEOUT=${serviceTaskTimeout}`, serviceImage
        ], 120000);
      } catch (error) {
        const details = String((error as { stderr?: string }).stderr || '').trim().split(/\r?\n/).filter(Boolean).at(-1);
        throw new Error(`无法启动扫描服务容器（端口 ${servicePort} 可能被占用）。${details ? ` ${details.slice(0, 260)}` : ''}`);
      }
      const config: OcrSettings = { ...blank, location: 'service', serviceUrl: `http://127.0.0.1:${servicePort}`, serviceToken: token };
      const deadline = Date.now() + 40000;
      while (Date.now() < deadline) {
        try { await assertService(config); return config; }
        catch { await new Promise(resolve => setTimeout(resolve, 600)); }
      }
      throw new Error(`扫描服务已启动，但 ${servicePort} 端口健康检查超时。请查看容器日志：docker logs ${serviceContainer}`);
    } finally { this.deploying = false; }
  }
}

const nameOf = (id: string) => `appauto-${id}`;
const label = 'cn.appauto.task';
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
