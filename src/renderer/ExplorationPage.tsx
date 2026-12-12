import React, { useEffect, useRef, useState } from 'react';
import { FileText, FolderOpen, Loader2, Play, RefreshCw, ShieldCheck, Square } from 'lucide-react';
import type { Device, InstalledApplication, StabilityOptions, StabilitySession, StabilityState, StabilitySummary } from '../shared/types';
import { findDevice } from '../shared/devices';
import { explorationEndLabels, explorationStillEvents, formatCrudAbandon, validOptionalExplorationLogin } from '../shared/exploration';
import { PackagePicker } from './PackagePicker';
import { formOptions, StabilityOptionsFields, useStabilityRules, validStabilityForm } from './StabilityOptionsFields';

const api = window.api;
const labels: Record<StabilitySummary['status'], string> = { starting: '准备中', running: '测试中', stopping: '停止中', completed: '已完成', stopped: '已停止', failed: '执行失败', interrupted: '已中断' };
const isLive = (item?: StabilitySummary) => !!item && ['starting', 'running', 'stopping'].includes(item.status);
const time = (value: string) => new Date(value).toLocaleString('zh-CN', { hour12: false });
const elapsed = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
const errorText = (error: any) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '');
const upsert = (items: StabilitySummary[], item: StabilitySummary) => [item, ...items.filter(old => old.id !== item.id)].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
const testName = '探索测试';
const storageKey = 'exploration-form';

function savedForm(): { deviceId: string; packageName: string; options: StabilityOptions } | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (typeof value?.deviceId === 'string' && typeof value.packageName === 'string') {
      const options = { ...value.options };
      // Version 1.0.22 always stored zero because the duration was not user-configurable.
      if (!value.hasDuration && options.minutes === 0) delete options.minutes;
      return { deviceId: value.deviceId.trim(), packageName: value.packageName.trim(), options };
    }
  } catch { /* Restore from history if Chromium's draft is unreadable. */ }
}
function mergeSession(previous: StabilitySession | undefined, next: StabilitySession): StabilitySession {
  if (!previous || previous.id !== next.id) return next;
  const latest = !isLive(previous) && isLive(next) || previous.steps > next.steps ? previous : next;
  return latest;
}

export function ExplorationPage({ devices, devicesBusy, refreshDevices, preferredPackage, notice, otherRunning }: { otherRunning: boolean; devices: Device[]; devicesBusy: boolean; refreshDevices: () => Promise<void>; preferredPackage: string; notice: (text: string, error?: boolean) => void }) {
  const [draft] = useState(savedForm);
  const packageEdited = useRef(false);
  const [deviceId, setDeviceId] = useState(draft?.deviceId || '');
  const [packageName, setPackageName] = useState(draft?.packageName || preferredPackage.trim());
  const [loadedApps, setLoadedApps] = useState<{ device: string; revision: number; items: InstalledApplication[]; error?: string }>();
  const [appsRefresh, setAppsRefresh] = useState(0);
  const [options, setOptions] = useState<StabilityOptions>(() => formOptions(draft?.options));
  const [formReady, setFormReady] = useState(false);
  const [engine, setEngine] = useState<StabilityState['engine']>();
  const [sessions, setSessions] = useState<StabilitySummary[]>([]);
  const [session, setSession] = useState<StabilitySession>();
  const [activeId, setActiveId] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [restoredHint, setRestoredHint] = useState('');
  const [now, setNow] = useState(Date.now());
  const [autoScroll, setAutoScroll] = useState(true);
  const selected = useRef('');
  const alive = useRef(true);
  const logsRef = useRef<HTMLPreElement>(null);
  const online = devices.filter(device => device.state === 'device');
  const running = Boolean(activeId);
  const rules = useStabilityRules(packageName, formReady && !running, setOptions, setError, notice);
  const { scriptBusy } = rules;
  const currentApps = loadedApps?.device === deviceId && loadedApps.revision === appsRefresh ? loadedApps : undefined;
  const applications = currentApps?.items || [];
  const appsBusy = Boolean(deviceId && !currentApps);

  async function open(id: string, restoreConfig = false) {
    selected.current = id; setLoading(true);
    try {
      const record = await api.stabilityRead(id);
      if (!alive.current || selected.current !== id) return;
      setSession(previous => mergeSession(previous, record));
      if (isLive(record) || restoreConfig) {
        setDeviceId(record.deviceId); setPackageName(record.packageName.trim());
        setOptions(isLive(record) ? record.options : formOptions({
          ...record.options, ...(record.options.explorationStillEvents === undefined && record.options.minutes === 0 ? { minutes: undefined } : {})
        }));
      }
    } catch (cause) { if (alive.current) setError(errorText(cause)); }
    finally { if (alive.current && selected.current === id) setLoading(false); }
  }
  useEffect(() => {
    alive.current = true;
    let receivedUpdate = false;
    const unsubscribe = api.onStability(update => {
      if (update.session.purpose || !update.session.options.exploratory) return;
      receivedUpdate = true;
      setSessions(items => upsert(items, update.session));
      setActiveId(previous => isLive(update.session) ? update.session.id : previous === update.session.id ? '' : previous);
      if (isLive(update.session) && !selected.current) selected.current = update.session.id;
      if (selected.current !== update.session.id) return;
      setSession(previous => ({
        ...update.session,
        logs: [...(previous?.id === update.session.id ? previous.logs : []), ...(update.logs || [])].slice(-400)
      }));
    });
    void api.stabilityState().then(async state => {
      if (!alive.current) return;
      const history = state.sessions.filter(item => !item.purpose && item.options.exploratory);
      const ownActive = history.find(item => item.id === state.activeId);
      setEngine(state.engine); setSessions(items => items.reduce((all, item) => upsert(all, item), history));
      if (!receivedUpdate) setActiveId(ownActive?.id || '');
      const id = ownActive?.id || history[0]?.id;
      if (id) await open(id, !!ownActive || !draft); else setLoading(false);
      if (alive.current) setFormReady(true);
    }).catch(cause => { if (alive.current) { setLoading(false); setFormReady(true); setError(errorText(cause)); } });
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => { alive.current = false; unsubscribe(); clearInterval(timer); };
  }, []);
  useEffect(() => {
    if (formReady && !running && online.length) setDeviceId(findDevice(online, deviceId)?.id || online[0].id);
  }, [devices, deviceId, running, formReady]);
  useEffect(() => {
    if (!deviceId || !devices.some(device => device.id === deviceId && device.state === 'device')) return;
    let cancelled = false;
    void api.applications(deviceId).then(items => {
      if (!cancelled) setLoadedApps({ device: deviceId, revision: appsRefresh, items });
    }).catch(cause => {
      if (!cancelled) setLoadedApps({ device: deviceId, revision: appsRefresh, items: [], error: errorText(cause) });
    });
    return () => { cancelled = true; };
  }, [deviceId, appsRefresh, devices]);
  useEffect(() => {
    if (!formReady || running || !currentApps || currentApps.error || packageEdited.current) return;
    const installed = (name: string) => currentApps.items.some(item => item.packageName === name);
    if (installed(packageName)) return;
    // The bundled legacy TestLab APK was renamed together with the desktop app.
    const renamed = packageName === 'com.appauto.testlab' ? 'com.androider.testlab' : '';
    const recent = sessions.find(item => findDevice(online, item.deviceId)?.id === deviceId && installed(item.packageName));
    const restored = [renamed, preferredPackage.trim(), recent?.packageName || ''].find(installed);
    if (restored) {
      setPackageName(restored);
      if (packageName) setRestoredHint(`上次使用的 ${packageName} 未安装在当前设备，已选中 ${restored}。`);
    }
  }, [formReady, running, currentApps, packageName, preferredPackage, sessions, deviceId, devices]);
  useEffect(() => {
    if (formReady && !running && online.some(device => device.id === deviceId)) {
      const { script, login, ...configuration } = options;
      localStorage.setItem(storageKey, JSON.stringify({ deviceId, packageName, options: configuration, hasDuration: true }));
    }
  }, [formReady, running, deviceId, packageName, options, devices]);
  useEffect(() => { if (autoScroll && logsRef.current) logsRef.current.scrollTop = logsRef.current.scrollHeight; }, [session?.logs, autoScroll]);

  async function attempt(action: () => Promise<void>) {
    setBusy(true); setError('');
    try { await action(); } catch (cause) { setError(errorText(cause)); }
    finally { if (alive.current) setBusy(false); }
  }
  const start = () => attempt(async () => {
    const record = await api.stabilityStart(deviceId, packageName, {
      ...options, exploratory: true, explorationStillEvents, monitorPerformance: false, exerciseCrud: true
    });
    if (!alive.current) return;
    setOptions(previous => ({ ...previous, login: undefined }));
    selected.current = record.id; setActiveId(record.id); setSession(previous => mergeSession(previous, record));
    setSessions(items => upsert(items, record)); notice(testName + '已启动');
  });
  const stop = () => attempt(async () => {
    const record = await api.stabilityStop(activeId);
    if (!alive.current) return;
    setActiveId(''); setSession(previous => mergeSession(previous, record));
    setSessions(items => upsert(items, record)); notice('测试已停止，已有结果已保存');
  });
  const durationMs = session ? Math.max(0, (session.finishedAt ? Date.parse(session.finishedAt) : now) - Date.parse(session.runningAt || session.startedAt)) : 0;
  const timeProgress = session?.options.minutes ? Math.min(99, durationMs / (session.options.minutes * 60000) * 100) : 0;
  const eventProgress = session?.options.maxEvents ? Math.min(100, 100 * session.steps / session.options.maxEvents) : 0;
  const progress = Math.max(timeProgress, eventProgress);
  const findings = session && (session.crashCount + session.anrCount + session.ruleFailures + session.ruleErrors > 0 || [1, 2, 3].includes(session.exitCode ?? 0));
  const figmaCoverage = session?.figmaCoverage;
  const validOptions = validStabilityForm(options) && validOptionalExplorationLogin(options.login);
  const canStart = !otherRunning && !busy && !loading && !scriptBusy && engine?.ready && online.some(device => device.id === deviceId)
    && !appsBusy && validOptions && applications.some(item => item.packageName === packageName);
  const startHint = otherRunning ? '另一项测试正在运行，请等待结束或先停止该测试'
    : !online.some(device => device.id === deviceId) ? '请选择已连接的测试设备'
    : appsBusy ? '正在读取设备中的应用…' : currentApps?.error ? '请刷新应用列表后重试'
    : !packageName ? '请选择或输入要测试的应用包名'
    : !applications.some(item => item.packageName === packageName) ? `当前设备未安装 ${packageName}，请选择已安装的应用`
    : scriptBusy ? '正在读取此应用的规则脚本…' : !validStabilityForm(options) ? '请检查测试时长、操作间隔和事件上限的范围'
    : !validOptionalExplorationLogin(options.login) ? '自动登录的账号和密码请同时填写，或全部留空' : restoredHint;
  return <div className="stability-page">
    <div className="page-heading"><div><div className="eyebrow">应用专项测试</div><h1>{testName}</h1><p>自动探索应用页面，记录崩溃、无响应及规则检查结果</p></div><span className="stability-engine"><ShieldCheck size={15}/>Kea2 {engine?.version || '1.2.4'}</span></div>
    <section className="config-card performance-controls stability-config">
      <header><h2>测试配置</h2><span className={`performance-status ${running ? 'is-running' : ''}`}>{running ? labels[session?.status || 'starting'] : '就绪'}</span></header>
      {engine?.error && <div className="error-banner" role="alert">{engine.error}</div>}
      <fieldset disabled={running || busy || loading}>
        <div className="performance-fields">
          <label className="field">测试设备<select aria-label={testName + '设备'} value={deviceId} onChange={event => setDeviceId(event.target.value)}><option value="">请选择已连接设备</option>{online.map(device => <option key={device.id} value={device.id}>{device.label} · {device.id}</option>)}{deviceId && !online.some(device => device.id === deviceId) && <option value={deviceId}>{deviceId} · 未连接</option>}</select></label>
          <PackagePicker key={deviceId} label={testName + '应用'} apps={applications} loading={appsBusy} value={packageName} onChange={name => { packageEdited.current = true; setRestoredHint(''); setPackageName(name); }}/>
        </div>
        <StabilityOptionsFields showLogin options={options} setOptions={setOptions} rules={rules}/>
      </fieldset>
      {currentApps?.error && <div className="error-banner" role="alert">{currentApps.error}</div>}
      <footer><div className="button-group"><button className="button" disabled={running || busy || devicesBusy} onClick={() => void refreshDevices()}><RefreshCw size={14} className={devicesBusy ? 'spin' : ''}/>刷新设备</button><button className="button" disabled={running || busy || appsBusy || !deviceId} onClick={() => setAppsRefresh(count => count + 1)}>刷新应用</button></div>{running ? <button className="button danger-fill" disabled={busy || session?.status === 'stopping'} onClick={() => void stop()}>{busy || session?.status === 'stopping' ? <Loader2 size={14} className="spin"/> : <Square size={14} fill="currentColor"/>}{session?.status === 'stopping' ? '停止并保存中…' : '停止测试'}</button> : <span title={!canStart ? startHint : undefined} style={{ display: 'inline-flex' }}><button className="button primary" disabled={!canStart} onClick={() => void start()}>{busy ? <Loader2 size={14} className="spin"/> : <Play size={14} fill="currentColor"/>}开始测试</button></span>}</footer>
    </section>
    {error && <div className="error-banner" role="alert">{error}</div>}
    <div className="performance-history"><label htmlFor="stability-record">测试记录</label><select id="stability-record" aria-label={testName + '记录'} disabled={running || loading || busy || !sessions.length} value={session?.id || ''} onChange={event => void open(event.target.value)}>{!sessions.length && <option value="">暂无测试记录</option>}{sessions.map(item => <option key={item.id} value={item.id}>{time(item.startedAt)} · {item.packageName} · {item.deviceId} · {labels[item.status]}</option>)}</select>{loading && <Loader2 size={15} className="spin"/>}</div>
    {session ? <>
      <div className="stability-result-heading"><div><strong>{session.packageName}</strong><p>{session.deviceLabel} · {session.deviceId} · {time(session.startedAt)}</p></div><span className={`stability-result ${findings || session.status === 'failed' ? 'has-issues' : ''}`}>{isLive(session) ? labels[session.status] : session.status === 'completed' ? findings ? '发现异常' : '本次未发现异常' : labels[session.status]}</span></div>
      {session.error && <div className="error-banner" role="alert">{session.error}</div>}
      <div className="performance-metrics stability-metrics"><div><span>探索用时</span><strong>{elapsed(durationMs)}</strong><small>{session.status === 'starting' ? '正在准备引擎及设备' : session.options.minutes ? `上限 ${session.options.minutes} 分钟 · ${labels[session.status]}` : labels[session.status]}</small></div><div><span>已发送探索事件</span><strong>{session.steps}</strong><small>上限 {session.options.maxEvents || '不限'}</small></div><div><span>崩溃 / ANR</span><strong>{session.crashCount}<em> / </em>{session.anrCount}</strong><small>以本次引擎记录为准</small></div><div><span>规则失败 / 错误</span><strong>{session.ruleFailures}<em> / </em>{session.ruleErrors}</strong><small>{session.options.script ? `规则执行 ${session.ruleExecutions} 次` : '本次未配置业务规则'}</small></div></div>
      {isLive(session) && (!!session.options.minutes || !!session.options.maxEvents) && <div className="progress-track"><div style={{ width: `${progress}%` }}/></div>}
      {session.observedScreens !== undefined && <p className="stability-start-hint">已发现 {session.observedScreens} 种界面结构 · 连续 {session.eventsWithoutNewScreen ?? 0} 个事件未发现新界面{session.endReason && ' · ' + explorationEndLabels[session.endReason]}</p>}
      {session.crudAbandon && <p className="stability-start-hint" role="status">{formatCrudAbandon(session.crudAbandon)}</p>}
      {session.options.figmaLink && (figmaCoverage?.total ? <section className="config-card exploration-coverage" aria-label="Figma 覆盖清单">
        <div><h2>Figma 覆盖</h2><strong>已覆盖 {figmaCoverage.covered}/{figmaCoverage.total}</strong></div>
        <p>未覆盖 {figmaCoverage.pending} · 待确认 {figmaCoverage.review} · 设计图不可用 {figmaCoverage.unavailable}</p>
        {session.endReason && <p>{explorationEndLabels[session.endReason]}{figmaCoverage.covered < figmaCoverage.total ? ' · 覆盖未完成' : ''}</p>}
      </section> : session.status === 'starting' && <p className="stability-start-hint" role="status">正在导入 Figma 覆盖清单…</p>)}
      <section className="stability-log-card"><header><h2>实时日志</h2><label className="check-label"><input type="checkbox" checked={autoScroll} onChange={event => setAutoScroll(event.target.checked)}/>自动跟随</label><div className="button-group"><button className="button" disabled={!session.reportReady || busy} onClick={() => void attempt(() => api.stabilityReport(session.id))}><FileText size={14}/>查看报告</button><button className="button" disabled={!session.nativeReportReady || busy} onClick={() => void attempt(() => api.stabilityReport(session.id, true))}>Kea2 报告</button><button className="button" disabled={busy} onClick={() => void attempt(() => api.stabilityFolder(session.id))}><FolderOpen size={14}/>结果目录</button></div></header><pre ref={logsRef} aria-label="探索测试实时日志" className="stability-log">{session.logs.length ? session.logs.join('\n') : '正在等待引擎输出…'}</pre><p>界面显示最近 400 行，完整日志保存在结果目录。未触发的业务规则不计为通过。</p></section>
    </> : !loading && <div className="performance-empty"><ShieldCheck size={35}/><h2>开始一次{testName}</h2><p>选择设备和应用后开始探索。</p></div>}
  </div>;
}
