import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';

const directory = path.join(process.cwd(), '.test-data', `auto-scroll-${Date.now()}`);
fs.mkdirSync(directory, { recursive: true });
const outfile = path.join(directory, 'auto-scroll.mjs');
await build({ entryPoints: ['src/main/auto-scroll.ts'], outfile, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { actWithAutoScroll } = await import(pathToFileURL(outfile).href);

function pageFixture(start, end, targetPage) {
  let page = start;
  const directions = []; const clicks = [];
  const agent = {
    interface: { screenshotBase64: async () => String(page) },
    recordToReport: async () => {},
    aiScroll: async (prompt, options) => {
      assert.equal(prompt, undefined, 'scroll the page without locating the off-screen target');
      directions.push(options.direction);
      page = Math.max(0, Math.min(end, page + (options.direction === 'down' ? 1 : -1)));
    }
  };
  const action = async () => {
    if (page !== targetPage) throw new Error('ANDROIDER_TARGET_NOT_VISIBLE: missing');
    clicks.push(page);
  };
  const capture = async () => ({ nodes: [{ text: String(page), box: [0, 0, 100, 100] }], scrollAreas: [[0, 0, 1000, 1000]] });
  return { agent, action, capture, directions, clicks };
}

test('off-screen target is found by scrolling, then acted on exactly once', async () => {
  const f = pageFixture(0, 4, 2);
  await actWithAutoScroll(f.agent, '退出登录', f.action, () => {}, f.capture);
  assert.deepEqual(f.clicks, [2]);
  assert.deepEqual(f.directions, ['down', 'down']);
});

test('target above initial position can be found after reaching the bottom', async () => {
  const f = pageFixture(1, 2, 0);
  await actWithAutoScroll(f.agent, '顶部操作', f.action, () => {}, f.capture);
  assert.deepEqual(f.clicks, [0]);
  assert.deepEqual(f.directions, ['down', 'down', 'up', 'up']);
});

test('missing target stops at both boundaries instead of repeating forever', async () => {
  const f = pageFixture(0, 1, 4);
  await assert.rejects(actWithAutoScroll(f.agent, '不存在的按钮', f.action, () => {}, f.capture), /自动滚动查找已结束/);
  assert.deepEqual(f.clicks, []);
  assert.deepEqual(f.directions, ['down', 'down', 'up', 'up']);
});

test('no UI hierarchy still supports bounded search using screenshot changes', async () => {
  const f = pageFixture(0, 3, 1);
  await actWithAutoScroll(f.agent, '画布中的按钮', f.action, () => {}, async () => { throw new Error('no XML'); });
  assert.deepEqual(f.clicks, [1]);
});

test('non-scrollable pages and non-location failures never trigger scroll retries', async () => {
  const f = pageFixture(0, 1, 2);
  await assert.rejects(actWithAutoScroll(f.agent, '不存在的按钮', f.action, () => {}, async () => ({ nodes: [{ text: 'dialog' }], scrollAreas: [] })), /没有可滚动区域/);
  const error = new Error('ADB disconnected after input');
  await assert.rejects(actWithAutoScroll(f.agent, '输入框', async () => { throw error; }, () => {}, f.capture), cause => cause === error);
  const modelError = new Error('failed to locate element: AI call error: failed to call AI model service: timeout');
  await assert.rejects(actWithAutoScroll(f.agent, '按钮', async () => { throw modelError; }, () => {}, f.capture), cause => cause === modelError);
  assert.deepEqual(f.directions, []);
});

test('changing infinite lists are capped at six attempts per direction', async () => {
  let page = 0; let scrolls = 0;
  const agent = { recordToReport: async () => {}, aiScroll: async () => { page++; scrolls++; } };
  await assert.rejects(actWithAutoScroll(agent, '不存在的按钮', async () => { throw new Error('Element not found'); }, () => {}, async () => ({ nodes: [{ text: String(page) }] })), /自动滚动查找已结束/);
  assert.equal(scrolls, 12);
});
