import React, { useEffect, useState } from 'react';
import { Download, Loader2, RefreshCw, Upload } from 'lucide-react';
import {
  installationActionLabels, installationStatusLabels, installedVersionLabel, summarizeInstallation, versionLabel,
  type InstallationApk, type InstallationPreview, type InstallationReport
} from '../shared/installation';
import { PackageDevicePicker, usePackageDevices, type PackagePageProps } from './PackageDevicePicker';

const api = window.api;
const errorMessage = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)).replace(/^Error invoking remote method '[^']+': Error: /, '');
const formatTime = (value: string) => new Date(value).toLocaleString('zh-CN', { hour12: false });

interface Props extends PackagePageProps {
  installing: boolean;
  report?: InstallationReport;
  onInstall: (previewId: string) => Promise<void>;
}

export function InstallationPage(props: Props) {
  const selection = usePackageDevices(props);
  const selectedIds = JSON.stringify([...selection.targets].sort());
  const [apk, setApk] = useState<InstallationApk>();
  const [revision, setRevision] = useState(0);
  const [previewResult, setPreviewResult] = useState<{ key: string; preview?: InstallationPreview; error?: string }>();
  const [picking, setPicking] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState('');
  const apkId = apk?.id;
  const reportId = props.report?.id;
  const key = JSON.stringify([apkId, selectedIds, revision, reportId]);
  const result = previewResult?.key === key ? previewResult : undefined;
  const preview = result?.preview;
  const busy = picking || props.installing || downloading;
  const loading = Boolean(apkId && selection.targets.length && !result);
  const canInstall = preview?.targets.some(target => target.action !== 'downgrade' && target.action !== 'unknown');

  useEffect(() => {
    const ids: string[] = JSON.parse(selectedIds);
    if (!apkId || !ids.length) return;
    let cancelled = false;
    void api.previewInstallation(ids, apkId).then(preview => {
      if (!cancelled) setPreviewResult({ key, preview });
    }).catch(cause => {
      if (!cancelled) setPreviewResult({ key, error: errorMessage(cause) });
    });
    return () => { cancelled = true; };
  }, [apkId, selectedIds, key]);

  async function choose() {
    setPicking(true);
    setError('');
    try {
      const selected = await api.chooseInstallationApk();
      if (selected) setApk(selected);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPicking(false);
    }
  }

  async function install(id: string) {
    setError('');
    try { await props.onInstall(id); }
    catch (cause) {
      setError(errorMessage(cause));
      setRevision(value => value + 1);
    }
  }

  async function download(id: string) {
    setDownloading(true);
    setError('');
    try {
      if (await api.exportInstallationReport(id)) props.notice('安装升级报告已保存。');
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setDownloading(false);
    }
  }

  return <>
    <div className="page-heading"><div><h1>安装升级</h1><p>对照每台实例的版本，安装后核验实际结果。</p></div></div>
    <PackageDevicePicker {...selection} busy={busy} devicesBusy={props.devicesBusy} refreshDevices={async () => {
      await props.refreshDevices();
      setRevision(value => value + 1);
    }}/>
    {error && <div className="error-banner" role="alert">{error}</div>}
    <section className="config-card package-operation-card">
      <header><span className="stat-icon purple"><Download size={20}/></span><div><h2>安装或升级</h2></div></header>
      <div className="installation-apk">
        <div><strong>{apk?.name || '尚未选择 APK'}</strong>
          {apk && <small>{apk.packageName} · {versionLabel(apk)} · {(apk.size / 1024).toLocaleString('zh-CN', { maximumFractionDigits: 1 })} KB</small>}
        </div>
        <button className="button" disabled={busy} onClick={() => void choose()}>
          {picking ? <Loader2 size={15} className="spin"/> : <Upload size={15}/>}选择 APK
        </button>
      </div>
      {loading && <p className="installation-checking" role="status"><Loader2 size={15} className="spin"/>正在读取实例版本…</p>}
      {result?.error && <p className="error-banner" role="alert">{result.error}</p>}
      {apk && preview && <div className="installation-table">
        <table aria-label="安装前版本预检">
          <thead><tr><th>实例</th><th>当前版本</th><th>目标版本</th><th>操作</th></tr></thead>
          <tbody>{preview.targets.map(target => <tr key={target.deviceId}>
            <td>{target.label}<small>{target.deviceId}</small></td>
            <td>{installedVersionLabel(target.current)}</td><td>{versionLabel(apk)}</td>
            <td>{target.action === 'downgrade' ? '版本降级，跳过' : installationActionLabels[target.action]}
              {target.current.state === 'unknown' && <small>{target.current.detail}</small>}</td>
          </tr>)}</tbody>
        </table>
      </div>}
      <footer>
        <button className="button" disabled={busy || loading || !selection.targets.length || !apk} onClick={() => setRevision(value => value + 1)}>
          <RefreshCw size={15}/>刷新预检
        </button>
        <button className="button primary" disabled={busy || !canInstall} onClick={() => { if (preview) void install(preview.id); }}>
          {props.installing ? <Loader2 size={15} className="spin"/> : <Download size={15}/>}
          {props.installing ? '正在安装并核验…' : '安装升级'}
        </button>
      </footer>
    </section>
    {props.report && <Report report={props.report} busy={busy} onDownload={download}/>}
  </>;
}

function Report({ report, busy, onDownload }: { report: InstallationReport; busy: boolean; onDownload: (id: string) => Promise<void> }) {
  const counts = summarizeInstallation(report);
  return <section className="config-card installation-report" aria-label="安装升级报告">
    <header>
      <div><h2>安装升级报告</h2><p>{report.apk.name} · <code>{report.apk.packageName}</code></p>
        <p>{formatTime(report.startedAt)} 至 {formatTime(report.finishedAt)}</p></div>
      <button className="button" disabled={busy} onClick={() => void onDownload(report.id)}><Download size={15}/>下载报告</button>
    </header>
    <p className="installation-summary">
      <span className="success-text">{counts.verified} 台已核实</span>
      <span className="error-text">{counts.failed} 台失败</span>
      <span className="installation-unverified">{counts.unverified} 台待核实</span>
      <span>{counts.skipped} 台未执行</span>
    </p>
    <div className="installation-table">
      <table>
        <thead><tr><th>实例</th><th>操作</th><th>安装前</th><th>目标</th><th>安装后</th><th>结果</th></tr></thead>
        <tbody>{report.results.map(result => <tr key={result.deviceId}>
          <td>{result.label}<small>{result.deviceId}</small></td><td>{installationActionLabels[result.action]}</td>
          <td>{installedVersionLabel(result.current)}</td><td>{versionLabel(report.apk)}</td>
          <td>{result.after ? installedVersionLabel(result.after) : '—'}</td>
          <td><strong className={result.status === 'verified' ? 'success-text' : result.status === 'failed' ? 'error-text' : result.status === 'unverified' ? 'installation-unverified' : undefined}>
            {installationStatusLabels[result.status]}
          </strong>{result.detail && <small>{result.detail}</small>}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </section>;
}
