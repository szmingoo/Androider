import type { VisualAnalysisResult as Report, VisualComparison, VisualPixelRegion } from '../shared/types';
import { legacyPixelWarning } from '../shared/visual-comparison';

const CATEGORIES: Record<string, string> = {
  layout: '页面布局', size: '组件尺寸', spacing: '间距', alignment: '对齐', shape: '组件形态',
  missing: '组件缺失', extra: '多余组件', typography: '字体排版', content: '文字与提示信息',
  color: '颜色', asset: '图标与图片', state: '组件状态'
};
const SEVERITY: Record<string, string> = { high: '严重', medium: '一般', low: '轻微' };
const escape = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

type Input = {
  report?: Report; record: VisualComparison;
  designPng?: Buffer; screenshotPng?: Buffer; diffPng?: Buffer; heatmapPng?: Buffer;
};

function marks(regions: { designRegion: unknown; actualRegion: unknown; id: number }[], key: 'designRegion' | 'actualRegion') {
  const groups = new Map<string, { region: { x: number; y: number; width: number; height: number }; ids: number[] }>();
  for (const issue of regions) {
    const value = issue[key];
    if (!value || typeof value !== 'object') continue;
    const r = value as { x: number; y: number; width: number; height: number };
    if (!['x', 'y', 'width', 'height'].every(k => typeof (r as unknown as Record<string, unknown>)[k] === 'number')) continue;
    const id = `${r.x},${r.y},${r.width},${r.height}`;
    if (!groups.has(id)) groups.set(id, { region: r, ids: [] });
    groups.get(id)!.ids.push(issue.id);
  }
  return [...groups.values()].map(({ region, ids }) => `<span class="mark" style="left:${region.x}%;top:${region.y}%;width:${region.width}%;height:${region.height}%"><b>${escape(ids.join(','))}</b></span>`).join('');
}

function pixelTable(pixel: Report['pixel']) {
  if (!pixel) return '';
  const rows = (region: VisualPixelRegion) => `<tr><td>${escape(region.name)}</td><td>${region.diffPercent === null ? '—' : region.diffPercent + '%'}</td><td>${region.ssim === null ? '—' : region.ssim.toFixed(4)}</td><td>${region.compared}</td></tr>`;
  const components = pixel.regions.filter(r => r.kind === 'component');
  const grids = pixel.regions.filter(r => r.kind === 'grid');
  return `<h2>像素差异与 SSIM</h2><p class="meta">画板 ${escape(pixel.designSize)} · 设备截图 ${escape(pixel.screenshotSize)}</p>
<p class="meta">${pixel.alignment ? '可比区域差异' : '整图差异'} ${pixel.diffPercent === null ? '—' : pixel.diffPercent + '%'} · SSIM ${pixel.ssim === null ? '—' : pixel.ssim.toFixed(4)} · 颜色容差 ${pixel.colorThreshold} / 255 · ${pixel.comparedPixels} 个可比较像素</p>
${pixel.alignment && pixel.alignment.mode !== 'unavailable' ? `<p>${pixel.alignment.mode === 'app-window' ? '应用窗口' : '设备画面'}等比对齐 · 覆盖画板 ${pixel.alignment.designCoverage.toFixed(1)}% · 覆盖截图 ${pixel.alignment.screenshotCoverage.toFixed(1)}%</p>` : ''}
${pixel.warnings.map(w => `<p class="warn">${escape(w)}</p>`).join('')}
${components.length ? `<h3>设计区域</h3><table><thead><tr><th>区域</th><th>差异比例</th><th>SSIM</th><th>可比较像素</th></tr></thead><tbody>${components.map(rows).join('')}</tbody></table>` : ''}
${grids.length ? `<h3>页面网格（4×4）</h3><table><thead><tr><th>区域</th><th>差异比例</th><th>SSIM</th><th>可比较像素</th></tr></thead><tbody>${grids.map(rows).join('')}</tbody></table>` : ''}`;
}

export function renderVisualReport({ report, record, designPng, screenshotPng, diffPng, heatmapPng }: Input): string {
  const pixelWarning = legacyPixelWarning(record);
  const issues = (report?.issues || []).map(issue => `<article><h3>#${issue.id} ${escape(issue.title)} <small>${SEVERITY[issue.severity] || issue.severity} · ${CATEGORIES[issue.category] || issue.category} · ${issue.source === 'view' ? '视图层级实测' : '视觉模型判断（需复核）'}</small></h3>
<p>位置：${escape(issue.location)}</p><p><strong>设计预期：</strong>${escape(issue.expected)}</p><p><strong>实际情况：</strong>${escape(issue.actual)}</p><p><strong>修改建议：</strong>${escape(issue.suggestion)}</p>${issue.nodeId ? `<p class="meta">Figma 节点：${escape(issue.nodeId)}</p>` : ''}</article>`).join('');
  const measurements = report?.measurements.length ? `<h2>视图层级实测明细</h2><table><thead><tr><th>控件</th><th>属性</th><th>设计值</th><th>实际值</th><th>偏差</th><th>结果</th></tr></thead><tbody>${report.measurements.map(m => `<tr><td>${escape(m.name)}<br><small>${escape(m.selector)}</small></td><td>${escape(m.property)}</td><td>${escape(m.expected)}</td><td>${escape(m.actual)}</td><td>${escape(m.delta)} ${escape(m.unit)}</td><td>${m.passed ? '一致' : '差异'}</td></tr>`).join('')}</tbody></table>` : '';
  const picture = (content: Buffer | undefined, label: string, key: 'designRegion' | 'actualRegion') => content
    ? `<section><h2>${label}</h2><div class="picture"><img alt="${label}" src="data:image/png;base64,${content.toString('base64')}">${marks(report?.issues || [], key)}</div></section>` : '';
  const failure = record.status === 'failed' ? `<h2>对比失败</h2>${record.error ? `<p class="warn">${escape(record.error)}</p>` : ''}
${pixelWarning || record.differencePercent === undefined || report?.pixel ? '' : `<p>像素差异（按比例缩放） ${escape(record.differencePercent.toFixed(2))}%</p>`}
${record.designSize && record.screenshotSize ? `<p class="meta">画板尺寸 ${escape(record.designSize)} · 截图尺寸 ${escape(record.screenshotSize)}</p>` : ''}` : '';
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>页面对比报告 #${escape(record.id)}</title><style>
body{font:14px/1.7 system-ui,sans-serif;color:#172033;max-width:1300px;margin:32px auto;padding:0 24px}h1{margin-bottom:8px}h2{margin-top:32px}h3{margin-top:20px}small,.meta{color:#64748b}.scope{background:#eef2ff;padding:16px;border-radius:12px}.images{display:grid;grid-template-columns:1fr 1fr;gap:24px}section{min-width:0}.picture{position:relative}img{display:block;width:100%;height:auto}.mark{position:absolute;box-sizing:border-box;border:2px solid #ef4444;pointer-events:none}.mark b{background:#ef4444;color:#fff;padding:0 4px;font-size:11px}article{border:1px solid #e2e8f0;border-radius:10px;margin:16px 0;padding:8px 20px;break-inside:avoid}p{white-space:pre-wrap;overflow-wrap:anywhere}a{overflow-wrap:anywhere}table{border-collapse:collapse;width:100%;margin:12px 0}th,td{border:1px solid #e2e8f0;padding:6px 10px;text-align:left;font-size:13px}figure{margin:16px 0}.warn{color:#b45309}@media(max-width:700px){.images{grid-template-columns:1fr}}@media print{body{margin:0;padding:10px}}
</style></head><body>
<h1>页面对比报告 #${escape(record.caseId)} · ${escape(record.caseName)}</h1>
<p class="meta">Figma 画板链接：<a href="${escape(record.figmaUrl)}" rel="noreferrer">${escape(record.figmaUrl)}</a><br>设备：${escape(record.deviceLabel)} · ${escape(record.deviceId)}${record.packageName ? `<br>应用（APK 包名） ${escape(record.packageName)}` : ''}<br>开始：${escape(new Date(record.startedAt).toLocaleString('zh-CN'))} · 结束：${record.finishedAt ? escape(new Date(record.finishedAt).toLocaleString('zh-CN')) : '—'}${report?.modelName ? `<br>模型：${escape(report.modelName)}` : ''}</p>
${failure}
${record.modelError ? `<p class="warn">模型分析失败，已保留实测结果。${escape(record.modelError)}</p>` : ''}
${record.caseError ? `<p class="warn">用例执行失败，截图可能来自失败步骤。${escape(record.caseError)}</p>` : ''}
${report ? `<p class="scope">对比范围：${escape(report.scope.join('、'))}<br>${escape(report.limitation)}</p>
<h2>对比结论 · ${report.issues.length} 项差异（严重 ${report.counts.high} · 一般 ${report.counts.medium} · 轻微 ${report.counts.low}）</h2><p>${escape(report.summary)}</p>
${report.warnings.map(w => `<p class="warn">${escape(w)}</p>`).join('')}` : ''}
<div class="images">${picture(designPng, 'Figma 设计画板', 'designRegion')}${picture(screenshotPng, '设备实际截图', 'actualRegion')}</div>
${pixelWarning ? `<p class="warn">${escape(pixelWarning)}</p>` : ''}
${!pixelWarning && (diffPng || heatmapPng) ? `<div class="images">${diffPng ? `<figure><img alt="按比例缩放的差异图" src="data:image/png;base64,${diffPng.toString('base64')}"><figcaption>按比例缩放的差异图（粉色标记颜色变化较大的区域，尺寸差异与系统栏也会计入）</figcaption></figure>` : ''}${heatmapPng ? `<figure><img alt="差异热力图" src="data:image/png;base64,${heatmapPng.toString('base64')}"><figcaption>${report?.pixel?.alignment ? '仅展示对齐后的可比区域。红色标出超过颜色容差的像素。' : '原始尺寸按左上角对齐。红色标出超过颜色容差的像素。'}</figcaption></figure>` : ''}</div>` : ''}
${pixelWarning ? '' : pixelTable(report?.pixel ?? null)}${measurements}
${report ? `<h2>差异详情</h2>${issues || '<p>已核验的项目中暂无差异明细。</p>'}` : ''}
</body></html>`;
}
