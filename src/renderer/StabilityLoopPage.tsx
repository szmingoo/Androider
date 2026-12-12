import React, { useEffect, useState } from 'react';
import { ChevronLeft, Download, History, Play, Square } from 'lucide-react';
import type { Device, InstalledApplication, PerformanceSession } from '../shared/types';
import type { RegressionRow } from '../shared/regression';
import { explorationLeakRule, explorationMemory, leakRule, loopLoginStatus, loopNativeReportLabel, loopProgressMessage, loopStatus, loopTiming, summarizeLoop, summarizeLoopEvents, type StabilityLoopEvidence, type StabilityLoopInput, type StabilityLoopRecord } from '../shared/stability-loop';
import { explorationEndLabels, validOptionalExplorationLogin } from '../shared/exploration';
import { selectedDeviceIds } from '../shared/devices';
import { PackagePicker } from './PackagePicker';
import { PerformanceChart } from './PerformancePage';
import { formOptions, StabilityOptionsFields, useStabilityRules, validStabilityForm } from './StabilityOptionsFields';

const api = window.api;
const message = (error: unknown) => String((error as Error)?.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '');
const value = (n: number | undefined | null, unit: string) => n == null ? '—' : `${n.toFixed(1)} ${unit}`;

export function StabilityLoopPage({ devices, preferredDevices, preferredPackage, notice }: { devices: Device[]; preferredDevices: string[]; preferredPackage: string; notice: (message: string) => void }) {
  const [deviceChoice, setDevice] = useState('');
  const [packageName, setPackage] = useState(preferredPackage);
  const [mode, setMode] = useState<StabilityLoopInput['mode']>('script');
  const [scriptId, setScript] = useState('');
  const [rounds, setRounds] = useState(10);
  const [options, setOptions] = useState(() => formOptions({ minutes: 30 }));
  const [settle, setSettle] = useState(3);
  const [successText, setSuccessText] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [scripts, setScripts] = useState<RegressionRow[]>([]);
  const [apps, setApps] = useState<{ id: string; items: InstalledApplication[]; error?: string }>();
  const [refresh, setRefresh] = useState(0);
  const [records, setRecords] = useState<StabilityLoopRecord[]>([]);
  const [history, showHistory] = useState(false);
  const [selected, setSelected] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const online = devices.filter(device => device.state === 'device');
  const preferred = selectedDeviceIds(online, preferredDevices);
  const deviceId = online.some(device => device.id === deviceChoice) ? deviceChoice : preferred.length === 1 ? preferred[0] : online.length === 1 ? online[0].id : '';
  const current = records.find(record => record.status === 'running');
  const record = history ? records.find(item => item.id === selected) : current || records[0];
  const deviceApps = apps?.id === deviceId ? apps : undefined;
  const validPackage = Boolean(deviceApps?.items.some(item => item.packageName === packageName));
  const disabled = pending || Boolean(current);
  const effectiveStop = mode === 'kea2' ? 'time' : 'rounds';
  const rules = useStabilityRules(packageName, mode === 'kea2' && !disabled && !history, setOptions, setError, notice);
  const validKea2 = !rules.scriptBusy && validStabilityForm(options) && options.minutes > 0 && validOptionalExplorationLogin(options.login);

  useEffect(() => {
    let alive = true;
    void api.regressionState().then(state => { if (alive) setScripts(state.rows); }).catch(cause => { if (alive) setError(message(cause)); });
    const unsubscribe = api.onRegression(state => { if (alive) setScripts(state.rows); });
    return () => { alive = false; unsubscribe(); };
  }, []);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try { const list = await api.stabilityLoopList(); if (alive) setRecords(list); }
      catch (cause) { if (alive) setError(message(cause)); }
      if (alive) timer = setTimeout(poll, 900);
    }
    void poll();
    return () => { alive = false; clearTimeout(timer); };
  }, []);
  useEffect(() => {
    if (!deviceId) return;
    let alive = true;
    setApps(undefined);
    void api.applications(deviceId).then(items => { if (alive) setApps({ id: deviceId, items }); })
      .catch(cause => { if (alive) setApps({ id: deviceId, items: [], error: message(cause) }); });
    return () => { alive = false; };
  }, [deviceId, refresh]);

  async function action(run: () => Promise<unknown>) {
    setPending(true); setError('');
    try { await run(); } catch (cause) { setError(message(cause)); }
    finally { setPending(false); }
  }
  const start = () => action(async () => {
    const { throttleMs, maxEvents, figmaLink, login } = options;
    const started = await api.stabilityLoopStart({ mode, scriptId: mode === 'script' ? scriptId : undefined, deviceId, packageName,
      stopBy: effectiveStop, rounds, maxMinutes: mode === 'kea2' ? options.minutes : undefined, settleSeconds: mode === 'script' ? settle : 0, successText,
      kea2: mode === 'kea2' ? { throttleMs, maxEvents, figmaLink, login } : undefined,
      timing: mode === 'script' && (from || to) ? { from: Number(from), to: Number(to), purpose: 'recovery' } : undefined });
    if (mode === 'kea2') setOptions(previous => ({ ...previous, login: undefined }));
    setRecords(previous => [started, ...previous.filter(item => item.id !== started.id)]);
  });
  const exportReport = (id: string) => void action(() => api.stabilityLoopReport(id));
  const exportNative = (id: string) => void action(() => api.stabilityLoopNativeReport(id));

  return <>
    <div className="page-heading"><div><h1>稳定性测试</h1><p>循环回放或使用 Kea2 探索，持续记录应用的 CPU 和内存。</p></div>
      <button className="button" aria-expanded={history} onClick={() => { showHistory(!history); setSelected(''); }}>
        {history ? <ChevronLeft size={16}/> : <History size={16}/>} {history ? '返回稳定性测试' : '历史记录'}
      </button>
    </div>
    {!history && <section className="config-card visual-form">
      <fieldset disabled={disabled}>
        <div className="visual-fields">
          <label className="field">运行方式<select aria-label="运行方式" value={mode} onChange={e => setMode(e.target.value as typeof mode)}><option value="script">录制脚本</option><option value="kea2">Kea2 探索</option></select></label>
          <label className="field">MuMu 实例<select aria-label="MuMu 实例" value={deviceId} onChange={e => setDevice(e.target.value)}><option value="">{online.length ? '选择在线实例' : '没有在线 MuMu 实例'}</option>{online.map(device => <option key={device.id} value={device.id}>{device.label} · {device.id}</option>)}</select></label>
          <PackagePicker key={deviceId} label="应用（APK 包名）" value={packageName} apps={deviceApps?.items || []} loading={Boolean(deviceId && !deviceApps)} disabled={disabled || !deviceId} onChange={name => {
            setPackage(name);
            if (name !== packageName) setOptions(previous => ({ ...previous, login: undefined }));
          }}/>
        </div>
        {mode === 'kea2' && <StabilityOptionsFields showLogin showScreenshots={false} timedStability options={options} setOptions={setOptions} rules={rules}/>}
        {mode === 'script' && <>
          <div className="visual-fields">
            <label className="field">录制脚本<select aria-label="录制脚本" value={scriptId} onChange={e => setScript(e.target.value)}><option value="">选择已同步的录制脚本</option>{scripts.filter(row => row.status === 'ready').map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
            <label className="field">循环轮数<input type="number" min={1} max={500} value={rounds} onChange={e => setRounds(e.target.valueAsNumber)}/></label>
          </div>
          <div className="visual-fields">
            <label className="field">轮末采样等待（秒）<input type="number" min={0} max={300} value={settle} onChange={e => setSettle(e.target.valueAsNumber)}/></label>
            <label className="field">成功检查文字（可选）<input maxLength={200} value={successText} onChange={e => setSuccessText(e.target.value)} placeholder="如 上传成功"/></label>
          </div>
          <details className="loop-timing"><summary>异常恢复计时（可选）</summary><div className="visual-fields">
            <label className="field">计时起点步骤<input type="number" min={1} value={from} onChange={e => setFrom(e.target.value)}/></label>
            <label className="field">计时终点步骤<input type="number" min={1} value={to} onChange={e => setTo(e.target.value)}/></label>
          </div><small>按脚本中的操作顺序编号，包含等待步骤。恢复测试请在脚本里执行中断与恢复动作，并填写成功检查文字。</small></details>
        </>}
      </fieldset>
      <footer><span role="status">{deviceApps?.error || (mode === 'script' ? '循环脚本应在同一页面开始和结束，以便对比每轮内存。' : 'Kea2 在发现错误时保留截图。')}</span>
        <div className="button-group"><button className="button" disabled={disabled || !deviceId} onClick={() => setRefresh(n => n + 1)}>刷新应用</button>
          {current ? <button className="button danger-fill" disabled={pending} onClick={() => void action(async () => { await api.stabilityLoopStop(current.id); setRecords(await api.stabilityLoopList()); })}><Square size={14}/>停止测试</button>
            : <button className="button primary" disabled={disabled || !deviceId || !validPackage || (mode === 'script' ? !scriptId : !validKea2)} onClick={() => void start()}><Play size={15}/>开始测试</button>}
        </div>
      </footer>
    </section>}
    {error && <p className="error-banner" role="alert">{error}</p>}
    {history && <section className="config-card visual-history"><header><h2>历史记录</h2></header>{records.length ? <div className="visual-history-table"><table><thead><tr><th>开始时间</th><th>应用</th><th>运行方式</th><th>状态</th><th>操作</th></tr></thead><tbody>{records.map(item => <tr key={item.id} className={selected === item.id ? 'selected' : ''}><td>{new Date(item.startedAt).toLocaleString('zh-CN')}</td><td>{item.packageName}</td><td>{item.scriptName}</td><td>{loopStatus[item.status]}</td><td><div className="button-group"><button className="button" onClick={() => setSelected(item.id)}>查看详情</button><button className="button" disabled={item.status === 'running' || pending} onClick={() => exportReport(item.id)}><Download size={14}/>导出报告</button><button className="button" disabled={item.status === 'running' || pending || !item.nativeReportReady} onClick={() => exportNative(item.id)}><Download size={14}/>{loopNativeReportLabel(item)}</button></div></td></tr>)}</tbody></table></div> : <p>暂无稳定性测试记录。</p>}</section>}
    {record && <LoopDetail key={record.id} record={record} onExport={() => exportReport(record.id)} onNativeExport={() => exportNative(record.id)} disabled={pending}/>}
  </>;
}

function LoopDetail({ record, onExport, onNativeExport, disabled }: { record: StabilityLoopRecord; onExport: () => void; onNativeExport: () => void; disabled: boolean }) {
  const [performance, setPerformance] = useState<PerformanceSession>();
  const [evidence, setEvidence] = useState<StabilityLoopEvidence & { index: number; error?: string }>();
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try { const result = await api.stabilityLoopPerformance(record.id); if (live) setPerformance(result); }
      catch { /* Round results are still available. */ }
      if (live && record.status === 'running') timer = setTimeout(poll, 2000);
    }
    void poll();
    return () => { live = false; clearTimeout(timer); };
  }, [record.id, record.status]);
  const stats = summarizeLoop(record.results);
  const exploring = record.mode === 'kea2';
  const exploration = exploring ? record.results.find(round => round.exploration)?.exploration : undefined;
  const explorationEvidence = exploring ? record.results.find(round => round.screenshot || round.log || round.issueScreenshots?.length) : undefined;
  const events = summarizeLoopEvents(record.events);
  const crashes = record.mode === 'kea2' ? record.results.reduce((sum, round) => sum + (round.exploration?.crashes || 0), 0) : events.crashes;
  const anrs = record.mode === 'kea2' ? record.results.reduce((sum, round) => sum + (round.exploration?.anrs || 0), 0) : events.anrs;
  const elapsed = ((record.finishedAt ? Date.parse(record.finishedAt) : Date.now()) - Date.parse(record.startedAt)) / 1000;
  const samples = performance?.samples ?? [];
  const memory = record.mode === 'kea2' ? explorationMemory(samples) : stats;
  const diagnostics = record.mode === 'kea2' ? record.results.some(round => round.exploration) : record.events !== undefined;
  function showEvidence(index: number) {
    void api.stabilityLoopEvidence(record.id, index).then(item => setEvidence({ index, ...item })).catch(error => setEvidence({ index, error: message(error) }));
  }
  return <section className="config-card visual-result" aria-label="稳定性测试详情">
    <div className="visual-result-title"><div><h2>{record.scriptName} · {loopStatus[record.status]}</h2><p>{record.deviceLabel} · {record.packageName}</p></div>
      <div className="button-group"><button className="button" disabled={disabled || record.status === 'running'} onClick={onExport}><Download size={15}/>导出报告</button><button className="button" disabled={disabled || record.status === 'running' || !record.nativeReportReady} onClick={onNativeExport}><Download size={15}/>{loopNativeReportLabel(record)}</button></div></div>
    <p role="status">{loopProgressMessage(record)}</p>
    <div className="run-stats loop-metrics">
      <div><span>异常重启</span><strong>{record.events ? events.restarts : '—'}</strong></div>
      <div><span>崩溃</span><strong>{diagnostics ? crashes : '—'}</strong><small>ANR {diagnostics ? anrs : '—'}</small></div>
      <div><span>运行时长</span><strong>{value(elapsed, '秒')}</strong><small>{exploring ? `设定时长 ${record.maxMinutes} 分钟` : `完成轮数 ${stats.measured}/${record.rounds}`}</small></div>
      <div><span>内存泄漏筛查</span><strong>{memory.trend}</strong><small>PSS 基线变化 {value(memory.delta, 'MB')}</small></div>
    </div>
    <p className="visual-method">{record.mode === 'kea2' ? explorationLeakRule : leakRule}</p>
    {performance && <p className="visual-method">采样间隔约 {performance.intervalMs / 1000} 秒 · 有效采样 {performance.sampleCount} 点{performance.sampleFailures ? ` · 读取失败 ${performance.sampleFailures} 次` : ''}</p>}
    {performance?.error && <p className="error-banner">{performance.error}</p>}
    <div className="performance-charts"><PerformanceChart samples={samples} metric="cpuPercent" title="应用 CPU 占用率" color="#7957d7"/><PerformanceChart samples={samples} metric="memoryPercent" title="应用内存占用率" color="#398b9b"/></div>
    <div className="performance-charts"><PerformanceChart samples={samples} metric="memoryPssMb" title="PSS 内存" color="#7957d7"/><PerformanceChart samples={samples} metric="memoryRssMb" title="RSS 内存" color="#398b9b"/></div>
    <div className="performance-charts loop-chart-pair">
      <PerformanceChart samples={samples} metric="memoryUssMb" title="USS 内存" color="#987024"/>
      <PerformanceChart samples={record.renderingSamples ?? []} metric="jankPercent" title="卡顿率" color="#c35761" emptyText={record.status === 'running' ? '等待有新渲染帧的采样窗口…' : '暂无可用的渲染采样。'}/>
    </div>
    <p className="visual-method">约每 10 秒统计新增帧的卡顿比例，无新帧的时段留空。</p>
    {exploration && <p className="visual-method">探索事件 {exploration.events} 个 · 规则失败 {exploration.ruleFailures} 次{exploration.ruleName && ` · 规则脚本 ${exploration.ruleName}`}{exploration.loginStatus && ` · 自动登录 ${loopLoginStatus[exploration.loginStatus] ?? '未完成'}`}</p>}
    {exploration?.figmaCoverage && <p className="visual-method">Figma 画板已覆盖 {exploration.figmaCoverage.covered}/{exploration.figmaCoverage.total}{exploration.endReason ? ` · ${explorationEndLabels[exploration.endReason]}` : ''}</p>}
    {explorationEvidence && <button className="text-link" onClick={() => showEvidence(explorationEvidence.index)}>查看失败证据</button>}
    {!exploring && record.timing?.purpose === 'recovery' && <p className="visual-method">恢复成功 {stats.passed}/{stats.measured} 轮 · 恢复 P95 {value(loopTiming(record.results).p95, 'ms')}</p>}
    {!exploring && record.results.length > 0 && <div className="visual-table"><table><thead><tr><th>轮次</th><th>结果</th><th>耗时</th><th>PSS</th><th>RSS</th><th>USS</th><th>说明</th></tr></thead><tbody>{record.results.map(round => <tr key={round.index}><td>{round.index}</td><td>{{ passed: '通过', failed: '失败', cancelled: '已停止' }[round.status]}</td><td>{value(round.durationMs / 1000, '秒')}</td><td>{value(round.pssMb, 'MB')}</td><td>{value(round.rssMb, 'MB')}</td><td>{value(round.ussMb, 'MB')}</td><td>{[round.failedStep, round.message, round.sampleError].filter(Boolean).join(' · ')}
      {(round.screenshot || round.log) && <button className="text-link" onClick={() => showEvidence(round.index)}>查看失败证据</button>}</td></tr>)}</tbody></table></div>}
    {evidence && <section className="loop-evidence"><div className="section-heading"><h2>{exploring ? 'Kea2 探索失败证据' : `第 ${evidence.index} 轮失败证据`}</h2><button className="button" onClick={() => setEvidence(undefined)}>收起</button></div>{evidence.error && <p role="alert">{evidence.error}</p>}{evidence.screenshot && <img src={evidence.screenshot} alt="失败截图"/>}{evidence.issueScreenshots?.map(({ image, summary }, index) => <figure key={index}><img src={image} alt="失败截图"/><figcaption>{summary}</figcaption></figure>)}{evidence.log && <pre className="log-view">{evidence.log}</pre>}</section>}
  </section>;
}
