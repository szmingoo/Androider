import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import sharp from 'sharp';

const project = process.cwd();
const dataPath = path.resolve('.test-data', `stability-loop-${Date.now()}`);
const device = 'loop-device';
const packageName = 'com.fixture.loop';
const yaml = 'android: {}\ntasks:\n  - name: Fixture task\n    flow:\n      - sleep: 100\n      - sleep: 200\n';
const recording = path.join(dataPath, 'regression');
fs.mkdirSync(recording, { recursive: true });
fs.writeFileSync(path.join(recording, 'recordings.json'), JSON.stringify({ rows: [{
  id: 'fixture', name: '循环脚本', createdAt: new Date().toISOString(), recordingDevice: device, recordingPackage: packageName,
  status: 'ready', runs: [], reference: { endpoint: 'http://127.0.0.1:19875', bucket: 'loop-tests', key: 'regression/sample.yaml', digest: createHash('sha256').update(yaml).digest('hex') }
}] }));

const worker = path.join(dataPath, 'worker-fixture.cjs');
fs.writeFileSync(worker, `
  const fs = require('node:fs');
  const path = require('node:path');
  process.on('message', input => {
    const start = Date.now(), fail = process.env.LOOP_FIXTURE_FAIL === '1';
    setTimeout(() => {
      process.send({type:'regression-steps', steps: [
        {index:1, task:'Fixture task', name:'开始动作', status:'passed', startedAt:new Date(start).toISOString(), endedAt:new Date(start+120).toISOString()},
        {index:2, task:'Fixture task', name:'完成检查', status:fail ? 'failed' : 'passed', startedAt:new Date(start+120).toISOString(), endedAt:new Date(start+400).toISOString()}
      ]});
      const report = path.join(process.cwd(), 'report', 'case-0.html');
      fs.mkdirSync(path.dirname(report), { recursive: true });
      fs.writeFileSync(report, '<html>Fixture Midscene</html>');
      process.send({type:'result', status:fail ? 'failed' : 'passed', error:fail ? 'Fixture assertion failed' : undefined, report}, () => process.exit(0));
    }, 750);
  });`);
const kea = path.join(dataPath, 'kea-fixture.cjs');
const rules = path.join(dataPath, 'fixture_rules.py');
fs.writeFileSync(rules, 'from kea2 import precondition\n@precondition(lambda self: True)\ndef fixture(): pass\n');
const login = { username: 'fixture-login-user', password: 'fixture-login-password' };
fs.writeFileSync(kea, `
  const fs = require('node:fs');
  const path = require('node:path');
  const config = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const emit = value => console.log('@@ANDROIDER@@' + JSON.stringify(value));
  process.stdin.setEncoding('utf8');
  let input = '';
  process.stdin.on('data', chunk => input += chunk);
  process.stdin.on('end', async () => {
    const expected = ${JSON.stringify(login)};
    const actual = JSON.parse(input);
    if (actual.username !== expected.username || actual.password !== expected.password || !config.autoLogin || config.takeScreenshots || config.explorationStillEvents || config.throttleMs !== 450 || config.maxEvents !== 200 || !config.script) process.exit(4);
    emit({ phase: 'login' });
    await new Promise(resolve => setTimeout(resolve, 1200));
    if (process.env.LOOP_FIXTURE_ISSUE === 'login') {
      emit({ loginResult: { status: 'failed', reason: '账号或密码错误' } });
      emit({ phase: 'finished' });
      process.exitCode = 3;
      return;
    }
    emit({ loginResult: { status: 'submitted' } });
    const nativeDir = path.join(config.directory, 'res_' + config.id);
    fs.mkdirSync(nativeDir, { recursive: true });
    fs.writeFileSync(path.join(nativeDir, 'bug_report.html'), '<html>Fixture Kea2</html>');
    emit({ phase: 'running' });
    console.log('Sending monkeyEvent (25)');
    if (process.env.LOOP_FIXTURE_ISSUE === '1') {
      const output = path.join(config.directory, 'res_' + config.id);
      setTimeout(() => {
        fs.mkdirSync(output, { recursive: true });
        fs.writeFileSync(path.join(output, 'result_' + config.id + '.json'), JSON.stringify({ fixture: { executed: 1, fail: 1 } }));
        emit({ issue: 'rule-failure' });
        console.log('Fixture rule failure ' + expected.password);
      }, 150);
    }
    const timer = setInterval(() => {
      if (fs.existsSync(config.stopFile)) {
        clearInterval(timer);
        emit({ phase: 'finished' });
      }
    }, 100);
  });`);
const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } }).png().toBuffer();
const env = { ...process.env, ANDROIDER_DATA_DIR: dataPath };
delete env.ELECTRON_RUN_AS_NODE;
const packaged = process.env.ANDROIDER_LOOP_EXECUTABLE;
const app = await electron.launch({ executablePath: packaged || electronPath, args: packaged ? [] : ['.'], env });
try {
  const page = await app.firstWindow();
  await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor();
  await app.evaluate(({ app, ipcMain, dialog, BrowserWindow }, args) => {
    BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false);
    const path = process.getBuiltinModule('path');
    const main = app.isPackaged ? path.join(process.resourcesPath, 'app.asar', 'dist', 'main.cjs') : args.modulePath;
    const require = process.getBuiltinModule('module').createRequire(main);
    require('minio').Client.prototype.getObject = async () => process.getBuiltinModule('stream').Readable.from([args.yaml]);
    const cp = process.getBuiltinModule('child_process');
    const { fork, execFile, spawn } = cp;
    const state = globalThis.loopFixture = { rounds: 0, reads: 0, renderingReads: 0, screenshots: 0, fail: false, issue: '', launches: [] };
    cp.fork = (file, command, options) => {
      if (!file.endsWith('worker.cjs')) return fork(file, command, options);
      state.rounds++;
      const child = fork(args.worker, command, { ...options, env: { ...options.env, LOOP_FIXTURE_FAIL: state.fail ? '1' : '0' } });
      const send = child.send.bind(child);
      child.send = (input, ...rest) => { state.launches.push(input.yamlLaunch ?? null); return send(input, ...rest); };
      return child;
    };
    cp.spawn = (file, command, options) => file.endsWith('python.exe') && command.some(value => value.endsWith('bridge.py'))
      ? spawn(process.execPath, [args.kea, command.at(-1)], { ...options, env: { ...options.env, ELECTRON_RUN_AS_NODE: '1', LOOP_FIXTURE_ISSUE: state.issue } }) : spawn(file, command, options);
    cp.execFile = (file, command, options, reply) => {
      if (!file.endsWith('adb.exe')) return execFile(file, command, options, reply);
      const text = command.join(' ');
      const respond = (value = '') => queueMicrotask(() => reply(null, value, ''));
      if (text === 'devices -l') return respond(`${args.device} device model:Fixture\n`);
      if (text.includes('pm list packages')) return respond(`package:${args.packageName}\n`);
      if (text.includes('boot_id')) return respond('74a573b2-f488-4dea-8138-e8c7052e8c21');
      if (text.includes('/proc/meminfo')) return respond(`cpu ${1000 + (++state.reads * 500)} 0 0 1000 0 0 0 0\nMemTotal: 5242880 kB\n`);
      if (text.includes('/proc/22/stat')) return respond(`22 (Fixture) S 0 0 0 0 0 0 0 0 0 0 ${state.reads * 20} 0 0 0 0 0 0 0 1 0`);
      if (text.includes('dumpsys meminfo')) return respond(`** MEMINFO in pid 22 [${args.packageName}] **\nPss Private Private Swap Rss\nTotal Dirty Clean Dirty Total\n TOTAL ${102400 + state.rounds * 10240} 50000 2000 0 220000\nTOTAL PSS: ${102400 + state.rounds * 10240} TOTAL RSS: 220000\n`);
      if (text.includes('dumpsys gfxinfo')) {
        const reads = ++state.renderingReads;
        return respond(`** Graphics info for pid 22 [${args.packageName}] **\nStats since: 10000000ns\nTotal frames rendered: ${reads * 20}\nJanky frames: ${reads * 4}\n`);
      }
      if (text.includes('date +%s')) return respond(`${Date.now() / 1000}`);
      if (text.includes('logcat')) return respond(text.includes('-b events') ? '' : `${args.packageName} Fixture failure log`);
      if (text.includes('uiautomator dump')) return respond('dumped to: /sdcard/androider-ui.xml');
      if (text.includes('androider-ui.xml')) return respond(`<hierarchy><node text="上传成功" bounds="[0,0][2,2]"/></hierarchy>`);
      if (text.includes('screencap')) { state.screenshots++; return respond(Buffer.from(args.png, 'base64')); }
      return respond();
    };
    ipcMain.removeHandler('devices');
    ipcMain.handle('devices', () => [{ id: args.device, label: 'MuMu Fixture', state: 'device' }]);
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [args.rules] });
    dialog.showSaveDialog = async (_window, options) => ({ canceled: false, filePath: require('node:path').join(args.dataPath, options.defaultPath) });
  }, { modulePath: path.join(project, 'dist', 'main.cjs'), yaml, device, packageName, worker, kea, rules, dataPath, png: png.toString('base64') });
  await page.evaluate(async packageName => {
    await window.api.minioSave({ endpoint: 'http://127.0.0.1:19875', bucket: 'loop-tests', prefix: 'regression', accessKey: 'fixture', secretKey: 'fixture-secret' });
    const { settings } = await window.api.state();
    await window.api.saveSettings({ ...settings, packageName });
    await window.api.stabilityScript(packageName);
  }, packageName);
  await page.reload();
  await page.getByRole('button', { name: '稳定性测试', exact: true }).click();
  await page.getByLabel('录制脚本', { exact: true }).selectOption('fixture');
  await page.getByLabel('循环轮数').fill('4');
  await page.getByLabel('轮末采样等待（秒）').fill('0');
  await page.getByLabel('成功检查文字（可选）').fill('上传成功');
  await page.getByText('异常恢复计时（可选）', { exact: true }).click();
  await page.getByLabel('计时起点步骤').fill('1');
  await page.getByLabel('计时终点步骤').fill('2');
  await page.getByRole('button', { name: '开始测试', exact: true }).click();
  await page.getByText('已完成全部循环。', { exact: true }).waitFor();
  const cards = page.locator('.loop-metrics > div');
  assert.deepEqual(await cards.locator('span').allTextContents(), ['异常重启', '崩溃', '运行时长', '内存泄漏筛查']);
  assert.equal(new Set(await cards.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top))).size, 1);
  const result = (await page.evaluate(() => window.api.stabilityLoopList()))[0];
  assert.deepEqual(result.results.map(round => round.pssMb), [110, 120, 130, 140]);
  assert(result.results.every(round => round.rssMb > round.pssMb && round.ussMb > 0 && round.timingMs === 400));
  assert.equal(result.midsceneReport, 'midscene-report.html');
  assert.equal(result.nativeReportReady, true);
  assert.deepEqual(await app.evaluate(() => globalThis.loopFixture.launches), [packageName, null, null, null]);
  await page.getByText('疑似泄漏', { exact: true }).waitFor();
  for (const title of ['应用 CPU 占用率', '应用内存占用率', 'PSS 内存', 'RSS 内存', 'USS 内存']) await page.getByRole('img', { name: `${title}波动图`, exact: true }).waitFor();
  const chartPair = page.locator('.loop-chart-pair > .performance-chart');
  assert.deepEqual(await chartPair.getByRole('heading').allTextContents(), ['USS 内存', '卡顿率']);
  await page.setViewportSize({ width: 1120, height: 760 });
  const positions = await chartPair.evaluateAll(nodes => nodes.map(node => {
    const { top, left } = node.getBoundingClientRect();
    return { top, left };
  }));
  assert.equal(positions[0].top, positions[1].top);
  assert(positions[0].left < positions[1].left);
  assert.equal((await page.evaluate(id => window.api.stabilityLoopPerformance(id), result.id)).intervalMs, 2000);
  await page.getByRole('button', { name: '导出报告', exact: true }).click();
  await page.getByRole('button', { name: '导出报告', exact: true }).and(page.locator('button:enabled')).waitFor();
  const report = fs.readFileSync(path.join(dataPath, `稳定性测试-${result.id.slice(0, 8)}.html`), 'utf8');
  assert.match(report, /恢复 P95/);
  assert.doesNotMatch(report, /关键步骤 P95|核心流程成功率/);
  assert.match(report, /宿主机负载、分辨率、帧率设置和多开都会影响结果，发布前的性能结论仍建议用真机确认/);
  assert.match(report, /aria-label="卡顿率"/);
  assert.match(report, /疑似泄漏/);
  assert.match(report, /RSS 峰值/);
  assert.match(report, /aria-label="USS 内存"/);
  await page.getByRole('button', { name: 'Midscene 报告', exact: true }).click();
  await page.getByRole('button', { name: 'Midscene 报告', exact: true }).and(page.locator('button:enabled')).waitFor();
  assert.match(fs.readFileSync(path.join(dataPath, `稳定性测试-Midscene-${result.id.slice(0, 8)}.html`), 'utf8'), /Fixture Midscene/);

  await app.evaluate(() => { globalThis.loopFixture.fail = true; });
  await page.getByRole('button', { name: '开始测试', exact: true }).click();
  await page.getByText(/第 1 轮失败。Fixture assertion failed/).waitFor();
  await page.getByRole('button', { name: '查看失败证据' }).click();
  await page.getByRole('img', { name: '失败截图' }).waitFor();
  await page.getByText(/Fixture failure log/).waitFor();

  await page.getByLabel('运行方式').selectOption('kea2');
  assert.equal(await page.getByLabel('循环轮数').count(), 0);
  assert.equal(await page.getByLabel('运行时间（分钟）').inputValue(), '30');
  assert.equal(await page.getByLabel('逐步截图').count(), 0);
  assert.equal(await page.getByRole('button', { name: '开始测试', exact: true }).isDisabled(), true);
  await page.getByLabel('当前规则脚本').filter({ hasText: 'fixture_rules.py' }).waitFor();
  await page.getByLabel('Figma 链接').waitFor();
  await page.getByLabel('操作间隔').fill('450');
  await page.getByLabel('探索事件上限').fill('200');
  const fillLogin = async () => {
    await page.getByLabel('自动登录账号').fill(login.username);
    await page.getByLabel('自动登录密码').fill(login.password);
  };
  await fillLogin();
  await assert.rejects(page.evaluate(({ deviceId, packageName }) => window.api.stabilityLoopStart({
    mode: 'kea2', stopBy: 'rounds', rounds: 5, settleSeconds: 0, deviceId, packageName
  }), { deviceId: device, packageName }), /仅支持按时间/);
  await assert.rejects(page.evaluate(({ deviceId, packageName }) => window.api.stabilityLoopStart({
    mode: 'kea2', stopBy: 'time', maxMinutes: 1, settleSeconds: 0, deviceId, packageName
  }), { deviceId: device, packageName }), /必须填写自动登录账号和密码/);
  const priorScreenshots = await app.evaluate(() => globalThis.loopFixture.screenshots);
  await page.getByRole('button', { name: '开始测试', exact: true }).click();
  await page.getByText('正在自动登录被测应用…', { exact: true }).waitFor();
  await page.getByText('正在运行 Kea2 探索…', { exact: true }).waitFor();
  const explorationDetail = page.getByRole('region', { name: '稳定性测试详情' });
  await explorationDetail.getByText('设定时长 30 分钟', { exact: true }).waitFor();
  assert.equal(await explorationDetail.getByText(/正在执行第 \d+ 轮|完成轮数/).count(), 0);
  await page.waitForFunction(async () => (await window.api.stabilityLoopList())[0].renderingSamples?.some(sample => sample.jankPercent === 20 && sample.elapsedMs >= 9900));
  await explorationDetail.getByRole('img', { name: '卡顿率波动图', exact: true }).waitFor();
  await page.getByRole('button', { name: '停止测试', exact: true }).click();
  await page.getByText('已停止测试，已保留已有结果。', { exact: true }).waitFor();
  const stopped = (await page.evaluate(() => window.api.stabilityLoopList()))[0];
  assert.equal(stopped.mode, 'kea2');
  assert.equal(stopped.status, 'stopped');
  assert.equal(stopped.currentRound, undefined);
  assert.equal(stopped.results[0].exploration.loginStatus, 'submitted');
  assert.equal(stopped.nativeReportReady, true);
  assert(stopped.kea2SessionId);
  assert.equal(await app.evaluate(() => globalThis.loopFixture.screenshots), priorScreenshots);
  await explorationDetail.getByRole('button', { name: 'Kea2 报告', exact: true }).click();
  await explorationDetail.getByRole('button', { name: 'Kea2 报告', exact: true }).and(page.locator('button:enabled')).waitFor();
  assert.match(fs.readFileSync(path.join(dataPath, `稳定性测试-Kea2-${stopped.id.slice(0, 8)}.html`), 'utf8'), /Fixture Kea2/);
  await explorationDetail.getByRole('button', { name: '导出报告', exact: true }).click();
  await explorationDetail.getByRole('button', { name: '导出报告', exact: true }).and(page.locator('button:enabled')).waitFor();
  const keaReport = fs.readFileSync(path.join(dataPath, `稳定性测试-${stopped.id.slice(0, 8)}.html`), 'utf8');
  assert.match(keaReport, /设定时长 30 分钟/);
  assert.doesNotMatch(keaReport, /完成轮数|失败轮次|轮末等待|<th>轮次|关键步骤 P95|核心流程成功率|fixture-login-password/);
  await page.getByRole('button', { name: '历史记录', exact: true }).click();
  assert.equal(await page.locator('.visual-history-table tbody tr').count(), 3);
  const historyRows = page.locator('.visual-history-table tbody tr');
  assert.equal(await historyRows.first().getByRole('button', { name: 'Kea2 报告', exact: true }).count(), 1);
  assert.equal(await historyRows.first().getByRole('button', { name: 'Midscene 报告', exact: true }).count(), 0);
  assert.equal(await historyRows.last().getByRole('button', { name: 'Midscene 报告', exact: true }).count(), 1);
  await page.getByRole('button', { name: '返回稳定性测试', exact: true }).click();
  await app.evaluate(() => {
    const timeout = AbortSignal.timeout;
    AbortSignal.timeout = milliseconds => timeout(milliseconds === 60000 ? 3000 : milliseconds);
    globalThis.loopFixture.issue = '1';
  });
  await page.getByLabel('运行时间（分钟）').fill('1');
  await fillLogin();
  await page.getByRole('button', { name: '开始测试', exact: true }).click();
  await page.getByText('已达到运行时间上限，已保留已有结果。', { exact: true }).waitFor();
  const timed = (await page.evaluate(() => window.api.stabilityLoopList()))[0];
  assert.equal(timed.status, 'completed');
  assert.equal(timed.stopBy, 'time');
  assert.equal(timed.maxMinutes, 1);
  await explorationDetail.getByRole('button', { name: '查看失败证据' }).click();
  await explorationDetail.getByText(/业务规则断言失败/).waitFor();
  await explorationDetail.getByRole('img', { name: '失败截图' }).waitFor();
  assert.equal(await app.evaluate(() => globalThis.loopFixture.screenshots), priorScreenshots + 1);
  assert.doesNotMatch(JSON.stringify(timed), /fixture-login-(user|password)/);
  const keaSessions = fs.readdirSync(path.join(dataPath, 'stability')).filter(name => /^[a-f\d-]{36}$/.test(name));
  assert.equal(keaSessions.length, 2);
  for (const id of keaSessions) for (const file of ['session.json', 'engine.json', 'execution.log']) {
    assert.doesNotMatch(fs.readFileSync(path.join(dataPath, 'stability', id, file), 'utf8'), /fixture-login-(user|password)/);
  }
  await explorationDetail.getByRole('button', { name: '导出报告', exact: true }).click();
  await explorationDetail.getByRole('button', { name: '导出报告', exact: true }).and(page.locator('button:enabled')).waitFor();
  const failedReport = fs.readFileSync(path.join(dataPath, `稳定性测试-${timed.id.slice(0, 8)}.html`), 'utf8');
  assert.match(failedReport, /alt="失败截图"/);
  assert.match(failedReport, /业务规则断言失败/);
  assert.doesNotMatch(failedReport, /fixture-login-(user|password)/);
  await app.evaluate(() => { globalThis.loopFixture.issue = 'login'; });
  await fillLogin();
  await page.getByRole('button', { name: '开始测试', exact: true }).click();
  await explorationDetail.getByText(/自动登录失败。账号或密码错误/).waitFor();
  const authFailure = (await page.evaluate(() => window.api.stabilityLoopList()))[0];
  assert.equal(authFailure.status, 'failed');
  assert.equal(authFailure.results[0].exploration.loginStatus, 'failed');
  assert.equal(authFailure.results[0].exploration.events, 0);
  console.log('PASS: repeat playback, performance and jank, shared Kea2 options and private login, time-based stop, failure-only screenshots and HTML export.');
} finally { await app.close(); }
