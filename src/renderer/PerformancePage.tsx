import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Cpu, Database, Loader2, MonitorSmartphone, Play, RefreshCw, Square } from 'lucide-react';
import { PackagePicker } from './PackagePicker';
import type { Device, InstalledApplication, PerformancePoint, PerformanceSession, PerformanceSummary } from '../shared/types';

const api = window.api;
const labels = { running: '采集中', completed: '已结束', failed: '采集失败', interrupted: '已中断' };
const time = (value: string) => new Date(value).toLocaleString('zh-CN', { hour12: false });
const duration = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
const percent = (value: number | null | undefined) => value == null ? '—' : `${value.toFixed(2)}%`;
const errorText = (error: any) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '');
const summaryOf = ({ samples, ...summary }: PerformanceSession): PerformanceSummary => summary;
const upsert = (all: PerformanceSummary[], summary: PerformanceSummary) => [summary, ...all.filter(item => item.id !== summary.id)].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
function merge(current: PerformanceSession | undefined, next: PerformanceSession): PerformanceSession {
  if (current?.id !== next.id) return next;
  const latest = current.sampleCount > next.sampleCount || (current.status !== 'running' && next.status === 'running') ? current : next;
  return { ...latest, samples: [...new Map([...next.samples, ...current.samples].map(point => [point.at, point])).values()].sort((a, b) => a.at - b.at) };
}

export function PerformancePage({ devices, devicesBusy, refreshDevices, preferredPackage, notice }: { devices: Device[]; devicesBusy: boolean; refreshDevices: () => Promise<void>; preferredPackage: string; notice: (text: string, error?: boolean) => void }) {
  const [deviceId, setDeviceId] = useState('');
  const [packageName, setPackageName] = useState('');
  const [applications, setApplications] = useState<InstalledApplication[]>([]);
  const [appsBusy, setAppsBusy] = useState(false);
  const [appsRefresh, setAppsRefresh] = useState(0);
  const [sessions, setSessions] = useState<PerformanceSummary[]>([]);
  const [session, setSession] = useState<PerformanceSession>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [appsError, setAppsError] = useState('');
  const [now, setNow] = useState(Date.now());
  const selectedRef = useRef('');
  const preferredRef = useRef(preferredPackage);
  const alive = useRef(true);
  const running = session?.status === 'running';
  const online = devices.filter(device => device.state === 'device');

  async function openRecord(id: string) {
    selectedRef.current = id; setLoading(true); setError('');
    try {
      const next = await api.performanceRead(id);
      if (alive.current && selectedRef.current === id) {
        setSession(previous => merge(previous, next));
        if (next.status === 'running') { preferredRef.current = next.packageName; setDeviceId(next.deviceId); setPackageName(next.packageName); }
      }
    } catch (cause) { if (alive.current && selectedRef.current === id) setError(errorText(cause)); }
    finally { if (alive.current && selectedRef.current === id) setLoading(false); }
  }
  useEffect(() => {
    alive.current = true;
    const unsubscribe = api.onPerformance(update => {
      setSessions(previous => upsert(previous, update.session));
      if (update.session.status === 'running' && !update.session.sampleCount) {
        selectedRef.current = update.session.id; preferredRef.current = update.session.packageName;
        setDeviceId(update.session.deviceId); setPackageName(update.session.packageName);
      }
      if (selectedRef.current === update.session.id) setSession(previous => {
        const samples = previous?.id === update.session.id ? previous.samples : [];
        return { ...update.session, samples: update.sample && !samples.some(point => point.at === update.sample!.at) ? [...samples, update.sample] : samples };
      });
    });
    void api.performanceState().then(state => {
      if (!alive.current) return;
      setSessions(previous => previous.reduce((all, item) => upsert(all, item), state.sessions));
      const id = state.activeId || state.sessions[0]?.id;
      if (id) void openRecord(id); else setLoading(false);
    }).catch(cause => { if (alive.current) { setError(errorText(cause)); setLoading(false); } });
    return () => { alive.current = false; unsubscribe(); };
  }, []);
  useEffect(() => {
    if (!running) setDeviceId(previous => online.some(device => device.id === previous) ? previous : online[0]?.id || '');
  }, [devices, running]);
  useEffect(() => {
    if (!deviceId) { setApplications([]); setAppsBusy(false); setAppsError(''); return; }
    let cancelled = false; setAppsBusy(true); setApplications([]); setAppsError('');
    void api.applications(deviceId).then(found => {
      if (cancelled) return;
      setApplications(found);
      setPackageName(previous => found.some(app => app.packageName === previous) ? previous : found.some(app => app.packageName === preferredRef.current) ? preferredRef.current : '');
    }).catch(cause => { if (!cancelled) setAppsError(errorText(cause)); }).finally(() => { if (!cancelled) setAppsBusy(false); });
    return () => { cancelled = true; };
  }, [deviceId, appsRefresh]);
  useEffect(() => { if (!running) return; const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, [running]);

  async function start() {
    setBusy(true); setError('');
    try {
      const next = await api.performanceStart(deviceId, packageName);
      if (!alive.current) return;
      selectedRef.current = next.id; setSession(previous => merge(previous, next)); setSessions(previous => upsert(previous, summaryOf(next))); notice('性能监控已开始，切换页面后仍会继续采集');
    } catch (cause) { if (alive.current) setError(errorText(cause)); }
    finally { if (alive.current) setBusy(false); }
  }
  async function stop() {
    if (!session) return;
    setBusy(true);
    try {
      const next = await api.performanceStop(session.id);
      if (!alive.current) return;
      setSession(previous => merge(previous, next)); setSessions(previous => upsert(previous, summaryOf(next))); notice('已结束监控，采样与曲线已保存在本机');
    } catch (cause) { if (alive.current) setError(errorText(cause)); }
    finally { if (alive.current) setBusy(false); }
  }

  const point = session?.lastSample;
  const elapsed = session ? Math.max(0, (session.stoppedAt ? Date.parse(session.stoppedAt) : running ? now : point?.at || Date.parse(session.startedAt)) - Date.parse(session.startedAt)) : 0;
  return <>
    <div className="page-heading"><div><div className="eyebrow">APP PERFORMANCE</div><h1>性能监控</h1><p>选择实例和应用，从点击开始的时刻记录 CPU 与内存变化。</p></div><span className={`performance-status ${running ? 'active' : ''}`}><Activity size={15}/>{session ? labels[session.status] : '等待开始'}</span></div>
    <section className="config-card performance-controls">
      <div className="performance-fields">
        <label className="field">MuMu 实例<select aria-label="监控实例" disabled={running || busy || loading} value={deviceId} onChange={event => { setPackageName(''); setDeviceId(event.target.value); }}><option value="">请选择已连接实例</option>{online.map(device => <option value={device.id} key={device.id}>{device.label} · {device.id}</option>)}{running && !online.some(device => device.id === deviceId) && <option value={deviceId}>{deviceId} · 连接中断</option>}</select></label>
        <PackagePicker key={deviceId} label="监控应用" apps={applications} loading={appsBusy} value={packageName} onChange={setPackageName}
          disabled={Boolean(running || busy || !deviceId || loading)} hint={applications.length ? `共 ${applications.length} 个已安装应用，包含系统应用` : undefined}/>
      </div>
      {appsError && <div className="error-banner">{appsError}</div>}
      <footer><div className="button-group"><button className="button" disabled={running || busy || devicesBusy} onClick={() => void refreshDevices()}><MonitorSmartphone size={14}/>刷新实例</button><button className="button" disabled={running || busy || appsBusy || !deviceId} onClick={() => setAppsRefresh(value => value + 1)}><RefreshCw size={14} className={appsBusy ? 'spin' : ''}/>刷新应用</button></div>{running ? <button className="button danger-fill" disabled={busy} onClick={() => void stop()}>{busy ? <Loader2 size={15} className="spin"/> : <Square size={14} fill="currentColor"/>}结束监控</button> : <button className="button primary" disabled={busy || loading || appsBusy || !online.some(device => device.id === deviceId) || !applications.some(app => app.packageName === packageName)} onClick={() => void start()}>{busy ? <Loader2 size={15} className="spin"/> : <Play size={14} fill="currentColor"/>}开始监控</button>}</footer>
    </section>
    {error && <div className="error-banner" role="alert">{error}</div>}
    <div className="performance-history"><label htmlFor="performance-record">监控记录</label><select id="performance-record" aria-label="监控记录" disabled={running || loading || busy || !sessions.length} value={session?.id || ''} onChange={event => void openRecord(event.target.value)}>{!sessions.length && <option value="">暂无监控记录</option>}{sessions.map(item => <option key={item.id} value={item.id}>{time(item.startedAt)} · {item.packageName} · {item.deviceId} · {labels[item.status]}</option>)}</select>{loading && <Loader2 size={15} className="spin"/>}</div>
    {session ? <>
      <div className="performance-record-meta"><strong>{session.packageName}</strong><span>{session.deviceLabel} · {session.deviceId}</span><span>{time(session.startedAt)}{session.stoppedAt ? ` 至 ${time(session.stoppedAt)}` : ' 起'}</span></div>
      {session.error && <div className="error-banner" role="alert">{session.error}</div>}
      {point?.processCount === 0 && running && <div className="performance-info">应用当前未运行，启动后将自动记录资源占用。</div>}
      <div className="performance-metrics">
        <div><Cpu size={19}/><span>当前 CPU</span><strong>{percent(point?.cpuPercent)}</strong><small>峰值 {percent(session.peakCpuPercent)}</small></div>
        <div><Database size={19}/><span>当前内存占用率</span><strong>{percent(point?.memoryPercent)}</strong><small>峰值 {percent(session.peakMemoryPercent)}</small></div>
        <div><Database size={19}/><span>应用内存（PSS）</span><strong>{point ? point.memoryPssMb.toFixed(1) : '—'}<em> MB</em></strong><small>峰值 {session.peakMemoryPssMb == null ? '—' : session.peakMemoryPssMb.toFixed(1)} MB</small></div>
        <div><Activity size={19}/><span>监控时长</span><strong>{duration(elapsed)}</strong><small>{session.sampleCount} 个采样点 · 约每 {session.intervalMs / 1000} 秒采集</small></div>
      </div>
      <div className="performance-charts"><PerformanceChart samples={session.samples} metric="cpuPercent" title="CPU 占用率" color="#7957d7"/><PerformanceChart samples={session.samples} metric="memoryPercent" title="内存占用率" color="#398b9b"/></div>
      <p className="performance-caption">CPU 以实例全部 CPU 资源为 100%，首个采样及进程变化时需建立基线。内存占用率为应用关联进程的 PSS 内存 ÷ 实例总内存。采集结束后曲线保留在本机，可通过监控记录重新查看。</p>
    </> : !loading && <div className="performance-empty"><Activity size={36}/><h2>准备记录应用性能</h2><p>选择 MuMu 实例和已安装应用，点击“开始监控”。结束后可继续查看本次波动图。</p></div>}
  </>;
}

export function PerformanceChart<T extends { at: number; elapsedMs: number }>({ samples, metric, title, color, emptyText = '正在等待第一个采样点…' }: {
  samples: T[]; metric: keyof T; title: string; color: string; emptyText?: string;
}) {
  const [hovered, setHovered] = useState<number>();
  const width = 660, height = 260, left = 52, right = 18, top = 22, bottom = 46;
  const plotWidth = width - left - right, plotHeight = height - top - bottom;
  const unit = String(metric).endsWith('Percent') ? '%' : ' MB';
  const read = (point?: T) => point?.[metric] as number | null | undefined;
  const chart = useMemo(() => {
    const maxY = Math.max(10, Math.ceil(samples.reduce((peak, point) => Math.max(peak, read(point) ?? 0), 0) / 10) * 10);
    const maxX = Math.max(1000, samples.at(-1)?.elapsedMs || 0);
    const x = (point: T) => left + point.elapsedMs / maxX * plotWidth;
    const y = (value: number) => top + plotHeight - value / maxY * plotHeight;
    const selected = new Set<number>();
    const size = Math.max(1, Math.ceil(samples.length / 300));
    for (let i = 0; i < samples.length; i += size) {
      let min = i, max = i;
      selected.add(i); selected.add(Math.min(i + size - 1, samples.length - 1));
      for (let j = i; j < Math.min(i + size, samples.length); j++) {
        const value = read(samples[j]);
        if (value == null) { selected.add(j); continue; }
        if (read(samples[min]) == null || value < read(samples[min])!) min = j;
        if (read(samples[max]) == null || value > read(samples[max])!) max = j;
      }
      selected.add(min); selected.add(max);
    }
    let path = '', connected = false;
    for (const index of [...selected].sort((a, b) => a - b)) {
      const point = samples[index], value = read(point);
      if (value == null) { connected = false; continue; }
      path += `${connected ? 'L' : 'M'}${x(point).toFixed(2)},${y(value).toFixed(2)} `; connected = true;
    }
    return { maxX, maxY, x, y, path };
  }, [samples, metric]);
  const point = hovered === undefined ? undefined : samples[hovered];
  return <section className="performance-chart"><header><h2>{title}</h2><span>单位：{unit.trim()} · 已采集 {samples.filter(sample => read(sample) != null).length} 点</span></header>{samples.some(sample => read(sample) != null) ? <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${title}波动图`} onPointerLeave={() => setHovered(undefined)} onPointerMove={event => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const target = Math.max(0, Math.min(chart.maxX, ((event.clientX - bounds.left) / bounds.width * width - left) / plotWidth * chart.maxX));
    let low = 0, high = samples.length - 1;
    while (low < high) { const mid = Math.floor((low + high) / 2); if (samples[mid].elapsedMs < target) low = mid + 1; else high = mid; }
    setHovered(low > 0 && Math.abs(samples[low - 1].elapsedMs - target) < Math.abs(samples[low].elapsedMs - target) ? low - 1 : low);
  }}>
    <title>{title}随监控时间变化</title>
    {Array.from({ length: 5 }, (_, i) => { const value = chart.maxY * i / 4; return <g key={i}><line x1={left} x2={width - right} y1={chart.y(value)} y2={chart.y(value)} className="performance-gridline"/><text x={left - 9} y={chart.y(value) + 4} textAnchor="end">{value.toFixed(value < 10 ? 1 : 0)}{unit === '%' ? '%' : ''}</text><text x={left + plotWidth * i / 4} y={height - 23} textAnchor="middle">{duration(chart.maxX * i / 4)}</text></g>; })}
    <text x={left + plotWidth / 2} y={height - 3} textAnchor="middle">监控时间（分:秒）</text>
    <path d={chart.path} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round"/>
    {samples.map((sample, index) => read(sample) != null && (index === samples.length - 1 || read(samples[index - 1]) == null && read(samples[index + 1]) == null) && <circle key={index} cx={chart.x(sample)} cy={chart.y(read(sample)!)} r={3} fill={color}/>)}
    {point && <g><line x1={chart.x(point)} x2={chart.x(point)} y1={top} y2={height - bottom} stroke={color} strokeDasharray="3 3"/>{read(point) != null && <circle cx={chart.x(point)} cy={chart.y(read(point)!)} r={4} fill={color}/>}<g transform={`translate(${Math.min(width - 210, Math.max(left, chart.x(point) - 95))},${top + 2})`}><rect width={190} height={metric === 'memoryPercent' ? 66 : 48} rx={5} className="performance-tooltip"/><text x={10} y={18}>已用时 {duration(point.elapsedMs)} · {read(point) == null ? '—' : `${read(point)!.toFixed(1)}${unit}`}</text><text x={10} y={35}>{new Date(point.at).toLocaleTimeString('zh-CN', { hour12: false })}</text>{metric === 'memoryPercent' && 'memoryPssMb' in point && typeof point.memoryPssMb === 'number' && <text x={10} y={53}>PSS {point.memoryPssMb.toFixed(1)} MB</text>}</g></g>}
  </svg> : <div className="performance-chart-empty">{emptyText}</div>}</section>;
}
