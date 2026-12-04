export function figmaUrl(value: string) {
  if (typeof value !== 'string' || value.length > 2000) throw new Error('请输入有效的 Figma 链接。');
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new Error('请输入有效的 Figma 链接。'); }
  if (url.protocol !== 'https:' || !['www.figma.com', 'figma.com'].includes(url.hostname) || url.port || url.username || url.password) {
    throw new Error('请输入 figma.com 的 HTTPS 链接。');
  }
  return url;
}

export function figmaFileKey(url: URL) {
  return url.pathname.match(/^\/(?:design|file|proto)\/([a-zA-Z0-9]+)(?:\/|$)/)?.[1];
}

export function figmaNodeLink(fileKey: string, nodeId: string) {
  const link = new URL(`https://www.figma.com/design/${fileKey}`);
  link.searchParams.set('node-id', nodeId);
  return link.href;
}

export function figmaFrame(value: string) {
  const url = figmaUrl(value);
  const fileKey = figmaFileKey(url);
  if (!fileKey) throw new Error('请输入 Figma 画板链接。');
  const nodeId = url.searchParams.get('node-id')?.replace(/-/g, ':');
  if (!nodeId || !/^\d+:\d+$/.test(nodeId)) throw new Error('链接缺少画板节点，请在 Figma 选中画板并复制链接。');
  return { link: figmaNodeLink(fileKey, nodeId), fileKey, nodeId };
}

export function validateFigmaToken(value: string) {
  if (typeof value !== 'string' || value.length > 512 || /[^\x21-\x7E]/.test(value.trim())) throw new Error('Figma 访问令牌格式无效。');
  return value.trim();
}

export async function figmaRequest<T>(pathname: string, value: string, query: Record<string, string> = {}, signal?: AbortSignal): Promise<T> {
  const token = validateFigmaToken(value);
  if (!token) throw new Error('请先配置 Figma 访问令牌。');
  const endpoint = new URL('https://api.figma.com');
  endpoint.pathname = pathname;
  endpoint.search = new URLSearchParams(query).toString();
  const timeout = AbortSignal.timeout(45000);
  const response = await fetch(endpoint, { headers: { 'X-Figma-Token': token }, redirect: 'error', signal: signal ? AbortSignal.any([timeout, signal]) : timeout });
  if (!response.ok) {
    if ([401, 403].includes(response.status)) throw new Error(`Figma 拒绝访问，请检查令牌、${pathname.startsWith('/v2/folders/') ? 'folders:read 权限和文件夹访问权限' : 'file_content:read 权限和文件访问权限'}。`);
    if (response.status === 404) throw new Error('未找到 Figma 文件夹、文件或画板，请检查链接及访问权限。');
    if (response.status === 429) throw new Error('Figma 接口请求过于频繁，请稍后重试。');
    throw new Error(`Figma 请求失败（HTTP ${response.status}）。`);
  }
  return response.json() as Promise<T>;
}

export async function figmaImageLinks(fileKey: string, ids: string[], token: string, scale: '1' | '2', signal?: AbortSignal, version?: string, useAbsoluteBounds = false) {
  const { images } = await figmaRequest<{ images?: Record<string, string | null> }>(
    `/v1/images/${encodeURIComponent(fileKey)}`, token, { ids: ids.join(','), format: 'png', scale,
      ...(version ? { version } : {}), ...(useAbsoluteBounds ? { use_absolute_bounds: 'true' } : {}) }, signal
  );
  return images || {};
}

export async function downloadFigmaPng(imageUrl: string, signal?: AbortSignal): Promise<Buffer> {
  const image = new URL(imageUrl);
  const figmaHosts = /(^|\.)(figma\.com|figmausercontent\.com)$/;
  const figmaStorage = /^figma-[a-z\d-]+\.s3(?:[.-][a-z\d-]+)?\.amazonaws\.com$/;
  if (image.protocol !== 'https:' || image.port || image.username || image.password ||
      (!figmaHosts.test(image.hostname) && !figmaStorage.test(image.hostname))) throw new Error('Figma 返回的图片地址不受支持。');
  const timeout = AbortSignal.timeout(45000);
  const exported = await fetch(image, { redirect: 'error', signal: signal ? AbortSignal.any([timeout, signal]) : timeout });
  if (!exported.ok || !exported.body) throw new Error(`无法下载 Figma 画板（HTTP ${exported.status}）。`);
  const limit = 32 * 1024 * 1024;
  if (Number(exported.headers.get('content-length')) > limit) {
    await exported.body.cancel();
    throw new Error('画板图片超过 32 MB。');
  }
  const reader = exported.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new Error('画板图片超过 32 MB。');
    }
    chunks.push(value);
  }
  const buffer = Buffer.concat(chunks, size);
  if (!buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error('Figma 返回的数据不是 PNG 图片。');
  return buffer;
}

export async function figmaPng(frame: ReturnType<typeof figmaFrame>, token: string, signal?: AbortSignal, options?: { version?: string; useAbsoluteBounds?: boolean }): Promise<Buffer> {
  const images = await figmaImageLinks(frame.fileKey, [frame.nodeId], token, '2', signal, options?.version, options?.useAbsoluteBounds);
  const url = images[frame.nodeId];
  if (!url) throw new Error('Figma 未生成此节点的图片，请确认链接指向可见画板。');
  return downloadFigmaPng(url, signal);
}
