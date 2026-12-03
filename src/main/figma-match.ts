import sharp from 'sharp';

export interface ExplorationScreen {
  id: number; event: number; texts: string[]; regions: number[][];
}
export interface DesignFingerprint {
  aspect: number; image: Uint8Array; text: string[]; overlay: boolean; detailed: boolean;
}
type Raster = { data: Buffer; width: number; height: number };
type Box = [number, number, number, number];
const side = 44;
const genericLabels = new Set(['确定', '取消', '返回', '关闭', '完成', '确认', '继续', 'ok', 'cancel', 'close', 'back', 'done', 'confirm', 'next']);
function normalizeTexts(values: string[]) {
  return [...new Set(values.map(value => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''))
    .filter(value => value.length >= 2 && /\p{L}/u.test(value) && !genericLabels.has(value)))];
}
async function raster(image: Buffer) {
  const source = sharp(image, { limitInputPixels: 32 * 1024 * 1024 });
  const { width, height, format } = await source.metadata();
  if (format !== 'png' || !width || !height) throw new Error('截图或设计图不是有效的 PNG。');
  const { data, info } = await source.flatten({ background: '#ffffff' }).toColourspace('srgb')
    .resize(640, 640, { fit: 'inside', withoutEnlargement: true }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { image: { data, width: info.width, height: info.height }, width, height };
}
function sample({ data, width, height }: Raster, [left, top, right, bottom]: Box) {
  const pixels = new Uint8Array(side * side * 3);
  let offset = 0;
  for (let y = 0; y < side; y++) {
    const row = Math.min(height - 1, Math.floor(top + (y + 0.5) * (bottom - top) / side)) * width;
    for (let x = 0; x < side; x++) {
      const pixel = 3 * (row + Math.min(width - 1, Math.floor(left + (x + 0.5) * (right - left) / side)));
      pixels[offset++] = data[pixel];
      pixels[offset++] = data[pixel + 1];
      pixels[offset++] = data[pixel + 2];
    }
  }
  return pixels;
}

export async function designFingerprint(png: Buffer, labels: string[], overlay: boolean): Promise<DesignFingerprint> {
  const { image, width, height } = await raster(png);
  const pixels = sample(image, [0, 0, image.width, image.height]);
  let edges = 0;
  for (let i = 3; i < pixels.length; i += 3) {
    if (i % (3 * side) && pixelDifference(pixels, i, pixels, i - 3) >= 28) edges++;
  }
  return { aspect: width / height, image: pixels, text: normalizeTexts(labels), overlay, detailed: edges >= 12 };
}

function screenshotCrops(width: number, height: number, aspect: number, overlay: boolean, regions: number[][]): Box[] {
  const crops: Box[] = [];
  const add = (box: Box) => {
    if (box[0] >= 0 && box[1] >= 0 && box[2] <= width + 0.01 && box[3] <= height + 0.01) crops.push(box);
  };
  const fullAspect = width / height;
  if (Math.abs(fullAspect / aspect - 1) < 0.045) add([0, 0, width, height]);
  const fittedHeight = width / aspect;
  if (fittedHeight <= height && fittedHeight >= height * 0.77) {
    const room = height - fittedHeight;
    for (const offset of [0, 0.25, 0.5, 0.75, 1]) add([0, room * offset, width, room * offset + fittedHeight]);
  }
  const fittedWidth = height * aspect;
  if (fittedWidth <= width && fittedWidth >= width * 0.85) add([(width - fittedWidth) / 2, 0, (width + fittedWidth) / 2, height]);

  if (overlay || aspect > fullAspect * 1.3) {
    for (const [left, top, right, bottom] of regions) {
      if (![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top) continue;
      const regionAspect = ((right - left) * width) / ((bottom - top) * height);
      if (Math.abs(regionAspect / aspect - 1) <= 0.23) add([left * width, top * height, right * width, bottom * height]);
    }
    for (const ratio of [0.6, 0.72, 0.84, 0.92, 1]) {
      const cropWidth = width * ratio, cropHeight = cropWidth / aspect;
      if (cropHeight > height * 0.88 || cropHeight < height * 0.08) continue;
      const left = (width - cropWidth) / 2;
      for (const placement of [0.45, 0.5, 0.55, 0.94, 1]) {
        const top = (height - cropHeight) * placement;
        add([left, top, left + cropWidth, top + cropHeight]);
      }
    }
  }
  return crops;
}

function pixelDifference(one: Uint8Array, i: number, two: Uint8Array, j: number) {
  return Math.max(Math.abs(one[i] - two[j]), Math.abs(one[i + 1] - two[j + 1]), Math.abs(one[i + 2] - two[j + 2]));
}
function similarity(reference: Uint8Array, actual: Uint8Array) {
  let colorError = 0, edgeError = 0, edgeWeight = 0;
  for (let i = 0; i < reference.length; i += 3) {
    colorError += pixelDifference(reference, i, actual, i);
    for (let direction = 0; direction < 2; direction++) {
      const stride = direction === 0 ? 3 : side * 3;
      if (direction === 0 ? i % (side * 3) === 0 : i < stride) continue;
      const prev = i - stride;
      const one = pixelDifference(reference, i, reference, prev);
      const two = pixelDifference(actual, i, actual, prev);
      edgeWeight += Math.max(one, two);
      edgeError += Math.abs(one - two);
    }
  }
  return 1 - 0.65 * colorError / (side * side * 255) - 0.35 * (edgeWeight ? edgeError / edgeWeight : 0);
}

export async function matchExplorationScreen(png: Buffer, screen: ExplorationScreen, references: Map<number, DesignFingerprint>) {
  const { image, width, height } = await raster(png);
  const labels = new Set(normalizeTexts(screen.texts));
  const regions = screen.regions.map(([x1, y1, x2, y2]) => [x1 / width, y1 / height, x2 / width, y2 / height]);
  const candidates = new Map<string, Uint8Array[]>();
  const ranks: { id: number; score: number; visual: number; confirmed: boolean }[] = [];
  const frequency = new Map<string, number>();
  for (const reference of references.values()) {
    for (const label of reference.text) frequency.set(label, (frequency.get(label) || 0) + 1);
  }
  for (const [id, reference] of references) {
    const aspect = Math.round(reference.aspect * 100) / 100;
    if (!aspect || !Number.isFinite(aspect)) continue;
    const key = aspect + (reference.overlay ? ':overlay' : '');
    let samples = candidates.get(key);
    if (!samples) {
      samples = screenshotCrops(image.width, image.height, aspect, reference.overlay, regions).map(box => sample(image, box));
      candidates.set(key, samples);
    }
    const visual = samples.reduce((best, actual) => Math.max(best, similarity(reference.image, actual)), 0);
    const matched = reference.text.filter(text => labels.has(text));
    const textHits = matched.length;
    const distinctive = matched.some(text => frequency.get(text) === 1 && text.length >= 4);
    const textConflict = reference.text.length > 0 && labels.size > 0 && !textHits;
    if (visual < 0.75) continue;
    ranks.push({
      id, visual,
      score: visual + (textHits ? 0.025 + 0.045 * Math.min(1, textHits / reference.text.length) : 0)
        + (distinctive ? 0.06 : 0) - (textConflict ? 0.055 : 0),
      confirmed: !textConflict && (textHits > 0 ? visual >= 0.89 : visual >= 0.96 && reference.detailed)
    });
  }
  ranks.sort((one, two) => two.score - one.score);
  const best = ranks[0];
  if (!best) return { review: [] };
  const ambiguity = ranks.filter(item => best.score - item.score < 0.04);
  if (best.confirmed && ambiguity.length === 1) return { covered: best.id, review: [] };
  return { review: ambiguity.filter(item => item.visual >= 0.82).map(item => item.id) };
}
