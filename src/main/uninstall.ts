import { adbCommand, uninstallApk } from './adb';
import { validatePackageName } from './performance-probe';
import type { Device } from '../shared/types';
import {
  summarizeUninstall, uninstallAccessNote, uninstallCommandLabels, uninstallDataScope, uninstallFindingLabels, uninstallStatus, uninstallStatusLabels,
  type UninstallDeviceResult, type UninstallFinding, type UninstallReport
} from '../shared/uninstall';

const describeError = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 600);
const escape = (value: string) => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));

async function androidUsers(shell: (command: string) => Promise<string>) {
  const output = await shell('pm list users');
  const users = [...output.matchAll(/^\s*UserInfo\{(\d+):.*\}/gm)].map(match => match[1]);
  if (!users.length || /(?:Error:|Exception|Permission denied)/i.test(output)) throw new Error('无法读取 Android 用户列表。');
  return [...new Set(users)];
}

async function packageFinding(shell: (command: string) => Promise<string>, user: string, packageName: string, includeUninstalled = false): Promise<UninstallFinding> {
  try {
    const output = await shell(`pm list packages --user ${user}${includeUninstalled ? ' -u' : ''}`);
    const packages = output.trim().split(/\r?\n/).map(line => line.trim());
    if (!packages.every(line => /^package:[\w.]+$/.test(line))) return 'unknown';
    return packages.includes(`package:${packageName}`) ? 'present' : 'absent';
  } catch {
    return 'unknown';
  }
}

function dataPaths(users: string[], packageName: string) {
  return users.flatMap(user => {
    const privateRoot = user === '0' ? '/data/data' : `/data/user/${user}`;
    const encryptedRoot = `/data/user_de/${user}`;
    const sharedRoot = `/storage/emulated/${user}`;
    return [
      { root: privateRoot, relative: packageName, backing: '' },
      { root: encryptedRoot, relative: packageName, backing: '' },
      ...['data', 'obb', 'media'].map(kind => ({
        root: sharedRoot, relative: `Android/${kind}/${packageName}`, backing: `/data/media/${user}`
      }))
    ];
  });
}

async function dataFindings(shell: (command: string) => Promise<string>, paths: ReturnType<typeof dataPaths>): Promise<Map<string, UninstallFinding>> {
  if (!paths.length) return new Map<string, UninstallFinding>();
  // A missing path is evidence only if its storage root is accessible. A plain
  // test -e would also return false for paths Android does not allow ADB to see.
  // Emulated storage may filter entries. Check its backing directory when ADB
  // already runs as root, and treat invisible paths in the filtered view as unknown.
  const script = [
    'export LC_ALL=C',
    'uid=$(id -u)',
    'probe() {',
    '  root="$1"; relative="$2"; backing="$3"; unfiltered=1',
    '  if [ -n "$backing" ]; then',
    '    if [ "$uid" = 0 ] && ls -ld "$backing/." >/dev/null 2>&1; then root="$backing"; else unfiltered=0; fi',
    '  fi',
    '  if output=$(ls -ld "$root/$relative" 2>&1); then echo present; return; fi',
    '  case "$output" in',
    '    *"No such file or directory")',
    '      if [ "$unfiltered" = 1 ] && ls -ld "$root/." >/dev/null 2>&1; then echo absent; else echo unknown; fi ;;',
    '    *) echo unknown ;;',
    '  esac',
    '}',
    ...paths.map(({ root, relative, backing }) => `probe '${root}' '${relative}' '${backing}'`)
  ].join('\n');
  const output = await shell(script).catch(() => '');
  const findings = output.trim().split(/\r?\n/);
  return new Map<string, UninstallFinding>(paths.map(({ root, relative }, index) => {
    const finding = findings.length === paths.length ? findings[index] : 'unknown';
    return [`${root}/${relative}`, finding === 'present' || finding === 'absent' ? finding : 'unknown'];
  }));
}

export async function uninstallAndVerify(adbPath: string, device: Device, packageName: string): Promise<UninstallDeviceResult> {
  validatePackageName(packageName);
  const shell = (command: string) => adbCommand(adbPath, ['-s', device.id, 'shell', command]);
  const beforeUsers = await androidUsers(shell).catch(() => []);
  const beforeData = await dataFindings(shell, dataPaths(beforeUsers, packageName));

  const result: UninstallDeviceResult = {
    deviceId: device.id, label: device.label, command: 'success', users: [], paths: [], notes: []
  };
  try {
    await uninstallApk(adbPath, device.id, packageName);
  } catch (error) {
    result.command = 'failed';
    result.detail = describeError(error);
  }

  const afterUsers = await androidUsers(shell).catch(() => {
    result.notes.push('卸载后无法读取完整的 Android 用户列表。');
    return [];
  });
  const users = [...new Set([...beforeUsers, ...afterUsers])];
  const [packages, afterData] = await Promise.all([
    Promise.all(afterUsers.map(async id => {
      const [installed, record] = await Promise.all([packageFinding(shell, id, packageName), packageFinding(shell, id, packageName, true)]);
      return { id, installed, record };
    })),
    dataFindings(shell, dataPaths(users, packageName))
  ]);
  result.users = packages;
  result.paths = [...afterData].map(([path, after]) => ({ path, before: beforeData.get(path) ?? 'unknown', after }));
  return result;
}

export function renderUninstallReport(report: UninstallReport) {
  const summary = summarizeUninstall(report);
  const devices = report.devices.map(device => {
    const status = uninstallStatus(device);
    const users = device.users.map(user =>
      `<tr><td>${escape(user.id)}</td><td>${uninstallFindingLabels[user.installed]}</td><td>${uninstallFindingLabels[user.record]}</td></tr>`
    ).join('');
    const data = device.paths.map(path =>
      `<tr><td><code>${escape(path.path)}</code></td><td>${uninstallFindingLabels[path.before]}</td><td>${uninstallFindingLabels[path.after]}</td></tr>`
    ).join('');
    return `<section><h2>${escape(device.label)} <small>${escape(device.deviceId)}</small></h2>
      <p><strong class="${status}">${uninstallStatusLabels[status]}</strong> · ${uninstallCommandLabels[device.command]}</p>
      ${device.detail ? `<p>${escape(device.detail)}</p>` : ''}
      ${device.notes.map(note => `<p>${escape(note)}</p>`).join('')}
      ${users ? `<table><thead><tr><th>Android 用户</th><th>卸载后安装状态</th><th>包管理器记录（含卸载项）</th></tr></thead><tbody>${users}</tbody></table>` : ''}
      ${data ? `<table><thead><tr><th>数据路径</th><th>卸载前</th><th>卸载后</th></tr></thead><tbody>${data}</tbody></table>` : ''}
    </section>`;
  }).join('');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>卸载应用报告</title>
    <style>body{font:14px/1.6 system-ui;color:#292335;background:#f6f4f9;margin:24px}main{max-width:1040px;margin:auto}section{background:white;border:1px solid #e6dfec;border-radius:12px;padding:16px 20px;margin-top:16px}h2{font-size:17px}small{font-weight:normal;color:#5c5565}table{width:100%;border-collapse:collapse;margin:12px 0}th,td{text-align:left;padding:8px;border-bottom:1px solid #ece6f1;overflow-wrap:anywhere}.passed{color:#176341}.failed{color:#a12740}.unverified{color:#795017}</style>
    </head><body><main><h1>卸载应用报告</h1><p><code>${escape(report.packageName)}</code></p>
    <p>开始 ${escape(report.startedAt)} · 完成 ${escape(report.finishedAt)}</p>
    <p>${summary.passed} 台已核实 · ${summary.failed} 台失败 · ${summary.unverified} 台无法核实</p>
    <p>${uninstallDataScope}${uninstallAccessNote}</p>${devices}</main></body></html>`;
}
