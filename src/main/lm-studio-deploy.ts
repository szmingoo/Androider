import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { LmStudioDeployResult, LmStudioStopResult, ModelKind } from '../shared/model-config';

const runExecFile = promisify(execFile);
const PORT = 1234;
const BASE_URL = `http://127.0.0.1:${PORT}/v1`;
const active = new Set<ModelKind>();

export const lmStudioDeployModels = {
  vision: {
    key: 'qwen3-vl-8b-instruct',
    label: 'Qwen3 VL 8B Instruct',
    downloadUrl: 'https://huggingface.co/lmstudio-community/Qwen3-VL-8B-Instruct-GGUF/resolve/main/Qwen3-VL-8B-Instruct-Q4_K_M.gguf',
    script: 'Qwen3VL-8B.ps1',
    fallback: /^qwen3[-_.]?vl[-_.]?8b/i,
    vision: true
  },
  text: {
    key: 'qwen2.5-7b-instruct',
    label: 'Qwen2.5 7B Instruct',
    downloadUrl: 'https://huggingface.co/Qwen/Qwen2.5-7B-Instruct-GGUF/resolve/main/qwen2.5-7b-instruct-q4_k_m-00001-of-00002.gguf',
    script: 'Qwen2.5-7B.ps1',
    fallback: /^qwen2[-_.]?5[-_.]?7b/i,
    vision: false
  }
} as const;

interface InstalledModel { modelKey?: unknown; vision?: unknown }
interface CommandResult { stdout: string; stderr: string }
export type CommandRunner = (command: string, args: string[], timeout: number) => Promise<CommandResult>;
interface Dependencies {
  run: CommandRunner;
  cli: string;
  script: string;
  powershell: string;
  verify: (modelKey: string) => Promise<boolean>;
}

function resolveCli() {
  const bundled = path.join(homedir(), '.lmstudio', 'bin', process.platform === 'win32' ? 'lms.exe' : 'lms');
  return existsSync(bundled) ? bundled : (process.platform === 'win32' ? 'lms.exe' : 'lms');
}

function resolveScript(file: string) {
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = [
    path.join(homedir(), 'Desktop', file),
    path.join(homedir(), 'OneDrive', 'Desktop', file),
    ...(resources ? [path.join(resources, 'lm-studio-scripts', file)] : []),
    path.join(process.cwd(), 'scripts', 'lm-studio', file)
  ];
  const found = candidates.find(candidate => existsSync(candidate));
  if (!found) throw new Error(`未找到 ${file}。请把启动脚本放在桌面、项目 scripts/lm-studio 目录或应用资源目录中。`);
  return found;
}

function resolvePowerShell() {
  if (process.platform !== 'win32') return 'pwsh';
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const bundled = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return existsSync(bundled) ? bundled : 'powershell.exe';
}

async function defaultRunner(command: string, args: string[], timeout: number): Promise<CommandResult> {
  try {
    const result = await runExecFile(command, args, { windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024 });
    return { stdout: String(result.stdout), stderr: String(result.stderr) };
  } catch (error: any) {
    if (error?.code === 'ENOENT') throw new Error(`未找到 ${path.basename(command)}，请确认 LM Studio 和 PowerShell 已安装。`);
    const detail = [error?.stderr, error?.stdout, error?.message].filter(Boolean).join('\n')
      .replace(/\r/g, '').split('\n').map(line => line.trim()).filter(Boolean).slice(-10).join(' | ').slice(-800);
    throw new Error(`执行 ${path.basename(command)} 失败：${detail || '未知错误'}`);
  }
}

async function listInstalled(run: CommandRunner, cli: string) {
  const { stdout } = await run(cli, ['ls', '--json'], 60000);
  let parsed: unknown;
  try { parsed = JSON.parse(stdout.replace(/^\uFEFF/, '').trim()); }
  catch { throw new Error('无法读取 LM Studio 模型列表，请确认 LM Studio 已安装并能正常运行。'); }
  if (!Array.isArray(parsed)) throw new Error('LM Studio 返回的模型列表格式无效。');
  return parsed.filter((entry): entry is InstalledModel => !!entry && typeof entry === 'object');
}

function pickKey(installed: InstalledModel[], spec: typeof lmStudioDeployModels[ModelKind]) {
  const exact = installed.find(entry => entry.modelKey === spec.key);
  if (exact) return spec.key;
  const fallback = installed.find(entry => typeof entry.modelKey === 'string' && spec.fallback.test(entry.modelKey) && entry.vision === spec.vision);
  return typeof fallback?.modelKey === 'string' ? fallback.modelKey : undefined;
}

async function listLoaded(run: CommandRunner, cli: string, strict = false) {
  try {
    const { stdout } = await run(cli, ['ps', '--json'], 15000);
    const parsed: unknown = JSON.parse(stdout.replace(/^\uFEFF/, '').trim());
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(entry => !!entry && typeof entry === 'object').map((entry: any) => ({
      modelKey: typeof entry.modelKey === 'string' ? entry.modelKey : entry.identifier,
      vision: entry.vision
    }));
  } catch (error) {
    if (strict) throw new Error('无法读取 LM Studio 已加载模型列表，请确认 LM Studio 已打开。');
    return [];
  }
}

async function ensureServer(run: CommandRunner, cli: string) {
  let status: { running?: unknown; port?: unknown } = {};
  try {
    const { stdout } = await run(cli, ['server', 'status', '--json'], 15000);
    status = JSON.parse(stdout.replace(/^\uFEFF/, '').trim()) || {};
  } catch { /* A failed status check means the server needs to be started. */ }
  if (status.running) {
    if (typeof status.port === 'number' && status.port !== PORT) throw new Error(`LM Studio 服务正在使用端口 ${status.port}，请将端口 ${PORT} 释放后重试。`);
    return;
  }
  await run(cli, ['server', 'start', '--port', String(PORT), '--bind', '127.0.0.1'], 60000);
}

async function verifyLoaded(modelKey: string) {
  try {
    const response = await fetch(`http://127.0.0.1:${PORT}/api/v1/models`, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) return false;
    const data: any = await response.json();
    const entries = Array.isArray(data?.models) ? data.models : [];
    return entries.some((entry: any) => entry?.key === modelKey && Array.isArray(entry.loaded_instances)
      && entry.loaded_instances.some((instance: any) => typeof instance?.id === 'string' && instance.id.trim()));
  } catch { return false; }
}

export async function deployLmStudioModel(kind: ModelKind, onProgress: (message: string) => void = () => {}, overrides: Partial<Dependencies> = {}): Promise<LmStudioDeployResult> {
  if (kind !== 'vision' && kind !== 'text') throw new Error('请选择有效的模型类型。');
  if (active.has(kind)) throw new Error('该模型正在部署或停运，请等待完成。');
  active.add(kind);
  try {
    const spec = lmStudioDeployModels[kind];
    const run = overrides.run ?? defaultRunner;
    const cli = overrides.cli ?? resolveCli();
    const script = overrides.script ?? resolveScript(spec.script);
    const powershell = overrides.powershell ?? resolvePowerShell();
    const verify = overrides.verify ?? verifyLoaded;

    onProgress('正在检查 LM Studio 中的模型…');
    let modelKey = pickKey(await listInstalled(run, cli), spec);
    if (!modelKey) {
      onProgress(`正在下载 ${spec.label}，首次下载可能需要几分钟…`);
      await run(cli, ['get', spec.downloadUrl, '-y'], 30 * 60 * 1000);
      modelKey = pickKey(await listInstalled(run, cli), spec);
      if (!modelKey) throw new Error(`${spec.label} 下载后未在 LM Studio 中找到，请检查网络或 LM Studio 日志。`);
    }

    onProgress('正在检查模型是否已加载…');
    if (pickKey(await listLoaded(run, cli), spec)) {
      onProgress(`${spec.label} 已在 LM Studio 中加载，正在填写配置…`);
      await ensureServer(run, cli);
    } else {
      onProgress(`正在运行 ${path.basename(script)} 加载模型…`);
      await run(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Port', String(PORT)], 20 * 60 * 1000);

      onProgress('正在确认模型已加载…');
      if (!await verify(modelKey)) throw new Error(`${spec.label} 已执行启动脚本，但 LM Studio 尚未报告模型加载完成，请查看 LM Studio 窗口。`);
    }
    return { baseUrl: BASE_URL, model: modelKey, apiKey: '', port: PORT };
  } finally { active.delete(kind); }
}

export async function stopLmStudioModel(kind: ModelKind, onProgress: (message: string) => void = () => {}, overrides: Partial<Pick<Dependencies, 'run' | 'cli'>> = {}): Promise<LmStudioStopResult> {
  if (kind !== 'vision' && kind !== 'text') throw new Error('请选择有效的模型类型。');
  if (active.has(kind)) throw new Error('该模型正在部署或停运，请等待完成。');
  active.add(kind);
  try {
    const spec = lmStudioDeployModels[kind];
    const run = overrides.run ?? defaultRunner;
    const cli = overrides.cli ?? resolveCli();

    onProgress(`正在检查 ${spec.label} 是否在运行…`);
    const modelKey = pickKey(await listLoaded(run, cli, true), spec);
    if (!modelKey) return { model: spec.key, stopped: false, message: `${spec.label} 当前未运行，无需卸载。` };

    onProgress(`正在从内存卸载 ${modelKey}…`);
    await run(cli, ['unload', modelKey], 60000);
    if (pickKey(await listLoaded(run, cli, true), spec)) throw new Error(`${spec.label} 仍在运行，请查看 LM Studio 窗口。`);
    return { model: modelKey, stopped: true, message: `${spec.label} 已从内存卸载，已下载的模型文件仍保留。` };
  } finally { active.delete(kind); }
}
