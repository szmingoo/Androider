import { downloadFigmaPng, figmaFileKey, figmaImageLinks, figmaNodeLink, figmaRequest, figmaUrl } from './figma';

type Scope = { link: string } & ({ folder: string } | { file: string; node?: string });
const isFolderId = (value: unknown): value is string => typeof value === 'string' && /^[a-z\d_-]{1,128}$/i.test(value);
const isFileKey = (value: unknown): value is string => typeof value === 'string' && /^[a-z\d]{1,128}$/i.test(value);

export function figmaScope(input: string): Scope {
  const url = figmaUrl(input);
  const file = figmaFileKey(url);
  const nodeValue = url.searchParams.get('node-id');
  const folder = url.pathname.match(/(?:^|\/)(?:folder|project)\/([a-z\d_-]+)(?:\/|$)/i)?.[1]
    || (url.pathname.startsWith('/files/') ? url.searchParams.get('folder-id') || url.searchParams.get('project-id') : '');
  url.hash = '';
  url.search = '';
  if (file) {
    const node = nodeValue?.replace(/-/g, ':');
    if (node && !/^\d+:\d+$/.test(node)) throw new Error('Figma 链接中的节点 ID 无效。');
    return { link: node ? figmaNodeLink(file, node) : url.href, file, node };
  }
  if (isFolderId(folder)) {
    // Preserve file-browser links, which carry the parent team in their path.
    if (!/\/(?:folder|project)\//.test(url.pathname)) url.searchParams.set('folder-id', folder);
    return { link: url.href, folder };
  }
  throw new Error('请打开 Figma 文件夹或设计文件，从「分享」复制链接。');
}

interface FigmaNode {
  type: string; id: string; name?: string; visible?: boolean; characters?: string;
  children?: FigmaNode[]; interactions?: { actions?: { navigation?: string; destinationId?: string }[] }[];
}
interface FigmaDocument {
  name: string; editorType?: string; version?: string; document?: FigmaNode;
}
export interface FigmaDesign {
  name: string; fileName: string; pageName: string; link: string; texts: string[]; overlay: boolean;
}
type CatalogFrame = FigmaDesign & { nodeId: string };
const cleanName = (value: string | undefined, fallback: string) => value?.trim().slice(0, 240) || fallback;
const isDesignFile = (editorType?: string) => !editorType || ['figma', 'dev'].includes(editorType);
const overlayName = /dialog|popup|pop[ -]?up|modal|overlay|bottom[ -]?sheet|弹窗|弹框|对话框|弹层|浮层|确认框|底部弹/i;

export function framesInDocument(root: FigmaNode, file: string, fileName: string, selection?: string): CatalogFrame[] {
  const frames: CatalogFrame[] = [], overlays = new Set<string>();
  function findOverlays(node: FigmaNode) {
    for (const interaction of node.interactions || []) {
      for (const action of interaction.actions || []) if (action.destinationId && action.navigation === 'OVERLAY') overlays.add(action.destinationId);
    }
    for (const child of node.children || []) findOverlays(child);
  }
  findOverlays(root);
  function visit(node: FigmaNode, pageName: string, inScope: boolean) {
    if (node.visible === false) return;
    if (node.type === 'CANVAS') pageName = cleanName(node.name, '设计页面');
    if (inScope && node.type === 'FRAME') {
      if (!/^\d+:\d+$/.test(node.id)) return;
      const texts = new Set<string>();
      function collectText(child: FigmaNode) {
        if (child.visible === false || texts.size >= 100) return;
        if (child.type === 'TEXT' && child.characters?.trim()) texts.add(child.characters.trim().slice(0, 180));
        for (const item of child.children || []) collectText(item);
      }
      collectText(node);
      const name = cleanName(node.name, '未命名画板');
      frames.push({ nodeId: node.id, name, fileName, pageName, link: figmaNodeLink(file, node.id), texts: [...texts], overlay: overlays.has(node.id) || overlayName.test(name) });
      return;
    }
    if (inScope && !['DOCUMENT', 'CANVAS', 'SECTION', 'GROUP'].includes(node.type)) return;
    for (const child of node.children || []) visit(child, pageName, inScope || child.id === selection);
  }
  visit(root, '', !selection || root.id === selection);
  return frames;
}

async function folderFiles(root: string, token: string, signal: AbortSignal) {
  const files = new Set<string>();
  const visited = new Set<string>();
  const remaining = [root];
  while (remaining.length) {
    signal.throwIfAborted();
    const folder = remaining.pop()!;
    if (visited.has(folder)) continue;
    visited.add(folder);
    const [entries, subfolders] = await Promise.all([
      figmaRequest<{ files: { key: string; editor_type?: string }[] }>(`/v2/folders/${folder}/files`, token, {}, signal),
      figmaRequest<{ folders: { id: string }[] }>(`/v2/folders/${folder}/folders`, token, {}, signal)
    ]);
    if (!Array.isArray(entries.files) || !Array.isArray(subfolders.folders)) throw new Error('Figma 返回的文件夹清单格式不完整。');
    for (const file of entries.files) if (isFileKey(file.key) && isDesignFile(file.editor_type)) files.add(file.key);
    for (const item of subfolders.folders) if (isFolderId(item.id)) remaining.push(item.id);
  }
  return [...files];
}

// Share links can target a folder, a whole file, or a specific page, section or frame.
export async function fetchFigmaDesigns(scope: Scope, token: string, signal: AbortSignal, add: (design: FigmaDesign, png?: Buffer) => Promise<void>) {
  const fileKeys = 'folder' in scope ? await folderFiles(scope.folder, token, signal) : [scope.file];
  for (const file of fileKeys) {
    signal.throwIfAborted();
    const data = await figmaRequest<FigmaDocument>(`/v1/files/${file}`, token, {}, signal);
    if (!data.document || !isDesignFile(data.editorType)) continue;
    const frames = framesInDocument(data.document, file, cleanName(data.name, '未命名文件'), 'file' in scope ? scope.node : undefined);
    for (let start = 0; start < frames.length; start += 50) {
      const group = frames.slice(start, start + 50);
      const exported = await figmaImageLinks(file, group.map(frame => frame.nodeId), token, '1', signal, data.version);
      for (let offset = 0; offset < group.length; offset += 4) {
        const downloads = await Promise.all(group.slice(offset, offset + 4).map(async ({ nodeId, ...design }) => {
          signal.throwIfAborted();
          const link = exported[nodeId];
          if (link) {
            try { return { design, png: await downloadFigmaPng(link, signal) }; }
            catch { signal.throwIfAborted(); }
          }
          return { design };
        }));
        for (const { design, png } of downloads) {
          signal.throwIfAborted();
          await add(design, png);
        }
      }
    }
  }
}
