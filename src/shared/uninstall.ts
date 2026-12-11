export type UninstallFinding = 'present' | 'absent' | 'unknown';

export interface UninstallDeviceResult {
  deviceId: string;
  label: string;
  command: 'success' | 'failed' | 'skipped';
  detail?: string;
  users: { id: string; installed: UninstallFinding; record: UninstallFinding }[];
  paths: { path: string; before: UninstallFinding; after: UninstallFinding }[];
  notes: string[];
}

export interface UninstallReport {
  id: string;
  packageName: string;
  startedAt: string;
  finishedAt: string;
  devices: UninstallDeviceResult[];
}

export const uninstallStatusLabels = { passed: '已核实', failed: '失败', unverified: '无法核实' } as const;
export const uninstallCommandLabels = { success: 'ADB 返回成功', failed: 'ADB 命令失败', skipped: '未执行' } as const;
export const uninstallFindingLabels = { present: '存在', absent: '未发现', unknown: '无法核实' } as const;
export const uninstallDataScope = '数据核验覆盖各 Android 用户的应用私有目录、设备加密数据目录和主共享存储内的应用专属目录。';
export const uninstallAccessNote = '权限不足或存储不可访问时，相关路径记为「无法核实」。已授权 Root 的 ADB 会话可检查共享存储的实际目录。';

export function uninstallStatus(result: UninstallDeviceResult): keyof typeof uninstallStatusLabels {
  if (result.command === 'skipped' || result.users.some(user => user.installed === 'present') || result.paths.some(path => path.after === 'present')) return 'failed';
  if (result.users.length && result.paths.length && !result.notes.length &&
    result.users.every(user => user.installed === 'absent' && user.record === 'absent') &&
    result.paths.every(path => path.after === 'absent')) return 'passed';
  return 'unverified';
}

export function summarizeUninstall(report: UninstallReport) {
  const counts = { passed: 0, failed: 0, unverified: 0 };
  for (const device of report.devices) counts[uninstallStatus(device)]++;
  return counts;
}
