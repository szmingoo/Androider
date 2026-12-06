import { fork, execFile, type ChildProcess } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import type { RegressionStep } from '../shared/regression';
import type { Settings } from '../shared/types';

function kill(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => undefined);
  else child.kill('SIGKILL');
}

export type PlaybackResult = { status: 'passed' | 'failed' | 'cancelled'; message: string; report?: string; steps: RegressionStep[] };

export async function executeRegression(input: {
  workerPath: string; adbPath: string; reportDir: string; name: string; deviceId: string;
  settings: Settings; yaml: string; launch?: string; resetScroll?: boolean; signal: AbortSignal; progress?: (message: string) => void;
}): Promise<PlaybackResult> {
  const { signal, settings, reportDir } = input;
  await mkdir(reportDir, { recursive: true });
  signal.throwIfAborted();
  input.progress?.('正在连接 MuMu 实例…');
  const child = fork(input.workerPath, [], { execPath: process.execPath, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, cwd: reportDir, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true });
  return new Promise(resolve => {
    let result: { status: string; error?: string; report?: string } | undefined;
    let steps: RegressionStep[] = [];
    let failure: string | undefined;
    const abort = () => kill(child);
    const timer = setTimeout(() => { failure = `回放超过 ${settings.caseTimeout} 秒。`; kill(child); }, settings.caseTimeout * 1000);
    signal.addEventListener('abort', abort, { once: true });
    child.on('message', (message: any) => {
      if (message.type === 'result') result = message;
      if (message.type === 'regression-steps') steps = message.steps;
      if (message.type === 'progress') input.progress?.(message.progress.message);
    });
    child.once('error', error => { failure ||= error.message; });
    child.once('close', () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      const status = signal.aborted ? 'cancelled' : !failure && result?.status === 'passed' ? 'passed' : 'failed';
      const message = status === 'cancelled' ? '已停止回放。' : status === 'passed' ? '回放通过。' : failure || result?.error || '回放进程异常退出。';
      resolve({ status, message, steps, report: result?.report });
    });
    child.send({ testCase: { id: 0, name: input.name, steps: '', expected: '' }, settings, deviceId: input.deviceId,
      adbPath: input.adbPath, reportDir, yaml: input.yaml, yamlLaunch: input.launch, resetScroll: input.resetScroll }, error => {
      if (error) { failure ||= error.message; kill(child); }
    });
  });
}
