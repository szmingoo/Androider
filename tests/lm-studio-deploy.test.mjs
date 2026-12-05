import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const directory = path.join(process.cwd(), '.test-data', `lm-studio-deploy-${Date.now()}`);
fs.mkdirSync(directory, { recursive: true });
const bundle = path.join(directory, 'deploy.mjs');
await build({ entryPoints: ['src/main/lm-studio-deploy.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { deployLmStudioModel, stopLmStudioModel, lmStudioDeployModels } = await import(pathToFileURL(bundle).href);

function harness(installed, { loaded = [], scriptError, serverRunning = true, keepLoadedAfterUnload = false } = {}) {
  const calls = [];
  let currentLoaded = [...loaded];
  const run = async (command, args) => {
    calls.push([command, ...args]);
    if (args[0] === 'ls') return { stdout: JSON.stringify(installed), stderr: '' };
    if (args[0] === 'ps') return { stdout: JSON.stringify(currentLoaded), stderr: '' };
    if (args[0] === 'unload') {
      if (!keepLoadedAfterUnload) currentLoaded = currentLoaded.filter(entry => entry.modelKey !== args[1]);
      return { stdout: '', stderr: '' };
    }
    if (args[0] === 'server') {
      if (args[1] === 'status') return { stdout: JSON.stringify({ running: serverRunning, port: 1234 }), stderr: '' };
      return { stdout: '', stderr: '' };
    }
    if (args[0] === 'get') {
      assert.equal(args[2], '-y');
      installed = [{ modelKey: args[1].includes('Qwen3-VL') ? 'qwen3-vl-8b-instruct' : 'qwen2.5-7b-instruct', vision: args[1].includes('Qwen3-VL') }];
      return { stdout: 'Model already downloaded.', stderr: '' };
    }
    if (args[0] === '-NoProfile') {
      if (scriptError) throw new Error(scriptError);
      return { stdout: 'Model loaded', stderr: '' };
    }
    return { stdout: '', stderr: '' };
  };
  return { calls, run };
}

test('已下载但未加载的模型直接运行启动脚本，不再触发下载', async () => {
  const h = harness([{ modelKey: 'qwen3-vl-8b-instruct', vision: true }]);
  const progress = [];
  const result = await deployLmStudioModel('vision', message => progress.push(message), {
    run: h.run, cli: 'lms', script: 'Qwen3VL-8B.ps1', powershell: 'powershell.exe', verify: async () => true
  });
  assert.deepEqual(result, { baseUrl: 'http://127.0.0.1:1234/v1', model: 'qwen3-vl-8b-instruct', apiKey: '', port: 1234 });
  assert.equal(h.calls.some(call => call[1] === 'get'), false);
  assert.ok(h.calls.some(call => call.includes('-File') && call.includes('Qwen3VL-8B.ps1') && call.includes('1234')));
  assert.ok(progress.some(message => message.includes('运行') && message.includes('Qwen3VL-8B.ps1')));
});

test('未下载的模型先调用 LM Studio 下载，再运行文本模型脚本', async () => {
  const h = harness([]);
  const progress = [];
  const result = await deployLmStudioModel('text', message => progress.push(message), {
    run: h.run, cli: 'lms', script: 'Qwen2.5-7B.ps1', powershell: 'powershell.exe', verify: async () => true
  });
  const download = h.calls.find(call => call[1] === 'get');
  assert.ok(download);
  assert.equal(download[2], lmStudioDeployModels.text.downloadUrl);
  assert.equal(result.model, 'qwen2.5-7b-instruct');
  assert.ok(h.calls.some(call => call.includes('Qwen2.5-7B.ps1')));
  assert.ok(progress.some(message => message.includes('下载')));
});

test('已加载的模型跳过启动脚本，直接返回可填写的配置', async () => {
  const loaded = [{ modelKey: 'qwen3-vl-8b-instruct', vision: true }];
  const h = harness([{ modelKey: 'qwen3-vl-8b-instruct', vision: true }], { loaded });
  const progress = [];
  const result = await deployLmStudioModel('vision', message => progress.push(message), {
    run: h.run, cli: 'lms', script: 'Qwen3VL-8B.ps1', powershell: 'powershell.exe',
    verify: async () => { throw new Error('已加载时不应再验证脚本启动结果'); }
  });
  assert.deepEqual(result, { baseUrl: 'http://127.0.0.1:1234/v1', model: 'qwen3-vl-8b-instruct', apiKey: '', port: 1234 });
  assert.equal(h.calls.some(call => call[1] === 'get'), false);
  assert.equal(h.calls.some(call => call[0] === 'powershell.exe'), false);
  assert.ok(h.calls.some(call => call[1] === 'server' && call[2] === 'status'));
  assert.ok(progress.some(message => message.includes('已在 LM Studio 中加载')));
});

test('已加载但服务未启动时只启动服务，不重复启动模型', async () => {
  const loaded = [{ modelKey: 'qwen2.5-7b-instruct', vision: false }];
  const h = harness([{ modelKey: 'qwen2.5-7b-instruct', vision: false }], { loaded, serverRunning: false });
  const result = await deployLmStudioModel('text', () => {}, {
    run: h.run, cli: 'lms', script: 'Qwen2.5-7B.ps1', powershell: 'powershell.exe', verify: async () => true
  });
  assert.equal(result.model, 'qwen2.5-7b-instruct');
  assert.ok(h.calls.some(call => call[1] === 'server' && call[2] === 'start' && call.includes('1234')));
  assert.equal(h.calls.some(call => call[0] === 'powershell.exe'), false);
});

test('下载后模型标识带量化后缀时仍可识别，验证失败会报错', async () => {
  const run = async (_command, args) => {
    if (args[0] === 'ls') return { stdout: JSON.stringify([{ modelKey: 'qwen2.5-7b-instruct-q4_k_m', vision: false }]), stderr: '' };
    if (args[0] === 'ps') return { stdout: '[]', stderr: '' };
    if (args[0] === 'server') return { stdout: JSON.stringify({ running: true, port: 1234 }), stderr: '' };
    return { stdout: 'downloaded', stderr: '' };
  };
  const result = await deployLmStudioModel('text', () => {}, { run, cli: 'lms', script: 'Qwen2.5-7B.ps1', powershell: 'powershell.exe', verify: async () => true });
  assert.equal(result.model, 'qwen2.5-7b-instruct-q4_k_m');
  const h = harness([{ modelKey: 'qwen2.5-7b-instruct', vision: false }]);
  await assert.rejects(deployLmStudioModel('text', () => {}, {
    run: h.run, cli: 'lms', script: 'Qwen2.5-7B.ps1', powershell: 'powershell.exe', verify: async () => false
  }), /尚未报告模型加载完成/);
});

test('启动脚本失败时向上抛出错误且可以重试', async () => {
  const options = { cli: 'lms', script: 'Qwen3VL-8B.ps1', powershell: 'powershell.exe', verify: async () => true };
  const failed = harness([{ modelKey: 'qwen3-vl-8b-instruct', vision: true }], { scriptError: '加载失败' });
  await assert.rejects(deployLmStudioModel('vision', () => {}, { ...options, run: failed.run }), /加载失败/);
  const retry = harness([{ modelKey: 'qwen3-vl-8b-instruct', vision: true }]);
  const result = await deployLmStudioModel('vision', () => {}, { ...options, run: retry.run });
  assert.equal(result.model, 'qwen3-vl-8b-instruct');
});

test('停运已加载模型会调用 lms unload 并确认模型不再运行', async () => {
  const loaded = [{ modelKey: 'qwen3-vl-8b-instruct', vision: true }];
  const h = harness([], { loaded });
  const progress = [];
  const result = await stopLmStudioModel('vision', message => progress.push(message), { run: h.run, cli: 'lms' });
  assert.deepEqual(result, { model: 'qwen3-vl-8b-instruct', stopped: true, message: 'Qwen3 VL 8B Instruct 已从内存卸载，已下载的模型文件仍保留。' });
  assert.ok(h.calls.some(call => call[1] === 'unload' && call[2] === 'qwen3-vl-8b-instruct'));
  assert.ok(progress.some(message => message.includes('正在从内存卸载')));
  assert.equal(h.calls.some(call => call[1] === '-NoProfile'), false);
});

test('未运行的模型点击停运不会调用卸载命令', async () => {
  const h = harness([]);
  const result = await stopLmStudioModel('text', () => {}, { run: h.run, cli: 'lms' });
  assert.deepEqual(result, { model: 'qwen2.5-7b-instruct', stopped: false, message: 'Qwen2.5 7B Instruct 当前未运行，无需卸载。' });
  assert.equal(h.calls.some(call => call[1] === 'unload'), false);
});

test('卸载后模型仍在运行会向上报错', async () => {
  const h = harness([], { loaded: [{ modelKey: 'qwen2.5-7b-instruct', vision: false }], keepLoadedAfterUnload: true });
  await assert.rejects(stopLmStudioModel('text', () => {}, { run: h.run, cli: 'lms' }), /仍在运行/);
});

test('两个模型都运行时，停运文本模型只卸载 Qwen2.5-7B', async () => {
  const h = harness([], { loaded: [
    { modelKey: 'qwen3-vl-8b-instruct', vision: true },
    { modelKey: 'qwen2.5-7b-instruct', vision: false }
  ] });
  await stopLmStudioModel('text', () => {}, { run: h.run, cli: 'lms' });
  assert.deepEqual(h.calls.filter(call => call[1] === 'unload').map(call => call[2]), ['qwen2.5-7b-instruct']);
  const after = await h.run('lms', ['ps', '--json'], 15000);
  assert.deepEqual(JSON.parse(after.stdout).map(entry => entry.modelKey), ['qwen3-vl-8b-instruct']);
});
