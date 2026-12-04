import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import Module from 'node:module';
import { buildSync } from 'esbuild';
import sharp from 'sharp';

const bundle = buildSync({ entryPoints: ['src/main/visual-analysis.ts'], bundle: true, packages: 'external', platform: 'node', format: 'cjs', write: false });
const bundlePath = path.resolve('visual-alignment-test.cjs');
const compiled = new Module(bundlePath);
compiled.paths = Module._nodeModulePaths(process.cwd());
compiled._compile(bundle.outputFiles[0].text, bundlePath);
const { comparePixels, compareViews } = compiled.exports;

const board = (width, height, nodes = []) => ({ name: 'Fixture', width, height, version: 'v1', nodes, truncated: false });
function image(width, height, rowColor = () => 255) {
  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) data.fill(rowColor(y), y * width * 3, (y + 1) * width * 3);
  return sharp(data, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

test('matches a verified app window and excludes pixels outside it from both scores', async () => {
  const root = { id: 'root', name: 'Frame', width: 16, height: 16, x: 0, y: 0, parentId: null };
  const button = { id: 'button', name: 'Button', width: 8, height: 8, x: 0, y: 0, parentId: 'root', characters: 'Continue' };
  const info = board(16, 16, [root, button]);
  const design = await image(16, 16);
  const screen = await image(32, 48, y => y < 8 || y >= 40 ? 0 : 255);
  const result = await comparePixels(design, screen, info, { appBounds: [0, 8, 32, 40] });
  assert.equal(result.alignment.mode, 'app-window');
  assert.equal(result.comparedPixels, 256);
  assert.equal(result.diffPercent, 0);
  assert.equal(result.ssim, 1);
  assert.equal(result.regions.find(region => region.kind === 'component').compared, 64);
  const controls = { nodes: [{ text: 'Continue', description: '', resource: 'continue', kind: 'Button', box: [0, 167, 500, 500] }] };
  const measurements = compareViews(info, controls, result.alignment).measurements;
  assert.equal(measurements.find(item => item.property === '纵向位置').delta, '');
});

test('removes verified screen edges on both images when the whole views have matching proportions', async () => {
  const design = await image(20, 20);
  const screen = await image(20, 20, y => y === 0 || y === 19 ? 0 : 255);
  const result = await comparePixels(design, screen, board(20, 20), { appBounds: [0, 1, 20, 19] });
  assert.equal(result.alignment.mode, 'screen');
  assert.equal(result.alignment.designCoverage, 90);
  assert.equal(result.alignment.screenshotCoverage, 90);
  assert.equal(result.comparedPixels, 360);
  assert.equal(result.diffPercent, 0);
});

test('only scores the overlapping rows after equal-width alignment', async () => {
  const design = await image(100, 100);
  const screen = await image(100, 101, y => y >= 100 ? 0 : 255);
  const result = await comparePixels(design, screen, board(100, 100));
  assert.equal(result.comparedPixels, 10_000);
  assert.equal(result.diffPercent, 0);
  assert.equal(result.regions.reduce((count, region) => count + region.compared, 0), 10_000);
});

test('withholds scores for mismatched proportions or an unverified page state', async () => {
  const design = await image(20, 30);
  const mismatched = await image(20, 40);
  for (const result of [await comparePixels(design, mismatched, board(20, 30)),
    await comparePixels(design, design, board(20, 30), { ineligibleReason: 'Wrong foreground app' })]) {
    assert.equal(result.alignment.mode, 'unavailable');
    assert.equal(result.diffPercent, null);
    assert.equal(result.ssim, null);
    assert.equal(result.image, undefined);
  }
});
