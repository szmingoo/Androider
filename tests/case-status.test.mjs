import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const directory = path.join(process.cwd(), '.test-data', `case-status-${Date.now()}`);
fs.mkdirSync(directory, { recursive: true });
const bundle = path.join(directory, 'case-status.mjs');
await build({ entryPoints: ['src/shared/case-status.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm' });
const { caseExecutionStatus } = await import(pathToFileURL(bundle).href);

const result = (id, deviceId, status) => ({ id, deviceId, status, steps: '步骤', expected: '预期' });
const run = (results, overrides = {}) => ({
  id: `run-${Math.random()}`, kind: 'batch', startedAt: '2026-12-06T10:00:00.000Z', status: 'completed',
  deviceIds: [...new Set(results.map(item => item.deviceId))], results, logs: [], ...overrides
});

test('没有执行记录时显示未执行', () => {
  assert.deepEqual(caseExecutionStatus(1, []), { label: '未执行', tone: 'idle', detail: '暂无执行记录' });
});

test('最近一次已结束运行的单设备结果直接映射为状态', () => {
  const cases = [
    ['passed', '通过', 'passed'],
    ['failed', '失败', 'failed'],
    ['cancelled', '已停止', 'stopped'],
    ['skipped', '未执行', 'skipped'],
    ['pending', '等待中', 'waiting']
  ];
  for (const [status, label, tone] of cases) {
    const got = caseExecutionStatus(7, [run([result(7, 'device-a', status)])]);
    assert.equal(got.label, label, `${status} 的展示文案不正确`);
    assert.equal(got.tone, tone, `${status} 的样式分类不正确`);
  }
});

test('多设备执行时失败优先于通过并标记部分失败', () => {
  const runs = [run([result(3, 'device-a', 'passed'), result(3, 'device-b', 'failed')])];
  const got = caseExecutionStatus(3, runs);
  assert.equal(got.label, '部分失败');
  assert.equal(got.tone, 'partial');
  assert.match(got.detail, /device-a：通过/);
  assert.match(got.detail, /device-b：失败/);
});

test('全部设备通过才显示通过，混合停止显示部分停止', () => {
  const passed = caseExecutionStatus(4, [run([result(4, 'a', 'passed'), result(4, 'b', 'passed')])]);
  assert.equal(passed.tone, 'passed');
  const stopped = caseExecutionStatus(4, [run([result(4, 'a', 'passed'), result(4, 'b', 'cancelled')])]);
  assert.equal(stopped.label, '部分停止');
  assert.equal(stopped.tone, 'stopped');
});

test('正在执行的运行优先于历史结果，且执行中覆盖已通过的历史', () => {
  const oldRuns = [run([result(5, 'a', 'passed')])];
  const active = run([result(5, 'a', 'running'), result(5, 'b', 'pending')], { status: 'running' });
  const got = caseExecutionStatus(5, oldRuns, active);
  assert.equal(got.label, '执行中');
  assert.equal(got.tone, 'running');

  const finished = run([result(5, 'a', 'passed'), result(5, 'b', 'passed')], { status: 'running' });
  assert.equal(caseExecutionStatus(5, oldRuns, finished).tone, 'passed');
});

test('从多个运行中选最近一次含该用例的已结束运行', () => {
  const oldRun = run([result(9, 'a', 'failed')], { id: 'old' });
  const newRun = run([result(9, 'a', 'passed')], { id: 'new', startedAt: '2026-12-06T11:00:00.000Z' });
  const runningRun = run([], { id: 'current', status: 'running' });
  const got = caseExecutionStatus(9, [runningRun, newRun, oldRun]);
  assert.equal(got.tone, 'passed');
  assert.match(got.detail, /2026-12-06T11:00:00.000Z/);
});
