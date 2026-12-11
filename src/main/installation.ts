import { adbCommand, ApkInstallError, installApk } from './adb';
import {
  installationAction, installationActionLabels, installationStatusLabels, installedVersionLabel, summarizeInstallation, versionLabel,
  type InstallationApk, type InstallationReport, type InstallationResult, type InstallationTarget, type InstalledVersion
} from '../shared/installation';

const describeError = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 600);
const escape = (value: string) => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));
const packageLine = /^package:([\w.]+)(?:[ \t]+versionCode:(\d+))?$/;

async function listedPackage(shell: (args: string[]) => Promise<string>, packageName: string, withCode: boolean) {
  const options = withCode ? ['--show-versioncode'] : [];
  const output = await shell(['pm', 'list', 'packages', '--user', 'current', ...options, packageName]);
  const packages = output.trim() ? output.trim().split(/\r?\n/).map(line => packageLine.exec(line.trim())) : [];
  if (packages.some(line => !line)) throw new Error('Android 包管理器未返回有效的安装状态。');
  return packages.find(line => line?.[1] === packageName);
}

function packageVersionFromDump(output: string, packageName: string) {
  const packages = output.split(/^(?=\S)/m).find(section => section.startsWith('Packages:'));
  const entries = packages?.split(/^(?=[ \t]+Package \[)/m);
  const entry = entries?.find(item => item.trimStart().startsWith(`Package [${packageName}]`));
  return {
    code: entry?.match(/^[ \t]+versionCode=(\d+)(?:[ \t]|$)/m)?.[1],
    name: entry?.match(/^[ \t]+versionName=([^\r\n]*)/m)?.[1]?.trim(),
    installed: /^[ \t]+User \d+:[^\r\n]*\binstalled=true\b/m.test(entry ?? '')
  };
}

export async function readInstalledVersion(adbPath: string, deviceId: string, packageName: string): Promise<InstalledVersion> {
  const shell = (args: string[]) => adbCommand(adbPath, ['-s', deviceId, 'shell', ...args], 6000);
  try {
    // Older Android versions may lack --show-versioncode. The exact package
    // match is still required before reading its version from dumpsys.
    const matched = await listedPackage(shell, packageName, true).catch(() => listedPackage(shell, packageName, false));
    const dump = await shell(['dumpsys', 'package', packageName]).catch(error => {
      if (!matched) throw error;
      return '';
    });
    const version = packageVersionFromDump(dump, packageName);
    if (!matched && !version.installed) return { state: 'absent' };
    const code = matched?.[2] ?? version.code;
    if (!code) throw new Error('找到了目标包，但 Android 未返回版本号。');
    if (version.code && version.code !== code) throw new Error('查询期间设备上的版本发生变化，请刷新预检。');
    return {
      state: 'installed',
      version: { versionCode: BigInt(code).toString(), versionName: version.name && version.name !== 'null' ? version.name : undefined }
    };
  } catch (error) {
    return { state: 'unknown', detail: describeError(error) };
  }
}

export async function installAndVerify(adbPath: string, preview: InstallationTarget, apk: InstallationApk, file: string): Promise<InstallationResult> {
  const current = await readInstalledVersion(adbPath, preview.deviceId, apk.packageName);
  const action = installationAction(current, apk);
  const target = { ...preview, current, action };
  if (current.state === 'unknown') return { ...target, status: 'skipped', detail: current.detail };
  const previous = preview.current;
  if (current.state !== previous.state || (current.state === 'installed' && previous.state === 'installed' &&
    (current.version.versionCode !== previous.version.versionCode ||
      (current.version.versionName && previous.version.versionName && current.version.versionName !== previous.version.versionName)))) {
    return { ...target, status: 'skipped', detail: `预检时为「${installedVersionLabel(previous)}」，当前版本已变化，请刷新预检后重试。` };
  }
  if (action === 'downgrade') return { ...target, status: 'skipped', detail: '目标 APK 的版本号低于已安装版本。' };

  let failure: string | undefined;
  let rejected = false;
  try {
    await installApk(adbPath, preview.deviceId, file, apk.name);
  } catch (error) {
    failure = describeError(error);
    rejected = error instanceof ApkInstallError && error.rejectedByAndroid;
  }
  const after = await readInstalledVersion(adbPath, preview.deviceId, apk.packageName);
  if (rejected) return { ...target, after, status: 'failed', detail: failure };
  if (after.state === 'unknown') {
    const detail = failure ? `${failure} 安装后无法读取版本：${after.detail}` : after.detail;
    return { ...target, after, status: 'unverified', detail };
  }
  if (after.state !== 'installed' || after.version.versionCode !== apk.versionCode ||
    (apk.versionName && after.version.versionName && apk.versionName.trim() !== after.version.versionName)) {
    if (failure) return { ...target, after, status: 'unverified', detail: `${failure} 本次读回未发现目标版本，请刷新预检确认。` };
    return { ...target, after, status: 'failed', detail: '读取到的安装结果与目标 APK 版本不一致。' };
  }
  if (failure && action === 'reinstall') {
    return { ...target, after, status: 'unverified', detail: `${failure} 设备原先已是此版本，无法确认本次覆盖安装。` };
  }
  return { ...target, after, status: 'verified', detail: failure && `${failure} 随后已从设备核实目标版本。` };
}

export function renderInstallationReport(report: InstallationReport) {
  const { apk } = report;
  const counts = summarizeInstallation(report);
  const summary = Object.entries(installationStatusLabels).map(([status, label]) => `${counts[status as keyof typeof counts]} 台${label}`).join(' · ');
  const rows = report.results.map(result => `<tr>
    <td>${escape(result.label)}<br><small>${escape(result.deviceId)}</small></td>
    <td>${installationActionLabels[result.action]}</td><td>${escape(installedVersionLabel(result.current))}</td>
    <td>${escape(versionLabel(apk))}</td><td>${escape(result.after ? installedVersionLabel(result.after) : '—')}</td>
    <td class="${result.status}">${installationStatusLabels[result.status]}</td><td>${escape(result.detail || '—')}</td>
  </tr>`).join('');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>安装升级报告</title>
    <style>body{font:14px/1.6 system-ui;color:#292335;background:#f6f4f9;margin:24px}main{max-width:1120px;margin:auto}section{background:white;border:1px solid #e6dfec;border-radius:12px;padding:12px 20px;overflow:auto}small{color:#5c5565}table{width:100%;border-collapse:collapse;margin:12px 0}th,td{text-align:left;vertical-align:top;padding:8px;border-bottom:1px solid #ece6f1;overflow-wrap:anywhere}.verified{color:#176341}.failed{color:#a12740}.unverified{color:#795017}</style>
    </head><body><main><h1>安装升级报告</h1><p>${escape(apk.name)} · <code>${escape(apk.packageName)}</code> · ${escape(versionLabel(apk))}</p>
    <p>开始 ${escape(report.startedAt)} · 完成 ${escape(report.finishedAt)}</p><p>${summary}</p>
    <section><table><thead><tr><th>实例</th><th>操作</th><th>安装前</th><th>目标</th><th>安装后</th><th>结果</th><th>详情</th></tr></thead><tbody>${rows}</tbody></table></section>
    </main></body></html>`;
}
