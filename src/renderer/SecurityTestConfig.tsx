import React, { useEffect, useState } from 'react';
import { Loader2, Play, RefreshCw, Settings2, Square } from 'lucide-react';
import type { Device, InstalledApplication, SecurityRuntimeInput } from '../shared/types';
import { findDevice } from '../shared/devices';
import { PackagePicker } from './PackagePicker';

const api = window.api;
const storageKey = 'security-test-form';
const errorText = (cause: unknown) => String(cause instanceof Error ? cause.message : cause).replace(/^Error invoking remote method '[^']+': Error: /, '');

export function SecurityTestConfig({ devices, devicesBusy, refreshDevices, preferredPackage, serviceUrl, warning, running, busy, loading, otherRunning, notice, configure, start, stop }: {
  devices: Device[]; devicesBusy: boolean; refreshDevices: () => Promise<void>; preferredPackage: string; serviceUrl: string; warning: string;
  running: boolean; busy: boolean; loading: boolean; otherRunning: boolean;
  notice: (message: string) => void; configure: () => void;
  start: (input: SecurityRuntimeInput) => void; stop: () => void;
}) {
  const [draft] = useState<Partial<SecurityRuntimeInput>>(() => {
    try { return JSON.parse(localStorage.getItem(storageKey) || 'null') || {}; }
    catch { return {}; }
  });
  const [deviceId, setDeviceId] = useState(typeof draft.deviceId === 'string' ? draft.deviceId : '');
  const [packageName, setPackageName] = useState(typeof draft.packageName === 'string' ? draft.packageName : preferredPackage.trim());
  const [loaded, setLoaded] = useState<{ deviceId: string; revision: number; apps: InstalledApplication[]; error?: string }>();
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const online = devices.filter(device => device.state === 'device');
  const device = deviceId ? findDevice(online, deviceId) : online.length === 1 ? online[0] : undefined;
  const current = loaded && loaded.deviceId === device?.id && loaded.revision === revision ? loaded : undefined;
  const disabled = running || busy || loading;
  const validPackage = current?.apps.some(app => app.packageName === packageName);
  const canStart = !disabled && !otherRunning && serviceUrl && device && validPackage;

  useEffect(() => {
    if (!device?.id) return;
    const id = device.id;
    let current = true;
    void api.applications(id).then(apps => { if (current) setLoaded({ deviceId: id, revision, apps }); })
      .catch(cause => { if (current) setLoaded({ deviceId: id, revision, apps: [], error: errorText(cause) }); });
    return () => { current = false; };
  }, [device?.id, revision]);
  useEffect(() => {
    if (disabled || !device) return;
    try { localStorage.setItem(storageKey, JSON.stringify({ deviceId: device.id, packageName })); }
    catch { /* The form remains usable even if Chromium storage is unavailable. */ }
  }, [disabled, device?.id, packageName]);

  const hint = otherRunning ? '另一项测试正在运行，请等待结束后开始安全扫描。'
    : !device ? '请连接并选择 MuMu 实例。' : current?.error || (!current ? '正在读取设备中的应用…' : !validPackage ? '请选择当前设备中已安装的应用。' : '');
  return <section className="config-card performance-controls stability-config security-test-config">
    <header><h2>测试配置</h2><span className={`security-status ${running ? 'is-running' : ''}`}>{running ? '扫描中' : loading ? '准备中' : serviceUrl ? '就绪' : '待配置'}</span></header>
    <div className="security-service-summary"><p>{serviceUrl ? `MobSF 服务：${serviceUrl}` : '请先在项目设置中保存 MobSF 连接配置。'}</p><button className="button" onClick={configure}><Settings2 size={15}/>连接配置</button></div>
    {[warning, error].filter(Boolean).map((value, index) => <div className="error-banner" role="alert" key={index}>{value}</div>)}
    <fieldset disabled={disabled}>
      <div className="performance-fields">
        <label className="field">测试设备<select aria-label="MuMu 实例" value={device?.id || deviceId} onChange={event => setDeviceId(event.target.value)}>
          <option value="">请选择已连接设备</option>{online.map(item => <option key={item.id} value={item.id}>{item.label} · {item.id}</option>)}
          {deviceId && !device && <option value={deviceId}>{deviceId} · 未连接</option>}
        </select></label>
        <PackagePicker key={device?.id} label="应用（APK 包名）" value={packageName} apps={current?.apps || []} loading={Boolean(device && !current)} disabled={disabled || !device} onChange={setPackageName}/>
      </div>
    </fieldset>
    {!disabled && hint && <p className="stability-start-hint" role="status">{hint}</p>}
    <footer><div className="button-group">
      <button className="button" disabled={disabled || devicesBusy} onClick={() => void refreshDevices()}><RefreshCw size={14} className={devicesBusy ? 'spin' : ''}/>刷新设备</button>
      <button className="button" disabled={disabled || !device || !current} onClick={() => setRevision(value => value + 1)}>刷新应用</button>
    </div>{running ? <button className="button danger-fill" disabled={busy} onClick={stop}>{busy ? <Loader2 size={15} className="spin"/> : <Square size={14}/>}停止扫描</button>
      : <button className="button primary" disabled={!canStart} onClick={() => device && start({ deviceId: device.id, packageName })}>{busy ? <Loader2 size={15} className="spin"/> : <Play size={15}/>}开始扫描</button>}</footer>
  </section>;
}
