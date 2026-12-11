import fs from 'node:fs';
import path from 'node:path';
import type { Run, CaseResult } from '../shared/types';
import { weakNetworkProfileLabel, weakNetworkRestorationLabels, weakNetworkScope, weakNetworkSetupLabels } from '../shared/weak-network';
const escape = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const statuses = { passed: '通过', failed: '失败', cancelled: '已停止', skipped: '未执行', pending: '等待中', running: '执行中' };

export function renderWeakNetworkReport(run: Run) {
  const network = run.weakNetwork;
  if (!network) throw new Error('找不到弱网测试记录。');
  const status = { running: '执行中', completed: '已完成', failed: '环境异常', cancelled: '已停止' }[run.status];
  const devices = network.devices.map(device => `<tr>
    <td>${escape(device.label)} · <code>${escape(device.id)}</code></td><td>${escape(device.networkInterface || '—')}</td>
    <td>${weakNetworkSetupLabels[device.setup]}${device.detail ? `<p>${escape(device.detail)}</p>` : ''}</td>
    <td>${weakNetworkRestorationLabels[device.restoration]}${device.restorationDetail ? `<p>${escape(device.restorationDetail)}</p>` : ''}</td>
  </tr>`).join('');
  const cases = run.results.map(result => `<details>
    <summary>#${result.id} · ${escape(result.name || `用例 ${result.id}`)} · ${escape(result.deviceId)} · ${statuses[result.status]}</summary>
    <p>开始 ${escape(result.startedAt || '—')} · 结束 ${escape(result.finishedAt || '—')}</p>
    <h3>操作步骤</h3><pre>${escape(result.steps)}</pre><h3>预期结果</h3><pre>${escape(result.expected)}</pre>
    ${result.error ? `<p class="error">${escape(result.error)}</p>` : ''}
  </details>`).join('');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>弱网测试报告</title>
    <style>body{font:14px/1.6 system-ui;color:#282337;background:#f5f4f8;margin:24px}main{max-width:1060px;margin:auto}section{background:#fff;border:1px solid #e6dfec;border-radius:12px;padding:12px 20px;margin-top:18px;overflow:auto}h2{font-size:17px}details{padding:9px 0;border-bottom:1px solid #ece7f0}summary{cursor:pointer}table{width:100%;border-collapse:collapse}th,td{text-align:left;vertical-align:top;padding:8px;border-bottom:1px solid #ece7f0;overflow-wrap:anywhere}td p{margin:4px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere}.error{color:#a12740}</style></head><body><main>
    <h1>弱网测试报告</h1><p>${escape(network.profile.label)} · ${weakNetworkProfileLabel(network.profile)}</p>
    <p><code>${escape(network.packageName)}</code> · ${status} · ${escape(run.startedAt)} 至 ${escape(run.finishedAt || '—')}</p>
    <p>${run.results.filter(result => result.status === 'passed').length} 项通过 · ${run.results.filter(result => result.status === 'failed').length} 项失败 · ${run.results.filter(result => ['skipped', 'cancelled'].includes(result.status)).length} 项未完成</p>
    ${run.error ? `<p class="error">${escape(run.error)}</p>` : ''}
    <section><h2>实例网络核验</h2><p>${weakNetworkScope}</p><table><thead><tr><th>实例</th><th>网卡</th><th>限流</th><th>恢复</th></tr></thead><tbody>${devices}</tbody></table></section>
    <section><h2>用例结果</h2>${cases}</section>
    <section><details><summary>执行日志</summary><pre>${escape(run.logs.join('\n'))}</pre></details></section>
    </main></body></html>`;
}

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
  if (run.weakNetwork) fs.writeFileSync(path.join(directory, 'index.html'), renderWeakNetworkReport(run), 'utf8');
  else write('index.html', run.kind === 'batch' ? '批量测试报告' : `用例 #${run.results[0]?.id} 测试报告`, run.results);
  for (const id of new Set(run.results.map(r => r.id))) write(`case-${id}.html`, `用例 #${id} 测试报告`, run.results.filter(r => r.id === id));
}

export function retainedRuns(runs: Run[], caseIds: number[]) {
  const keep = new Set<string>();
  const latestWeak = runs.find(r => r.weakNetwork && r.status !== 'running');
  if (latestWeak) keep.add(latestWeak.id);
  const latestBatch = runs.find(r => !r.weakNetwork && r.kind === 'batch' && r.status !== 'running');
  if (latestBatch) keep.add(latestBatch.id);
  for (const id of caseIds) {
    const latest = runs.find(r => !r.weakNetwork && r.status !== 'running' && r.results.some(result => result.id === id));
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
