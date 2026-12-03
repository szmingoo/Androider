import React, { useEffect, useState } from 'react';
import { Check, Download, Loader2, MonitorSmartphone, RefreshCw, Trash2, Upload } from 'lucide-react';
import { selectedDeviceIds } from '../shared/devices';
import type { Device, InstallationApk, PackageOperationResult } from '../shared/types';

const api = window.api;
type Props = {
  devices: Device[];
  preferredDevices: string[];
  devicesBusy: boolean;
  refreshDevices: () => Promise<void>;
  notice: (message: string, error?: boolean) => void;
};
type PackageLists = { selection: string; packages: Map<string, string[]>; errors: PackageOperationResult[] };
type Batch = { title: string; rows: (PackageOperationResult & { label: string })[] };
const errorMessage = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)).replace(/^Error invoking remote method '[^']+': Error: /, '');

export function InstallationPage({ devices, preferredDevices, devicesBusy, refreshDevices, notice }: Props) {
  const [choice, setChoice] = useState<string[]>();
  const [apk, setApk] = useState<InstallationApk>();
  const [packageName, setPackageName] = useState('');
  const [lists, setLists] = useState<PackageLists>();
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState<'file' | 'install' | 'uninstall'>();
  const [error, setError] = useState('');
  const [batch, setBatch] = useState<Batch>();
  const online = devices.filter(device => device.state === 'device');
  const preferred = selectedDeviceIds(online, preferredDevices);
  const targets = selectedDeviceIds(online, choice ?? (preferred.length ? preferred : online.length === 1 ? [online[0].id] : []));
  const selection = JSON.stringify([...targets].sort());
  const applications = lists?.selection === selection ? lists : undefined;
  const installedOn = applications?.packages.get(packageName) || [];
  const label = (id: string) => online.find(device => device.id === id)?.label || id;

  useEffect(() => {
    let cancelled = false;
    const ids: string[] = JSON.parse(selection);
    setLists(undefined);
    void Promise.allSettled(ids.map(id => api.uninstallableApplications(id))).then(replies => {
      if (cancelled) return;
      const packages = new Map<string, string[]>(), errors: PackageOperationResult[] = [];
      replies.forEach((reply, i) => {
        if (reply.status === 'rejected') { errors.push({ deviceId: ids[i], error: errorMessage(reply.reason) }); return; }
        for (const { packageName } of reply.value) {
          const devices = packages.get(packageName) || [];
          devices.push(ids[i]); packages.set(packageName, devices);
        }
      });
      setLists({ selection, packages, errors });
      setPackageName(previous => packages.has(previous) ? previous : '');
    });
    return () => { cancelled = true; };
  }, [selection, revision]);

  async function perform(action: NonNullable<typeof busy>, run: () => Promise<void>) {
    setBusy(action); setError('');
    try { await run(); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setBusy(undefined); }
  }
  function finish(action: string, target: string, results: PackageOperationResult[]) {
    const passed = results.filter(item => !item.error).length;
    setBatch({ title: action + ' · ' + target, rows: results.map(row => ({ ...row, label: label(row.deviceId) })) });
    setRevision(previous => previous + 1);
    notice(`${action}完成，${passed}/${results.length} 台成功。`, passed !== results.length);
  }
  async function install() {
    if (!apk) return;
    const replies = await Promise.allSettled(targets.map(id => api.installOrUpgrade(id, apk.id)));
    finish('安装升级', apk.name, replies.map((reply, i) => ({ deviceId: targets[i], ...(reply.status === 'rejected' ? { error: errorMessage(reply.reason) } : {}) })));
  }
  async function uninstall() {
    const results = await api.uninstallApplications(installedOn, packageName);
    if (results) finish('卸载', packageName, results);
  }

  return <>
    <div className="page-heading"><div><h1>安装升级</h1><p>在所选实例上安装 APK、覆盖升级或卸载应用。</p></div></div>
    <section className="config-card installation-device">
      <header><div><h2 id="installation-devices">可用 MuMu 实例</h2><p>已选 {targets.length} 台</p></div>
        <button className="button" disabled={!!busy || devicesBusy} onClick={() => void refreshDevices().then(() => setRevision(previous => previous + 1))}>
          {devicesBusy ? <Loader2 size={15} className="spin"/> : <RefreshCw size={15}/>}刷新实例
        </button></header>
      <fieldset className="installation-targets" aria-labelledby="installation-devices" disabled={!!busy}>
        {!online.length && <p className="device-empty" title="ADB 未就绪">没有在线的 MuMu 实例</p>}
        {online.map(device => {
          const checked = targets.includes(device.id);
          return <label key={device.id} className={`installation-target ${checked ? 'selected' : ''}`}>
            <span className="device-icon"><MonitorSmartphone size={21}/></span>
            <span className="installation-target-name"><strong>{device.label}</strong><code>{device.id}</code></span>
            <input type="checkbox" checked={checked} aria-label={`${device.label} · ${device.id}`} onChange={event => {
              setChoice(event.target.checked ? [...targets, device.id] : targets.filter(id => id !== device.id)); setError('');
            }}/>
            <span className="installation-check" aria-hidden="true">{checked && <Check size={15}/>}</span>
          </label>;
        })}
      </fieldset>
    </section>
    {error && <div className="error-banner" role="alert">{error}</div>}
    <div className="database-grid installation-actions">
      <section className="config-card">
        <header><span className="stat-icon purple"><Download size={20}/></span><div><h2>安装或升级</h2><p>应用已安装时，直接覆盖安装并保留本地数据。</p></div></header>
        <div className="installation-apk"><div><strong>{apk?.name || '尚未选择 APK'}</strong>{apk && <small>{(apk.size / 1024).toLocaleString('zh-CN', { maximumFractionDigits: 1 })} KB</small>}</div>
          <button className="button" disabled={!!busy} onClick={() => void perform('file', async () => { const selected = await api.chooseInstallationApk(); if (selected) setApk(selected); })}><Upload size={15}/>选择 APK</button>
        </div>
        <footer><button className="button primary" disabled={!!busy || !targets.length || !apk} onClick={() => void perform('install', install)}>{busy === 'install' ? <Loader2 size={15} className="spin"/> : <Download size={15}/>}安装升级</button></footer>
      </section>
      <section className="config-card">
        <header><span className="stat-icon blue"><Trash2 size={20}/></span><div><h2>卸载应用</h2><p>应用和本地数据将从所选实例删除。</p></div></header>
        <label className="field">已安装应用
          <select aria-label="要卸载的应用" value={installedOn.length ? packageName : ''} disabled={!!busy || !applications?.packages.size} onChange={event => { setPackageName(event.target.value); setError(''); }}>
            <option value="">{!targets.length ? '请先选择实例' : !applications ? '正在读取应用…' : applications.errors.length === targets.length ? '应用列表读取失败' : !applications.packages.size ? '没有可卸载应用' : '选择应用包名'}</option>
            {[...(applications?.packages.keys() || [])].sort().map(name => <option key={name} value={name}>{name}{targets.length > 1 && `（${applications!.packages.get(name)!.length}/${targets.length} 台）`}</option>)}
          </select>
        </label>
        {applications?.errors.map(row => <p key={row.deviceId} className="error-banner" role="alert">{label(row.deviceId)} · {row.error}</p>)}
        <footer>
          <button className="button" disabled={!!busy || !targets.length} onClick={() => setRevision(previous => previous + 1)}><RefreshCw size={15}/>刷新应用</button>
          <button className="button" disabled={!!busy || !installedOn.length} onClick={() => void perform('uninstall', uninstall)}>{busy === 'uninstall' ? <Loader2 size={15} className="spin"/> : <Trash2 size={15}/>}卸载应用</button>
        </footer>
      </section>
    </div>
    {batch && <section className="config-card installation-results" aria-label="操作结果"><h2>{batch.title}</h2><ul>{batch.rows.map(row => <li key={row.deviceId}><span>{row.label} · {row.deviceId}</span><span className={row.error ? 'error-text' : 'success-text'}>{row.error || '成功'}</span></li>)}</ul></section>}
  </>;
}
