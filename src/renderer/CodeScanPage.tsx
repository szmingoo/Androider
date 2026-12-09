import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, ExternalLink, FileSearch, GitBranch, GitCommit, GitCompare, Link2, Loader2, Plus } from 'lucide-react';
import { activeCodeScan, codeScanLabels, codeScanStatuses, type CodeScanEnvironment, type CodeScanInput, type CodeScanKind, type CodeScanReport, type CodeScanRow } from '../shared/code-scan';
import { Modal } from './Modal';
import { Drawer } from './Drawer';
import { buildReport, scanReportTitle, type ReportBlock, type ReportText } from '../shared/scan-report';
import { scanError } from './CodeScanSettings';
import './code-scan.css';

const api = window.api;
const pageSize = 20;
const dateText = (time?: string) => time ? new Date(time).toLocaleString('zh-CN', { hour12: false }) : '—';

export function CodeScanPage({ kind, configureGitLab, configureOcr, configureModel }: {
  kind: CodeScanKind; configureGitLab: () => void; configureOcr: () => void; configureModel: () => void;
}) {
  const label = codeScanLabels[kind];
  const review = kind === 'review';
  const [items, setItems] = useState<CodeScanRow[]>([]);
  const [environment, setEnvironment] = useState<CodeScanEnvironment>();
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [creating, setCreating] = useState(false);
  const [target, setTarget] = useState<CodeScanRow>();
  const [deleting, setDeleting] = useState<CodeScanRow>();
  const [report, setReport] = useState<{ row: CodeScanRow; report: CodeScanReport }>();
  const refresh = () => setRevision(value => value + 1);

  useEffect(() => {
    let live = true;
    void api.codeScanEnvironment().then(value => { if (live) setEnvironment(value); }).catch(error => { if (live) setError(scanError(error)); });
    return () => { live = false; };
  }, [revision]);
  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    async function load() {
      try {
        const rows = await api.codeScanList(kind);
        if (!live) return;
        setItems(rows);
        setPage(current => Math.min(current, Math.max(1, Math.ceil(rows.length / pageSize))));
        if (rows.some(row => activeCodeScan(row.status))) timer = window.setTimeout(load, 1500);
      } catch (error) {
        if (live) setError(scanError(error));
      } finally { if (live) setLoading(false); }
    }
    void load();
    return () => { live = false; window.clearTimeout(timer); };
  }, [kind, revision]);

  async function action(name: string, task: () => Promise<unknown>, update = false) {
    setBusy(name); setError('');
    try { await task(); if (update) refresh(); }
    catch (error) { setError(scanError(error)); }
    finally { setBusy(''); }
  }
  const activeReview = review && items.some(row => activeCodeScan(row.status));
  const issue = environment && (!environment.gitlab ? '先保存 GitLab 实例和访问令牌。'
    : !environment.model ? '先保存文本模型配置。'
    : review && environment.ocrError ? environment.ocrError
    : review && !environment.ocr ? '没有可用的扫描服务或 OCR 镜像，请检查扫描服务配置。'
    : !review && !environment.service && !environment.docker ? '请启动本机 Docker Desktop，或改用 HTTP 服务模式。' : '');
  const canStart = Boolean(environment && !issue);
  const pages = Math.max(1, Math.ceil(items.length / pageSize));
  const section = items.slice((page - 1) * pageSize, page * pageSize);
  const newLabel = review ? '新建审查' : '新增检查';

  return <>
    <div className="page-heading"><div><h1>{label}</h1></div><div className="button-group">
      <button className="button" onClick={configureGitLab}>GitLab 配置</button>
      {review && <button className="button" onClick={configureOcr}>扫描服务配置</button>}
      <button className="button primary" onClick={() => setCreating(true)}><Plus size={16}/>{newLabel}</button>
    </div></div>
    {issue && <div className="error-banner code-scan-status" role="status"><span>{issue}</span>
      {!environment?.model && <button className="text-link" onClick={configureModel}>模型配置</button>}
      <button className="text-link" onClick={refresh}>重新检查</button>
    </div>}
    {environment && !review && !environment.service && environment.docker && !environment.staticScanner && <p className="code-scan-status">首次检查会在本机 Docker 准备扫描镜像。</p>}
    {error && <div className="error-banner" role="alert">{error}</div>}
    <section className={`case-panel code-scan-list ${review ? 'is-review' : 'is-scan'}`}>
      <div className="table-wrap"><table className="case-table"><thead><tr><th className="code-scan-target-col">{review ? '审查目标' : 'GitLab 仓库'}</th>
        {!review && <th className="code-scan-branch-col">分支</th>}
        <th className="code-scan-status-col">状态</th><th className="code-scan-date-col">创建时间</th><th className="code-scan-actions-col">操作</th></tr></thead>
        <tbody>{section.map(row => {
          const active = activeCodeScan(row.status);
          const mode = row.input.kind === 'review' ? (row.input.mode === 'mr' ? 'MR' : '单提交') : '';
          const canStop = ['pulling', 'scanning'].includes(row.status);
          // 安全检查的 title 存的是分支名，仓库列要显示 URL 最后一节的仓库名，不能用 title。
          // 单提交审查的 title 是提交说明，仓库列同样只显示仓库名（URL 最后一节）；MR 审查显示 MR 标题便于区分。
          const repoName = new URL(row.input.url).pathname.replace(/\/$/, '').split('/').pop() || row.input.url;
          const commitReview = review && 'mode' in row.input && row.input.mode === 'commit';
          const targetText = commitReview ? repoName
            : review ? (row.title || repoName) : repoName;
          return <tr key={row.id}>
            <td><div className="code-scan-target">{mode && <span className="count-pill">{mode}</span>}
              <button className="text-link" title={row.input.url} onClick={() => setTarget(row)}>{targetText}</button>
              {review && 'branch' in row.input && <span className="code-scan-inline-branch" title={row.input.branch}>{row.input.branch}</span>}</div></td>
            {!review && <td className="code-scan-branch-col"><code>{'branch' in row.input ? row.input.branch : ''}</code></td>}
            <td className="code-scan-status-col"><span className={`code-scan-badge ${row.status}`} title={row.error || row.cleanupError}>{codeScanStatuses[row.status]}</span>
              {(row.error || row.cleanupError) && <small className="code-scan-row-error" title={row.cleanupError || row.error}>{row.cleanupError || row.error}</small>}</td>
            <td className="code-scan-date code-scan-date-col">{dateText(row.createdAt)}</td>
            <td className="code-scan-actions-col"><div className="row-actions code-scan-actions">
              <button onClick={() => setTarget(row)}>查看目标</button>
              {active ? <button className="danger" disabled={!canStop || !!busy} onClick={() => void action('stop', () => api.codeScanStop(row.id), true)}>停止{review ? '审查' : '扫描'}</button>
                : <button disabled={!canStart || activeReview || !!busy || !!row.cleanupError} onClick={() => void action('start', async () => { await api.codeScanStart(row.id); setPage(1); }, true)}>
                  {row.status === 'draft' ? (review ? '开始审查' : '开始扫描') : (review ? '再次审查' : '再次扫描')}
                </button>}
              <button disabled={!row.hasReport || !!busy} onClick={() => void action('report', async () => setReport({ row, report: await api.codeScanReport(row.id) }))}>查看报告</button>
              <button disabled={!row.hasReport || !!busy} onClick={() => void action('export', () => api.codeScanExport(row.id))}><Download size={13}/>下载报告</button>
              {row.cleanupError ? <button disabled={active || !!busy} onClick={() => void action('cleanup', async () => {
                try { await api.codeScanCleanup(row.id); } finally { refresh(); }
              })}>重试清理</button> : <button className="danger" disabled={active || !!busy} onClick={() => setDeleting(row)}>删除</button>}
            </div></td>
          </tr>;
        })}</tbody></table></div>
      {loading ? <div className="empty-state"><Loader2 className="spin" size={22}/><p>正在读取任务</p></div>
        : !items.length && <div className="empty-state"><FileSearch size={30}/><h3>暂无{review ? '审查' : '检查'}记录</h3></div>}
      <div className="table-footer"><span>共 {items.length} 条记录</span><div className="pagination"><span>每页 {pageSize} 条</span>
        <button aria-label="上一页" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft size={16}/></button>
        <span>{page} / {pages}</span><button aria-label="下一页" disabled={page >= pages} onClick={() => setPage(page + 1)}><ChevronRight size={16}/></button>
      </div></div>
    </section>
    {creating && <CreateScanDialog kind={kind} close={() => setCreating(false)} created={() => { setCreating(false); setPage(1); refresh(); }}/>}
    {target && <Modal title="查看目标" subtitle="本次检查锁定的仓库、分支与提交信息" onClose={() => setTarget(undefined)}>
      <div className="target-detail">
        <div className="target-detail-row">
          <span className="target-detail-label"><Link2 size={15}/>{review ? '审查地址' : '仓库地址'}</span>
          <span className="target-detail-value"><button className="text-link code-scan-target-link" onClick={() => void action('target', () => api.codeScanOpenTarget(target.id))}>{target.targetUrl || target.input.url}<ExternalLink size={13}/></button></span>
        </div>
        {'branch' in target.input && <div className="target-detail-row">
          <span className="target-detail-label"><GitBranch size={15}/>分支</span><span className="target-detail-value"><code className="target-detail-code">{target.input.branch}</code></span>
        </div>}
        <div className="target-detail-row">
          <span className="target-detail-label"><GitCommit size={15}/>提交 SHA</span><span className="target-detail-value"><code className={`target-detail-code${target.headSha || ('sha' in target.input ? target.input.sha : '') ? '' : ' target-detail-placeholder'}`}>{target.headSha || ('sha' in target.input ? target.input.sha : '') || '开始运行时锁定'}</code></span>
        </div>
        {target.baseSha && <div className="target-detail-row">
          <span className="target-detail-label"><GitCompare size={15}/>基准 SHA</span><span className="target-detail-value"><code className="target-detail-code">{target.baseSha}</code></span>
        </div>}
      </div>
    </Modal>}
    {report && <Drawer title={scanReportTitle(report.row.input.kind)} subtitle={report.row.title || report.row.targetUrl || ''} onClose={() => setReport(undefined)} footer={<>
      <button className="button" onClick={() => setReport(undefined)}>关闭</button>
      <button className="button primary" disabled={!!busy} onClick={() => void action('export', () => api.codeScanExport(report.row.id))}><Download size={15}/>下载 Word 报告</button>
    </>}><ScanReport {...report}/></Drawer>}
    {deleting && <Modal title={`删除${review ? '审查' : '检查'}记录`} onClose={() => setDeleting(undefined)} footer={<>
      <button className="button" onClick={() => setDeleting(undefined)}>取消</button>
      <button className="button primary" disabled={!!busy} onClick={() => {
        void action('delete', async () => { await api.codeScanDelete(deleting.id); setDeleting(undefined); }, true);
      }}>删除</button>
    </>}><p>将删除这条记录及其本地报告。</p></Modal>}
  </>;
}

function CreateScanDialog({ kind, close, created }: { kind: CodeScanKind; close: () => void; created: () => void }) {
  const [mode, setMode] = useState<'mr' | 'commit'>('mr');
  const [mrUrl, setMrUrl] = useState('');
  const [repository, setRepository] = useState('');
  const [branch, setBranch] = useState('');
  const [sha, setSha] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mr = kind === 'review' && mode === 'mr';
  async function submit() {
    const input: CodeScanInput = kind === 'review' ? (mode === 'mr' ? { kind, mode, url: mrUrl } : { kind, mode, url: repository, branch, sha })
      : { kind, url: repository, branch };
    setBusy(true); setError('');
    try { await api.codeScanCreate(input); created(); }
    catch (error) { setError(scanError(error)); }
    finally { setBusy(false); }
  }
  return <Modal title={kind === 'review' ? '新建审查' : `新增${codeScanLabels[kind]}`} onClose={() => { if (!busy) close(); }} footer={<>
    <button className="button" disabled={busy} onClick={close}>取消</button>
    <button className="button primary" form="code-scan-create" type="submit" disabled={busy}>保存</button>
  </>}>
    <form id="code-scan-create" className="code-scan-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
      {kind === 'review' && <label className="field">审查类型<select value={mode} onChange={event => setMode(event.target.value === 'commit' ? 'commit' : 'mr')}>
        <option value="mr">GitLab Merge Request</option><option value="commit">单提交</option></select></label>}
      {mr ? <label className="field">GitLab MR 链接<input required type="url" maxLength={1024} value={mrUrl} placeholder="https://gitlab.example.com/group/project/-/merge_requests/1" onChange={event => setMrUrl(event.target.value)}/></label>
        : <><label className="field">GitLab 仓库链接<input required type="url" maxLength={1024} value={repository} placeholder="https://gitlab.example.com/group/project" onChange={event => setRepository(event.target.value)}/></label>
          <label className="field">分支名称<input required maxLength={255} placeholder="例如 main 或 feature/login" value={branch} onChange={event => setBranch(event.target.value)}/></label>
          {kind === 'review' && <label className="field">提交 SHA<input required minLength={7} maxLength={40} placeholder="7 至 40 位十六进制 SHA" value={sha} onChange={event => setSha(event.target.value)}/></label>}
        </>}
      {error && <div className="error-banner" role="alert">{error}</div>}
    </form>
  </Modal>;
}

function ReportValue({ value }: { value: ReportText }) {
  if (typeof value === 'string') return <>{value}</>;
  return <>{value.map((link, index) => <span className="scan-report-location" key={index}>
    {link.href ? <a href={link.href} target="_blank" rel="noreferrer">{link.text}<ExternalLink size={12}/></a> : link.text}
  </span>)}</>;
}

function ReportBlockView({ block }: { block: ReportBlock }) {
  if (block.kind === 'heading') return <h4 className="scan-report-heading">{block.text}</h4>;
  if (block.kind === 'paragraph') return <p className="scan-report-paragraph">
    {block.label && <strong>{block.label}　</strong>}<ReportValue value={block.text}/></p>;
  if (block.kind === 'code') return <div className="scan-report-code-block">
    {block.label && <div className="scan-report-code-label">{block.label}</div>}
    <pre className="scan-report-code"><code>{block.text}</code></pre>
  </div>;
  return <table className="scan-report-table"><colgroup>{block.widths.map((size, col) => <col key={col} style={{ width: size + '%' }}/>)}</colgroup>
    <thead><tr>{block.headers.map(header => <th key={header} scope="col">{header}</th>)}</tr></thead>
    <tbody>{block.rows.map((cells, rowIndex) => <tr key={rowIndex}>{cells.map((cell, col) =>
      <td key={col}><ReportValue value={cell}/></td>)}</tr>)}</tbody></table>;
}

function ScanReport({ row, report }: { row: CodeScanRow; report: CodeScanReport }) {
  const built = buildReport(row, report);
  return <article className="scan-report">
    {(row.error || row.cleanupError) && <div className="error-banner">{row.error || row.cleanupError}</div>}
    {built.sections.map((section, index) => <section key={section.title}>
      <h3 className="scan-report-section-title">{index + 1}. {section.title}</h3>
      {section.blocks.map((block, blockIndex) => <ReportBlockView block={block} key={blockIndex}/>)}
    </section>)}
  </article>;
}
