import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const directory = path.join(process.cwd(), '.test-data', `ocr-model-${Date.now()}`);
fs.mkdirSync(directory, { recursive: true });
const bundle = path.join(directory, 'code-scan-docker.mjs');
await build({ entryPoints: ['src/main/code-scan-docker.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { dockerModel, normalizeOcrSettings, OcrConfiguration, describeDockerFailure } = await import(pathToFileURL(bundle).href);

const base = { location: 'local', context: '', sshHost: '', image: '', sshKeyPath: '', serviceUrl: '', serviceToken: '' };
const text = { baseUrl: 'http://localhost:1234/v1', model: 'qwen2.5-7b-instruct', apiKey: 'text-key' };

test('本地部署使用文本模型，本机地址映射为 host.docker.internal', () => {
  const model = dockerModel(text, base);
  assert.equal(model.url, 'http://host.docker.internal:1234/v1/chat/completions');
  assert.equal(model.name, 'qwen2.5-7b-instruct');
  assert.equal(model.key, 'text-key');
});

test('非本地部署保持文本模型地址原样', () => {
  const model = dockerModel({ ...text, baseUrl: 'http://192.168.53.1:1234/v1' }, { ...base, location: 'remote' });
  assert.equal(model.url, 'http://192.168.53.1:1234/v1/chat/completions');
  assert.equal(model.name, 'qwen2.5-7b-instruct');
});

test('本机部署的 HTTP 服务同样把本机模型地址映射为 host.docker.internal', () => {
  const serviceConfig = { ...base, location: 'service', serviceUrl: 'http://127.0.0.1:8090' };
  const model = dockerModel(text, serviceConfig);
  assert.equal(model.url, 'http://host.docker.internal:1234/v1/chat/completions');
  // 远程 HTTP 服务保持服务端可访问的地址原样。
  const remote = dockerModel({ ...text, baseUrl: 'http://192.168.53.1:1234/v1' },
    { ...serviceConfig, serviceUrl: 'http://192.168.53.1:8090' });
  assert.equal(remote.url, 'http://192.168.53.1:1234/v1/chat/completions');
});

test('接口路径已是 chat/completions 时不重复拼接', () => {
  const model = dockerModel({ ...text, baseUrl: 'https://api.example.com/v1/chat/completions' }, base);
  assert.equal(model.url, 'https://api.example.com/v1/chat/completions');
  assert.equal(model.key, 'text-key');
});

test('未配置文本模型时明确报错', () => {
  assert.throws(() => dockerModel(undefined, base), /文本模型/);
  assert.throws(() => dockerModel({ baseUrl: '', model: '', apiKey: '' }, base), /文本模型/);
});

test('旧 local/remote 配置一律迁移到 HTTP 服务模式，丢弃 Docker/SSH 字段', () => {
  const fromLocal = normalizeOcrSettings({ ...base, location: 'local', image: 'my-ocr:1', sshKeyPath: 'C:/keys/id_rsa' });
  assert.equal(fromLocal.location, 'service');
  assert.equal(fromLocal.image, '');
  assert.equal(fromLocal.sshKeyPath, '');
  const fromRemote = normalizeOcrSettings({ ...base, location: 'remote', context: 'x', sshHost: 'ssh://u@h',
    serviceUrl: ' http://192.168.53.1:8090/ ', serviceToken: 'my-token' });
  assert.equal(fromRemote.location, 'service');
  assert.equal(fromRemote.context, '');
  assert.equal(fromRemote.sshHost, '');
  assert.equal(fromRemote.serviceUrl, 'http://192.168.53.1:8090');
  assert.equal(fromRemote.serviceToken, 'my-token');
  // 无 location 的旧配置也不会报错，迁移为空地址的 HTTP 模式。
  const noLocation = normalizeOcrSettings({ serviceUrl: '', serviceToken: '' });
  assert.equal(noLocation.location, 'service');
  assert.equal(noLocation.serviceUrl, '');
});

test('HTTP 服务地址与令牌校验', () => {
  assert.doesNotThrow(() => normalizeOcrSettings({ ...base, location: 'service' }));
  assert.throws(() => normalizeOcrSettings({ ...base, location: 'service', serviceUrl: 'ssh://host' }), /HTTP 服务地址/);
  assert.throws(() => normalizeOcrSettings({ ...base, location: 'service', serviceUrl: 'http://host:99999' }), /HTTP 服务地址|端口/);
  assert.throws(() => normalizeOcrSettings({ ...base, location: 'service', serviceUrl: 'http://host:8090', serviceToken: 'has space' }), /令牌/);
});

test('旧配置缺字段可兼容，读写均为 HTTP 服务模式', () => {
  const legacy = new OcrConfiguration(directory).state();
  assert.equal(legacy.location, 'service');
  assert.equal(legacy.sshKeyPath, '');
  assert.equal(legacy.serviceUrl, '');
  assert.equal(legacy.serviceToken, '');
});

test('Docker/SSH 失败给出可操作的中文提示', () => {
  assert.match(describeDockerFailure('WARNING: UNPROTECTED PRIVATE KEY FILE! Permissions too open'), /私钥权限过宽/);
  assert.match(describeDockerFailure('Permission denied (publickey,password)'), /公钥认证失败/);
  assert.match(describeDockerFailure('ssh: Could not resolve hostname badhost'), /地址无法解析/);
  assert.match(describeDockerFailure('ssh: connect to host port 22: Connection refused'), /SSH 连接失败/);
  assert.match(describeDockerFailure('spawn docker ENOENT'), /安装 Docker CLI/);
  assert.equal(describeDockerFailure('some unrelated failure'), '');
});

test('扫描服务三种检查在独占任务目录运行，结束与重启都会各自清理', () => {
  const runtime = path.join(process.cwd(), 'scripts', 'code-scan-runtime');
  const service = fs.readFileSync(path.join(runtime, 'http_service.py'), 'utf8');
  const review = fs.readFileSync(path.join(runtime, 'run_review.py'), 'utf8');
  const scan = fs.readFileSync(path.join(runtime, 'run_scan.py'), 'utf8');
  // 服务为每个任务建独占目录并强制注入，三种检查都指向它。
  assert.match(service, /task_dir\s*\(task_id\)/);
  assert.match(service, /child\["SCAN_WORK_DIR"\]\s*=\s*directory/);
  assert.match(service, /purge_task\(task_id\)/);
  assert.match(service, /purge_orphans\(set\(\)\)/);
  assert.match(review, /SCAN_WORK_DIR/);
  assert.match(scan, /SCAN_WORK_DIR/);
  // 三种检查都经过同一个 execute 分发，结束路径统一清理。
  assert.match(service, /"review":\s*"\/app\/run_review\.py"/);
  assert.match(service, /"security":\s*"\/app\/run_scan\.py"/);
  assert.match(service, /"performance":\s*"\/app\/run_scan\.py"/);
});

test('扫描服务配置保存往返不含模型字段，且固定 HTTP 模式', () => {
  const config = new OcrConfiguration(directory);
  const input = { ...base, location: 'remote', sshHost: 'ssh://17742@192.168.31.147', image: 'my-ocr:1',
    serviceUrl: 'http://127.0.0.1:8090', serviceToken: 'tok' };
  const saved = config.save(input);
  assert.deepEqual(saved, { location: 'service', context: '', sshHost: '', image: '', sshKeyPath: '',
    serviceUrl: 'http://127.0.0.1:8090', serviceToken: 'tok' });
  const raw = JSON.parse(fs.readFileSync(path.join(directory, 'ocr.json'), 'utf8'));
  assert.equal('modelBaseUrl' in raw, false);
  assert.equal('modelKey' in raw, false);
  assert.equal(raw.location, 'service');
  assert.deepEqual(new OcrConfiguration(directory).state(), saved);
});
