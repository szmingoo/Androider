import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, CircleDot, Database, FileCode2, FileText, House, Loader2, Minus, Pencil, Play, Plus, RefreshCw, Save, Smartphone, Square, Trash2, X } from 'lucide-react';
import type { Device } from '../shared/types';
import type { RegressionFrame, RegressionRecording, RegressionRow, RegressionRun, RegressionState } from '../shared/regression';
import { findDevice } from '../shared/devices';
import { PackagePicker } from './PackagePicker';
import { RecordingPreview, toDeviceInput, type RecordingCommand } from './RecordingPreview';
import { RegressionReplayDialog, RegressionScriptDialog, regressionErrorText as errorText, useRegressionApplications, type RegressionScriptAction } from './RegressionDialogs';
import './regression.css';

const api = window.api;
const runStatus = { running: '回放中', passed: '成功', failed: '失败', cancelled: '已停止' };
const scriptsPerPage = 10;
const scriptPageCount = (total: number) => Math.max(1, Math.ceil(total / scriptsPerPage));
const lowestZoom = 50, highestZoom = 200, zoomStep = 25;
const recorderMargin = 12, recorderMinWidth = 340, recorderMinHeight = 320;
const recorderCorners = [
  { name: 'nw', x: -1, y: -1 }, { name: 'ne', x: 1, y: -1 },
  { name: 'sw', x: -1, y: 1 }, { name: 'se', x: 1, y: 1 }
] as const;
type RecorderCorner = typeof recorderCorners[number];
type RecorderBounds = { left: number; top: number; width: number; height: number };

function fitRecorderBounds(bounds: RecorderBounds): RecorderBounds {
  const width = Math.min(bounds.width, window.innerWidth - 2 * recorderMargin);
  const height = Math.min(bounds.height, window.innerHeight - 2 * recorderMargin);
  const left = Math.max(recorderMargin, Math.min(bounds.left, window.innerWidth - recorderMargin - width));
  const top = Math.max(recorderMargin, Math.min(bounds.top, window.innerHeight - recorderMargin - height));
  return { left, top, width, height };
}

function RecordingDialog({ recording }: { recording: RegressionRecording }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const recordingActions = useRef<HTMLDivElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const [frame, setFrame] = useState<RegressionFrame>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [frameError, setFrameError] = useState('');
  const [naming, setNaming] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [zoom, setZoom] = useState(100);
  const [bounds, setBounds] = useState<RecorderBounds>();
  const minimumWidth = useRef(recorderMinWidth);
  const resize = useRef<{ id: number; x: number; y: number; bounds: RecorderBounds; moved: boolean }>(null);
  const inFlight = useRef(false);
  const commands = useRef<RecordingCommand[]>([]);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    function fit() { setBounds(current => current && fitRecorderBounds(current)); }
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);
  useEffect(() => {
    const element = dialog.current;
    const row = recordingActions.current;
    if (!element || !row) return;
    const controls = Array.from(row.children);
    const updateMinimumWidth = () => {
      const gap = Number.parseFloat(getComputedStyle(row).columnGap);
      const insets = element.getBoundingClientRect().width - row.getBoundingClientRect().width;
      const controlsWidth = controls.reduce((width, control) => width + control.getBoundingClientRect().width, 0);
      const requiredWidth = Math.max(recorderMinWidth, Math.ceil(insets + controlsWidth + gap * (controls.length - 1)));
      if (minimumWidth.current === requiredWidth) return;
      minimumWidth.current = requiredWidth;
      setBounds(current => current && current.width < requiredWidth ? fitRecorderBounds({ ...current, width: requiredWidth }) : current);
    };
    updateMinimumWidth();
    const observer = new ResizeObserver(updateMinimumWidth);
    controls.forEach(control => observer.observe(control));
    return () => observer.disconnect();
  }, [naming]);
  useEffect(() => {
    if (naming) return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      try {
        const next = await api.regressionFrame(recording.id);
        if (!closed) { setFrame(next); setFrameError(''); }
      } catch (error) { if (!closed) setFrameError(errorText(error)); }
      if (!closed) timer = setTimeout(refresh, 400);
    }
    void refresh();
    return () => { closed = true; clearTimeout(timer); };
  }, [recording.id, naming]);

  const act = useCallback(async (task: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true; setError(''); setBusy(true);
    try { await task(); } catch (error) { setError(errorText(error)); }
    finally { inFlight.current = false; setBusy(false); }
  }, []);
  const input = useCallback((command: RecordingCommand) => {
    const queue = commands.current;
    if (inFlight.current && !queue.length) return;
    // The first item stays in the queue until Android has processed it.
    const pending = queue.length > 1 ? queue.at(-1) : undefined;
    if (command.type === 'text' && pending?.type === 'text' && pending.value.length + command.value.length <= 4000) {
      pending.value += command.value;
    } else if (command.type === 'scroll' && pending?.type === 'scroll' && pending.axis === command.axis
      && Math.sign(pending.delta) === Math.sign(command.delta)
      && Math.hypot(pending.point[0] - command.point[0], pending.point[1] - command.point[1]) < 0.1) {
      pending.delta += command.delta;
    } else {
      queue.push(command);
    }
    if (inFlight.current) return;
    void act(async () => {
      try {
        while (queue.length) {
          await api.regressionInput(recording.id, toDeviceInput(queue[0]));
          queue.shift();
        }
      } finally { queue.length = 0; }
    });
  }, [act, recording.id]);
  function resume() {
    setNaming(false);
    setError('');
    requestAnimationFrame(() => saveButton.current?.focus());
  }
  function startResize(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    resize.current = { id: event.pointerId, x: event.clientX, y: event.clientY, bounds: dialog.current!.getBoundingClientRect(), moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function moveResize(event: React.PointerEvent<HTMLDivElement>, corner: RecorderCorner) {
    const start = resize.current;
    if (!start || start.id !== event.pointerId) return;
    const dx = event.clientX - start.x, dy = event.clientY - start.y;
    if (!start.moved && !dx && !dy) return;
    start.moved = true;
    const { left, top, width, height } = fitRecorderBounds(start.bounds);
    const fromLeft = corner.x < 0;
    const fromTop = corner.y < 0;
    const maxWidth = (fromLeft ? left + width : window.innerWidth - left) - recorderMargin;
    const maxHeight = (fromTop ? top + height : window.innerHeight - top) - recorderMargin;
    const nextWidth = Math.max(minimumWidth.current, Math.min(maxWidth, width + corner.x * dx));
    const nextHeight = Math.min(maxHeight, Math.max(recorderMinHeight, height + corner.y * dy));
    setBounds(fitRecorderBounds({
      left: fromLeft ? left + width - nextWidth : left,
      top: fromTop ? top + height - nextHeight : top,
      width: nextWidth, height: nextHeight
    }));
  }
  const resized = naming ? undefined : bounds;
  const layout = naming ? ' is-naming' : frame && frame.width > frame.height ? ' is-landscape' : '';
  return <dialog ref={dialog} className={`modal regression-recorder${layout}${resized ? ' is-resized' : ''}`} style={resized} aria-labelledby="regression-recorder-title" onCancel={event => {
    event.preventDefault();
    if (naming && !busy) resume();
  }}>
    <header className="modal-head"><div><h2 id="regression-recorder-title">{naming ? '保存录制脚本' : '录制回归脚本'}</h2><p>{recording.recordingDevice} · {recording.recordingPackage}</p></div></header>
    {naming ? <form onSubmit={event => {
      event.preventDefault();
      if (nameDraft.trim()) void act(() => api.regressionFinishRecording(recording.id, nameDraft));
    }}>
      <div className="modal-body">
        <label className="field">脚本名称<input autoFocus required maxLength={100} value={nameDraft} disabled={busy} onChange={event => setNameDraft(event.target.value)}/></label>
        {error && <div className="error-banner" role="alert">{error}</div>}
      </div>
      <footer className="modal-footer">
        <button type="button" className="button" disabled={busy} onClick={resume}>继续录制</button>
        <button type="submit" className="button primary" disabled={busy || !nameDraft.trim()}>{busy ? <Loader2 size={15} className="spin"/> : <Save size={15}/>}保存脚本</button>
      </footer>
    </form> : <>
      <div className="modal-body regression-recorder-body">
        <div className="regression-screen" tabIndex={frame && zoom > 100 ? 0 : undefined} aria-label="设备预览">
          {frame ? <div className="regression-screen-image" style={{ width: `calc(min(100%, var(--preview-height) * ${frame.width / frame.height}) * ${zoom / 100})` }}>
            <RecordingPreview frame={frame} onCommand={input}/>
          </div> : <span role="status">正在读取 MuMu 画面…</span>}
        </div>
        {(error || frameError) && <div className="error-banner" role="alert">{error || frameError}</div>}
      </div>
      <footer className="modal-footer regression-recorder-footer">
        <div className="button-group regression-navigation" role="group" aria-label="设备导航">
          <button className="button" disabled={!frame} onClick={() => input({ type: 'key', key: 'back' })}><ArrowLeft size={15}/>返回</button>
          <button className="button" disabled={!frame} onClick={() => input({ type: 'key', key: 'home' })}><House size={15}/>主页</button>
        </div>
        <div ref={recordingActions} className="regression-recording-actions">
          <div className="regression-zoom" role="group" aria-label="预览缩放">
            <button className="icon-button" title="缩小预览" aria-label="缩小预览" disabled={!frame || zoom <= lowestZoom} onClick={() => setZoom(value => Math.max(lowestZoom, value - zoomStep))}><Minus size={15}/></button>
            <button className="regression-zoom-reset" title="恢复预览比例" aria-label="恢复预览比例" disabled={!frame || zoom === 100} onClick={() => setZoom(100)}>{zoom}%</button>
            <button className="icon-button" title="放大预览" aria-label="放大预览" disabled={!frame || zoom >= highestZoom} onClick={() => setZoom(value => Math.min(highestZoom, value + zoomStep))}><Plus size={15}/></button>
          </div>
          <p role="status">已录制 {frame?.actions ?? 0} 个操作</p>
          <div className="button-group">
            <button className="button" disabled={busy} onClick={() => void act(() => api.regressionCancelRecording(recording.id))}><X size={15}/>取消录制</button>
            <button ref={saveButton} className="button primary" disabled={busy || !frame?.actions} onClick={() => { setError(''); setNaming(true); }}><Square size={15}/>停止并保存</button>
          </div>
        </div>
      </footer>
      {recorderCorners.map(corner => <div key={corner.name} className="regression-recorder-grip" data-corner={corner.name} aria-hidden="true"
        onPointerDown={startResize} onPointerMove={event => moveResize(event, corner)} onPointerUp={event => moveResize(event, corner)} onLostPointerCapture={event => {
          if (resize.current?.id === event.pointerId) resize.current = null;
        }}/>) }
    </>}
  </dialog>;
}

export function RegressionPage({ devices, preferred, devicesBusy, refreshDevices, configure }: {
  devices: Device[]; preferred: string[]; devicesBusy: boolean; refreshDevices: () => Promise<void>; configure: () => void;
}) {
  const [state, setState] = useState<RegressionState>();
  const [deviceId, setDeviceId] = useState('');
  const [packageName, setPackageName] = useState('');
  const [dialog, setDialog] = useState<{ id: string; action: RegressionScriptAction | 'replay' }>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const rows = state?.rows ?? [];
  const pages = scriptPageCount(rows.length);
  const firstRow = (page - 1) * scriptsPerPage;
  const visibleRows = rows.slice(firstRow, firstRow + scriptsPerPage);
  const recording = state?.activeRecording;
  const online = devices.filter(device => device.state === 'device');
  const device = findDevice(online, deviceId) ?? preferred.map(id => findDevice(online, id)).find(Boolean) ?? online[0];
  const { applications, refresh } = useRegressionApplications(device?.id);
  const packageInstalled = applications?.items.some(app => app.packageName === packageName);
  const targetHint = applications?.error || (device && !applications ? '正在读取设备中的应用…'
    : !device ? '请连接在线的 MuMu 实例。' : !packageInstalled ? '请选择当前实例中已安装的应用。' : '');
  const replaying = rows.some(row => row.runs[0]?.status === 'running');
  const dialogRow = rows.find(row => row.id === dialog?.id);

  useEffect(() => {
    let cancelled = false;
    let gotEvent = false;
    function updateState(next: RegressionState) {
      setPage(current => Math.min(current, scriptPageCount(next.rows.length)));
      setState(next);
    }
    const unsubscribe = api.onRegression(next => { gotEvent = true; updateState(next); });
    void api.regressionState().then(next => { if (!cancelled && !gotEvent) updateState(next); })
      .catch(cause => { if (!cancelled) setError(errorText(cause)); });
    return () => { cancelled = true; unsubscribe(); };
  }, []);

  async function attempt(name: string, task: () => Promise<unknown>) {
    setError(''); setBusy(name);
    try { await task(); } catch (cause) { setError(errorText(cause)); }
    finally { setBusy(''); }
  }
  function record() {
    if (device && packageInstalled) void attempt('record', () => api.regressionRecord(device.id, packageName));
  }
  function closeDialog() { setDialog(undefined); }
  function openDialog(row: RegressionRow, action: NonNullable<typeof dialog>['action']) {
    setError(''); setDialog({ id: row.id, action });
  }
  function replayStatus(run?: RegressionRun) {
    return <div className="regression-replay-status" aria-live="polite">
      <span className="regression-status-pill" data-status={run?.status}>
        {run?.status === 'running' && <Loader2 size={12} className="spin"/>}{run ? runStatus[run.status] : '未回放'}
      </span>
      {(run?.status === 'running' || run?.status === 'failed') && <small title={run.message}>{run.message}</small>}
    </div>;
  }

  return <>
    <div className="page-heading regression-heading"><h1>录制回放</h1><button className="button" onClick={configure}><Database size={15}/>MinIO 连接配置</button></div>
    <section className="regression-target" aria-labelledby="regression-target-title">
      <h2 id="regression-target-title"><Smartphone size={17}/>录制配置</h2>
      <div className="regression-target-bar">
        <div className="regression-target-fields">
          <div className="regression-target-field">
            <label className="field">MuMu 实例<select aria-label="MuMu 实例" value={device?.id ?? ''} disabled={!!busy} onChange={event => {
              setDeviceId(event.target.value); setPackageName(''); refresh();
            }}>
              {!online.length && <option value="">没有已连接的实例</option>}
              {online.map(item => <option key={item.id} value={item.id}>{item.label || item.id} · {item.id}</option>)}
            </select></label>
            <button className="button regression-refresh" aria-label="刷新设备" title="刷新设备" disabled={!!busy || devicesBusy} onClick={() => void refreshDevices()}><RefreshCw size={15} className={devicesBusy ? 'spin' : undefined}/></button>
          </div>
          <div className="regression-target-field">
            <PackagePicker key={device?.id} label="应用（APK 包名）" value={packageName} apps={applications?.items || []} clearable required
              loading={Boolean(device && !applications)} disabled={!device || !applications || !!busy} onChange={setPackageName}/>
            <button className="button regression-refresh" aria-label="刷新应用" title="刷新应用" disabled={!!busy || !applications} onClick={refresh}><RefreshCw size={15} className={device && !applications ? 'spin' : undefined}/></button>
          </div>
        </div>
        <div className="regression-target-actions">
          <button className="button primary" disabled={!packageInstalled || !!recording || !!busy} onClick={record}>
            {busy === 'record' ? <Loader2 size={16} className="spin"/> : <CircleDot size={16}/>}开始录制
          </button>
        </div>
      </div>
      {targetHint && <p className="regression-target-hint" data-error={Boolean(applications?.error || (applications && packageName && !packageInstalled))} role="status">{targetHint}</p>}
    </section>
    {error && <div className="error-banner" role="alert">{error}</div>}
    <section className="regression-script-card" aria-labelledby="regression-scripts-title">
      <header><h2 id="regression-scripts-title"><FileCode2 size={17}/>脚本列表</h2>{rows.length > 0 && <span>{rows.length} 条</span>}</header>
      {rows.length ? <div className="regression-table-scroll">
        <table className="regression-table">
          <thead><tr><th scope="col">名称</th><th scope="col">回放状态</th><th scope="col">操作</th></tr></thead>
          <tbody>{visibleRows.map(row => {
            const run = row.runs[0];
            const running = run?.status === 'running';
            const ready = row.status === 'ready';
            const report = row.runs.find(item => item.report && item.status !== 'running');
            return <tr key={row.id}>
              <td className="regression-script-name">
                <strong>{row.name}</strong>
                {row.status === 'uploading' ? <small role="status">正在同步至 MinIO…</small>
                  : row.status === 'failed' ? <div className="regression-upload-error">
                    <small title={row.error}>{row.error || '同步失败'}</small>
                    <button className="text-link" disabled={!!busy} onClick={() => void attempt('retry', () => api.regressionRetryUpload(row.id))}>重试上传</button>
                  </div> : row.recordingPackage && <code>{row.recordingPackage}</code>}
              </td>
              <td>{replayStatus(run)}</td>
              <td><div className="regression-row-actions">
                {running ? <button className="button regression-replay-action" disabled={!!busy} onClick={() => run && void attempt('stop', () => api.regressionStop(run.id))}><Square size={13}/>停止回放</button>
                  : <button className="button regression-replay-action" disabled={!ready || replaying || !!busy} onClick={() => openDialog(row, 'replay')}><Play size={13}/>回放</button>}
                <button className="button regression-delete-action" disabled={row.status === 'uploading' || running || !!busy} onClick={() => openDialog(row, 'delete')}><Trash2 size={13}/>删除</button>
                <button className="button" disabled={!!busy} onClick={() => openDialog(row, 'rename')}><Pencil size={13}/>更名</button>
                <button className="button" disabled={!ready || !!busy} onClick={() => openDialog(row, 'script')}><FileCode2 size={13}/>查看脚本</button>
                <button className="button" disabled={!report || running || !!busy} title={report ? '查看最近生成的报告' : '回放生成报告后可查看'}
                  onClick={() => report && void attempt('report', () => api.regressionReport(row.id, report.id))}><FileText size={13}/>查看报告</button>
              </div></td>
            </tr>;
          })}</tbody>
        </table>
      </div> : <div className="regression-empty">
        <span className="regression-empty-icon"><FileCode2 size={24}/></span>
        {state ? <><strong>暂无录制脚本</strong><p>保存录制后，脚本会出现在这里。</p></> : <p role="status">正在读取脚本…</p>}
      </div>}
      {pages > 1 && <nav className="table-footer" aria-label="脚本列表分页">
        <span>每页 {scriptsPerPage} 条</span>
        <div className="pagination">
          <button type="button" aria-label="上一页" disabled={page === 1} onClick={() => setPage(page - 1)}><ChevronLeft size={16}/></button>
          <span aria-live="polite">{page} / {pages}</span>
          <button type="button" aria-label="下一页" disabled={page === pages} onClick={() => setPage(page + 1)}><ChevronRight size={16}/></button>
        </div>
      </nav>}
    </section>
    {dialogRow && dialog && (dialog.action === 'replay'
      ? <RegressionReplayDialog key={dialogRow.id} row={dialogRow} devices={devices} devicesBusy={devicesBusy} refreshDevices={refreshDevices} onClose={closeDialog}/>
      : <RegressionScriptDialog key={dialogRow.id + dialog.action} row={dialogRow} action={dialog.action} onClose={closeDialog}/>)}
    {recording && <RecordingDialog key={recording.id} recording={recording}/>}
  </>;
}
