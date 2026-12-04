import { isMap, parseDocument, LineCounter } from 'yaml';

export function validateRegressionYaml(yaml: string, packageName?: string, launchInYaml = true) {
  if (typeof yaml !== 'string' || Buffer.byteLength(yaml) > 1024 * 1024) throw new Error('YAML 文件不能超过 1 MB。');
  const lineCounter = new LineCounter();
  const document = parseDocument(yaml, { lineCounter });
  const error = document.errors[0];
  if (error) throw new Error('YAML 第 ' + (error.linePos?.[0].line ?? lineCounter.linePos(error.pos[0]).line) + ' 行：' + error.message.split('\n')[0]);
  const script = document.toJS({ maxAliasCount: 50 });
  if (!script?.android || typeof script.android !== 'object' || Array.isArray(script.android)) throw new Error('录制回放需要包含 android 配置的 YAML 脚本。');
  if (['web', 'page', 'browser', 'computer', 'harmony', 'ios'].some(key => script[key] != null)) throw new Error('回归脚本只能包含一个 Android 目标。');
  if (!Array.isArray(script.tasks) || !script.tasks.length || script.tasks.some((task: any) => !task || !Array.isArray(task.flow) || !task.flow.length)) {
    throw new Error('YAML 必须包含至少一个有操作步骤的任务。');
  }
  // Output destinations belong to Androider. A recorded script may otherwise
  // contain a path from the machine that originally exported the YAML.
  const android = document.get('android', true);
  if (!isMap(android)) throw new Error('android 配置需要是独立的 YAML 映射。');
  for (const key of ['deviceId', 'remoteAdbHost', 'remoteAdbPort', 'androidAdbPath', 'displayId', 'output', 'unstableLogContent']) {
    android.delete(key);
  }
  if (!launchInYaml) android.delete('launch');
  else if (packageName) android.set('launch', packageName);
  const agent = document.get('agent', true);
  if (isMap(agent)) {
    for (const key of ['output', 'unstableLogContent', 'generateReport', 'reportFileName', 'testId', 'outputFormat']) agent.delete(key);
  }
  return {
    playback: document.toString(),
    stepCount: script.tasks.reduce((sum: number, task: { flow: unknown[] }) => sum + task.flow.length, 0),
    name: typeof script.tasks[0].name === 'string' ? script.tasks[0].name.trim().slice(0, 100) : '',
    launch: packageName ?? (typeof script.android.launch === 'string' ? script.android.launch.trim() || undefined : undefined)
  };
}
