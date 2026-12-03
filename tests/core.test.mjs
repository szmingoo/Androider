import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
const root = process.cwd();
const testRoot = path.join(root, '.test-data', `core-${Date.now()}`);
fs.mkdirSync(testRoot, { recursive: true });
async function module(name) {
  const outfile = path.join(testRoot, name + '.mjs');
  await build({ entryPoints: [`src/main/${name}.ts`], outfile, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
  return import(pathToFileURL(outfile).href);
}
const domain = await module('domain');
const reports = await module('reports');
const { Runner } = await module('runner');

test('generated IDs are reassigned and malformed/truncated case content is rejected', () => {
  assert.deepEqual(domain.parseGeneratedCases('```json\n{"cases":[{"id":17,"steps":"操作","expected":"结果"}]}\n```'), [{ id: 1, name: '用例 1', steps: '操作', expected: '结果' }]);
  assert.throws(() => domain.parseGeneratedCases('{"cases":['), /JSON/);
  assert.throws(() => domain.parseGeneratedCases('{"cases":[{"steps":"","expected":"结果"}]}'), /空/);
  assert.throws(() => domain.validateCases([{ id: 1, steps: '', expected: '' }, { id: 1, steps: '', expected: '' }]), /重复/);
  assert.equal(domain.validateProject({ name: '', requirement: '', cases: [{ id: 7, steps: '', expected: '' }], nextCaseId: 1 }).nextCaseId, 8);
});

test('case names persist, empty names are rejected and legacy cases retain IDs', () => {
  const item = { id: 7, name: '  正确账号登录  ', steps: '登录', expected: '进入计划页' };
  assert.equal(domain.validateCases([item])[0].name, '正确账号登录');
  assert.throws(() => domain.validateCases([{ ...item, name: '   ' }]), /名称/);
  assert.throws(() => domain.validateCases([{ ...item, name: '名'.repeat(101) }]), /名称/);
  const legacy = domain.validateCases([{ id: 7, steps: item.steps, expected: item.expected }]);
  assert.equal(legacy[0].id, 7); assert.equal(legacy[0].name, '用例 7');
  const run = { id: randomUUID(), kind: 'single', startedAt: new Date().toISOString(), status: 'completed', deviceIds: ['a'], logs: [], results: [{ ...item, name: '<script>alert(1)</script>', deviceId: 'a', status: 'passed' }] };
  reports.writeReports(testRoot, run);
  const html = fs.readFileSync(path.join(testRoot, 'reports', run.id, 'index.html'), 'utf8');
  assert(html.includes('&lt;script&gt;')); assert(!html.includes('<script>'));
});
test('model endpoints and secret redaction', () => {
  assert.equal(domain.endpoint('http://localhost:1234/v1/', '/models'), 'http://localhost:1234/v1/models');
  assert.equal(domain.endpoint('https://example.com/v1/chat/completions', '/chat/completions'), 'https://example.com/v1/chat/completions');
  assert.throws(() => domain.endpoint('file:///tmp/file', '/models'));
  assert.throws(() => domain.endpoint('http://username:password@host/v1', '/models'));
  assert(!domain.redact('Error key=private and Bearer token', ['private']).includes('private'));
});
test('retention keeps latest per case and latest batch, deletes only unreferenced folders', () => {
  const runs = [
    { id: randomUUID(), kind: 'single', status: 'completed', results: [{ id: 1 }] },
    { id: randomUUID(), kind: 'batch', status: 'completed', results: [{ id: 1 }, { id: 2 }] },
    { id: randomUUID(), kind: 'single', status: 'completed', results: [{ id: 1 }] }
  ];
  const retained = reports.retainedRuns(runs, [1, 2]);
  assert.deepEqual(retained.map(r => r.id), runs.slice(0, 2).map(r => r.id));
  for (const run of runs) fs.mkdirSync(path.join(testRoot, 'reports', run.id), { recursive: true });
  reports.cleanOldReports(testRoot, runs, retained);
  assert(fs.existsSync(path.join(testRoot, 'reports', runs[0].id)));
  assert(!fs.existsSync(path.join(testRoot, 'reports', runs[2].id)));
  reports.cleanOldReports(testRoot, [{ id: '../../outside' }], []);
});

const worker = path.join(testRoot, 'fake-worker.cjs');
fs.writeFileSync(worker, `process.once('message', async input => {
process.send({type:'log',message:'START '+Date.now()});
if (input.testCase.steps==='hang') return setInterval(()=>{},1000);
setTimeout(()=>process.send({type:'result',status:input.testCase.steps==='fail'?'failed':'passed',error:input.testCase.steps==='fail'?'assertion failed':undefined},()=>process.exit(0)),140);
});`);
function runnerStore(settings = {}) {
  return { dataPath: testRoot, project: { cases: [{ id: 1 }, { id: 2 }] }, settings: { model: { apiKey: '' }, maxConcurrency: 2, continueOnFailure: true, caseTimeout: 5, ...settings }, runs: [], pendingRunIds: [], save() {} };
}
function completed(runner, cases, devices, onUpdate = () => {}) {
  return new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error('runner stuck')), 10000);
    runner.notify = run => { onUpdate(structuredClone(run)); if (run.status !== 'running') { clearTimeout(deadline); resolve(structuredClone(run)); } };
    runner.start(cases, devices, 'batch');
  });
}
test('two devices execute concurrently, each device executes cases in order, reports are emitted', async () => {
  const store = runnerStore(); const runner = new Runner(store, 'unused', worker, () => {});
  const run = await completed(runner, [{ id: 1, steps: 'pass', expected: 'ok' }, { id: 2, steps: 'pass', expected: 'ok' }], ['device-a', 'device-b']);
  assert(run.results.every(r => r.status === 'passed'));
  const a1 = run.results.find(r => r.id === 1 && r.deviceId === 'device-a');
  const a2 = run.results.find(r => r.id === 2 && r.deviceId === 'device-a');
  const b1 = run.results.find(r => r.id === 1 && r.deviceId === 'device-b');
  assert(new Date(b1.startedAt) < new Date(a1.finishedAt), 'devices must overlap');
  assert(new Date(a2.startedAt) >= new Date(a1.finishedAt), 'same-device cases must not overlap');
  assert(fs.existsSync(path.join(testRoot, 'reports', run.id, 'index.html')));
  assert(fs.existsSync(path.join(testRoot, 'reports', run.id, 'case-1.html')));
});
test('failed case stops only its own device queue when configured', async () => {
  const runner = new Runner(runnerStore({ continueOnFailure: false }), 'unused', worker, () => {});
  const updates = [];
  const run = await completed(runner, [{ id: 1, steps: 'fail', expected: 'bad' }, { id: 2, steps: 'pass', expected: 'ok' }], ['a', 'b'], update => updates.push(update));
  assert.equal(run.results.filter(r => r.status === 'failed').length, 2);
  assert.equal(run.results.filter(r => r.status === 'skipped').length, 2);
  assert(updates.some(update => update.status === 'running' && update.results.some(r => r.status === 'skipped')), 'skipped tasks must be published before the whole run finishes');
});

test('a workspace save error during execution is reported without interrupting the worker', async () => {
  const store = runnerStore();
  let attempts = 0;
  store.save = () => {
    if (attempts++ === 0) throw Object.assign(new Error('workspace.json is locked'), { code: 'EPERM' });
  };
  const updates = [];
  const runner = new Runner(store, 'unused', worker, () => {});
  const run = await completed(runner, [{ id: 1, steps: 'pass', expected: 'ok' }], ['device-a'], update => updates.push(update));
  assert.match(updates[0].persistenceWarning, /工作区记录暂时无法保存/);
  assert.equal(run.results[0].status, 'passed');
  assert.equal(run.persistenceWarning, undefined);
});

test('worker progress is published before completion, isolated per device and redacted', async t => {
  const progressWorker = path.join(testRoot, 'progress-worker.cjs');
  fs.writeFileSync(progressWorker, `process.once('message', input => {
    process.send({type:'progress',progress:{phase:'executing',message:input.deviceId+' '+input.settings.model.apiKey,step:1,totalSteps:2}});
    process.once('message', () => {
      process.send({type:'progress',progress:{phase:'asserting',message:'验证预期结果'}});
      process.send({type:'result',status:'passed'}, () => process.exit(0));
    });
  });`);
  const updates = [];
  let ready;
  const progressReady = new Promise(resolve => { ready = resolve; });
  const store = runnerStore({ model: { apiKey: 'unified-secret' } });
  const runner = new Runner(store, 'unused', progressWorker, run => {
    updates.push(structuredClone(run));
    if (run.results.every(r => r.progress?.phase === 'executing')) ready();
  });
  t.after(() => runner.stop());
  const deadline = setTimeout(() => ready(), 5000);
  t.after(() => clearTimeout(deadline));
  runner.start([{ id: 1, steps: 'pass', expected: 'ok' }], ['a', 'b'], 'single');
  await progressReady;
  assert.equal(runner.active.status, 'running');
  assert(runner.active.results.every(r => r.status === 'running' && r.progress.phase === 'executing'));
  for (const result of runner.active.results) {
    assert.equal(result.progress.step, 1);
    assert.equal(result.progress.totalSteps, 2);
    assert(result.progress.message.startsWith(result.deviceId + ' '));
    assert(!result.progress.message.includes('secret'));
  }
  for (const child of runner.children) child.send('finish');
  await runner.completion;
  assert(updates.some(run => run.status === 'running' && run.results.some(r => r.progress?.phase === 'asserting')));
  assert.equal(store.runs[0].status, 'completed');
  assert(store.runs[0].results.every(r => r.status === 'passed'));
});
test('stop kills active children and marks queued cases skipped', async () => {
  const runner = new Runner(runnerStore(), 'unused', worker, () => {});
  const pending = completed(runner, [{ id: 1, steps: 'hang', expected: 'ok' }, { id: 2, steps: 'pass', expected: 'ok' }], ['a', 'b']);
  await new Promise(resolve => setTimeout(resolve, 250)); await runner.stop();
  const run = await pending;
  assert.equal(run.status, 'cancelled');
  assert.equal(run.results.filter(r => r.status === 'cancelled').length, 2);
  assert.equal(runner.children.size, 0);
});
test('timed out child is killed before the following case begins', async () => {
  const runner = new Runner(runnerStore({ caseTimeout: .4 }), 'unused', worker, () => {});
  const run = await completed(runner, [{ id: 1, steps: 'hang', expected: 'ok' }, { id: 2, steps: 'pass', expected: 'ok' }], ['a']);
  assert.equal(run.results[0].status, 'failed'); assert.match(run.results[0].error, /超过/);
  assert.equal(run.results[1].status, 'passed');
});
