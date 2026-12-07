import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const directory = path.join(process.cwd(), '.test-data', `provider-infer-${Date.now()}`);
fs.mkdirSync(directory, { recursive: true });
const bundle = path.join(directory, 'model-config.mjs');
await build({ entryPoints: ['src/shared/model-config.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm' });
const { isLocalModelUrl, midsceneModelFamily, usesGemmaVisionAdapter } = await import(pathToFileURL(bundle).href);

test('isLocalModelUrl 识别所有本地与内网部署地址', () => {
  const local = [
    'http://localhost:1234/v1', 'http://127.0.0.1:11434/v1', 'http://[::1]:8080/v1',
    'http://0.0.0.0:1234/v1', 'http://host.docker.internal:1234/v1',
    'http://192.168.31.147:1234/v1', 'http://10.0.0.8:1234/v1',
    'http://172.16.5.2:1234/v1', 'http://172.31.255.1:1234/v1', 'http://169.254.1.2:1234/v1'
  ];
  for (const url of local) assert.equal(isLocalModelUrl(url), true, `应识别为本地地址: ${url}`);
});

test('isLocalModelUrl 不把公网云模型地址误判为本地', () => {
  const cloud = ['https://api.deepseek.com', 'https://api.openai.com/v1', 'http://172.32.0.1:1234/v1', 'http://11.0.0.1:1234/v1'];
  for (const url of cloud) assert.equal(isLocalModelUrl(url), false, `应识别为非本地地址: ${url}`);
  assert.equal(isLocalModelUrl('not-a-url'), false);
});

test('midsceneModelFamily 按模型名推断豆包接入点，不依赖厂商字段', () => {
  assert.equal(midsceneModelFamily({ baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'ep-20241201123456', apiKey: '' }), 'doubao-seed');
  assert.equal(midsceneModelFamily({ baseUrl: 'https://any-proxy.example.com/v1', model: 'doubao-seed-1-6', apiKey: '' }), 'doubao-seed');
});

test('midsceneModelFamily 按模型名推断主流模型族，任意部署工具均生效', () => {
  const cases = [
    ['qwen3-vl-8b-instruct', 'qwen3-vl'],
    ['minicpm-v-4.6', 'qwen3-vl'],
    ['qwen2.5-vl-7b', 'qwen2.5-vl'],
    ['glm-4.6v-flash', 'glm-v'],
    ['gemma-3-4b-it', 'glm-v'],
    ['gemma-3-27b-it', 'glm-v'],
    ['deepseek-chat', 'deepseek'],
    ['gpt-4.1-mini', 'undefined']
  ];
  for (const [model, expected] of cases) {
    const got = midsceneModelFamily({ baseUrl: 'http://localhost:11434/v1', model, apiKey: '' });
    assert.equal(got ?? 'undefined', expected, `${model} 的适配器推断不正确`);
  }
});

test('midsceneModelFamily 覆盖 kimi / 混元 / 蚂蚁 / 小米 / 阶跃 / jev 六个模型族', () => {
  const cases = [
    ['kimi-k2-thinking', 'kimi'],
    ['kimi-latest', 'kimi'],
    ['moonshot-v1-8k', 'kimi'],
    ['kimi-k3', 'kimi3'],
    ['kimi3', 'kimi3'],
    ['hunyuan-vision', 'tencent-hy'],
    ['hy-vision', 'tencent-hy'],
    ['hunyuan-t1', 'tencent-hy'],
    ['ling-vl', 'ant-ling'],
    ['ling-plus', 'ant-ling'],
    ['ant-ling-flash', 'ant-ling'],
    ['mimo-vl-7b', 'xiaomi-mimo'],
    ['xiaomi-mimo-7b', 'xiaomi-mimo'],
    ['step-1v', 'step'],
    ['step-2', 'step'],
    ['stepfun-step3', 'step'],
    ['jev-7b', 'jev']
  ];
  for (const [model, expected] of cases) {
    const got = midsceneModelFamily({ baseUrl: 'https://api.example.com/v1', model, apiKey: '' });
    assert.equal(got, expected, `${model} 的适配器推断不正确`);
  }
});

test('midsceneModelFamily 六个扩展族也能按服务地址兜底推断', () => {
  const cases = [
    ['https://api.moonshot.cn/v1', 'kimi'],
    ['https://hunyuan.tencentcloudapi.com/v1', 'tencent-hy'],
    ['https://api.stepfun.com/v1', 'step'],
    ['https://api.xiaomimimo.com/v1', 'xiaomi-mimo']
  ];
  for (const [baseUrl, expected] of cases) {
    const got = midsceneModelFamily({ baseUrl, model: 'some-vision-model', apiKey: '' });
    assert.equal(got, expected, `${baseUrl} 的适配器推断不正确`);
  }
});

test('Midscene 支持的每一个模型族 Androider 都能推断（防止 Midscene 升级后漏适配）', () => {
  const typesFile = path.join(process.cwd(), 'node_modules', '@midscene', 'shared', 'dist', 'types', 'env', 'types.d.ts');
  const source = fs.readFileSync(typesFile, 'utf8');
  const declared = source.match(/export type TModelFamily = ([^;]+);/)?.[1]
    ?.split('|').map((s) => s.trim().replace(/'/g, '')).filter(Boolean);
  assert.ok(declared?.length, '应能从 Midscene 类型声明中解析出 TModelFamily 清单');

  // 每个族给一个代表性模型名；新增族时这里漏填会直接失败。
  const samples = {
    'ant-ling': 'ling-vl',
    'auto-glm': 'auto-glm',
    'auto-glm-multilingual': 'auto-glm-multilingual',
    deepseek: 'deepseek-chat',
    'doubao-seed': 'doubao-seed-1-6',
    'doubao-vision': 'doubao-vision',
    gemini: 'gemini-2.5-pro',
    'glm-v': 'glm-4.6v-flash',
    'gpt-5': 'gpt-5',
    'gpt-6': 'gpt-6',
    jev: 'jev-7b',
    kimi: 'kimi-k2-thinking',
    kimi3: 'kimi-k3',
    'qwen2.5-vl': 'qwen2.5-vl-7b',
    qwen3: 'qwen3-235b',
    'qwen3-vl': 'qwen3-vl-8b-instruct',
    'qwen3.5': 'qwen3.5-plus',
    'qwen3.6': 'qwen3.6-plus',
    qwen4: 'qwen4-8b',
    step: 'step-2',
    'tencent-hy': 'hunyuan-vision',
    'vlm-ui-tars': 'ui-tars-1.5',
    'vlm-ui-tars-doubao': 'doubao-ui-tars',
    'vlm-ui-tars-doubao-1.5': 'doubao-ui-tars-1.5',
    'xiaomi-mimo': 'mimo-vl-7b'
  };

  for (const family of declared) {
    const model = samples[family];
    assert.ok(model, `Midscene 新增了模型族 ${family}，请补上代表模型名和推断规则`);
    const got = midsceneModelFamily({ baseUrl: 'https://api.example.com/v1', model, apiKey: '' });
    assert.equal(got, family, `${model} 应推断为 ${family}，实得 ${got}`);
  }
});

test('gemma 视觉模型借用 glm-v 适配器时标记需要关闭 GLM 专属参数', () => {
  assert.equal(usesGemmaVisionAdapter({ baseUrl: 'http://127.0.0.1:1234/v1', model: 'gemma-3-4b-it', apiKey: '' }), true);
  assert.equal(usesGemmaVisionAdapter({ baseUrl: 'http://127.0.0.1:1234/v1', model: 'GEMMA-3-4B', apiKey: '' }), true);
  assert.equal(usesGemmaVisionAdapter({ baseUrl: 'http://127.0.0.1:1234/v1', model: 'qwen3-vl-8b-instruct', apiKey: '' }), false);
  assert.equal(usesGemmaVisionAdapter({ baseUrl: 'http://127.0.0.1:1234/v1', model: 'glm-4.6v-flash', apiKey: '' }), false);
});

test('worker 在 gemma 分支关闭 GLM 专属 thinking / response_format 参数', () => {
  const source = fs.readFileSync(path.join(process.cwd(), 'src', 'main', 'worker.ts'), 'utf8');
  assert.match(source, /\.\.\.\(gemma \? \{[\s\S]*?MIDSCENE_MODEL_REASONING_ENABLED: 'default'[\s\S]*?MIDSCENE_MODEL_RESPONSE_FORMAT: 'none'[\s\S]*?\} : \{\}\)/, 'gemma 分支须关闭 GLM 专属参数');
});
