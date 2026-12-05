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

test('扫描服务配置校验部署位置、Docker Context、SSH、镜像与 HTTP 服务', () => {
  assert.equal(normalizeOcrSettings({ ...base, image: '  androider-ocr:1.14.6  ' }).image, 'androider-ocr:1.14.6');
  assert.throws(() => normalizeOcrSettings({ ...base, location: 'bad' }), /部署位置/);
  assert.throws(() => normalizeOcrSettings({ ...base, location: 'remote' }), /Docker Context|SSH/);
  assert.throws(() => normalizeOcrSettings({ ...base, location: 'remote', context: 'x', sshHost: 'ssh://u@h' }), /Docker Context|SSH/);
  assert.throws(() => normalizeOcrSettings({ ...base, location: 'remote', sshHost: 'bad' }), /SSH/);
  assert.throws(() => normalizeOcrSettings({ ...base, image: 'bad image!' }), /镜像/);
});

test('HTTP 服务模式校验地址与令牌，且不保留 Docker/SSH 字段', () => {
  const service = normalizeOcrSettings({
    ...base, location: 'service', serviceUrl: ' http://192.168.53.1:8090/ ', serviceToken: 'my-token',
    sshHost: 'ssh://u@h', sshKeyPath: 'C:/keys/id_rsa'
  });
  assert.equal(service.serviceUrl, 'http://192.168.53.1:8090');
  assert.equal(service.serviceToken, 'my-token');
  assert.equal(service.sshHost, '');
  assert.equal(service.sshKeyPath, '');
  assert.throws(() => normalizeOcrSettings({ ...base, location: 'service' }), /HTTP 服务地址/);
  assert.throws(() => normalizeOcrSettings({ ...base, location: 'service', serviceUrl: 'ssh://host' }), /HTTP 服务地址/);
  assert.throws(() => normalizeOcrSettings({ ...base, location: 'service', serviceUrl: 'http://host:99999' }), /HTTP 服务地址|端口/);
  assert.throws(() => normalizeOcrSettings({ ...base, location: 'service', serviceUrl: 'http://host:8090', serviceToken: 'has space' }), /令牌/);
});

test('SSH 私钥路径仅在非本地场景保留，旧配置缺字段可兼容', () => {
  const remote = normalizeOcrSettings({ ...base, location: 'remote', sshHost: 'ssh://u@host', sshKeyPath: 'C:/keys/androider-ocr-key' });
  assert.equal(remote.sshKeyPath, 'C:/keys/androider-ocr-key');
  assert.equal(normalizeOcrSettings({ ...base, sshKeyPath: 'C:/keys/id_rsa' }).sshKeyPath, '');
  const legacy = new OcrConfiguration(directory).state();
  assert.equal(typeof legacy.sshKeyPath, 'string');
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

test('OCR 配置保存往返不含模型字段', () => {
  const config = new OcrConfiguration(directory);
  const input = { ...base, location: 'remote', sshHost: 'ssh://17742@192.168.31.147', image: 'my-ocr:1' };
  const saved = config.save(input);
  assert.deepEqual(saved, { location: 'remote', context: '', sshHost: input.sshHost, image: 'my-ocr:1', sshKeyPath: '', serviceUrl: '', serviceToken: '' });
  const raw = JSON.parse(fs.readFileSync(path.join(directory, 'ocr.json'), 'utf8'));
  assert.equal('modelBaseUrl' in raw, false);
  assert.equal('modelKey' in raw, false);
  assert.deepEqual(new OcrConfiguration(directory).state(), saved);
});
