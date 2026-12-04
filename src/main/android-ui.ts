import { execFile } from 'node:child_process';
import { adbCommand, screenshot } from './adb';

export interface UiNode { id: number; text: string; description: string; resource: string; kind: string; box: number[]; clickable?: boolean; enabled?: boolean }
export interface UiSnapshot { nodes: UiNode[]; scrollAreas?: number[][]; appBounds?: number[]; appPackage?: string }
const decode = (value: string) => value.replace(/&(?:#x([\da-f]+)|#(\d+)|(amp|quot|apos|lt|gt));/gi, (_, hex, decimal, name) => {
  if (hex || decimal) { const code = parseInt(hex || decimal, hex ? 16 : 10); return code <= 0x10ffff ? String.fromCodePoint(code) : ''; }
  return ({ amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' } as Record<string, string>)[name];
});

export function parseUiSnapshot(xml: string, screenSize?: { width: number; height: number }, packageName?: string): UiSnapshot {
  const items = [...xml.matchAll(/<node\b([^>]*?)\/?\s*>/g)].map(match => {
    const attributes = Object.fromEntries([...match[1].matchAll(/([\w-]+)="([^"]*)"/g)].map(attribute => [attribute[1], decode(attribute[2])]));
    const box = [...(attributes.bounds || '').matchAll(/-?\d+/g)].map(match => Number(match[0]));
    return { attributes, box };
  }).filter(item => item.box.length === 4 && item.box[2] > item.box[0] && item.box[3] > item.box[1]);
  const width = screenSize?.width || Math.max(0, ...items.map(item => item.box[2]));
  const height = screenSize?.height || Math.max(0, ...items.map(item => item.box[3]));
  if (!width || !height) return { nodes: [] };
  const visible = items.filter(({ attributes, box }) => attributes['visible-to-user'] !== 'false' && box[0] < width && box[1] < height && box[2] > 0 && box[3] > 0);
  const normalize = (box: number[]) => box.map((value, i) => Math.max(0, Math.min(1000, Math.round(value * 1000 / (i % 2 ? height : width)))));
  const root = items[0];
  const appBounds = packageName && root?.attributes.package === packageName && root.box[0] >= 0 && root.box[1] >= 0 && root.box[2] <= width && root.box[3] <= height ? root.box : undefined;
  return { appBounds, appPackage: packageName ? root?.attributes.package : undefined, scrollAreas: visible.filter(({ attributes }) => attributes.scrollable === 'true' && attributes.enabled !== 'false').map(({ box }) => normalize(box)), nodes: visible.filter(({ attributes }) => attributes.text || attributes['content-desc'] || attributes.clickable === 'true' || /EditText|Button/.test(attributes.class || '')).slice(0, 250).map(({ attributes, box }, index) => ({
    id: index + 1, text: (attributes.text || '').slice(0, 600),
    description: (attributes['content-desc'] || (attributes.clickable === 'true' && !attributes.text ? visible.filter(child => child.box[0] >= box[0] && child.box[1] >= box[1] && child.box[2] <= box[2] && child.box[3] <= box[3]).map(child => child.attributes.text).filter(Boolean).join(' · ') : '')).slice(0, 600),
    resource: attributes['resource-id'] || '', kind: attributes.class || '',
    box: normalize(box), clickable: attributes.clickable === 'true', enabled: attributes.enabled !== 'false'
  })) };
}

export async function captureUiSnapshot(adbPath: string, deviceId: string, options?: { screenSize: { width: number; height: number }; packageName: string }): Promise<UiSnapshot> {
  // Some MuMu builds return 139 after a successful dump. Accept only an explicit
  // success marker, then read and validate the fresh XML instead of trusting exit.
  const remote = '/sdcard/androider-ui.xml';
  await new Promise<void>((resolve, reject) => execFile(adbPath, ['-s', deviceId, 'shell', 'uiautomator', 'dump', '--compressed', remote], { windowsHide: true, timeout: 12000, maxBuffer: 1024 * 1024, encoding: 'utf8' }, (error, stdout) => {
    if (stdout.includes(`dumped to: ${remote}`)) resolve();
    else reject(new Error(error?.message || 'Android 未返回控件信息。'));
  }));
  const [xml, png] = await Promise.all([adbCommand(adbPath, ['-s', deviceId, 'exec-out', 'cat', remote]), options ? undefined : screenshot(adbPath, deviceId)]);
  if (!xml.includes('<hierarchy')) throw new Error('Android 控件信息无效。');
  const size = options?.screenSize || (png && { width: png.readUInt32BE(16), height: png.readUInt32BE(20) });
  return parseUiSnapshot(xml, size, options?.packageName);
}
