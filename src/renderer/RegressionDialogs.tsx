import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, FileText, Loader2, Play, RefreshCw, Save, Square, Trash2, X } from 'lucide-react';
import type { Device, InstalledApplication } from '../shared/types';
import type { RegressionImage, RegressionRow } from '../shared/regression';
import { PackagePicker } from './PackagePicker';

const api = window.api;
export const regressionErrorText = (error: unknown) => String((error as Error)?.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '');

export function useRegressionApplications(deviceId?: string) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ deviceId: string; revision: number; items: InstalledApplication[]; error?: string }>();
  const applications = result?.deviceId === deviceId && result?.revision === revision ? result : undefined;
  useEffect(() => {
    if (!deviceId) return;
    let active = true;
    void api.applications(deviceId).then(items => {
      if (active) setResult({ deviceId, revision, items });
    }).catch(error => {
      if (active) setResult({ deviceId, revision, items: [], error: regressionErrorText(error) });
    });
    return () => { active = false; };
  }, [deviceId, revision]);
  return { applications, refresh: () => setRevision(value => value + 1) };
}

function RegressionDialog({ title, subtitle, onCancel, wide, className = '', children }: {
  title: string; subtitle?: string; onCancel: () => void; wide?: boolean; className?: string; children: React.ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const label = useId();
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} className={`modal regression-dialog${wide ? ' wide' : ''} ${className}`} aria-labelledby={label} onCancel={event => {
    event.preventDefault(); onCancel();
  }}>
    <header className="modal-head"><div><h2 id={label}>{title}</h2>{subtitle && <p>{subtitle}</p>}</div></header>
    {children}
  </dialog>;
}

type ReplayTarget = { deviceId: string; packageName: string; runId?: string };

function RegressionReplayPreview({ row, target, onClose }: { row: RegressionRow; target: ReplayTarget; onClose: () => void }) {
  const [frame, setFrame] = useState<RegressionImage>();
  const [frameError, setFrameError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const run = row.runs.find(item => item.id === target.runId);
  const running = !run || run.status === 'running';
  const runId = target.runId;

  useEffect(() => {
    if (!runId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function capture() {
      try {
        const next = await api.regressionReplayFrame(row.id, runId!);
        if (active) { setFrame(next); setFrameError(''); }
      } catch (cause) {
        if (active) setFrameError(regressionErrorText(cause));
      }
      if (active && running) timer = setTimeout(capture, 300);
    }
    void capture();
    return () => { active = false; clearTimeout(timer); };
  }, [row.id, runId, running]);

  async function attempt(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError('');
    try { await task(); } catch (cause) { setError(regressionErrorText(cause)); }
    finally { setBusy(false); }
  }
  const landscape = frame && frame.width > frame.height;
  return <RegressionDialog title="实时回放" subtitle={`${row.name} · ${target.deviceId}${target.packageName ? ` · ${target.packageName}` : ''}`}
    className={`regression-recorder${landscape ? ' is-landscape' : ''}`} onCancel={() => { if (runId && !busy) onClose(); }}>
    <div className="modal-body regression-recorder-body">
      <div className="regression-screen regression-screen-readonly">
        {frame ? <div className="regression-screen-image" style={{ width: `min(100%, var(--preview-height) * ${frame.width / frame.height})` }}>
          <img src={frame.image} alt="MuMu 实时回放画面" draggable={false}/>
        </div> : <span role="status">{running ? '正在连接回放画面…' : '暂无设备画面'}</span>}
      </div>
      <p className="regression-preview-status" data-status={run?.status} role="status">
        {running && <Loader2 size={14} className="spin"/>}{run?.message || '正在启动回放…'}
      </p>
      {(error || (frameError && (running || !frame))) && <div className="error-banner" role="alert">{error || frameError}</div>}
    </div>
    <footer className="modal-footer">
      <button className="button" disabled={!runId || busy} onClick={onClose}>关闭预览</button>
      {running ? <button className="button danger-fill" disabled={!runId || busy} onClick={() => runId && void attempt(() => api.regressionStop(runId))}><Square size={15}/>停止回放</button>
        : <button className="button primary" disabled={!run?.report || busy} onClick={() => run && void attempt(() => api.regressionReport(row.id, run.id))}><FileText size={15}/>查看报告</button>}
    </footer>
  </RegressionDialog>;
}

export function RegressionReplayDialog({ row, devices, devicesBusy, refreshDevices, onClose }: {
  row: RegressionRow; devices: Device[]; devicesBusy: boolean; refreshDevices: () => Promise<void>; onClose: () => void;
}) {
  const [deviceId, setDeviceId] = useState('');
  const [chosenPackage, setChosenPackage] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [target, setTarget] = useState<ReplayTarget | undefined>(() => {
    const latest = row.runs[0];
    if (latest?.status === 'running') return { deviceId: latest.deviceId, packageName: latest.packageName || '', runId: latest.id };
  });
  const online = devices.filter(device => device.state === 'device');
  const device = online.find(item => item.id === deviceId);
  const { applications, refresh } = useRegressionApplications(device?.id);
  const recordedInstalled = applications?.items.some(app => app.packageName === row.recordingPackage);
  const packageName = chosenPackage ?? (recordedInstalled ? row.recordingPackage! : '');
  const valid = applications?.items.some(app => app.packageName === packageName);
  const hint = !device ? '' : applications?.error || (!applications ? '正在读取设备中的应用…'
    : !valid && row.recordingPackage && !recordedInstalled ? '所选实例未安装录制时的应用，请选择其他已安装应用。'
    : !valid ? '请选择已安装的应用。' : '');

  async function replay() {
    if (!device || !valid || busy) return;
    setBusy(true); setError('');
    const next = { deviceId: device.id, packageName };
    setTarget(next);
    try { setTarget({ ...next, runId: await api.regressionRun(row.id, device.id, packageName) }); }
    catch (cause) { setTarget(undefined); setError(regressionErrorText(cause)); }
    finally { setBusy(false); }
  }

  if (target) return <RegressionReplayPreview row={row} target={target} onClose={onClose}/>;

  return <RegressionDialog title="回放脚本" subtitle={row.name} onCancel={() => { if (!busy) onClose(); }}>
    <form onSubmit={event => { event.preventDefault(); void replay(); }}>
      <div className="modal-body regression-dialog-fields">
        <div className="regression-target-field">
          <label className="field">回放实例<span className="required-mark" aria-hidden="true"> *</span><select aria-label="回放实例" required autoFocus value={device?.id || ''} disabled={busy} onChange={event => {
            setDeviceId(event.target.value); setChosenPackage(undefined); setError(''); refresh();
          }}>
            <option value="">{online.length ? '请选择 MuMu 实例' : '没有在线的 MuMu 实例'}</option>
            {online.map(item => <option key={item.id} value={item.id}>{item.label || item.id} · {item.id}</option>)}
          </select></label>
          <button type="button" className="button regression-refresh" disabled={busy || devicesBusy} aria-label="刷新设备" title="刷新设备" onClick={() => void refreshDevices()}><RefreshCw size={15} className={devicesBusy ? 'spin' : undefined}/></button>
        </div>
        <div className="regression-target-field">
          <PackagePicker key={device?.id} label="应用（APK 包名）" value={packageName} apps={applications?.items || []} required
            disabled={!device || !applications || busy} loading={Boolean(device && !applications)} onChange={setChosenPackage}/>
          <button type="button" className="button regression-refresh" disabled={busy || !applications} aria-label="刷新应用" title="刷新应用" onClick={refresh}><RefreshCw size={15}/></button>
        </div>
        {hint && <p className="regression-target-hint" role="status" data-error={Boolean(applications?.error)}>{hint}</p>}
        {error && <div className="error-banner" role="alert">{error}</div>}
      </div>
      <footer className="modal-footer">
        <button type="button" className="button" disabled={busy} onClick={onClose}>取消</button>
        <button className="button primary" disabled={busy || !device || !valid}>{busy ? <Loader2 size={15} className="spin"/> : <Play size={15}/>}开始回放</button>
      </footer>
    </form>
  </RegressionDialog>;
}

export type RegressionScriptAction = 'script' | 'rename' | 'delete';

export function RegressionScriptDialog({ action, row, onClose }: { action: RegressionScriptAction; row: RegressionRow; onClose: () => void }) {
  const [name, setName] = useState(row.name);
  const [draft, setDraft] = useState<{ yaml: string; original: string; revision: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [matchIndex, setMatchIndex] = useState(0);
  const editor = useRef<HTMLTextAreaElement>(null);
  const gutter = useRef<HTMLSpanElement>(null);
  const queryInput = useRef<HTMLInputElement>(null);
  const highlight = useRef<HTMLDivElement>(null);
  const marker = useRef<HTMLElement>(null);
  const dirty = Boolean(draft && draft.yaml !== draft.original);
  const view = action === 'script';
  const rename = action === 'rename';
  const yaml = draft?.yaml ?? '';
  const editorText = useMemo(() => yaml.replace(/\r\n?/g, '\n'), [yaml]);
  const lineNumbers = useMemo(() => editorText.split('\n').map((_, index) => index + 1).join('\n'), [editorText]);
  const matches = useMemo(() => {
    if (!findOpen || !query) return [];
    const literal = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
    return Array.from(editorText.matchAll(literal), hit => ({ start: hit.index!, end: hit.index! + hit[0].length }));
  }, [findOpen, query, editorText]);
  const activeIndex = Math.min(matchIndex, matches.length - 1);
  const match = matches[activeIndex];

  useEffect(() => {
    if (!view) return;
    let active = true;
    void api.regressionYaml(row.id).then(result => {
      if (active) setDraft({ ...result, original: result.yaml });
    }).catch(cause => { if (active) setError(regressionErrorText(cause)); });
    return () => { active = false; };
  }, [view, row.id]);

  function focusFind() {
    queryInput.current?.focus({ preventScroll: true });
    queryInput.current?.select();
  }

  useLayoutEffect(() => { if (findOpen) focusFind(); }, [findOpen]);

  function syncEditorScroll(input: HTMLTextAreaElement) {
    if (gutter.current) gutter.current.style.transform = `translateY(${-input.scrollTop}px)`;
    if (highlight.current) highlight.current.style.transform = `translate(${-input.scrollLeft}px, ${-input.scrollTop}px)`;
  }

  useLayoutEffect(() => {
    const input = editor.current;
    const hit = marker.current;
    if (!input || !hit) return;
    const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = hit;
    if (offsetTop < input.scrollTop || offsetTop + offsetHeight > input.scrollTop + input.clientHeight) {
      input.scrollTop = offsetTop - (input.clientHeight - offsetHeight) / 2;
    }
    if (offsetLeft < input.scrollLeft || offsetLeft + offsetWidth > input.scrollLeft + input.clientWidth) {
      input.scrollLeft = offsetLeft - (input.clientWidth - offsetWidth) / 2;
    }
    syncEditorScroll(input);
  }, [match]);

  function closeFind() {
    setFindOpen(false);
    const input = editor.current;
    if (input) {
      input.focus({ preventScroll: true });
      if (match) input.setSelectionRange(match.start, match.end);
    }
  }

  function stepMatch(direction: number) {
    if (matches.length) setMatchIndex((activeIndex + direction + matches.length) % matches.length);
  }

  async function submit() {
    if (busy || (view && (!draft || !dirty)) || (rename && !name.trim())) return;
    setBusy(true); setError('');
    try {
      if (view && draft) {
        const saved = await api.regressionSave(row.id, draft.yaml, draft.revision);
        setDraft({ ...draft, original: draft.yaml, revision: saved.revision! });
        return;
      }
      if (rename) await api.regressionRename(row.id, name);
      else await api.regressionDelete(row.id);
      onClose();
    } catch (cause) {
      const message = regressionErrorText(cause);
      setError(message);
      const line = /^YAML 第 (\d+) 行/.exec(message);
      const input = editor.current;
      if (line && input) {
        const rows = input.value.split('\n');
        const index = Number(line[1]) - 1;
        const start = rows.slice(0, index).join('\n').length + (index ? 1 : 0);
        input.focus(); input.setSelectionRange(start, start + (rows[index]?.length ?? 0));
      }
    } finally { setBusy(false); }
  }

  return <RegressionDialog title={view ? '查看脚本' : rename ? '更名' : '删除脚本'} subtitle={view ? row.name : undefined} wide={view}
    onCancel={() => { if (findOpen) closeFind(); else if (!busy && !dirty) onClose(); }}>
    <form onSubmit={event => { event.preventDefault(); void submit(); }} onKeyDown={event => {
      if (!view || !draft || event.nativeEvent.isComposing) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        if (findOpen) focusFind();
        else setFindOpen(true);
      } else if (findOpen && event.key === 'Escape') {
        event.preventDefault(); closeFind();
      }
    }}>
      <div className="modal-body">
        {view ? draft ? <>
          {findOpen && <div className="regression-find" role="search" aria-label="搜索脚本">
            <input ref={queryInput} aria-label="搜索关键词" placeholder="搜索关键词" value={query}
              onChange={event => { setQuery(event.target.value); setMatchIndex(0); }} onKeyDown={event => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return;
                event.preventDefault(); stepMatch(event.shiftKey ? -1 : 1);
              }}/>
            <span className="regression-find-count" role="status">{match ? `${activeIndex + 1} / ${matches.length}` : query ? '无匹配' : ''}</span>
            <button type="button" className="icon-button" title="上一个匹配" aria-label="上一个匹配" disabled={!match} onClick={() => stepMatch(-1)}><ChevronUp size={16}/></button>
            <button type="button" className="icon-button" title="下一个匹配" aria-label="下一个匹配" disabled={!match} onClick={() => stepMatch(1)}><ChevronDown size={16}/></button>
            <button type="button" className="icon-button" title="关闭搜索" aria-label="关闭搜索" onClick={closeFind}><X size={16}/></button>
          </div>}
          <div className="regression-code">
            <pre aria-hidden="true"><span ref={gutter}>{lineNumbers}</span></pre>
            <div className="regression-editor">
              {match && <div className="regression-find-highlight" aria-hidden="true"><div ref={highlight}>
                {editorText.slice(0, match.start)}<mark ref={marker}>{editorText.slice(match.start, match.end)}</mark>
              </div></div>}
              <textarea ref={editor} aria-label="编辑 YAML" spellCheck={false} wrap="off" value={editorText} readOnly={busy}
                onScroll={event => syncEditorScroll(event.currentTarget)} onChange={event => setDraft({ ...draft, yaml: event.target.value })}
                onKeyDown={event => {
                  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void submit(); }
                }}/>
            </div>
          </div>
          <p className="regression-editor-status" data-dirty={dirty} role="status">{dirty ? '有未保存的修改' : '已同步至 MinIO'}</p>
        </> : !error && <p role="status">正在读取 YAML…</p> : rename ?
          <label className="field">脚本名称<input autoFocus required value={name} maxLength={100} disabled={busy} onChange={event => setName(event.target.value)}/></label> :
          <p className="regression-delete-message">从脚本列表删除「{row.name}」？</p>}
        {error && <div className="error-banner" role="alert">{error}</div>}
      </div>
      <footer className="modal-footer">
        <button type="button" className="button" autoFocus={action === 'delete'} disabled={busy} onClick={onClose}>{view ? dirty ? '放弃修改' : '关闭' : '取消'}</button>
        <button className={`button ${action === 'delete' ? 'danger-fill' : 'primary'}`} disabled={busy || (view && !dirty) || (rename && (!name.trim() || name.trim() === row.name))}>
          {busy ? <Loader2 size={15} className="spin"/> : action === 'delete' ? <Trash2 size={15}/> : <Save size={15}/>}
          {view ? '保存修改' : rename ? '保存名称' : '删除脚本'}
        </button>
      </footer>
    </form>
  </RegressionDialog>;
}
