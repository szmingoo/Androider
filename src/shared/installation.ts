export interface ApkVersion {
  versionCode: string;
  versionName?: string;
}

export interface InstallationApk extends ApkVersion {
  id: string;
  name: string;
  size: number;
  packageName: string;
}

export type InstalledVersion =
  | { state: 'installed'; version: ApkVersion }
  | { state: 'absent' }
  | { state: 'unknown'; detail: string };

export function installationAction(current: InstalledVersion, target: ApkVersion): keyof typeof installationActionLabels {
  if (current.state === 'unknown') return 'unknown';
  if (current.state === 'absent') return 'install';
  const before = BigInt(current.version.versionCode);
  const after = BigInt(target.versionCode);
  if (before > after) return 'downgrade';
  return before === after ? 'reinstall' : 'upgrade';
}

export const installationActionLabels = {
  install: '首次安装', upgrade: '覆盖升级', reinstall: '同版本覆盖', downgrade: '版本降级', unknown: '无法判断'
} as const;

export interface InstallationTarget {
  deviceId: string;
  label: string;
  current: InstalledVersion;
  action: keyof typeof installationActionLabels;
}

export interface InstallationPreview {
  id: string;
  apkId: string;
  targets: InstallationTarget[];
}

export const installationStatusLabels = {
  verified: '已核实', failed: '失败', unverified: '待核实', skipped: '未执行'
} as const;

export interface InstallationResult extends InstallationTarget {
  after?: InstalledVersion;
  status: keyof typeof installationStatusLabels;
  detail?: string;
}

export interface InstallationReport {
  id: string;
  apk: InstallationApk;
  startedAt: string;
  finishedAt: string;
  results: InstallationResult[];
}

export function versionLabel(version: ApkVersion) {
  return version.versionName ? `${version.versionName}（${version.versionCode}）` : `版本号 ${version.versionCode}`;
}

export function installedVersionLabel(reading: InstalledVersion) {
  if (reading.state === 'installed') return versionLabel(reading.version);
  return reading.state === 'absent' ? '未安装' : '无法读取';
}

export function summarizeInstallation(report: InstallationReport) {
  const counts = { verified: 0, failed: 0, unverified: 0, skipped: 0 };
  for (const result of report.results) counts[result.status]++;
  return counts;
}
