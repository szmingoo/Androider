import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

/**
 * 直接起真实的 http_service.py（用假的运行器脚本），验证协议与槽位释放语义。
 * 通过环境变量注入端口/令牌/超时；运行器脚本由 SCAN_RUNNER 占位替换，避免真实拉代码。
 */
const source = path.join(process.cwd(), 'scripts/code-scan-runtime/http_service.py');
const code = fs.readFileSync(source, 'utf8');

function launch(port, token, extra = {}) {
  const env = {
    ...process.env, SCAN_SERVICE_PORT: String(port), SCAN_SERVICE_TOKEN: token,
    SCAN_SERVICE_CONCURRENCY: '1', SCAN_SERVICE_TASK_TIMEOUT: '30',
    ...extra,
  };
  // 把 KINDS 指向一个假的运行器：立刻输出一条带结果的事件行。
  const runner = path.join(process.cwd(), '.test-data', `scan-fake-runner-${Date.now()}.py`);
  fs.writeFileSync(runner, 'import json,os,time\n'
    + 'time.sleep(float(os.environ.get("FAKE_DELAY","0.3")))\n'
    + 'print("AUTOTEST_CODE_REVIEW " + json.dumps({"result":{"ok":True}}, ensure_ascii=False), flush=True)\n');
  const work = path.join(process.cwd(), '.test-data', `scan-work-${Date.now()}`);
  fs.mkdirSync(work, { recursive: true });
  const patched = code.replace(
    'KINDS = {"review": "/app/run_review.py", "security": "/app/run_scan.py", "performance": "/app/run_scan.py"}',
    `KINDS = {"review": ${JSON.stringify(runner)}, "security": ${JSON.stringify(runner)}, "performance": ${JSON.stringify(runner)}}`
  ).replace('WORK_ROOT = "/work"', `WORK_ROOT = ${JSON.stringify(work)}`)
    .replace('cwd="/app"', `cwd=${JSON.stringify(process.cwd())}`);
  const file = path.join(process.cwd(), '.test-data', `http-service-${Date.now()}-${port}.py`);
  fs.writeFileSync(file, patched);
  const proc = spawnSync('python', ['--version'], { encoding: 'utf8' });
  const py = proc.status === 0 ? 'python' : 'python3';
  const child = spawn(py, [file], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stderrText = '';
  child.stderr.on('data', chunk => { child.stderrText += chunk; });
  return child;
}

function request(port, method, route, body, token = 't') {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method, path: route,
      headers: { Authorization: `Bearer ${token}`, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, res => {
      let text = '';
      res.on('data', chunk => text += chunk);
      res.on('end', () => { let json; try { json = JSON.parse(text); } catch { json = text; } resolve({ status: res.statusCode, json }); });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function waitFor(port, token) {
  for (let i = 0; i < 60; i++) {
    try { const r = await request(port, 'GET', '/health', undefined, token); if (r.status === 200) return; } catch { /* starting */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('service did not start');
}

const id1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const id2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const env = { REVIEW_MODEL_NAME: 'test' };

test('异步协议：POST 立即返回、GET /result 可轮询到完成、health 反映并发', async () => {
  const port = 18731;
  const child = launch(port, 't', { FAKE_DELAY: '0.4' });
  try {
    await waitFor(port, 't');
    const submit = await request(port, 'POST', '/scan', { kind: 'review', id: id1, env }, 't');
    assert.equal(submit.status, 200);
    assert.deepEqual(submit.json, { taskId: id1, accepted: true });
    const health = await request(port, 'GET', '/health', undefined, 't');
    assert.equal(health.json.version, 2);
    assert.ok(health.json.running >= 1);
    let result;
    for (let i = 0; i < 40; i++) {
      result = await request(port, 'GET', `/result?id=${id1}`, undefined, 't');
      if (result.json.status !== 'running') break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(result.json.status, 'completed', `status=${JSON.stringify(result.json)} stderr: ${child.stderrText}`);
    assert.deepEqual(result.json.result, { ok: true });
    const after = await request(port, 'GET', '/health', undefined, 't');
    assert.equal(after.json.running, 0, '任务完成后槽位必须释放');
  } finally { child.kill(); }
});

test('客户端停止轮询后任务仍在跑；槽位持有到任务结束（并发 1 时第二个提交应繁忙）', async () => {
  const port = 18732;
  const child = launch(port, 't', { FAKE_DELAY: '0.9' });
  try {
    await waitFor(port, 't');
    // 提交成功即视为客户端拿到 taskId；之后客户端退出（不再轮询）。
    const submit = await request(port, 'POST', '/scan', { kind: 'review', id: id2, env }, 't');
    assert.equal(submit.status, 200);
    const health = await request(port, 'GET', '/health', undefined, 't');
    assert.equal(health.json.running, 1, '客户端不再轮询，服务端任务仍在跑');
    const busy = await request(port, 'POST', '/scan', { kind: 'review', id: id1, env }, 't');
    assert.equal(busy.status, 503, '槽位被后台任务占用，第二个提交应繁忙');
    await new Promise(resolve => setTimeout(resolve, 1100));
    let result;
    for (let i = 0; i < 40; i++) {
      result = await request(port, 'GET', `/result?id=${id2}`, undefined, 't');
      if (result.json.status !== 'running') break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(result.json.status, 'completed', '客户端退出后任务仍应跑完');
    const after = await request(port, 'GET', '/health', undefined, 't');
    assert.equal(after.json.running, 0, '任务结束后槽位释放，不再泄漏');
    const ok = await request(port, 'POST', '/scan', { kind: 'review', id: id1, env }, 't');
    assert.equal(ok.status, 200, '槽位释放后新任务可提交');
  } finally { child.kill(); }
});
