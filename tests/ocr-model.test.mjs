import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const directory = path.join(process.cwd(), '.test-data', `ocr-model-${Date.now()}`);
fs.mkdirSync(directory, { recursive: true });
const stub = path.join(directory, 'electron-stub.mjs');
fs.writeFileSync(stub, `export const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: value => Buffer.from('enc:' + value),
  decryptString: value => Buffer.from(value.toString('utf8').replace(/^enc:/, '')).toString('utf8')
};\n`);
const bundle = path.join(directory, 'code-scan-docker.mjs');
await build({ entryPoints: ['src/main/code-scan-docker.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm', packages: 'external',
  alias: { electron: stub } });
const { dockerModel, normalizeOcrSettings, OcrConfiguration } = await import(pathToFileURL(bundle).href);

const base = { location: 'local', context: '', sshHost: '', image: '', modelBaseUrl: '', modelName: '', modelKey: '' };
const text = { baseUrl: 'http://localhost:1234/v1', model: 'qwen2.5-7b-instruct', apiKey: 'text-key' };

test('OCR 独立模型地址与名称优先于文本模型，接口路径自动补全', () => {
  const config = { ...base, modelBaseUrl: 'https://api.deepseek.com/v1/', modelName: 'deepseek-chat', modelKey: 'ocr-key' };
  const model = dockerModel(text, config);
  assert.equal(model.url, 'https://api.deepseek.com/v1/chat/completions');
  assert.equal(model.name, 'deepseek-chat');
  assert.equal(model.key, 'ocr-key');
});

test('OCR 留空时回退文本模型，本机地址映射为 host.docker.internal', () => {
  const model = dockerModel(text, base);
  assert.equal(model.url, 'http://host.docker.internal:1234/v1/chat/completions');
  assert.equal(model.name, 'qwen2.5-7b-instruct');
  assert.equal(model.key, 'text-key');
});

test('本机地址仅在 OCR 未配置时回退，配置了公网地址不再改写', () => {
  const model = dockerModel(text, { ...base, modelBaseUrl: 'http://10.0.0.8:1234/v1', modelName: 'internal' });
  assert.equal(model.url, 'http://10.0.0.8:1234/v1/chat/completions');
  assert.equal(model.key, 'text-key');
});

test('既无 OCR 模型也无文本模型时明确报错', () => {
  assert.throws(() => dockerModel(undefined, base), /模型|文本模型/);
});

test('模型地址必须是合法 http(s) URL，密钥长度受限', () => {
  assert.throws(() => normalizeOcrSettings({ ...base, modelBaseUrl: 'ftp://bad' }), /地址|URL/);
  assert.throws(() => normalizeOcrSettings({ ...base, modelKey: 'x'.repeat(1025) }), /格式/);
  assert.equal(normalizeOcrSettings({ ...base, modelBaseUrl: '  https://api.example.com/v1  ' }).modelBaseUrl, 'https://api.example.com/v1');
});

test('OCR 配置加密保存模型 Key，state 回显明文，留空沿用', () => {
  const config = new OcrConfiguration(directory);
  const first = config.save({ ...base, modelBaseUrl: 'https://api.example.com/v1', modelName: 'm1', modelKey: 'secret-1' });
  assert.equal(first.modelKey, 'secret-1');
  assert.equal(first.hasModelKey, undefined);
  assert(!fs.readFileSync(path.join(directory, 'ocr.json'), 'utf8').includes('secret-1'));
  const reloaded = new OcrConfiguration(directory);
  assert.equal(reloaded.state().modelKey, 'secret-1');
  const kept = reloaded.save({ ...base, modelBaseUrl: 'https://api.example.com/v1', modelName: 'm1', modelKey: '' });
  assert.equal(kept.modelKey, 'secret-1');
  const cleared = reloaded.save({ ...base, modelBaseUrl: 'https://other.example.com/v1', modelName: 'm2', modelKey: '' });
  assert.equal(cleared.modelKey, '');
});
