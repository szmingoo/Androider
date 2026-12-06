import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileText, Loader2, ShieldAlert, Square } from 'lucide-react';
import type { Device, SecurityScan, SecurityScanDetail, SecuritySeverity } from '../shared/types';
import { SecurityTestConfig } from './SecurityTestConfig';
import { chineseMobSF } from '../shared/mobsf-chinese';

const api = window.api;
const labels: Record<SecurityScan['status'], string> = { running: '扫描中', completed: '已完成', partial: '部分完成', failed: '扫描失败', cancelled: '已停止', interrupted: '已中断' };
const severityLabels: Record<SecuritySeverity, string> = { high: '高风险', warning: '警告', low: '低风险', info: '提示', secure: '安全项', unknown: '待确认' };
const mobsfLevels: SecuritySeverity[] = ['high', 'warning', 'info', 'secure', 'unknown'];
const time = (value: string) => new Date(value).toLocaleString('zh-CN', { hour12: false });
const message = (error: any) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '');
const upsert = (all: SecurityScan[], record: SecurityScan) => [record, ...all.filter(item => item.id !== record.id)].sort((a, b) => b.startedAt.localeCompare(a.startedAt));

type Props = { devices: Device[]; devicesBusy: boolean; refreshDevices: () => Promise<void>; preferredPackage: string; otherRunning: boolean; notice: (message: string, error?: boolean) => void; onConfigure: () => void };
export function SecurityPage({ devices, devicesBusy, refreshDevices, preferredPackage, otherRunning, notice, onConfigure }: Props) {
  const [serviceUrl, setServiceUrl] = useState('');
  const [credentialWarning, setCredentialWarning] = useState('');
  const [scans, setScans] = useState<SecurityScan[]>([]);
  const [record, setRecord] = useState<SecurityScanDetail>();
  const [activeId, setActiveId] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [pagination, setPagination] = useState(1);
  const selected = useRef(''), alive = useRef(true), logs = useRef<HTMLPreElement>(null);
  const running = Boolean(activeId);
  const activeScan = scans.find(item => item.id === activeId);
  async function open(id: string) {
    selected.current = id; setLoading(true);
    try {
      const next = await api.securityRead(id);
      if (alive.current && selected.current === id) setRecord(previous => previous?.id === id && previous.status !== 'running' && next.status === 'running' ? previous : next);
    } catch (cause) { if (alive.current) setError(message(cause)); }
    finally { if (alive.current && selected.current === id) setLoading(false); }
  }
  useEffect(() => {
    alive.current = true; let updated = false;
    const unsubscribe = api.onSecurity(next => {
      updated = true; setScans(all => upsert(all, next));
      setActiveId(previous => next.status === 'running' ? next.id : previous === next.id ? '' : previous);
      if (next.status === 'running') selected.current = next.id;
      if (selected.current === next.id) setRecord(next);
    });
    void api.securityState().then(async state => {
      if (!alive.current) return;
      setServiceUrl(state.config.apiKey ? state.config.baseUrl : ''); setCredentialWarning(state.credentialWarning || '');
      setScans(all => all.reduce((merged, item) => upsert(merged, item), state.scans));
      if (!updated) setActiveId(state.activeId || '');
      const id = selected.current || state.activeId || state.scans[0]?.id;
      if (id) await open(id); else setLoading(false);
    }).catch(cause => { if (alive.current) { setLoading(false); setError(message(cause)); } });
    return () => { alive.current = false; unsubscribe(); };
  }, []);
  useEffect(() => { setPagination(1); }, [record?.id, search]);
  useEffect(() => { if (running && logs.current) logs.current.scrollTop = logs.current.scrollHeight; }, [record?.logs, running]);
  const findings = useMemo(() => (record?.findings || []).map(item => ({ item, chinese: chineseMobSF(item) }))
    .filter(({ item, chinese }) => [item.title, item.description, item.category, ...item.evidence, ...item.references, chinese?.title, chinese?.summary, chinese?.original, ...(chinese?.evidence || []), ...(chinese?.references || [])].join(' ').toLowerCase().includes(search.toLowerCase())),
  [record?.findings, search]);
  const metricCounts = useMemo(() => {
    const counts = Object.fromEntries(mobsfLevels.map(level => [level, record?.counts[level] ?? 0])) as Record<SecuritySeverity, number>;
    return counts;
  }, [record?.counts]);
  const pages = Math.max(1, Math.ceil(findings.length / 30));
  async function attempt(action: () => Promise<void>) {
    setBusy(true); setError('');
    try { await action(); } catch (cause) { if (alive.current) setError(message(cause)); }
    finally { if (alive.current) setBusy(false); }
  }
  async function start(request: Promise<SecurityScanDetail>) {
    const next = await request;
    if (!alive.current) return;
    selected.current = next.id; setSearch('');
    setScans(all => all.some(item => item.id === next.id && item.status !== 'running') ? all : upsert(all, next));
    setRecord(previous => previous?.id === next.id ? previous : next); notice('安全扫描已开始，切换页面后仍会继续');
  }
  function stop() {
    void attempt(async () => {
      const next = await api.securityCancel(activeId);
      if (!alive.current) return;
      setRecord(next); setActiveId('');
    });
  }
  async function exportReport(format: 'json' | 'pdf') { const file = record && await api.securityExport(record.id, format); if (file) notice('报告已下载'); }
  return <div className="security-page">
    <div className="page-heading">
      <div><div className="eyebrow">应用专项测试</div><h1>安全扫描</h1><p>检查已安装应用的 APK，通过 MobSF 进行静态安全分析。</p></div>
    </div>
    {running && activeScan && !activeScan.deviceId ? <section className="config-card security-controls"><header><h2>扫描进行中</h2><button className="button danger-fill" disabled={busy} onClick={stop}><Square size={14}/>停止扫描</button></header></section>
      : <SecurityTestConfig devices={devices} devicesBusy={devicesBusy} refreshDevices={refreshDevices} preferredPackage={preferredPackage}
          serviceUrl={serviceUrl} warning={credentialWarning} running={running} busy={busy} loading={loading} otherRunning={otherRunning}
          notice={notice} configure={onConfigure} start={input => void attempt(() => start(api.securityStartCombined(input)))} stop={stop}/>}
    {error && <div className="error-banner" role="alert">{error}</div>}
    {running && <div className="security-progress" role="status">{[
      { label: '准备文件', phases: ['preparing', 'uploading'] },
      { label: '静态分析', phases: ['scanning', 'reporting'] }
    ].map(({ label, phases: stagePhases }, index, stages) => {
      const current = Math.max(0, stages.findIndex(stage => stage.phases.includes(record?.phase || 'preparing')));
      return <div key={label} className={index < current ? 'is-done' : index === current ? 'is-current' : ''}><span>{index + 1}</span>{label}</div>;
    })}</div>}
    <div className="performance-history"><select id="security-record" aria-label="安全扫描记录" value={record?.id || ''} disabled={running || loading || busy || !scans.length} onChange={event => void open(event.target.value)}>{!scans.length && <option value="">暂无安全记录</option>}{scans.map(item => <option key={item.id} value={item.id}>{time(item.startedAt)} · MobSF · {item.fileName} · {labels[item.status]}</option>)}</select></div>
    {record ? <>
      <div className="stability-result-heading">
        <div><strong>{record.appName || record.fileName}</strong>
          <p>{[record.packageName || '正在识别应用', record.versionName, time(record.startedAt)].filter(Boolean).join(' · ')}</p>
        </div>
        <span className={'security-status' + (record.status === 'failed' ? ' is-failed' : '')}>{labels[record.status]}</span>
      </div>
      {record.error && <div className="error-banner" role="alert">{record.error}</div>}
      {record.staticError && <div className="error-banner" role="alert">MobSF 静态分析失败。{record.staticError}</div>}
      {record.reportWarning && <p className="security-hint">{record.reportWarning}</p>}
      {record.reportReady && <>
        <div className="security-metrics" role="group" aria-label="扫描结果统计">{mobsfLevels.map(level => <div key={level} className={`security-metric ${level}`}><span>{severityLabels[level]}</span><strong>{metricCounts[level]}</strong></div>)}</div>
        <section className="security-results">
          <header><h2>{record.staticError ? '扫描报告' : 'MobSF 静态扫描结果'} <small>{record.findingCount} 项</small></h2><div className="button-group">
            <button className="button" disabled={busy} onClick={() => void attempt(() => api.securityReport(record.id, 'html'))}><FileText size={14}/>查看报告</button>
            <button className="button" disabled={busy || !record.pdfReady} onClick={() => void attempt(() => api.securityReport(record.id, 'pdf'))}>MobSF PDF</button>
            <button className="button" disabled={busy} onClick={() => void attempt(() => exportReport('json'))}><Download size={14}/>导出 JSON</button>
            <button className="button" disabled={busy || !record.pdfReady} onClick={() => void attempt(() => exportReport('pdf'))}>下载 MobSF PDF</button>
          </div></header>
          {record.findingCount === 0 && !record.staticError ? <div className="security-no-findings">本次 MobSF 静态扫描结果没有问题。</div> : <>
            <div className="security-filters"><input aria-label="搜索安全检查项" placeholder="搜索风险、描述或文件路径" value={search} onChange={event => setSearch(event.target.value)}/></div>
            {findings.slice((Math.min(pagination, pages) - 1) * 30, Math.min(pagination, pages) * 30).map(({ item, chinese }) => <details className="security-finding" key={record.id + item.id}>
            <summary><span className={`security-risk ${item.severity}`}>{severityLabels[item.severity]}</span><strong>{chinese?.title || item.title}</strong><small>{item.category}</small></summary>
            <div><pre>{chinese?.summary || item.description || '请结合下方证据及原始报告确认。'}</pre>
              {chinese && <details className="mobsf-original"><summary>查看 MobSF 原文（中文）</summary><pre>{chinese.original}</pre>
                {chinese.rawOriginal && <details className="mobsf-english"><summary>英文原文（供核对）</summary><pre>{chinese.rawOriginal}</pre></details>}
              </details>}
              {(chinese?.evidence.length ? chinese.evidence : item.evidence).length > 0 && <><h4>位置与证据</h4><pre>{(chinese?.evidence.length ? chinese.evidence : item.evidence).join('\n')}</pre></>}
              {(chinese?.references.length ? chinese.references : item.references).length > 0 && <><h4>参考信息</h4><pre>{(chinese?.references.length ? chinese.references : item.references).join('\n')}</pre></>}
            </div>
            </details>)}
            {!findings.length && <div className="security-no-findings">没有符合筛选条件的检查项</div>}
            <footer><span>当前筛选 {findings.length} 项 · 第 {Math.min(pagination, pages)} / {pages} 页</span><div className="button-group"><button className="button" disabled={pagination <= 1} onClick={() => setPagination(page => page - 1)}>上一页</button><button className="button" disabled={pagination >= pages} onClick={() => setPagination(page => page + 1)}>下一页</button></div></footer>
          </>}
        </section>
      </>}
      <section className="stability-log-card"><header><h2>扫描日志</h2>{running && <Loader2 size={15} className="spin"/>}</header><pre className="stability-log security-log" ref={logs} aria-label="安全扫描日志">{record.logs.length ? record.logs.join('\n') : '正在等待扫描服务输出…'}</pre></section>
    </> : !loading && <div className="performance-empty"><ShieldAlert size={35}/><h2>暂无安全记录</h2><p>选择 MuMu 实例和已安装的应用后开始扫描。</p></div>}
  </div>;
}
