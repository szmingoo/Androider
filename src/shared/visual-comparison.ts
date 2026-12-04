import type { VisualComparison } from './types';

const sizeKey = (size?: string) => size?.match(/^\s*(\d+)\s*[×x]\s*(\d+)\s*$/i)?.slice(1).join('x');

export function legacyPixelWarning(record: VisualComparison): string | undefined {
  const pixel = record.result?.pixel;
  if (pixel?.alignment) return;
  const design = sizeKey(record.designSize || record.result?.designSize || pixel?.designSize);
  const screenshot = sizeKey(record.screenshotSize || record.result?.screenshotSize || pixel?.screenshotSize);
  if (design && screenshot) {
    if (design !== screenshot) return '这条历史记录的画板与截图尺寸不同，旧版像素差异图和评分已隐藏。可查看两张原图。';
  } else if (pixel || record.differencePercent !== undefined) {
    return '这条历史记录缺少原图尺寸，旧版像素差异图和评分已隐藏。';
  }
}
