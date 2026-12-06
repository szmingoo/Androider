import React, { useEffect, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Download, Eye, EyeOff, History, Image as ImageIcon, Loader2, Play, Settings2, Square, Trash2 } from 'lucide-react';
import { selectedDeviceIds } from '../shared/devices';
import type { Device, FigmaConnection, InstalledApplication, TestCase, VisualComparison, VisualImage } from '../shared/types';
import { legacyPixelWarning } from '../shared/visual-comparison';
import { PackagePicker } from './PackagePicker';

const api = window.api;
const statusLabels: Record<VisualComparison['status'], string> = {
  design: '正在读取 Figma 画板', running: '正在执行用例', comparing: '正在生成差异图',
  completed: '对比完成', failed: '对比失败', stopped: '已停止'
};
const inProgress = (record: VisualComparison) => ['design', 'running', 'comparing'].includes(record.status);
const canDownloadReport = (record: VisualComparison) => !inProgress(record) && Boolean(record.reportReady || record.result || record.status === 'failed');
const recordStatusLabel = (record: VisualComparison) => record.status === 'completed' && record.modelStatus === 'failed'
  ? '实测结束 · 模型分析失败' : record.status === 'completed' && record.result?.pixel?.alignment?.mode === 'unavailable'
    ? '无法进行像素对比' : statusLabels[record.status];
const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)).replace(/^Error invoking remote method '[^']+': Error: /, '');
const imageLabels: Record<VisualImage, string> = { design: 'Figma 画板', screenshot: '设备截图', difference: '按比例差异图', heatmap: '像素差异热力图' };
const imageKeys = Object.keys(imageLabels) as VisualImage[];
const imageLabelFor = (name: VisualImage, record?: VisualComparison) => name === 'design' ? 'Figma 画板' : imageLabels[name];
const historyPageSize = 20;
function frameLabel(url: string) {
  try {
    const parsed = new URL(url);
    const node = parsed.searchParams.get('node-id')?.replace(/-/g, ':');
    return node ? `画板 ${node}` : '打开画板';
  } catch { return '打开画板'; }
}
function openFrame(url: string) { void api.openFigma(url).catch(error => console.error(errorText(error))); }

export function FigmaConfigPage() {
  const [connection, setConnection] = useState<FigmaConnection>();
  const [token, setToken] = useState('');
  const [link, setLink] = useState('');
  const [shown, setShown] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  useEffect(() => {
    let alive = true;
    void api.figmaConnection(true).then(saved => {
      if (alive) { setConnection(saved); setToken(saved.token || ''); setLink(saved.verificationLink || ''); }
    }).catch(cause => { if (alive) setMessage({ text: errorText(cause), error: true }); });
    return () => { alive = false; };
  }, []);
  async function action(callback: () => Promise<string>) {
    setPending(true); setMessage(undefined);
    try { setMessage({ text: await callback() }); }
    catch (cause) { setMessage({ text: errorText(cause), error: true }); }
    finally { setPending(false); }
  }
  async function save(value: string) {
    const saved = await api.figmaSaveToken(value, link.trim());
    setConnection(saved);
    setToken(saved.token || ''); setLink(saved.verificationLink || ''); setShown(false);
    return value ? 'Figma 令牌已加密保存。' : '已移除 Figma 令牌。';
  }
  return <>
    <div className="page-heading"><div><h1>Figma 连接配置</h1><p>配置可以读取目标画板的 Figma 个人访问令牌。</p></div></div>
    <section className="config-card figma-config">
      <label className="field">Figma 个人访问令牌
        <div className="input-with-button"><input aria-label="Figma 个人访问令牌" disabled={pending || !connection} autoComplete="off" maxLength={512}
          type={shown ? 'text' : 'password'} value={token} placeholder="输入个人访问令牌"
          onChange={event => setToken(event.target.value)}/>
        <button className="button" type="button" aria-label={shown ? '隐藏令牌' : '显示令牌'} aria-pressed={shown} disabled={pending || !token} onClick={() => setShown(!shown)}>{shown ? <EyeOff size={16}/> : <Eye size={16}/>}</button></div>
        <small>读取设计图需要 file_content:read；按文件夹导入额外需要 folders:read。</small>
      </label>
      <label className="field">验证用画板链接<input aria-label="验证用画板链接" maxLength={2000} value={link} disabled={pending}
        placeholder="https://www.figma.com/design/…?node-id=…" onChange={event => setLink(event.target.value)}/></label>
      {connection?.verificationLink && <div className="figma-verified-link"><span>已保存：{frameLabel(connection.verificationLink)}</span><code>{connection.verificationLink}</code><button className="text-link" type="button" onClick={() => openFrame(connection.verificationLink!)}>打开</button></div>}
      {connection?.warning && <p className="error-banner" role="alert">{connection.warning}</p>}
      {message && <p className={message.error ? 'error-banner' : 'connection-reply'} role={message.error ? 'alert' : 'status'}>{message.text}</p>}
      <footer><button className="button" disabled={pending || !connection?.configured} onClick={() => void action(() => save(''))}><Trash2 size={15}/>移除令牌</button>
        <div className="button-group"><button className="button" disabled={pending || (!connection?.configured && !token.trim()) || !link.trim()} onClick={() => void action(async () => {
          await api.figmaTest(token.trim(), link.trim());
          // 测试通过才落盘；令牌留空表示沿用已保存值，此时只由 figmaTest 保存验证链接，避免清空令牌。
          if (token.trim()) await save(token.trim());
          return '连接成功，已成功读取该画板的 PNG。';
        })}>{pending && <Loader2 className="spin" size={15}/>}测试连接</button>
        <button className="button primary" disabled={!connection || pending || !token.trim()} onClick={() => void action(() => save(token.trim()))}><Check size={15}/>保存令牌</button></div>
      </footer>
    </section>
  </>;
}

const categoryLabels: Record<string, string> = {
  layout: '页面布局', size: '组件尺寸', spacing: '间距', alignment: '对齐', shape: '组件形态',
  missing: '组件缺失', extra: '多余组件', typography: '字体排版', content: '文字与提示信息',
  color: '颜色', asset: '图标与图片', state: '组件状态'
};
const severityLabels: Record<string, string> = { high: '严重', medium: '一般', low: '轻微' };
const metricLabels: Record<string, string> = { x: '横向位置', y: '纵向位置', width: '宽度', height: '高度', text: '文字内容', fontSize: '字号', fontFamily: '字体', color: '颜色', clickable: '可点击状态', enabled: '启用状态' };

function VisualAnalysis({ analysis, record, hidePixels, onOpenFrame }: { analysis: NonNullable<VisualComparison['result']>; record: VisualComparison; hidePixels: boolean; onOpenFrame: (url: string) => void }) {
  const [filter, setFilter] = useState<'all' | 'high' | 'medium' | 'low'>('all');
  const [tab, setTab] = useState<'issues' | 'measurements' | 'pixels'>('issues');
  const issues = filter === 'all' ? analysis.issues : analysis.issues.filter(issue => issue.severity === filter);
  const pixel = hidePixels ? null : analysis.pixel;
  return <>
    <div className="visual-summary"><div><strong>对比结论 · {analysis.issues.length} 项差异</strong><span>严重 {analysis.counts.high} · 一般 {analysis.counts.medium} · 轻微 {analysis.counts.low}</span></div>
      <p>{analysis.summary}</p>
      <small>{analysis.limitation}{analysis.modelName ? ` · 模型：${analysis.modelName}` : ''}</small></div>
    {analysis.warnings.map((warning, index) => <p key={index} className="error-banner" role="status">{warning}</p>)}
    <div className="visual-tabs" role="tablist">
      <button role="tab" aria-selected={tab === 'issues'} className={tab === 'issues' ? 'active' : ''} onClick={() => setTab('issues')}>差异详情（{analysis.issues.length}）</button>
      <button role="tab" aria-selected={tab === 'measurements'} className={tab === 'measurements' ? 'active' : ''} onClick={() => setTab('measurements')}>视图实测（{analysis.measurements.length}）</button>
      {!hidePixels && <button role="tab" aria-selected={tab === 'pixels'} className={tab === 'pixels' ? 'active' : ''} onClick={() => setTab('pixels')}>像素与 SSIM</button>}
    </div>
    {tab === 'issues' && <>
      <div className="visual-filter" aria-label="按严重程度筛选">
        {(['all', 'high', 'medium', 'low'] as const).map(level => <button key={level} className={filter === level ? 'active' : ''} aria-pressed={filter === level} onClick={() => setFilter(level)}>{level === 'all' ? '全部' : severityLabels[level]}</button>)}
      </div>
      {issues.length ? <div className="visual-issues">{issues.map(issue => <article key={issue.id} className={`visual-issue ${issue.severity}`}>
        <header><strong>#{issue.id} {issue.title}</strong><span>{severityLabels[issue.severity]} · {categoryLabels[issue.category] || issue.category} · {issue.source === 'view' ? '视图层级实测' : '视觉模型（需复核）'}</span></header>
        <p>位置：{issue.location}</p>
        <p><strong>设计预期：</strong>{issue.expected}</p>
        <p><strong>实际情况：</strong>{issue.actual}</p>
        <p><strong>修改建议：</strong>{issue.suggestion}</p>
        {issue.nodeId && <p><small>Figma 节点：{issue.nodeId}{issue.metric ? ` · ${metricLabels[issue.metric] || issue.metric}` : ''}</small></p>}
        <div className="visual-issue-regions">
          {issue.designRegion && <button className="text-link" onClick={() => onOpenFrame(record.figmaUrl)}>设计图区域 {Math.round(issue.designRegion.x)}%,{Math.round(issue.designRegion.y)}%</button>}
          {issue.actualRegion && <span>截图区域 {Math.round(issue.actualRegion.x)}%,{Math.round(issue.actualRegion.y)}%</span>}
        </div>
      </article>)}</div> : <p>当前筛选下没有差异项。</p>}
    </>}
    {tab === 'measurements' && (analysis.measurements.length ? <div className="visual-table"><table>
      <thead><tr><th scope="col">控件</th><th scope="col">属性</th><th scope="col">设计值</th><th scope="col">实际值</th><th scope="col">结果</th></tr></thead>
      <tbody>{analysis.measurements.map((measurement, index) => <tr key={index}><td>{measurement.name}<br/><small>{measurement.selector}</small></td><td>{measurement.property}</td><td>{measurement.expected}</td><td>{measurement.actual}</td><td>{measurement.passed ? '一致' : `差异 ${measurement.delta}`}</td></tr>)}</tbody>
    </table></div> : <p>没有可实测的匹配控件，结果以视觉模型判断为主。</p>)}
    {tab === 'pixels' && pixel && <div className="visual-pixels">
      <p>{pixel.alignment ? '可比区域差异' : '整图差异'} <strong>{pixel.diffPercent === null ? '—' : `${pixel.diffPercent.toFixed(2)}%`}</strong> · SSIM <strong>{pixel.ssim === null ? '—' : pixel.ssim.toFixed(4)}</strong> · 颜色容差 {pixel.colorThreshold}/255 · {pixel.comparedPixels} 个可比较像素</p>
      {pixel.alignment && pixel.alignment.mode !== 'unavailable' && <p>{pixel.alignment.mode === 'app-window' ? '应用窗口' : '设备画面'}等比对齐 · 覆盖画板 {pixel.alignment.designCoverage.toFixed(1)}% · 覆盖截图 {pixel.alignment.screenshotCoverage.toFixed(1)}%</p>}
      {pixel.warnings.map((warning, index) => <p key={index} className="error-banner" role="status">{warning}</p>)}
      {pixel.regions.length > 0 && <div className="visual-table"><table><thead><tr><th scope="col">区域</th><th scope="col">差异比例</th><th scope="col">SSIM</th><th scope="col">可比较像素</th></tr></thead>
        <tbody>{pixel.regions.map(region => <tr key={region.id}><td>{region.name}</td><td>{region.diffPercent === null ? '—' : `${region.diffPercent.toFixed(2)}%`}</td><td>{region.ssim === null ? '—' : region.ssim.toFixed(4)}</td><td>{region.compared}</td></tr>)}</tbody></table></div>}
    </div>}
  </>;
}

export function VisualComparisonPage({ cases, devices, preferredDevices, preferredPackage, busy, configure }: {
  cases: TestCase[]; devices: Device[]; preferredDevices: string[]; preferredPackage: string; busy: boolean; configure: () => void;
}) {
  const [link, setLink] = useState('');
  const [chosenCase, setChosenCase] = useState(0);
  const [chosenDevice, setChosenDevice] = useState('');
  const [packageName, setPackageName] = useState(preferredPackage.trim());
  const [applications, setApplications] = useState<{ deviceId: string; revision: number; items: InstalledApplication[]; error?: string }>();
  const [appRevision, setAppRevision] = useState(0);
  const [records, setRecords] = useState<VisualComparison[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyPage, setHistoryPage] = useState(0);
  const [recordsLoaded, setRecordsLoaded] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [images, setImages] = useState<{ id: string; items: Partial<Record<VisualImage, string>> }>();
  const [preview, setPreview] = useState<VisualImage>();
  const online = devices.filter(device => device.state === 'device');
  const preferred = selectedDeviceIds(online, preferredDevices);
  const deviceId = online.some(device => device.id === chosenDevice) ? chosenDevice : preferred.length === 1 ? preferred[0] : online.length === 1 ? online[0].id : '';
  const deviceApps = applications?.deviceId === deviceId && applications.revision === appRevision ? applications : undefined;
  const validPackage = deviceApps?.items.some(app => app.packageName === packageName);
  const caseId = cases.some(item => item.id === chosenCase) ? chosenCase : cases.length === 1 ? cases[0].id : 0;
  const current = records.find(inProgress);
  const result = historyOpen ? records.find(record => record.id === selectedId) : records[0];
  const lastHistoryPage = Math.max(0, Math.ceil(records.length / historyPageSize) - 1);
  const visibleHistoryPage = Math.min(historyPage, lastHistoryPage);
  const resultId = result?.id, progress = result?.status;
  const alignment = result?.result?.pixel?.alignment;
  const pixelWarning = result && legacyPixelWarning(result);
  const evidenceReady = Boolean(result?.result);
  const imageMap = images && images.id === resultId ? images.items : undefined;
  const disabled = pending || Boolean(current);
  const hint = !configured ? '请先保存 Figma 访问令牌' : current ? statusLabels[current.status] : busy ? '另一项测试正在运行'
    : !deviceId ? '请选择在线 MuMu 实例' : deviceApps?.error || (!deviceApps ? '正在读取设备中的应用…' : !validPackage ? '请选择当前设备中已安装的应用' : '');

  useEffect(() => {
    if (!deviceId) return;
    let alive = true;
    void api.applications(deviceId).then(items => {
      if (alive) setApplications({ deviceId, revision: appRevision, items });
    }).catch(cause => {
      if (alive) setApplications({ deviceId, revision: appRevision, items: [], error: errorText(cause) });
    });
    return () => { alive = false; };
  }, [deviceId, appRevision]);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    async function tick() {
      try {
        const list = await api.visualComparisons();
        if (alive) { setRecords(list); setRecordsLoaded(true); }
      } catch (cause) { if (alive) { setError(errorText(cause)); setRecordsLoaded(true); } }
      if (alive) timer = setTimeout(tick, 600);
    }
    void tick();
    void api.figmaConnection().then(state => { if (alive) setConfigured(state.configured); }).catch(cause => { if (alive) setError(errorText(cause)); });
    return () => { alive = false; clearTimeout(timer); };
  }, []);
  useEffect(() => {
    setPreview(undefined);
    if (!resultId || progress === 'design') return;
    let alive = true;
    const requested = progress === 'running' || (progress === 'comparing' && !evidenceReady) ? (['design'] as const) : imageKeys;
    void Promise.allSettled(requested.map(name => api.visualImage(resultId, name))).then(replies => {
      if (!alive) return;
      const items: Partial<Record<VisualImage, string>> = {};
      replies.forEach((reply, index) => {
        if (reply.status === 'fulfilled' && reply.value) items[requested[index]] = reply.value;
        if (reply.status === 'rejected') setError(errorText(reply.reason));
      });
      setImages({ id: resultId, items });
    });
    return () => { alive = false; };
  }, [resultId, progress, evidenceReady]);
  async function perform(action: () => Promise<void>) {
    setPending(true); setError('');
    try { await action(); }
    catch (cause) { setError(errorText(cause)); }
    finally { setPending(false); }
  }
  return <>
    <div className="page-heading"><div><h1>页面对比</h1><p>执行测试用例，将结束时的设备截图与 Figma 画板对比。</p></div>
      <div className="button-group">
        <button className="button" aria-expanded={historyOpen} aria-controls="visual-history" onClick={() => {
          setHistoryOpen(!historyOpen);
          if (!historyOpen) { setSelectedId(''); setHistoryPage(0); }
        }}>{historyOpen ? <ChevronLeft size={16}/> : <History size={16}/>} {historyOpen ? '返回对比测试' : '历史记录'}</button>
        <button className="button" onClick={configure}><Settings2 size={16}/>设计源配置</button>
      </div>
    </div>
    {!historyOpen && <section className="config-card visual-form">
      <fieldset disabled={disabled}>
        <label className="field">Figma 画板链接<input aria-label="Figma 画板链接" type="url" maxLength={2000} value={link} onChange={event => setLink(event.target.value)} placeholder="从 Figma 复制选中画板的链接"/></label>
        <div className="visual-fields">
          <label className="field">测试用例<select aria-label="对比测试用例" value={caseId} onChange={event => setChosenCase(Number(event.target.value))}>
            <option value={0}>{cases.length ? '选择测试用例' : '请先导入或创建用例'}</option>
            {cases.map(item => <option key={item.id} value={item.id}>#{item.id} · {item.name}</option>)}
          </select></label>
          <label className="field">MuMu 实例<select aria-label="对比测试设备" value={deviceId} onChange={event => setChosenDevice(event.target.value)}>
            <option value="">{online.length ? '选择在线实例' : '没有在线的 MuMu 实例'}</option>
            {online.map(device => <option key={device.id} value={device.id}>{device.label} · {device.id}</option>)}
          </select></label>
          <PackagePicker key={deviceId} label="应用（APK 包名）" value={packageName} apps={deviceApps?.items || []}
            loading={Boolean(deviceId && !deviceApps)} disabled={disabled || !deviceId} onChange={setPackageName}/>
        </div>
      </fieldset>
      <footer><span role="status">{hint}</span>
        <div className="button-group">
          <button className="button" disabled={disabled || !deviceId || !deviceApps} onClick={() => setAppRevision(value => value + 1)}>刷新应用</button>
          {current ? <button className="button danger-fill" disabled={pending} onClick={() => void perform(async () => {
            await api.visualStop(current.id); setRecords(await api.visualComparisons());
          })}><Square size={14}/>停止对比</button> :
            <button className="button primary" disabled={pending || busy || !configured || !deviceId || !validPackage || !link.trim() || !caseId} onClick={() => void perform(async () => {
              const started = await api.visualStart(link.trim(), caseId, deviceId, packageName);
              setRecords(previous => [started, ...previous.filter(record => record.id !== started.id)]);
            })}>{pending ? <Loader2 className="spin" size={15}/> : <Play size={15}/>}开始对比</button>}
        </div>
      </footer>
    </section>}
    {error && <p className="error-banner" role="alert">{error}</p>}
    {historyOpen && <section className="config-card visual-history" id="visual-history" aria-labelledby="visual-history-title">
      <header><h2 id="visual-history-title">历史记录</h2></header>
      {!recordsLoaded ? <p role="status">正在读取历史记录…</p> : !records.length ? <p>暂无 页面对比记录。</p> : <>
        <div className="visual-history-table"><table>
          <thead><tr><th scope="col">测试时间</th><th scope="col">用例</th><th scope="col">设备</th><th scope="col">Figma 画板</th><th scope="col">状态</th><th scope="col">像素差异</th><th scope="col">操作</th></tr></thead>
          <tbody>{records.slice(visibleHistoryPage * historyPageSize, (visibleHistoryPage + 1) * historyPageSize).map(record => {
            const warning = legacyPixelWarning(record);
            const score = warning ? undefined : record.differencePercent;
            const scoreHint = score === undefined ? warning : record.result?.pixel?.alignment ? '按对齐后的可比区域计算' : '按旧版比例缩放口径计算';
            return <tr key={record.id} className={record.id === selectedId ? 'selected' : undefined}>
              <td><time dateTime={record.startedAt}>{new Date(record.startedAt).toLocaleString('zh-CN')}</time></td>
              <td>#{record.caseId} · {record.caseName}</td>
              <td>{record.deviceLabel}</td>
              <td><button className="text-link" title={record.figmaUrl} onClick={() => openFrame(record.figmaUrl)}>{frameLabel(record.figmaUrl)}</button></td>
              <td>{recordStatusLabel(record)}</td>
              <td title={scoreHint}>{score === undefined ? '—' : `${score.toFixed(2)}%`}</td>
              <td><div className="button-group">
                <button className="button" aria-controls="visual-detail" aria-pressed={record.id === selectedId} onClick={() => setSelectedId(record.id)}>查看详情</button>
                {canDownloadReport(record) && <button className="button" disabled={pending} onClick={() => void perform(() => api.visualReport(record.id))}><Download size={15}/>下载报告</button>}
              </div></td>
            </tr>;
          })}</tbody>
        </table></div>
        {lastHistoryPage > 0 && <footer><span>共 {records.length} 条 · 第 {visibleHistoryPage + 1}/{lastHistoryPage + 1} 页</span>
          <div className="button-group">
            <button className="button" aria-label="上一页" disabled={visibleHistoryPage === 0} onClick={() => setHistoryPage(visibleHistoryPage - 1)}><ChevronLeft size={15}/></button>
            <button className="button" aria-label="下一页" disabled={visibleHistoryPage === lastHistoryPage} onClick={() => setHistoryPage(visibleHistoryPage + 1)}><ChevronRight size={15}/></button>
          </div></footer>}
      </>}
    </section>}
    {result && <section className="config-card visual-result" id="visual-detail" aria-label="对比详情">
        <div className="visual-result-title"><div><h2>#{result.caseId} · {result.caseName}</h2><p>{result.deviceLabel}{result.packageName && <> · <code>{result.packageName}</code></>} · {recordStatusLabel(result)} · <button className="text-link" title={result.figmaUrl} onClick={() => openFrame(result.figmaUrl)}>{frameLabel(result.figmaUrl)}</button></p></div>
          <div className="button-group">
            {!pixelWarning && result.differencePercent !== undefined && <strong>像素差异 {result.differencePercent.toFixed(2)}%</strong>}
            {canDownloadReport(result) && <button className="button" disabled={pending} onClick={() => void perform(() => api.visualReport(result.id))}><Download size={15}/>下载报告</button>}
          </div></div>
        <div className="visual-frame-link"><span>Figma 画板链接</span><code>{result.figmaUrl}</code><button className="text-link" type="button" onClick={() => openFrame(result.figmaUrl)}>打开画板</button></div>
        {result.caseError && <p className="error-banner" role="alert">用例执行失败，截图可能来自失败步骤。{result.caseError}</p>}
        {result.error && <p className="error-banner" role="alert">{result.error}</p>}
        {result.modelStatus === 'pending' && <p role="status">实测结果已保存，正在进行模型分析…</p>}
        {result.modelError && <p className="error-banner" role="status">模型分析失败，已保留实测结果。{result.modelError}</p>}
        {pixelWarning && <p role="status">{pixelWarning}</p>}
        {result.result && <VisualAnalysis key={result.id} record={result} analysis={result.result} hidePixels={Boolean(pixelWarning)} onOpenFrame={openFrame}/>}
        {imageMap && <div className="visual-images">{imageKeys.filter(name => name === 'design' || name === 'screenshot' || (!pixelWarning && (!alignment || (name === 'heatmap' && alignment.mode !== 'unavailable')))).map(name => <figure key={name}>
          <figcaption>{imageLabelFor(name, result)}<small>{name === 'design' ? result.result?.designSize || result.designSize : name === 'screenshot' ? result.result?.screenshotSize || result.screenshotSize : name === 'heatmap' && alignment ? '仅显示对齐后的可比区域' : ''}</small></figcaption>
          {imageMap[name] ? <button type="button" className="visual-image" onClick={() => setPreview(name)} aria-label={'放大' + imageLabelFor(name, result)}><img src={imageMap[name]} alt={imageLabelFor(name, result)}/></button>
            : <div className="visual-image-placeholder"><ImageIcon size={22}/>暂无图片</div>}
        </figure>)}</div>}
    </section>}
    {preview && imageMap?.[preview] && <div className="visual-preview" onClick={() => setPreview(undefined)}>
      <button className="button" onClick={() => setPreview(undefined)} autoFocus onKeyDown={event => { if (event.key === 'Escape') setPreview(undefined); }}>关闭预览</button>
      <img alt={imageLabelFor(preview, result)} src={imageMap[preview]}/>
    </div>}
  </>;
}
