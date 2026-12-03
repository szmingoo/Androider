import fs from 'node:fs';
import path from 'node:path';
import type { Run, CaseResult } from '../shared/types';
const escape = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const statuses = { passed: '通过', failed: '失败', cancelled: '已停止', skipped: '未执行', pending: '等待中', running: '执行中' };

export function writeReports(dataPath: string, run: Run) {
  const directory = path.join(dataPath, 'reports', run.id);
  fs.mkdirSync(directory, { recursive: true });
  const link = (file: string) => encodeURI(path.relative(directory, file).split(path.sep).join('/'));
  const write = (filename: string, title: string, results: CaseResult[]) => {
    const passed = results.filter(r => r.status === 'passed').length;
    const cards = results.map(result => `<section><div class="row"><h2>用例 #${result.id} · ${escape(result.name || `用例 ${result.id}`)}</h2><span class="status ${result.status}">${statuses[result.status]}</span></div><p class="muted">实例 ${escape(result.deviceId)}</p><div class="columns"><div><h3>操作步骤</h3><pre>${escape(result.steps)}</pre><h3>预期结果</h3><pre>${escape(result.expected)}</pre>${result.error ? `<p class="error">${escape(result.error)}</p>` : ''}${result.report && fs.existsSync(result.report) ? `<a class="button" href="${link(result.report)}">查看 Midscene 完整报告 ↗</a>` : '<p class="muted">此用例未产生 Midscene 明细，请查看执行错误。</p>'}</div>${result.screenshot && fs.existsSync(result.screenshot) ? `<a href="${link(result.screenshot)}"><img alt="用例 ${result.id} 执行截图" src="${link(result.screenshot)}"></a>` : ''}</div></section>`).join('');
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:"><title>${escape(title)} · Androider</title><style>*{box-sizing:border-box}body{margin:0;background:#f5f6fa;color:#202435;font:15px/1.7 'Segoe UI','Microsoft YaHei',sans-serif}main{max-width:1120px;margin:40px auto;padding:0 24px}header{margin-bottom:28px}h1{font-size:30px;margin:0}h2{font-size:19px;margin:0}h3{font-size:14px;color:#687089;margin:18px 0 6px}.muted{color:#788196}.summary{background:#ebe8ff;color:#5c47c7;padding:16px 24px;border-radius:12px}section{margin:18px 0;background:white;border:1px solid #e5e7ef;border-radius:16px;padding:26px}.row{display:flex;align-items:center;justify-content:space-between}.status{border-radius:20px;padding:3px 13px;background:#eef0f6}.passed{background:#e0f6ea;color:#19804e}.failed{background:#ffebeb;color:#c44040}.columns{display:grid;grid-template-columns:1fr auto;gap:30px}pre{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere;margin:0}img{max-width:260px;max-height:540px;border:1px solid #ddd;border-radius:12px}.button{display:inline-block;background:#6d54d9;color:white;text-decoration:none;border-radius:8px;padding:9px 16px;margin:20px 0}.error{color:#bb3131;white-space:pre-wrap;overflow-wrap:anywhere}footer{color:#9297a8;text-align:center;margin:40px 0}@media(max-width:700px){.columns{display:block}img{margin-top:20px;max-width:100%}}</style></head><body><main><header><p class="muted">ANDROIDER / TEST REPORT</p><h1>${escape(title)}</h1><p class="muted">${escape(new Date(run.startedAt).toLocaleString('zh-CN'))} · ${run.deviceIds.length} 个实例</p></header><div class="summary">${results.length} 项执行结果 · ${passed} 项通过 · ${results.filter(r => r.status === 'failed').length} 项失败 · ${results.filter(r => ['skipped', 'cancelled'].includes(r.status)).length} 项未完成</div>${run.error ? `<p class="error">${escape(run.error)}</p>` : ''}${cards}<footer>Androider · Powered by Midscene.js</footer></main></body></html>`;
    fs.writeFileSync(path.join(directory, filename), html, 'utf8');
  };
  write('index.html', run.kind === 'batch' ? '批量测试报告' : `用例 #${run.results[0]?.id} 测试报告`, run.results);
  for (const id of new Set(run.results.map(r => r.id))) write(`case-${id}.html`, `用例 #${id} 测试报告`, run.results.filter(r => r.id === id));
}

export function retainedRuns(runs: Run[], caseIds: number[]) {
  const keep = new Set<string>();
  const latestBatch = runs.find(r => r.kind === 'batch' && r.status !== 'running');
  if (latestBatch) keep.add(latestBatch.id);
  for (const id of caseIds) {
    const latest = runs.find(r => r.status !== 'running' && r.results.some(result => result.id === id));
    if (latest) keep.add(latest.id);
  }
  for (const run of runs) if (run.status === 'running') keep.add(run.id);
  return runs.filter(run => keep.has(run.id));
}
export function cleanOldReports(dataPath: string, before: Run[], after: Run[]) {
  const keep = new Set(after.map(r => r.id));
  const backup = path.join(dataPath, 'local-workspace.json');
  if (fs.existsSync(backup)) for (const run of JSON.parse(fs.readFileSync(backup, 'utf8')).runs || []) keep.add(run.id);
  const root = path.resolve(dataPath, 'reports') + path.sep;
  for (const run of before) if (!keep.has(run.id) && /^[a-f\d-]{36}$/i.test(run.id)) {
    const target = path.resolve(root, run.id);
    if (target.startsWith(root)) fs.rmSync(target, { recursive: true, force: true });
  }
}

export function cleanOrphanReports(dataPath: string, runs: Run[]) {
  const directory = path.join(dataPath, 'reports');
  if (!fs.existsSync(directory)) return;
  const before = fs.readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isDirectory() && /^[a-f\d-]{36}$/i.test(entry.name)).map(entry => ({ id: entry.name } as Run));
  cleanOldReports(dataPath, before, runs);
}
