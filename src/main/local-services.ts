import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { safeStorage } from 'electron';

const exec = promisify(execFile);
const postgresImage = 'postgres:16-alpine';
const postgresInitMount = '/docker-entrypoint-initdb.d/001-androider.sql';
const services = {
  postgres: { title: 'PostgreSQL', project: 'androider', compose: 'docker-compose.yml', containerPort: 5432, port: 15432, volume: 'androider-postgres16-data', destination: '/var/lib/postgresql/data', variable: 'ANDROIDER_DB_PASSWORD', secretEnv: 'POSTGRES_PASSWORD' },
  mobsf: { title: 'MobSF', project: 'androider-security', compose: 'docker-compose.mobsf.yml', containerPort: 8000, port: 18000, volume: 'androider-security_androider-mobsf-data', destination: '/home/mobsf/.MobSF', variable: 'ANDROIDER_MOBSF_API_KEY', secretEnv: 'MOBSF_API_KEY' },
  minio: { title: 'MinIO', project: 'androider-storage', compose: 'docker-compose.minio.yml', containerPort: 9000, port: 19092, volume: 'androider-minio-data', destination: '/data', variable: 'ANDROIDER_MINIO_SECRET', secretEnv: 'MINIO_ROOT_PASSWORD' }
} as const;

export type LocalService = keyof typeof services;
export const localServiceHost = '127.0.0.1';
// 本机回环（仅宿主机可访问）与全网卡绑定（供 VMware 虚拟机等局域网客户端访问）都视为合法的 Androider 服务绑定。
// 项目名、服务名、端口与数据卷仍会逐项校验，不会误认其他项目的容器。
const allowedBindingHosts = new Set([localServiceHost, '0.0.0.0', '']);
export const localMobsfUrl = `http://${localServiceHost}:${services.mobsf.port}`;
export const localMinioUrl = `http://${localServiceHost}:${services.minio.port}`;

type Binding = { HostIp: string; HostPort: string };
type Container = {
  Id: string;
  Config: { Image: string; Labels: Record<string, string> | null; Env: string[] | null };
  HostConfig: { PortBindings: Record<string, Binding[]> | null };
  Mounts: { Type: string; Name?: string; Source: string; Destination: string }[];
  State: { Running: boolean; Health?: { Status: string } };
};
type Provision = { secret: string; volume: string };
const varValue = (list: string[] | null, name: string) => list?.find(value => value.startsWith(`${name}=`))?.slice(name.length + 1);
const noSuch = (error: unknown, resource: string) => new RegExp(`\\bno such ${resource}\\b`, 'i').test((error as { stderr?: string })?.stderr || '');

function failedPostgresInitMount(container: Container, error: unknown) {
  const stderr = (error as { stderr?: string })?.stderr || '';
  if (!/error mounting|invalid mount config|bind source path does not exist/i.test(stderr)) return false;
  const bind = container.Mounts.find(mount => mount.Type === 'bind' && mount.Destination === postgresInitMount);
  return Boolean(bind && (stderr.includes(postgresInitMount) || (bind.Source.endsWith('/init.sql') && stderr.includes(bind.Source))));
}

async function localDocker() {
  const environment = { ...process.env };
  // Compose uses the supplied project and credentials even when the app was launched from another repo.
  for (const key of Object.keys(environment)) if (/^COMPOSE_/i.test(key)) delete environment[key];
  environment.COMPOSE_DISABLE_ENV_FILE = '1';
  const options = { windowsHide: true, maxBuffer: 1024 * 1024, timeout: 20000, env: environment };
  const desktop = process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Docker', 'Docker', 'resources', 'bin', 'docker.exe');
  let binary = 'docker';
  const invoke = async (args: string[], extra?: Partial<typeof options>) => (await exec(binary, args, { ...options, ...extra })).stdout.trim();
  try { await invoke(['--version']); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || !desktop) throw new Error('无法运行 Docker 命令。请确认本机已安装 Docker Desktop 并打开后重试。');
    try { binary = desktop; await invoke(['--version']); }
    catch { throw new Error('未找到 Docker。请安装并启动 Docker Desktop 后重试。'); }
  }

  let host = environment.DOCKER_CONTEXT ? undefined : environment.DOCKER_HOST;
  try { host ||= await invoke(['context', 'inspect', '--format', '{{(index .Endpoints "docker").Host}}']); }
  catch { throw new Error('无法读取 Docker 连接设置，请在 Docker Desktop 中选择本机 Linux 容器后重试。'); }
  if (!/^(?:npipe:\/\/\/\/\.\/pipe\/[^\s]+|unix:\/\/\/[^\s]+)$/i.test(host)) throw new Error('当前 Docker 连接指向远程服务。请选择本机 Docker Desktop 的 Linux 容器后重试。');
  for (const key of Object.keys(environment)) if (/^DOCKER_(?:CONTEXT|HOST|TLS|TLS_VERIFY|CERT_PATH)$/i.test(key)) delete environment[key];
  const endpoint = host;
  const docker = (args: string[], extra?: { variables: Record<string, string>; timeout: number }) => invoke(['--host', endpoint, ...args], extra && { env: { ...environment, ...extra.variables }, timeout: extra.timeout });

  let os: string;
  try { os = await docker(['version', '--format', '{{.Server.Os}}']); }
  catch { throw new Error('Docker 已安装，但引擎未运行或当前用户无法访问。请打开 Docker Desktop，等引擎启动后重试。'); }
  if (os !== 'linux') throw new Error('当前 Docker 正在使用 Windows 容器。请切换到 Linux 容器后重试。');
  try { await docker(['compose', 'version']); }
  catch { throw new Error('Docker Compose 不可用。请修复或升级 Docker Desktop 后重试。'); }
  return docker;
}

async function provisionedSecret(file: string): Promise<Provision | undefined> {
  try {
    const { result } = await safeStorage.decryptStringAsync(await fs.readFile(file));
    const provision = JSON.parse(result);
    if (typeof provision?.secret !== 'string' || !provision.secret || typeof provision.volume !== 'string' || !/^[a-z\d][\w.-]*$/i.test(provision.volume)) throw new Error('无效的本机服务凭据。');
    return provision;
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw new Error('无法读取此前部署的本机凭据。请检查 Windows 用户和凭据加密状态。');
  }
}

async function remember(file: string, provision: Provision) {
  const encrypted = await safeStorage.encryptStringAsync(JSON.stringify(provision));
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    await fs.writeFile(temporary, encrypted, { mode: 0o600 });
    await fs.rename(temporary, file);
  } finally { await fs.rm(temporary, { force: true }); }
}

export async function deployLocalService(service: LocalService, options: {
  resources: string;
  directory: string;
  sqlPath?: string;
  savedSecret?: string;
  probe: (secret: string) => Promise<unknown>;
}) {
  const spec = services[service];
  const docker = await localDocker();
  if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error('Windows 凭据加密不可用，无法保存本机服务连接信息。');
  const dockerName = `androider-${service}`;
  const inspect = async (): Promise<Container | undefined> => {
    try { return JSON.parse(await docker(['inspect', '--type', 'container', '--format', '{{json .}}', dockerName])); }
    catch (error) {
      if (noSuch(error, 'container') || noSuch(error, 'object')) return;
      throw new Error(`无法读取 Docker 容器 ${dockerName} 的状态。请检查 Docker Desktop 后重试。`);
    }
  };
  const volumeExists = async (name: string) => {
    try { await docker(['inspect', '--type', 'volume', name]); return true; }
    catch (error) {
      if (noSuch(error, 'volume')) return false;
      throw new Error(`无法读取 ${spec.title} 的 Docker 数据卷，请检查 Docker Desktop 后重试。`);
    }
  };
  const commandError = (error: unknown) => {
    const { stderr = '', killed } = error as { stderr?: string; killed?: boolean };
    if (/port is already allocated|address already in use|ports are not available/i.test(stderr)) return new Error(`本机端口 ${spec.port} 已被占用。请释放端口后重试，或手动填写可用的服务地址。`);
    if (/pull access denied|failed to (?:pull|resolve|fetch)|toomanyrequests|registry|manifest unknown/i.test(stderr)) return new Error(`无法拉取 ${spec.title} 镜像。请检查 Docker 的网络、镜像源或代理设置后重试。`);
    if (killed) return new Error(`${spec.title} 部署超时。请在 Docker Desktop 中查看镜像下载或容器启动状态后重试。`);
    return new Error(`Docker 无法启动 ${spec.title}。请在 Docker Desktop 中查看 ${dockerName} 的状态和日志。`);
  };

  const file = path.join(options.directory, `${service}.credentials`);
  await fs.mkdir(options.directory, { recursive: true });
  const composeUp = async ({ secret, volume }: Provision, recreate = false) => {
    const composeDirectory = service === 'postgres' ? path.join(options.directory, 'postgres') : options.directory;
    await fs.mkdir(composeDirectory, { recursive: true });
    const compose = path.join(composeDirectory, spec.compose);
    await fs.copyFile(path.join(options.resources, spec.compose), compose);
    if (options.sqlPath) {
      const directory = path.join(composeDirectory, 'database');
      await fs.mkdir(directory, { recursive: true });
      const sqlFile = path.join(directory, 'init.sql');
      try { await fs.copyFile(options.sqlPath, sqlFile); }
      catch { throw new Error('无法保存 PostgreSQL 初始化 SQL。请检查本机部署目录和 init.sql 文件后重试。'); }
    }
    const variables = { [spec.variable]: secret };
    if (service === 'postgres') Object.assign(variables, { ANDROIDER_DB_VOLUME: volume, ANDROIDER_DB_VOLUME_EXTERNAL: String(volume !== spec.volume) });
    try {
      await docker(['compose', '--project-name', spec.project, '-f', compose, 'up', '-d', '--no-deps', recreate ? '--force-recreate' : '--no-recreate', service], { variables, timeout: 20 * 60 * 1000 });
    } catch (error) { throw commandError(error); }
  };

  let container = await inspect();
  const previous = await provisionedSecret(file).catch(error => { if (!container) throw error; });
  let expected: Provision | undefined;
  if (!container) {
    const volume = previous?.volume || spec.volume;
    if (service === 'postgres' && volume !== spec.volume) {
      throw new Error('检测到之前保存的 PostgreSQL 数据卷。请先迁移到 Androider 的 PostgreSQL 16 数据卷，再部署环境。');
    }
    const hasVolume = await volumeExists(volume);
    if (volume !== spec.volume && !hasVolume) throw new Error(`${spec.title} 原有的数据卷不存在。请在 Docker Desktop 中检查数据卷。`);
    const secret = previous?.secret || (hasVolume ? options.savedSecret : randomBytes(32).toString('hex'));
    if (!secret) throw new Error(`发现 ${spec.title} 的数据卷，但缺少原有连接凭据。请填写并保存原凭据后重试。`);
    expected = { secret, volume };
    await remember(file, expected);
    await composeUp(expected);
    container = await inspect();
    if (!container) throw new Error(`Docker 未创建 ${dockerName}，请在 Docker Desktop 中检查部署状态。`);
  }

  const labels = container.Config.Labels;
  let needsRecreate = false;
  if (service === 'postgres' && labels?.['com.docker.compose.project'] === spec.project &&
      labels?.['com.docker.compose.service'] === 'postgres' && container.Config.Image !== postgresImage) {
    if (!/(?:^|[:])16(?:[-.]|$)/.test(container.Config.Image)) throw new Error('现有 Androider PostgreSQL 容器不是 PostgreSQL 16。请先备份数据并迁移后再部署。');
    needsRecreate = true;
  }
  const volume = container.Mounts.find(mount => mount.Type === 'volume' && mount.Destination === spec.destination)?.Name;
  const bindings = Object.values(container.HostConfig.PortBindings || {}).flat();
  const binding = container.HostConfig.PortBindings?.[`${spec.containerPort}/tcp`]?.[0];
  if (labels?.['com.docker.compose.project'] !== spec.project || labels?.['com.docker.compose.service'] !== service || !volume ||
    bindings.length !== 1 || !allowedBindingHosts.has(binding?.HostIp ?? '') || binding?.HostPort !== String(spec.port)) {
    throw new Error(`Docker 已有同名容器 ${dockerName}，但它的项目、端口或数据卷与 Androider 配置不同。请手动配置连接。`);
  }
  if (service === 'postgres' && (varValue(container.Config.Env, 'POSTGRES_DB') !== 'androider' || varValue(container.Config.Env, 'POSTGRES_USER') !== 'androider')) {
    throw new Error('已有 PostgreSQL 容器使用其他数据库名称或用户名，请手动配置连接。');
  }
  if (service === 'minio' && varValue(container.Config.Env, 'MINIO_ROOT_USER') !== 'androider') {
    throw new Error('已有 MinIO 容器使用其他访问密钥，请手动配置连接。');
  }
  const containerSecret = varValue(container.Config.Env, spec.secretEnv);
  const secrets = [...new Set([expected?.secret, options.savedSecret, previous?.volume === volume ? previous.secret : undefined, containerSecret].filter((value): value is string => Boolean(value)))];
  if (!secrets.length) throw new Error(`无法从 ${dockerName} 读取连接凭据，请手动配置连接。`);
  if (needsRecreate) {
    const recovery = { secret: previous?.volume === volume ? previous.secret : secrets[0], volume };
    await remember(file, recovery);
    await composeUp(recovery, true);
    container = await inspect();
    if (!container) throw new Error(`Docker 未能重建 ${dockerName}，请在 Docker Desktop 中检查部署状态。`);
  }
  if (!container.State.Running) {
    try { await docker(['start', dockerName]); }
    catch (error) {
      if (service !== 'postgres' || !failedPostgresInitMount(container, error)) throw commandError(error);
      if (container.Config.Image !== postgresImage || container.Mounts.length !== 2 || !options.sqlPath) {
        throw new Error('旧 PostgreSQL 容器的初始化 SQL 挂载已失效。请恢复原挂载文件后重试。');
      }
      const current = await inspect();
      if (current?.Id !== container.Id || current.State.Running) throw new Error('PostgreSQL 容器状态已变化，请重新点击部署环境。');
      if (!await volumeExists(volume)) throw new Error('PostgreSQL 原有数据卷不存在，请在 Docker Desktop 中检查数据卷。');
      const inUse = await docker(['ps', '--quiet', '--filter', `volume=${volume}`]);
      if (inUse) throw new Error('PostgreSQL 数据卷正在由其他容器使用，请检查 Docker Desktop 后重试。');
      // Only replace the stopped Compose container. PostgreSQL remains on its original named volume.
      const recovery = { secret: previous?.volume === volume ? previous.secret : secrets[0], volume };
      await remember(file, recovery);
      await composeUp(recovery, true);
    }
  }

  const deadline = Date.now() + 150000;
  while (Date.now() < deadline) {
    const current = await inspect();
    if (!current?.State.Running) throw new Error(`${spec.title} 容器已停止，请在 Docker Desktop 中查看 ${dockerName} 的日志。`);
    if (!current.State.Health || current.State.Health.Status === 'healthy') {
      for (const secret of secrets) {
        try { await options.probe(secret); } catch { continue; }
        await remember(file, { secret, volume });
        return secret;
      }
    }
    await delay(2000);
  }
  throw new Error(`${spec.title} 未能在规定时间内通过连接验证。请检查 Docker Desktop 中的容器状态、日志和原有连接凭据。`);
}
