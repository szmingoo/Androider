import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const directory = path.join(process.cwd(), '.test-data', `scan-service-async-${Date.now()}`);
fs.mkdirSync(directory, { recursive: true });
const bundle = path.join(directory, 'code-scan-docker.mjs');
await build({ entryPoints: ['src/main/code-scan-docker.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { runServiceScan } = await import(pathToFileURL(bundle).href);

const config = { location: 'service', serviceUrl: '', serviceToken: '', context: '', sshHost: '', sshKeyPath: '', image: '' };
const id = '11111111-1111-4111-8111-111111111111';

/** 起一个符合新协议的假扫描服务，用 count 控制并发与结果。 */
function server({ delayMs = 60, result = { summary: 'ok', findings: [] }, error, concurrentCap = 2 } = {}) {
  const state = { running: 0, maxRunning: 0, cancelled: 0, submits: 0, polls: 0, disconnectedPoll: 0 };
  const instance = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/scan' && req.method === 'POST') {
      state.submits++;
      if (state.running >= concurrentCap) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: '扫描服务繁忙，请稍后重试。' }));
        return;
      }
      state.running++;
      state.maxRunning = Math.max(state.maxRunning, state.running);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ taskId: id, accepted: true }));
      setTimeout(() => { state.running--; state.finished = error ? { error } : { result }; }, delayMs);
      return;
    }
    if (url.pathname === '/result') {
      state.polls++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (!state.finished) res.end(JSON.stringify({ status: 'running' }));
      else res.end(JSON.stringify({ status: state.finished.error ? 'failed' : 'completed', ...state.finished }));
      return;
    }
    if (url.pathname === '/cancel' && req.method === 'POST') {
      state.cancelled++;
      state.running = Math.max(0, state.running - 1);
      state.finished = { error: '任务已取消。' };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ cancelled: true }));
      return;
    }
    res.writeHead(404); res.end('{}');
  });
  return { state, instance, listen: () => new Promise(resolve => instance.listen(0, '127.0.0.1', () => resolve(instance.address().port))) };
}

test('异步服务：提交后立即返回 taskId，轮询拿到报告', async () => {
  const srv = server({ result: { summary: '报告内容' } });
  const port = await srv.listen();
  config.serviceUrl = `http://127.0.0.1:${port}`;
  try {
    let scanCalled = 0;
    const output = await runServiceScan(id, config, 'review', { REVIEW_MODEL_NAME: 'm' }, new AbortController().signal, () => scanCalled++);
    assert.deepEqual(output, { result: { summary: '报告内容' } });
    assert.equal(scanCalled, 1);
    assert.equal(srv.state.submits, 1);
    assert.ok(srv.state.polls >= 1, '至少轮询一次');
  } finally { srv.instance.close(); }
});

test('异步服务：任务失败返回错误，不抛异常', async () => {
  const srv = server({ error: '扫描服务任务超时。' });
  const port = await srv.listen();
  config.serviceUrl = `http://127.0.0.1:${port}`;
  try {
    const output = await runServiceScan(id, config, 'review', {}, new AbortController().signal, () => {});
    assert.deepEqual(output, { error: '扫描服务任务超时。' });
  } finally { srv.instance.close(); }
});

test('异步服务：用户取消时发送 /cancel', async () => {
  const srv = server({ delayMs: 10000 });
  const port = await srv.listen();
  config.serviceUrl = `http://127.0.0.1:${port}`;
  const controller = new AbortController();
  try {
    const pending = runServiceScan(id, config, 'review', {}, controller.signal, () => {});
    await new Promise(resolve => setTimeout(resolve, 1800)); // 等提交完成并进入轮询
    controller.abort();
    await assert.rejects(pending, /abort|This operation was aborted/i);
    assert.equal(srv.state.cancelled, 1, '取消时必须通知服务端释放槽位');
  } finally { srv.instance.close(); }
});

test('旧版同步服务：/scan 直接返回结果时保持兼容', async () => {
  const instance = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ result: { summary: '旧版报告' } }));
  });
  const port = await new Promise(resolve => instance.listen(0, '127.0.0.1', () => resolve(instance.address().port)));
  config.serviceUrl = `http://127.0.0.1:${port}`;
  try {
    let scanCalled = 0;
    const output = await runServiceScan(id, config, 'review', {}, new AbortController().signal, () => scanCalled++);
    assert.deepEqual(output, { result: { summary: '旧版报告' } });
    assert.equal(scanCalled, 1);
  } finally { instance.close(); }
});

test('异步服务：服务端繁忙返回 503 时透传错误文案', async () => {
  const srv = server({ concurrentCap: 0 });
  const port = await srv.listen();
  config.serviceUrl = `http://127.0.0.1:${port}`;
  try {
    await assert.rejects(runServiceScan(id, config, 'review', {}, new AbortController().signal, () => {}),
      /无法调用扫描服务：扫描服务繁忙/);
  } finally { srv.instance.close(); }
});
