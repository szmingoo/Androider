import React, { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, FileArchive, GitCompareArrows, Loader2, Search, Square, X } from 'lucide-react';
import { apkChangeLabel, type ApkChangeKind, type ApkDiffFile, type ApkDiffInput, type ApkDiffReport, type ApkMethodEvidence } from '../shared/apk-diff';
import { compareCode } from '../shared/apk-diff-code';
import './apk-diff.css';

const api = window.api;
const pageSize = 30;
const errorText = (error: unknown) => String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': Error: /, '');
function fileSize(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function FilePicker({ label, file, disabled, mapping, pick, clear }: {
  label: string; file?: ApkDiffFile; disabled: boolean; mapping?: boolean; pick: () => void; clear: () => void;
}) {
  return <div className="apk-input">
    <span>{label}</span>
    <div className="apk-input-row">
      <FileArchive size={19} aria-hidden="true"/>
      <div><strong title={file?.name}>{file?.name ?? '未选择文件'}</strong>{file && <small>{fileSize(file.bytes)}</small>}</div>
      <button className="button" type="button" disabled={disabled} aria-label={`选择${label}`} onClick={pick}>{file ? '更换' : mapping ? '选择 TXT' : '选择 APK'}</button>
      {file && <button className="icon-button" type="button" disabled={disabled} title={`移除${label}`} aria-label={`移除${label}`} onClick={clear}><X size={16}/></button>}
    </div>
  </div>;
}

function MethodEvidence({ report, index }: { report: ApkDiffReport; index: number }) {
  const [format, setFormat] = useState<'smali' | 'java'>('smali');
  const [evidence, setEvidence] = useState<Partial<Record<'smali' | 'java', ApkMethodEvidence>>>({});
  const [error, setError] = useState('');
  const method = report.methods[index];
  const current = evidence[format];
  const changes = useMemo(() => current && compareCode(current), [current]);
  useEffect(() => {
    if (current) return;
    let active = true;
    setError('');
    void api.apkDiffMethod(report.id, index, format).then(result => {
      if (active) setEvidence(previous => ({ ...previous, [format]: result }));
    }).catch(cause => { if (active) setError(errorText(cause)); });
    return () => { active = false; };
  }, [report.id, index, format, current]);

  return <div className="apk-method-detail">
    <div className="apk-tabs" role="group" aria-label="代码格式">
      <button className="button" type="button" aria-pressed={format === 'smali'} onClick={() => setFormat('smali')}>Smali 指令</button>
      <button className="button" type="button" aria-pressed={format === 'java'} onClick={() => setFormat('java')}>反编译代码</button>
    </div>
    {error ? <div className="error-banner" role="alert">{error}</div> : current ? <>
      <div className="apk-code-grid">
        {(['baseline', 'target'] as const).map(side => <div key={side}>
          <h3>{side === 'baseline' ? '基准版本' : '新版'}{method[side] && <small>{method[side].dex}</small>}</h3>
          {method[side]?.raw && method[side]?.raw !== method.signature && <code className="apk-raw-signature">{method[side].raw}</code>}
          <pre>{current[side] && changes ? changes[side].map((item, i) => <span key={i} className={item.added ? 'code-add' : item.removed ? 'code-remove' : undefined}>{item.value}</span>)
            : current[side] ?? (method[side] ? '该方法未生成可读代码，请查看 Smali 指令。' : '此版本无此方法')}</pre>
        </div>)}
      </div>
      {current.truncated && <p>方法体较长，证据仅展示开头。</p>}
    </> : <p className="apk-feedback" role="status"><Loader2 className="spin" size={16}/>正在读取方法代码…</p>}
  </div>;
}

export function ApkDiffPage() {
  const [selection, setSelection] = useState<Partial<Record<ApkDiffInput, ApkDiffFile>>>({});
  const [report, setReport] = useState<ApkDiffReport>();
  const [busy, setBusy] = useState<'pick' | 'compare' | 'export'>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<ApkChangeKind | 'all'>('all');
  const [view, setView] = useState<'methods' | 'files'>('methods');
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<number>();
  const [loading, setLoading] = useState(true);
  const mapsPaired = Boolean(selection.baselineMapping) === Boolean(selection.targetMapping);

  useEffect(() => {
    let active = true;
    void api.apkDiffState().then(state => {
      if (active) { setSelection(state.selection); setReport(state.report); }
    }).catch(cause => { if (active) setError(errorText(cause)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const counts = useMemo(() => {
    const total = { added: 0, removed: 0, changed: 0 };
    for (const method of report?.methods ?? []) total[method.kind]++;
    return total;
  }, [report]);
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return (report?.[view] ?? []).flatMap((item, index) => {
      const text = 'signature' in item ? `${item.signature} ${item.baseline?.raw ?? ''} ${item.target?.raw ?? ''}` : item.path;
      return (kind === 'all' || kind === item.kind) && text.toLowerCase().includes(term) ? [index] : [];
    });
  }, [report, view, kind, query]);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));

  async function attempt(action: NonNullable<typeof busy>, task: () => Promise<void>) {
    setBusy(action); setError(''); setNotice('');
    try { await task(); }
    catch (cause) {
      const message = errorText(cause);
      if (message === '已取消对比。') setNotice(message);
      else setError(message);
    } finally { setBusy(undefined); }
  }

  const choose = (input: ApkDiffInput, label: string, mapping = false) => <FilePicker label={label} file={selection[input]} disabled={loading || Boolean(busy)} mapping={mapping}
    pick={() => void attempt('pick', async () => {
      const file = await api.apkDiffPick(input);
      if (file) setSelection(previous => ({ ...previous, [input]: file }));
    })}
    clear={() => void attempt('pick', async () => {
      await api.apkDiffClear(input);
      setSelection(previous => ({ ...previous, [input]: undefined }));
    })}/>;

  function compare() {
    void attempt('compare', async () => {
      const result = await api.apkDiffCompare();
      setReport(result); setExpanded(undefined); setView('methods'); setQuery(''); setKind('all'); setPage(1);
    });
  }

  return <div className="apk-diff-page">
    <div className="page-heading">
      <div><h1>版本差异</h1><p>在本机对比两个 APK 的 DEX 方法与包内文件。</p></div>
      {report && <button className="button" disabled={Boolean(busy)} onClick={() => void attempt('export', async () => {
        if (await api.apkDiffExport(report.id)) setNotice('差异报告已保存。');
      })}><Download size={16}/>下载差异报告</button>}
    </div>
    <section className="config-card apk-diff-inputs" aria-labelledby="apk-input-title">
      <h2 id="apk-input-title">对比文件</h2>
      <div className="apk-input-grid">{choose('baseline', '基准 APK')}{choose('target', '新版 APK')}</div>
      <details className="apk-mapping">
        <summary>混淆映射（可选）</summary>
        <p>使用映射时，请为两版选择各自构建生成的 mapping.txt。</p>
        <div className="apk-input-grid">{choose('baselineMapping', '基准映射', true)}{choose('targetMapping', '新版映射', true)}</div>
      </details>
      <footer>
        {busy === 'compare' && <p className="apk-feedback" role="status"><Loader2 className="spin" size={16}/>正在解析 DEX 并比较方法…</p>}
        {!mapsPaired && <p role="status">请同时提供两份映射文件，或移除已选映射。</p>}
        {busy === 'compare' ? <button className="button" onClick={() => void api.apkDiffCancel()}><Square size={15}/>取消对比</button>
          : <button className="button primary" disabled={loading || Boolean(busy) || !selection.baseline || !selection.target || !mapsPaired} onClick={compare}><GitCompareArrows size={16}/>开始对比</button>}
      </footer>
      {error && <div className="error-banner" role="alert">{error}</div>}
      {notice && <div className="connection-reply" role="status">{notice}</div>}
    </section>

    {report && <section className="config-card apk-diff-results" aria-labelledby="apk-results-title">
      <header><div><h2 id="apk-results-title">差异报告</h2><p>{report.baseline.name} → {report.target.name}</p></div></header>
      <div className="apk-result-counts">
        <div><span>新增方法</span><strong>{counts.added}</strong></div>
        <div><span>删除方法</span><strong>{counts.removed}</strong></div>
        <div><span>修改方法</span><strong>{counts.changed}</strong></div>
        <div><span>相同方法</span><strong>{report.unchanged}</strong></div>
      </div>
      <p className="apk-result-scope">基准 {report.baselineMethods} 个方法 / {report.baselineDex} 个 DEX · 新版 {report.targetMethods} 个方法 / {report.targetDex} 个 DEX。{report.mapped ? '已应用两版混淆映射。' : '按 APK 内的 DEX 签名匹配。混淆改名或内联可能使方法无法对齐。'}</p>
      <div className="apk-result-toolbar">
        <div className="apk-tabs" role="group" aria-label="差异内容">
          <button className="button" aria-pressed={view === 'methods'} onClick={() => { setView('methods'); setExpanded(undefined); setPage(1); }}>方法差异</button>
          <button className="button" aria-pressed={view === 'files'} onClick={() => { setView('files'); setExpanded(undefined); setPage(1); }}>其他包内文件 ({report.files.length})</button>
        </div>
        <label className="search-box"><Search size={15}/><input aria-label="搜索差异" value={query} placeholder={view === 'methods' ? '搜索类名或方法签名' : '搜索文件路径'} onChange={event => { setQuery(event.target.value); setExpanded(undefined); setPage(1); }}/></label>
        <select aria-label="差异类型" value={kind} onChange={event => { setKind(event.target.value as typeof kind); setExpanded(undefined); setPage(1); }}>
          <option value="all">全部变化</option>{Object.entries(apkChangeLabel).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </div>
      {filtered.length ? <ul className="apk-result-list">
        {filtered.slice((page - 1) * pageSize, page * pageSize).map(index => {
          const item = report[view][index];
          return <li key={`${view}-${index}`}>
            <div className="apk-result-row"><span className="apk-kind" data-kind={item.kind}>{apkChangeLabel[item.kind]}</span>
              {'signature' in item ? <><code>{item.signature}{item.uncertain && <small>映射不唯一</small>}</code>
                <button className="button" type="button" aria-expanded={expanded === index} onClick={() => setExpanded(expanded === index ? undefined : index)}>{expanded === index ? '收起差异' : '查看差异'}</button></>
                : <><code>{item.path}</code><small>{item.baselineBytes === undefined ? '—' : fileSize(item.baselineBytes)} → {item.targetBytes === undefined ? '—' : fileSize(item.targetBytes)}</small></>}
            </div>
            {view === 'methods' && expanded === index && <MethodEvidence report={report} index={index}/>}
          </li>;
        })}
      </ul> : <p className="apk-result-empty">{query || kind !== 'all' ? '没有符合筛选条件的差异。' : view === 'methods' ? '两个 APK 的 DEX 方法未发现差异。' : '其他包内文件未发现差异。'}</p>}
      {pages > 1 && <nav className="table-footer" aria-label="差异分页"><span>共 {filtered.length} 条</span><div className="pagination">
        <button aria-label="上一页差异" disabled={page === 1} onClick={() => { setPage(page - 1); setExpanded(undefined); }}><ChevronLeft size={16}/></button>
        <span>{page} / {pages}</span><button aria-label="下一页差异" disabled={page === pages} onClick={() => { setPage(page + 1); setExpanded(undefined); }}><ChevronRight size={16}/></button>
      </div></nav>}
    </section>}
  </div>;
}
