import fs from 'node:fs';
import path from 'node:path';
const config = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const output = path.join(config.directory, `res_${config.id}`);
fs.mkdirSync(output, { recursive: true });
const nativeLog = path.join(output, `fastbot_${config.id}.log`);
fs.writeFileSync(nativeLog, '');
console.log('@@ANDROIDER@@' + JSON.stringify({ phase: 'running' }));
console.log('界面已启动，正在探索');
let n = 0;
const timer = setInterval(() => {
  if (config.packageName === 'com.test.stalled' && n >= 1) return;
  console.log(`Sending monkeyEvent (${++n} / 10)`);
  if (config.packageName === 'com.test.abrupt' && n === 1) process.exit(1);
  if (config.packageName === 'com.test.guard' && n === 1) {
    console.log('@@ANDROIDER@@' + JSON.stringify({ inAppGuard: 'shade', guardCount: 1 }));
    console.log('@@ANDROIDER@@' + JSON.stringify({ inAppGuard: 'airplane', guardCount: 2 }));
  }
  if (config.packageName === 'com.test.rules' && n === 1) {
    fs.writeFileSync(path.join(output, `result_${config.id}.json`), JSON.stringify({ 'Rules.test_plan': { kind: 'property', executed: 3, fail: 1, error: 0 } }));
    fs.appendFileSync(nativeLog, '[Fastbot]*** ERROR *** // CRASH: com.test.rules (pid 5) (elapsed nanos: 123)\n');
  }
  const stopped = fs.existsSync(config.stopFile) && config.packageName !== 'com.test.ignorestop';
  const completed = !['com.test.hold', 'com.test.ignorestop', 'com.test.stalled'].includes(config.packageName) && n >= 3;
  if (stopped || completed) {
    clearInterval(timer);
    fs.writeFileSync(path.join(output, 'bug_report.html'), '<!doctype html><title>Test fixture report</title>');
    if (config.packageName === 'com.test.engineerror') { console.error('模拟引擎连接失败'); process.exit(4); }
    const exitCode = config.packageName === 'com.test.rules' ? 3 : 0;
    console.log('@@ANDROIDER@@' + JSON.stringify({ phase: 'finished', exitCode }));
    process.exit(exitCode);
  }
}, 100);
