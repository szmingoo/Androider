import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import type { Device, Run, TestCase, VisualComparison as Record, VisualImage, VisualAnalysisResult } from '../shared/types';
import type { ModelConfig } from '../shared/types';
import { legacyPixelWarning } from '../shared/visual-comparison';
import { redact } from './domain';
import { atomicWrite } from './atomic-write';
import { captureViewTree, comparePixels, compareViews, compareWithModel, mergeReport, type DesignInfo, type ViewInfo } from './visual-analysis';
import { renderVisualReport } from './visual-report';

const activeStatuses = new Set<Record['status']>(['design', 'running', 'comparing']);
const imageNames: VisualImage[] = ['design', 'screenshot', 'difference', 'heatmap'];

type CaseExecution = { run: Run; done: Promise<void>; stop: () => Promise<void> };
type Active = { record: Record; abort: AbortController; stopCase?: () => Promise<void>; done?: Promise<void> };
export type DesignProvider = {
  source: 'figma';
  link: string;
  secrets?: string[];
  load: (signal: AbortSignal) => Promise<{ png: Buffer; info: DesignInfo }>;
};

export class VisualComparisons {
  private directory: string;
  private records = new Map<string, Record>();
  private active?: Active;
  get activeId() { return this.active?.record.id; }

  constructor(dataPath: string, private screenshotFile: (file: string) => string, private dependencies: {
    adbPath: string; model: () => ModelConfig; modelName: () => string;
  }) {
    this.directory = path.join(dataPath, 'visual-comparisons');
    fs.mkdirSync(this.directory, { recursive: true });
    for (const entry of fs.readdirSync(this.directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-f\d-]{36}$/.test(entry.name)) continue;
      try {
        const record = JSON.parse(fs.readFileSync(path.join(this.directory, entry.name, 'comparison.json'), 'utf8')) as Record;
        if (record.id !== entry.name) continue;
        if (activeStatuses.has(record.status)) {
          record.status = 'stopped';
          if (record.modelStatus === 'pending') record.modelStatus = 'skipped';
          record.finishedAt = new Date().toISOString();
          record.error = '上次对比因工作台退出而中断。';
          this.save(record);
        }
        this.records.set(record.id, record);
      } catch { /* Other comparisons remain available if one record is unreadable. */ }
    }
  }
  list() { return [...this.records.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)); }

  private save(record: Record) {
    const file = path.join(this.directory, record.id, 'comparison.json');
    atomicWrite(file, JSON.stringify(record));
  }

  start(provider: DesignProvider, testCase: TestCase, device: Device, packageName: string, execute: () => CaseExecution) {
    if (this.active) throw new Error('已有 页面对比正在运行。');
    const record: Record = {
      id: randomUUID(), figmaUrl: provider.link, caseId: testCase.id, caseName: testCase.name,
      deviceId: device.id, deviceLabel: device.label, packageName, status: 'design', startedAt: new Date().toISOString()
    };
    fs.mkdirSync(path.join(this.directory, record.id));
    this.save(record);
    this.records.set(record.id, record);
    const active: Active = { record, abort: new AbortController() };
    this.active = active;
    active.done = this.compare(active, provider, execute);
    return { ...record };
  }

  private async compare(active: Active, provider: DesignProvider, execute: () => CaseExecution) {
    const { record, abort } = active;
    const directory = path.join(this.directory, record.id);
    try {
      const { png: design, info: designInfo } = await provider.load(abort.signal);
      abort.signal.throwIfAborted();
      await fs.promises.writeFile(path.join(directory, 'design.png'), design);
      const execution = execute();
      active.stopCase = execution.stop;
      record.runId = execution.run.id;
      record.status = 'running';
      await execution.done;
      active.stopCase = undefined;
      abort.signal.throwIfAborted();
      const result = execution.run.results[0];
      if (!result) throw new Error('没有收到用例执行结果。');
      record.caseStatus = result.status;
      record.caseError = result.error;
      if (execution.run.status === 'cancelled') { record.status = 'stopped'; return; }
      if (!result.screenshot) throw new Error('用例未生成设备截图。');
      record.status = 'comparing';
      const screenshot = await fs.promises.readFile(this.screenshotFile(result.screenshot));
      await fs.promises.writeFile(path.join(directory, 'screenshot.png'), screenshot);
      const screenSize = await sharp(screenshot).metadata();
      if (!screenSize.width || !screenSize.height) throw new Error('无法读取设备截图的尺寸。');
      const casePassed = result.status === 'passed';
      const view: ViewInfo = casePassed ? await captureViewTree(this.dependencies.adbPath, record.deviceId, {
        screenSize: { width: screenSize.width, height: screenSize.height }, packageName: record.packageName || ''
      }).catch(() => ({ nodes: [] })) : { nodes: [] };
      const ineligibleReason = !casePassed ? '用例未成功结束，截图可能停留在其他页面，已跳过像素评分和模型分析。'
        : view.appPackage && view.appPackage !== record.packageName ? 'Android 当前前台窗口不属于所选应用，已跳过像素评分和模型分析。' : undefined;
      abort.signal.throwIfAborted();
      const { image, ...pixel } = await comparePixels(design, screenshot, designInfo, { appBounds: view.appBounds, ineligibleReason });
      if (image) await fs.promises.writeFile(path.join(directory, 'heatmap.png'), image);
      record.differencePercent = pixel.diffPercent ?? undefined;
      record.designSize = pixel.designSize;
      record.screenshotSize = pixel.screenshotSize;
      const viewComparison = ineligibleReason ? { measurements: [], issues: [], warnings: [] } : compareViews(designInfo, view, pixel.alignment);
      const summarize = (visual?: Awaited<ReturnType<typeof compareWithModel>>, modelName?: string): VisualAnalysisResult => {
        const analysis = mergeReport(visual, viewComparison, viewComparison.measurements, pixel, modelName);
        if (designInfo.truncated) analysis.warnings.push('设计节点超过 600 个，本次仅分析前 600 个节点。');
        return { ...analysis, designName: designInfo.name, designSize: pixel.designSize, screenshotSize: pixel.screenshotSize };
      };
      record.result = summarize();
      record.modelStatus = ineligibleReason ? 'skipped' : 'pending';
      this.save(record);
      abort.signal.throwIfAborted();
      if (!ineligibleReason) {
        let model: ModelConfig | undefined;
        try {
          model = this.dependencies.model();
          const modelName = this.dependencies.modelName();
          const visual = await compareWithModel(design, screenshot, designInfo, view, viewComparison.measurements, model, modelName, abort.signal);
          abort.signal.throwIfAborted();
          record.result = summarize(visual, modelName);
          record.modelStatus = 'completed';
        } catch (cause) {
          abort.signal.throwIfAborted();
          record.modelStatus = 'failed';
          record.modelError = redact(cause instanceof Error ? cause.message : String(cause), [...(provider.secrets || []), model?.apiKey || '']);
        }
      }
      record.status = 'completed';
    } catch (cause) {
      record.status = abort.signal.aborted ? 'stopped' : 'failed';
      if (record.modelStatus === 'pending') record.modelStatus = 'skipped';
      if (!abort.signal.aborted) record.error = redact(cause instanceof Error ? cause.message : String(cause), provider.secrets || []);
    } finally {
      record.finishedAt = new Date().toISOString();
      if (record.result) {
        try { await this.reportFile(record.id); record.reportReady = true; }
        catch { record.error ||= '报告文件写入失败，可从历史记录重新下载。'; }
      }
      try { this.save(record); }
      catch { record.error ||= '对比结果的记录写入失败。'; }
      this.active = undefined;
    }
  }

  async stop(id: string) {
    const active = this.active;
    if (active?.record.id !== id) return;
    active.abort.abort();
    try { await active.stopCase?.(); }
    finally { await active.done; }
  }

  async image(id: string, name: VisualImage) {
    const record = this.records.get(id);
    if (!record || !imageNames.includes(name)) throw new Error('找不到指定的对比图片。');
    if ((name === 'difference' || name === 'heatmap') && legacyPixelWarning(record)) return null;
    const file = path.join(this.directory, id, name + '.png');
    if (!fs.existsSync(file)) return null;
    const preview = await sharp(file).resize(1600, 1600, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
    return 'data:image/png;base64,' + preview.toString('base64');
  }

  async reportFile(id: string) {
    const record = this.records.get(id);
    if (!record) throw new Error('找不到指定的对比记录。');
    if (activeStatuses.has(record.status)) throw new Error('请等待对比结束后再下载报告。');
    const directory = path.join(this.directory, id);
    const originalsOnly = Boolean(legacyPixelWarning(record));
    const originalReport = path.join(directory, record.status === 'failed' ? 'failed-report.html' : 'report.html');
    const file = originalsOnly ? path.join(directory, 'report-originals.html') : originalReport;
    if (fs.existsSync(file)) return file;
    if (!record.result && record.status !== 'failed' && !fs.existsSync(originalReport)) throw new Error('该对比记录暂无可下载的结果。');

    const readImage = async (name: VisualImage) => {
      try { return await fs.promises.readFile(path.join(directory, name + '.png')); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    };
    const [designPng, screenshotPng, diffPng, heatmapPng] = await Promise.all([
      readImage('design'), readImage('screenshot'),
      originalsOnly ? undefined : readImage('difference'), originalsOnly ? undefined : readImage('heatmap')
    ]);
    atomicWrite(file, renderVisualReport({ record, report: record.result, designPng, screenshotPng, diffPng, heatmapPng }));
    return file;
  }
}
