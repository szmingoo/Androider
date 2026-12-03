import { fork } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const root = process.cwd();
const directory = path.join(root, 'test-results', 'midscene-live');
fs.mkdirSync(directory, { recursive: true });
const child = fork(path.join(root, 'dist', 'worker.cjs'), [], { cwd: directory, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
let result;
child.stdout.on('data', chunk => process.stdout.write(chunk));
child.stderr.on('data', chunk => process.stderr.write(chunk));
child.on('message', message => { if (message.type === 'log') console.log(message.message); else { result = message; fs.writeFileSync(path.join(directory, 'result.json'), JSON.stringify(message, null, 2)); } });
const timeout = setTimeout(() => child.kill(), 110000);
child.send({
  testCase: { id: 1, steps: '点击系统设置左侧菜单中的“应用”。只完成这一个点击后立刻结束任务，不要进行其他操作。', expected: '系统设置页面右侧标题显示“应用”。' },
  settings: { model: { provider: 'local', baseUrl: 'http://localhost:1234/v1', model: 'minicpm-v-4.6', apiKey: '' }, packageName: 'com.android.settings', caseTimeout: 90, continueOnFailure: true, maxConcurrency: 2 },
  deviceId: '127.0.0.1:16384', adbPath: path.join(root, 'tools', 'platform-tools', 'adb.exe'), reportDir: directory
});
await new Promise(resolve => child.once('close', resolve)); clearTimeout(timeout);
console.log(JSON.stringify(result || { error: 'Worker did not finish before timeout' }));
process.exitCode = result?.status === 'passed' ? 0 : 1;
