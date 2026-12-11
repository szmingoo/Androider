import React, { useEffect, useState } from 'react';
import { Download, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import type { PackageOperationResult } from '../shared/types';
import {
  summarizeUninstall, uninstallAccessNote, uninstallCommandLabels, uninstallDataScope, uninstallFindingLabels, uninstallStatus, uninstallStatusLabels,
  type UninstallReport
} from '../shared/uninstall';
import { PackageDevicePicker, usePackageDevices, type PackagePageProps } from './PackageDevicePicker';

const api = window.api;
const errorMessage = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)).replace(/^Error invoking remote method '[^']+': Error: /, '');
const formatTime = (value: string) => new Date(value).toLocaleString('zh-CN', { hour12: false });

interface Props extends PackagePageProps {
  uninstalling: boolean;
  report?: UninstallReport;
  onUninstall: (ids: string[], packageName: string) => Promise<void>;
}

interface PackageLists {
  selection: string;
  packages: Map<string, string[]>;
  errors: PackageOperationResult[];
}

export function UninstallationPage(props: Props) {
  const selection = usePackageDevices(props);
  const key = JSON.stringify([...selection.targets].sort());
  const [packageName, setPackageName] = useState('');
  const [lists, setLists] = useState<PackageLists>();
  const [revision, setRevision] = useState(0);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState('');
  const applications = lists?.selection === key ? lists : undefined;
  const installedOn = applications?.packages.get(packageName) || [];
  const reportId = props.report?.id;
  const busy = props.uninstalling || downloading;

  useEffect(() => {
    let cancelled = false;
    const ids: string[] = JSON.parse(key);
    setLists(undefined);
    void Promise.allSettled(ids.map(id => api.uninstallableApplications(id))).then(replies => {
      if (cancelled) return;
      const packages = new Map<string, string[]>();
      const errors: PackageOperationResult[] = [];
      replies.forEach((reply, index) => {
        const deviceId = ids[index];
        if (reply.status === 'rejected') {
          errors.push({ deviceId, error: errorMessage(reply.reason) });
          return;
        }
        for (const { packageName } of reply.value) {
          const devices = packages.get(packageName) || [];
          devices.push(deviceId);
          packages.set(packageName, devices);
        }
      });
      setLists({ selection: key, packages, errors });
      setPackageName(previous => packages.has(previous) ? previous : '');
    });
    return () => { cancelled = true; };
  }, [key, revision, reportId]);

  async function uninstall() {
    setError('');
    try { await props.onUninstall(installedOn, packageName); }
    catch (cause) { setError(errorMessage(cause)); }
  }

  async function download(id: string) {
    setError('');
    setDownloading(true);
    try {
      if (await api.exportUninstallReport(id)) props.notice('卸载报告已保存。');
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setDownloading(false);
    }
  }

  return <>
    <div className="page-heading"><div><h1>卸载应用</h1><p>批量卸载应用，核验包状态和本地数据。</p></div></div>
    <PackageDevicePicker {...selection} busy={busy} devicesBusy={props.devicesBusy} refreshDevices={async () => {
      await props.refreshDevices();
      setRevision(previous => previous + 1);
    }}/>
    {error && <div className="error-banner" role="alert">{error}</div>}
    <section className="config-card package-operation-card">
      <header><span className="stat-icon blue"><Trash2 size={20}/></span><div><h2>选择应用</h2><p>卸载将删除应用及其本地数据。</p></div></header>
      <label className="field">已安装应用
        <select aria-label="要卸载的应用" value={installedOn.length ? packageName : ''} disabled={busy || !applications?.packages.size} onChange={event => {
          setPackageName(event.target.value);
          setError('');
        }}>
          <option value="">{!selection.targets.length ? '请先选择实例' : !applications ? '正在读取应用…' : applications.errors.length === selection.targets.length ? '应用列表读取失败' : !applications.packages.size ? '没有可卸载应用' : '选择应用包名'}</option>
          {[...(applications?.packages.keys() || [])].sort().map(name => <option key={name} value={name}>{name}
            {selection.targets.length > 1 && `（${applications!.packages.get(name)!.length}/${selection.targets.length} 台）`}
          </option>)}
        </select>
      </label>
      {applications?.errors.map(row => <p key={row.deviceId} className="error-banner" role="alert">
        {selection.online.find(device => device.id === row.deviceId)?.label || row.deviceId} · {row.error}
      </p>)}
      <footer>
        <button className="button" disabled={busy || !selection.targets.length} onClick={() => setRevision(previous => previous + 1)}><RefreshCw size={15}/>刷新应用</button>
        <button className="button danger" disabled={busy || !installedOn.length} onClick={() => void uninstall()}>
          {props.uninstalling ? <Loader2 size={15} className="spin"/> : <Trash2 size={15}/>}
          {props.uninstalling ? '正在卸载并核验…' : '卸载应用'}
        </button>
      </footer>
    </section>
    {props.report && <Report report={props.report} busy={busy} onDownload={download}/>}
  </>;
}

function Report({ report, busy, onDownload }: { report: UninstallReport; busy: boolean; onDownload: (id: string) => Promise<void> }) {
  const summary = summarizeUninstall(report);
  return <section className="config-card uninstall-report" aria-label="卸载报告">
    <header>
      <div><h2>卸载报告</h2><p><code>{report.packageName}</code> · {formatTime(report.startedAt)} 至 {formatTime(report.finishedAt)}</p></div>
      <button className="button" disabled={busy} onClick={() => void onDownload(report.id)}><Download size={15}/>下载报告</button>
    </header>
    <p className="uninstall-summary">
      <span className="success-text">{summary.passed} 台已核实</span>
      <span className="error-text">{summary.failed} 台失败</span>
      <span className="uninstall-unverified">{summary.unverified} 台无法核实</span>
    </p>
    <p className="uninstall-scope">{uninstallDataScope}{uninstallAccessNote}</p>
    {report.devices.map(device => {
      const status = uninstallStatus(device);
      return <details className="uninstall-instance" key={device.deviceId} open>
        <summary><strong>{device.label}</strong> <code>{device.deviceId}</code>
          <span className={status === 'passed' ? 'success-text' : status === 'failed' ? 'error-text' : 'uninstall-unverified'}>{uninstallStatusLabels[status]}</span>
        </summary>
        <p>{uninstallCommandLabels[device.command]}{device.detail && ` · ${device.detail}`}</p>
        {device.notes.map(note => <p key={note}>{note}</p>)}
        {!!device.users.length && <table>
          <thead><tr><th>Android 用户</th><th>卸载后安装状态</th><th>包管理器记录（含卸载项）</th></tr></thead>
          <tbody>{device.users.map(user => <tr key={user.id}><td>{user.id}</td><td>{uninstallFindingLabels[user.installed]}</td>
            <td>{uninstallFindingLabels[user.record]}</td></tr>)}</tbody>
        </table>}
        {!!device.paths.length && <table>
          <thead><tr><th>数据路径</th><th>卸载前</th><th>卸载后</th></tr></thead>
          <tbody>{device.paths.map(path => <tr key={path.path}><td><code>{path.path}</code></td><td>{uninstallFindingLabels[path.before]}</td>
            <td>{uninstallFindingLabels[path.after]}</td></tr>)}</tbody>
        </table>}
      </details>;
    })}
  </section>;
}
