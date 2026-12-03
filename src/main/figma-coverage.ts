import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from './atomic-write';
import { fetchFigmaDesigns, figmaScope, type FigmaDesign } from './figma-catalog';
import { designFingerprint, matchExplorationScreen, type DesignFingerprint, type ExplorationScreen } from './figma-match';
import type { FigmaCoverageProgress } from '../shared/types';

const names = { pending: '未覆盖', covered: '已覆盖', review: '待确认', unavailable: '设计图不可用' };
type Target = Omit<FigmaDesign, 'texts' | 'overlay'> & { id: number; status: keyof typeof names; evidenceEvent?: number };
const manifest = 'coverage/targets.json';
const referenceImage = (id: number) => `coverage/design/${id}.png`;
const evidenceImage = (id: number) => `coverage/evidence/${id}.png`;

export class FigmaCoverage {
  private targets: Target[] = [];
  private fingerprints = new Map<number, DesignFingerprint>();
  constructor(private directory: string) {}

  async prepare(link: string, token: string, signal: AbortSignal) {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(240000)]);
    for (const folder of ['coverage/design', 'coverage/evidence', 'coverage/samples']) {
      await fs.promises.mkdir(path.join(this.directory, folder), { recursive: true });
    }
    try {
      await fetchFigmaDesigns(figmaScope(link), token, bounded, async ({ texts, overlay, ...design }, png) => {
        const id = this.targets.length + 1;
        let fingerprint: DesignFingerprint | undefined;
        if (png) {
          try { fingerprint = await designFingerprint(png, texts, overlay); }
          catch { /* Keep unreadable designs in the denominator. */ }
        }
        if (fingerprint && png) {
          await fs.promises.writeFile(path.join(this.directory, referenceImage(id)), png);
          this.fingerprints.set(id, fingerprint);
        }
        this.targets.push({ ...design, id, status: fingerprint ? 'pending' : 'unavailable' });
      });
      if (!this.targets.length) throw new Error('Figma 链接范围内未找到可用画板，请确认文件夹中有 Figma Design 文件和可见画板。');
      if (!this.fingerprints.size) throw new Error('Figma 清单中的设计图均无法导出，请检查画板的可见性和访问权限。');
    } catch (cause) {
      if (bounded.aborted && !signal.aborted) throw new Error('导入 Figma 清单超时，请稍后重试或选择范围较小的文件夹。');
      throw cause;
    } finally {
      if (this.targets.length) this.persist();
    }
  }

  progress(): FigmaCoverageProgress {
    const counts: FigmaCoverageProgress = { total: this.targets.length, covered: 0, review: 0, pending: 0, unavailable: 0 };
    for (const target of this.targets) counts[target.status]++;
    return counts;
  }

  async sample(screen: ExplorationScreen) {
    const file = path.join(this.directory, 'coverage/samples', `${screen.id}.png`);
    try {
      const image = await fs.promises.readFile(file);
      const matches = await matchExplorationScreen(image, screen, this.fingerprints);
      const changed: Target[] = [];
      if (matches.covered !== undefined) {
        const item = this.targets[matches.covered - 1];
        if (item.status !== 'covered') {
          await fs.promises.writeFile(path.join(this.directory, evidenceImage(item.id)), image);
          item.status = 'covered';
          item.evidenceEvent = screen.event;
          changed.push(item);
        }
      } else {
        for (const id of matches.review) {
          const item = this.targets[id - 1];
          if (item.status !== 'pending') continue;
          await fs.promises.writeFile(path.join(this.directory, evidenceImage(item.id)), image);
          item.status = 'review';
          item.evidenceEvent = screen.event;
          changed.push(item);
        }
      }
      return { progress: this.progress(), changed };
    } finally { await fs.promises.rm(file, { force: true }).catch(() => {}); }
  }

  persist() { atomicWrite(path.join(this.directory, manifest), JSON.stringify(this.targets, null, 2)); }
}

export function figmaCoverageReport(directory: string, escape: (value: unknown) => string) {
  const file = path.join(directory, manifest);
  if (!fs.existsSync(file)) return '';
  let targets: Target[];
  try { targets = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return '<p>无法读取 Figma 覆盖清单。</p>'; }
  if (!Array.isArray(targets) || !targets.length) return '';
  const image = (href: string, label: string) =>
    `<a href="${href}"><img loading="lazy" src="${href}" alt="${label}" width="80"></a>`;
  const items = targets.filter(target => Number.isSafeInteger(target.id) && target.id > 0).map(target => {
    const design = target.status !== 'unavailable' ? image(referenceImage(target.id), 'Figma 设计图') : '—';
    const evidence = target.evidenceEvent !== undefined ? image(evidenceImage(target.id), '设备截图') + `<br>事件 ${escape(target.evidenceEvent)}` : '—';
    const label = `${escape(target.name)}<br><small>${escape([target.fileName, target.pageName].filter(Boolean).join(' / '))}</small>`;
    let name = label;
    try {
      const href = figmaScope(target.link).link;
      name = `<a href="${escape(href)}">${label}</a>`;
    } catch { /* The local image is still available when the original link is missing. */ }
    return `<tr><td>${name}</td><td>${escape(names[target.status] || names.pending)}</td><td>${design}</td><td>${evidence}</td></tr>`;
  });
  return `<h2>Figma 覆盖清单</h2><table><thead><tr><th>画板</th><th>覆盖状态</th><th>设计图</th><th>设备证据</th></tr></thead><tbody>${items.join('')}</tbody></table>`;
}
