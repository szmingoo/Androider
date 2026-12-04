import { explorationLeakRule, explorationMemory, leakRule, loopLoginStatus, loopProgressMessage, loopStatus, loopTiming, summarizeLoop, summarizeLoopEvents, type StabilityLoopEvidence, type StabilityLoopRecord } from '../shared/stability-loop';
import type { PerformanceSession } from '../shared/types';

const escape = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const value = (n: number | undefined | null, unit: string) => n == null ? '—' : `${n.toFixed(1)} ${unit}`;

function chart<T extends { elapsedMs: number }>(samples: T[], metric: keyof T, title: string) {
  const read = (point?: T) => point?.[metric] as number | null | undefined;
  const unit = String(metric).endsWith('Percent') ? '%' : ' MB';
  if (!samples.some(point => read(point) != null)) return `<section><h2>${title}</h2><p>暂无采样数据。</p></section>`;
  const time = Math.max(1, samples.at(-1)!.elapsedMs);
  const max = Math.max(5, Math.ceil(samples.reduce((peak, point) => Math.max(peak, read(point) ?? 0), 0) / 5) * 5);
  const x = (point: T) => (52 + point.elapsedMs / time * 670).toFixed(1);
  const y = (point: T) => (184 - read(point)! / max * 154).toFixed(1);
  const line = samples.map((sample, index) => read(sample) == null ? '' : `${read(samples[index - 1]) == null ? 'M' : 'L'}${x(sample)},${y(sample)}`).join(' ');
  const dots = samples.map((sample, index) => read(sample) != null && read(samples[index - 1]) == null && read(samples[index + 1]) == null
    ? `<circle cx="${x(sample)}" cy="${y(sample)}" r="3" fill="#7354d8"/>` : '').join('');
  return `<section><h2>${title}</h2><svg viewBox="0 0 750 216" role="img" aria-label="${title}"><path d="M52 30V184H722" fill="none" stroke="#9a91a3"/><path d="${line}" fill="none" stroke="#7354d8" stroke-width="2"/>${dots}<text x="2" y="35">${max}${unit}</text><text x="18" y="188">0${unit}</text><text x="52" y="207">0 秒</text><text x="661" y="207">${(time / 1000).toFixed(1)} 秒</text></svg></section>`;
}

export function renderStabilityLoopReport(record: StabilityLoopRecord, performance: PerformanceSession | undefined,
  evidence: (index: number) => StabilityLoopEvidence) {
  const stats = summarizeLoop(record.results);
  const exploring = record.mode === 'kea2';
  const memory = exploring ? explorationMemory(performance?.samples || []) : stats;
  const timing = loopTiming(record.results);
  const recovery = record.timing?.purpose === 'recovery' ? record.timing : undefined;
  const samples = performance?.samples || [];
  const events = summarizeLoopEvents(record.events);
  const elapsed = (Date.parse(record.finishedAt || record.startedAt) - Date.parse(record.startedAt)) / 1000;
  const failures = record.results.filter(round => round.status === 'failed');
  const withEvidence = record.results.filter(round => round.status === 'failed' || round.issueScreenshots?.length);
  const eventCount = (n: number) => record.events === undefined ? '—' : String(n);
  const exploration = record.results.flatMap(round => round.exploration ? [round.exploration] : []);
  const options = exploration[0];
  const engineTotal = (key: 'events' | 'crashes' | 'anrs' | 'ruleFailures') => exploration.length ? exploration.reduce((sum, item) => sum + item[key], 0) : '—';
  const peak = (key: 'memoryRssMb' | 'memoryUssMb') => performance?.samples.reduce<number | undefined>((max, sample) => sample[key] === undefined ? max : Math.max(max ?? 0, sample[key]), undefined);
  const boxes = [
    ['异常重启', eventCount(events.restarts)],
    ['崩溃', exploring ? engineTotal('crashes') : eventCount(events.crashes), `ANR ${exploring ? engineTotal('anrs') : eventCount(events.anrs)} · 内存异常 ${eventCount(events.oom)}`],
    ['运行时长', value(elapsed, '秒'), exploring ? `设定时长 ${record.maxMinutes} 分钟` : `完成轮数 ${stats.measured}/${record.rounds}`],
    ['内存泄漏筛查', memory.trend, `PSS 基线变化 ${value(memory.delta, 'MB')}`]
  ];
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>稳定性测试报告</title><style>
body{font:14px/1.65 system-ui,sans-serif;color:#292338;max-width:1150px;margin:36px auto;padding:0 24px}h1,h2{line-height:1.25}
.cards,.charts{display:grid;gap:14px}.charts{grid-template-columns:repeat(2,minmax(0,1fr))}
.loop-cards{grid-template-columns:repeat(4,minmax(0,1fr));gap:clamp(6px,2vw,14px);overflow-wrap:anywhere}
.cards section,.charts section{border:1px solid #e6deef;border-radius:8px;padding:12px clamp(6px,2vw,16px)}.cards strong{display:block;color:#6742b0}
.charts svg{width:100%;height:auto;font-size:12px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #e6deef;padding:6px 8px;text-align:left}th{background:#f7f2fc}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f7f2fc;padding:12px}img{max-width:100%;max-height:650px}p{overflow-wrap:anywhere}
@media(max-width:700px){.charts{grid-template-columns:1fr}table{display:block;overflow-x:auto}}</style></head><body>
<h1>稳定性测试报告</h1><p>${escape(record.scriptName)} · ${escape(record.packageName)} · ${escape(record.deviceLabel)} (${escape(record.deviceId)})</p>
<p>${escape(record.startedAt)} 至 ${escape(record.finishedAt)} · ${loopStatus[record.status]} · ${escape(loopProgressMessage(record))}</p>
<p>${exploring ? 'Kea2 按时间探索' : `按轮数运行 ${record.rounds} 轮 · 轮末等待 ${record.settleSeconds} 秒 · 脚本版本 ${escape(record.revision || '—')}`}</p>
<div class="cards loop-cards">${boxes.map(([name, metric, detail]) => `<section>${escape(name)}<strong>${escape(metric)}</strong>${detail ? `<small>${escape(detail)}</small>` : ''}</section>`).join('')}</div>
<p>${escape(record.mode === 'kea2' ? explorationLeakRule : leakRule)} 该结论用于筛查，定位泄漏需要复测和进一步分析。</p>
${exploring ? '' : `<p>${record.successText ? `轮末检查文字「${escape(record.successText)}」。` : '每轮结果以脚本执行及其断言为准。'}${recovery ? ` 恢复计时范围为全脚本第 ${recovery.from} 至 ${recovery.to} 个操作。` : ''}</p>`}
<p>${exploring ? '' : `首次失败轮次 ${failures[0]?.index ?? '—'} · 超时 ${failures.filter(round => /回放超过/.test(round.message)).length} 次 · `}PSS 峰值 ${value(performance?.peakMemoryPssMb ?? stats.peak, 'MB')} · RSS 峰值 ${value(peak('memoryRssMb'), 'MB')} · USS 峰值 ${value(peak('memoryUssMb'), 'MB')} · CPU 峰值 ${value(performance?.peakCpuPercent, '%')} · 内存占用率峰值 ${value(performance?.peakMemoryPercent, '%')}</p>
${record.mode === 'kea2' ? `<p>探索事件 ${engineTotal('events')} · 规则失败 ${engineTotal('ruleFailures')}${options?.ruleName ? ` · 规则脚本 ${escape(options.ruleName)}` : ''}${options?.loginStatus ? ` · 自动登录 ${loopLoginStatus[options.loginStatus] ?? '未完成'}` : ''}</p>` : ''}
${options?.figmaCoverage ? `<p>Figma 画板已覆盖 ${options.figmaCoverage.covered}/${options.figmaCoverage.total} · 待确认 ${options.figmaCoverage.review} · 设计图不可用 ${options.figmaCoverage.unavailable}</p>` : ''}
${record.eventsError ? `<p>${escape(record.eventsError)}</p>` : ''}${performance?.error ? `<p>性能采集 ${escape(performance.error)}</p>` : ''}
<p>性能采样间隔目标 ${performance ? `${performance.intervalMs / 1000} 秒` : '—'} · 有效采样 ${performance?.sampleCount ?? 0} 点 · 读取失败 ${performance?.sampleFailures ?? 0} 次</p>
<div class="charts">${chart(samples, 'cpuPercent', '应用 CPU 占用率')}${chart(samples, 'memoryPercent', '应用内存占用率')}${chart(samples, 'memoryPssMb', 'PSS 内存')}${chart(samples, 'memoryRssMb', 'RSS 内存')}${chart(samples, 'memoryUssMb', 'USS 内存')}${chart(record.renderingSamples || [], 'jankPercent', '卡顿率')}</div>
<p>卡顿率按约 10 秒内新增帧计算，无新帧的时段留空。宿主机负载、分辨率、帧率设置和多开都会影响结果，发布前的性能结论仍建议用真机确认。</p>
<h2>渲染与恢复</h2><p>${record.rendering ? `可读渲染计数 ${record.rendering.frames} 帧 · 卡顿 ${record.rendering.janky} 帧 · 最近采集帧中的冻结 ${record.rendering.frozen ?? '—'} 帧` : '当前设备或应用暂无可用的渲染样本。'}</p>
<p>${recovery ? `恢复成功 ${stats.passed}/${stats.measured} 轮 · 恢复 P95 ${value(timing.p95, 'ms')}。` : '本次未设置恢复计时区间。'}</p>
${exploring ? '' : `<h2>每轮结果与资源趋势</h2><p>缓存和日志空间按可读取的应用私有目录采集。长时间空闲 CPU 可在曲线中对照脚本的等待段。</p>
<table><thead><tr><th>轮次</th><th>结果</th><th>运行耗时</th>${recovery ? '<th>恢复耗时</th>' : ''}<th>PSS</th><th>RSS</th><th>USS</th><th>PID</th><th>线程</th><th>缓存 KiB</th><th>日志 KiB</th><th>说明</th></tr></thead><tbody>${record.results.map(round => `<tr><td>${round.index}</td><td>${round.status === 'passed' ? '通过' : round.status === 'failed' ? '失败' : '停止'}</td><td>${value(round.durationMs / 1000, '秒')}</td>${recovery ? `<td>${value(round.timingMs, 'ms')}</td>` : ''}<td>${value(round.pssMb, 'MB')}</td><td>${value(round.rssMb, 'MB')}</td><td>${value(round.ussMb, 'MB')}</td><td>${escape(round.pids?.join(', ') || '—')}</td><td>${round.threads ?? '—'}</td><td>${round.cacheKb ?? '—'}</td><td>${round.logKb ?? '—'}</td><td>${escape([round.failedStep, round.message, round.sampleError].filter(Boolean).join(' · '))}</td></tr>`).join('')}</tbody></table>`}
${record.events?.length ? `<h2>Android 事件</h2><pre>${escape(record.events.map(event => `${new Date(event.at).toISOString()} ${event.text}`).join('\n'))}</pre>` : ''}
${withEvidence.map(round => { const item = evidence(round.index); return `<section><h2>${exploring ? 'Kea2 探索失败证据' : `第 ${round.index} 轮失败证据`}</h2><p>${!exploring ? `${escape(round.failedStep || '回放未返回失败步骤')} · ` : ''}${escape(round.message)}</p>${item.screenshot ? `<img src="${escape(item.screenshot)}" alt="失败截图">` : !item.issueScreenshots?.length ? '<p>暂无失败截图。</p>' : ''}${item.issueScreenshots?.map(({ image, summary }) => `<figure><img src="${escape(image)}" alt="失败截图"><figcaption>${escape(summary)}</figcaption></figure>`).join('') || ''}${item.log ? `<pre>${escape(item.log)}</pre>` : '<p>暂无包含目标应用包名的故障日志。</p>'}</section>`; }).join('')}
</body></html>`;
}
