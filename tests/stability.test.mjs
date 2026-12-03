import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = path.join(process.cwd(), '.test-data', `stability-unit-${Date.now()}`);
fs.mkdirSync(root, { recursive: true });
const bundle = path.join(root, 'stability.mjs');
await build({ entryPoints: ['src/main/stability.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { StabilityRunner, validateStabilityOptions, parseStabilityLog } = await import(pathToFileURL(bundle).href);
const fixture = path.resolve('tests/fixtures/stability-engine.mjs');
const device = { id: '127.0.0.1:16416', label: 'MuMu Test', state: 'device' };
const options = { minutes: 1, throttleMs: 300, maxEvents: 3, monitorPerformance: false };
const exploratoryOptions = { ...options, login: { username: 'tester', password: 'secret' } };
const until = async predicate => { const end = Date.now() + 6000; while (!predicate()) { if (Date.now() > end) throw new Error('timed out'); await new Promise(resolve => setTimeout(resolve, 20)); } };
function make(name, dependencies = {}) {
  const directory = path.join(root, name); fs.mkdirSync(directory, { recursive: true }); fs.writeFileSync(path.join(directory, 'python.exe'), '');
  const events = [], calls = [];
  const runner = new StabilityRunner(directory, 'adb', directory, fixture, update => events.push(update), {
    command: async (_adb, args) => { calls.push(args); return 'PID ARGS\n'; },
    launch: config => spawn(process.execPath, [fixture, config], { windowsHide: true }),
    ...dependencies
  });
  return { runner, events, calls, directory };
}

test('stability config rejects invalid bounds, shell input, and invalid scripts', () => {
  assert.deepEqual(validateStabilityOptions(options), { ...options, takeScreenshots: false });
  for (const patch of [{ minutes: 0 }, { minutes: 1.5 }, { minutes: 1441 }, { throttleMs: 0 }, { maxEvents: -1 }, { maxEvents: '3' }, { monitorPerformance: 'yes' }, { takeScreenshots: 'false' }, { takeScreenshots: null }, { script: { name: 'bad.exe', content: 'x' } }]) assert.throws(() => validateStabilityOptions({ ...options, ...patch }));
  for (const login of [undefined, { username: '', password: 'secret' }, { username: 'tester', password: '' }, { username: '   ', password: 'secret' }]) assert.throws(() => validateStabilityOptions({ ...exploratoryOptions, exploratory: true, login }), /探索测试必须填写自动登录账号和密码/);
  assert.deepEqual(validateStabilityOptions({ ...exploratoryOptions, exploratory: true }).login, exploratoryOptions.login);
  const { runner } = make('validation');
  assert.throws(() => runner.start(device, 'com.test;rm', options), /包名/);
  assert.throws(() => runner.read('../other'), /不存在/);
});

test('screenshot mode reaches the engine, persists per session, and is stated in the report', async () => {
  const { runner, directory } = make('screenshots');
  for (const takeScreenshots of [true, false]) {
    const started = runner.start(device, 'com.test.complete', { ...options, takeScreenshots });
    await until(() => !runner.active);
    const result = runner.read(started.id), config = JSON.parse(fs.readFileSync(path.join(runner.folder(started.id), 'engine.json'), 'utf8'));
    assert.equal(config.takeScreenshots, takeScreenshots);
    assert.equal(result.options.takeScreenshots, takeScreenshots);
    assert.match(fs.readFileSync(runner.reportFile(started.id), 'utf8'), new RegExp(`<th>逐步截图</th><td>${takeScreenshots ? '开启' : '关闭'}</td>`));
  }
  const restored = new StabilityRunner(directory, 'adb', directory, fixture, () => {});
  assert.deepEqual(restored.state().sessions.map(item => item.options.takeScreenshots).sort(), [false, true]);
});

test('log parser counts engine events and native crash/ANR without interpreting benign messages', () => {
  assert.deepEqual(parseStabilityLog('No crash found\nSending monkeyEvent (22 / 100)\n[Fastbot]*** ERROR *** // CRASH: x\n[Fastbot]*** ERROR *** ANR in x'), { steps: 22, crashes: 1, anrs: 1 });
  assert.deepEqual(parseStabilityLog('App appears 3 crash, 2 anr'), { steps: 0, crashes: 3, anrs: 2 });
});

test('exploration applies the configured duration without performance sampling and saves its mode', async () => {
  const { runner, directory } = make('exploration');
  const started = runner.start(device, 'com.test.complete', { ...exploratoryOptions, minutes: 1, monitorPerformance: true, exploratory: true });
  await until(() => !runner.active);
  const restored = new StabilityRunner(directory, 'adb', directory, fixture, () => {});
  const record = restored.read(started.id);
  assert.equal(record.status, 'completed');
  assert.equal(record.options.exploratory, true);
  assert.equal(record.options.minutes, 1);
  assert.equal(record.options.explorationStillEvents, 100);
  assert.equal(record.options.monitorPerformance, false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(runner.folder(started.id), 'engine.json'), 'utf8')).inAppGuard, true);
  assert.equal(record.performanceId, undefined);
  assert(!fs.existsSync(path.join(runner.folder(started.id), 'performance.json')));
  const report = fs.readFileSync(runner.reportFile(started.id), 'utf8');
  assert.match(report, /探索测试报告/);
  assert.match(report, /<th>配置时长<\/th><td>1 分钟<\/td>/);
  assert.doesNotMatch(report, /性能采样数据|性能采集错误/);
});

test('in-app guard corrections are logged, counted, and reported', async () => {
  const { runner } = make('guard');
  const started = runner.start(device, 'com.test.guard', { ...exploratoryOptions, exploratory: true });
  await until(() => !runner.active);
  const record = runner.read(started.id);
  assert.equal(record.status, 'completed');
  assert.equal(record.inAppGuardCount, 2);
  assert(record.logs.some(line => line.includes('收起 Android 快捷设置')));
  assert(record.logs.some(line => line.includes('关闭飞行模式')));
  assert.match(fs.readFileSync(runner.reportFile(started.id), 'utf8'), /<th>应用内约束纠正<\/th><td>2<\/td>/);
});

test('real child lifecycle saves history/report and distinguishes findings from engine errors', async () => {
  const { runner, directory } = make('lifecycle');
  for (const [pkg, status, code] of [['com.test.complete', 'completed', 0], ['com.test.rules', 'completed', 3], ['com.test.engineerror', 'failed', 4]]) {
    const run = runner.start(device, pkg, options);
    assert.throws(() => runner.start(device, pkg, options), /正在运行/);
    await until(() => !runner.active);
    const record = runner.read(run.id);
    assert.equal(record.status, status); assert.equal(record.exitCode, code); assert.equal(record.steps, 3);
    assert(record.logs.some(line => line.includes('界面已启动'))); assert(record.reportReady); assert(record.nativeReportReady);
    assert(fs.existsSync(runner.reportFile(run.id))); assert(fs.existsSync(runner.reportFile(run.id, true)));
    if (code === 3) { assert.equal(record.crashCount, 1); assert.equal(record.ruleFailures, 1); assert.equal(record.ruleExecutions, 3); }
  }
  const restored = new StabilityRunner(directory, 'adb', directory, fixture, () => {});
  assert.equal(restored.state().sessions.length, 3);
});

test('stop awaits the child, freezes counters and curves, and preserves prior records', async () => {
  let ticks = 0;
  const { runner } = make('stop', { performanceProbe: async () => ({ at: Date.now(), totalTicks: 1000 + ++ticks * 100, totalMemoryKb: 1024000, pssKb: 102400, processes: [{ pid: 5, ticks: ticks * 10, startTicks: 1 }] }) });
  const record = runner.start(device, 'com.test.hold', { ...options, maxEvents: 0, monitorPerformance: true });
  await until(() => runner.read(record.id).performance?.sampleCount >= 1);
  const stopped = await runner.stop(record.id);
  assert.equal(stopped.status, 'stopped'); assert(!runner.active); assert(stopped.performance.samples.length >= 1);
  await new Promise(resolve => setTimeout(resolve, 180));
  assert.deepEqual(runner.read(record.id), stopped);
  assert.equal((await runner.stop(record.id)).status, 'stopped');
});

test('stop during preparation cancels before engine launch and external monkey is not killed', async () => {
  let launches = 0;
  const { runner } = make('early', { command: async () => { await new Promise(resolve => setTimeout(resolve, 100)); return ''; }, launch: () => { launches++; throw new Error('must not launch'); } });
  const started = runner.start(device, 'com.test.hold', options);
  const result = await runner.stop(started.id);
  assert.equal(result.status, 'stopped'); assert.equal(launches, 0);
  const external = make('external', { command: async () => '123 com.android.commands.monkey.Monkey -p somebody.else\n' });
  const busy = external.runner.start(device, 'com.test.hold', options);
  await until(() => !external.runner.active);
  assert.match(external.runner.read(busy.id).error, /已有 Monkey/);
});

test('forced stop cleans only the native process belonging to this session', async () => {
  let runner, launched = false; const kills = [];
  const created = make('force', { stopTimeoutMs: 100,
    launch: config => { launched = true; return spawn(process.execPath, [fixture, config], { windowsHide: true }); },
    command: async (_adb, args) => {
      if (args.includes('kill')) { kills.push(args.at(-1)); return ''; }
      return launched && runner?.active ? `77 com.android.commands.monkey.Monkey --output-directory /sdcard/.androider-stability/${runner.active.id}/output_${runner.active.id}\n88 com.android.commands.monkey.Monkey -p other.app\n` : '';
    }
  }); runner = created.runner;
  const started = runner.start(device, 'com.test.ignorestop', options);
  await until(() => runner.read(started.id).steps >= 1);
  const result = await runner.stop(started.id);
  assert.equal(result.status, 'stopped'); assert(kills.includes('77')); assert(!kills.includes('88'));
});

test('missing executable and interrupted persisted session retain actionable error reports', async () => {
  const { runner, directory } = make('broken', { launch: () => spawn(path.join(root, 'not-an-executable.exe'), []) });
  const started = runner.start(device, 'com.test.complete', options);
  await until(() => !runner.active);
  assert.equal(runner.read(started.id).status, 'failed'); assert.match(runner.read(started.id).error, /ENOENT/);
  const file = path.join(directory, 'stability', started.id, 'session.json');
  const summary = JSON.parse(fs.readFileSync(file, 'utf8')); summary.status = 'running'; fs.writeFileSync(file, JSON.stringify(summary));
  const restored = new StabilityRunner(directory, 'adb', directory, fixture, () => {});
  assert.equal(restored.read(started.id).status, 'interrupted'); assert(restored.read(started.id).reportReady);
  assert(fs.existsSync(path.join(directory, 'stability', started.id, 'STOP')));
});

test('cleanup verifies recorded PID start time and cannot kill a reused PID', async () => {
  const stat = (pid, start) => `${pid} (name with ) spaces) ${Array.from({ length: 20 }, (_, i) => i === 0 ? 'S' : i === 19 ? start : '0').join(' ')}`;
  for (const sameProcess of [true, false]) {
    const kills = [];
    const { runner } = make(`identity-${sameProcess}`, { command: async (_adb, args) => {
      if (args.includes('kill')) { kills.push(args.at(-1)); return ''; }
      if (args.at(-1).includes('native.stat')) return stat(77, '123');
      if (args.at(-1).includes('/proc/77/stat')) return stat(77, sameProcess ? '123' : '456');
      return '';
    } });
    const started = runner.start(device, 'com.test.complete', options);
    await until(() => !runner.active);
    assert.equal(runner.read(started.id).status, 'completed');
    assert.deepEqual(kills, sameProcess ? ['77'] : []);
  }
});

test('lost device aborts a stalled engine, preserves the original error, and allows another run', async () => {
  let disconnected = true, checks = 0;
  const { runner } = make('lost-device', { stallMs: 80, pollMs: 30, stopTimeoutMs: 100, command: async (_adb, args) => {
    if (args.includes('ANDROIDER_HEALTH')) { checks++; if (disconnected) throw new Error('ADB 操作超时，设备无响应'); }
    if (args.at(-1).includes('native.stat') && disconnected) throw new Error('cleanup device offline');
    return '';
  } });
  const started = runner.start(device, 'com.test.stalled', options);
  await until(() => !runner.active);
  const record = runner.read(started.id);
  assert(checks >= 1); assert.equal(record.status, 'failed'); assert.match(record.error, /设备连接无响应/); assert(!/清理测试进程失败/.test(record.error));
  disconnected = false;
  const next = runner.start(device, 'com.test.complete', options);
  await until(() => !runner.active);
  assert.equal(runner.read(next.id).status, 'completed');
});

test('exit code one without the engine completion protocol is an execution failure, not a rule finding', async () => {
  const { runner } = make('abrupt-exit'); const started = runner.start(device, 'com.test.abrupt', options);
  await until(() => !runner.active);
  const record = runner.read(started.id); assert.equal(record.status, 'failed'); assert.match(record.error, /引擎异常退出/); assert.equal(record.ruleFailures, 0);
});
