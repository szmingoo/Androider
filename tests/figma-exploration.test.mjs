import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import sharp from 'sharp';

const root = path.resolve('.test-data', 'figma-coverage-' + Date.now());
fs.mkdirSync(root, { recursive: true });
const entry = path.join(root, 'entry.ts');
fs.writeFileSync(entry, `export * from '../../src/main/figma-catalog'; export * from '../../src/main/figma-match'; export * from '../../src/main/stability';`);
const bundle = path.join(root, 'test.mjs');
await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { figmaScope, framesInDocument, designFingerprint, matchExplorationScreen, StabilityRunner } = await import(pathToFileURL(bundle));
const teamLink = 'https://www.figma.com/files/team/123/folder/456/Android';
const designLink = 'https://www.figma.com/design/AoVDistdrhXA8kBO8tPMxP/Spirit?node-id=0-1&t=l9Vazp2LOKnELu0e-1';
const textNode = (id, characters) => ({ id, type: 'TEXT', characters });
const frame = (id, name, text) => ({ id, type: 'FRAME', name, children: [textNode(id + '0', text)] });
const document = { id: '0:0', type: 'DOCUMENT', children: [
  { id: '0:1', name: 'Android', type: 'CANVAS', children: [
    { id: '1:1', type: 'SECTION', children: [frame('1:2', '登录', '账号登录'), frame('1:3', '退出弹窗', '退出登录')] },
    { id: '2:1', type: 'COMPONENT', children: [frame('2:2', '组件内部', '仅供组件使用')] },
    { ...frame('3:1', '隐藏草案', '草案'), visible: false }
  ]}, { id: '0:2', name: 'Other', type: 'CANVAS', children: [frame('4:1', '另一个设计页', '应用设置')] }
]};
const artwork = (primary, secondary) => sharp({ create: { width: 200, height: 360, channels: 3, background: '#ffffff' } })
  .composite([{ input: Buffer.from(`<svg width="200" height="360"><rect x="20" y="30" width="160" height="90" fill="${primary}"/><rect x="40" y="170" width="120" height="110" fill="${secondary}"/></svg>`) }])
  .png().toBuffer();
const login = await artwork('#3333dd', '#111199');
const exit = await artwork('#ef9933', '#ffcc22');

test('shared Figma folder and design-page links resolve to the intended visible frames', () => {
  assert.equal(figmaScope(teamLink).folder, '456');
  assert.equal(figmaScope('https://www.figma.com/files/team/123?project-id=456').folder, '456');
  assert.equal(figmaScope(designLink).node, '0:1');
  assert.throws(() => figmaScope('https://www.figma.com.evil.test/folder/456'));
  const frames = framesInDocument(document, 'AndroidFile', 'Demo', figmaScope(designLink).node);
  assert.deepEqual(frames.map(item => [item.nodeId, item.overlay, item.texts[0]]), [['1:2', false, '账号登录'], ['1:3', true, '退出登录']]);
});

test('screenshot and text can confirm a target while duplicate designs require review', async () => {
  const screen = { id: 1, event: 4, texts: ['账号登录'], regions: [] };
  const one = await designFingerprint(login, ['账号登录'], false);
  const two = await designFingerprint(exit, ['退出登录'], true);
  assert.equal((await matchExplorationScreen(login, screen, new Map([[1, one], [2, two]]))).covered, 1);
  const duplicates = await matchExplorationScreen(login, screen, new Map([[1, one], [2, one]]));
  assert.equal(duplicates.covered, undefined);
  assert.deepEqual(duplicates.review, [1, 2]);
  const conflictingText = await matchExplorationScreen(login, { ...screen, texts: ['另一个页面'] }, new Map([[1, one]]));
  assert.equal(conflictingText.covered, undefined);
});

test('folder import recurses, batches exports, and completes with local evidence', async t => {
  const images = new Map([['1:2', login], ['1:3', exit]]);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input);
    requests.push(url.pathname);
    if (url.hostname === 'figma-alpha-api.s3.us-west-2.amazonaws.com') {
      assert.equal(init.headers, undefined);
      return new Response(images.get(url.pathname.slice(1)));
    }
    assert.equal(init.headers['X-Figma-Token'], 'fixture-secret-token');
    if (url.pathname === '/v2/folders/456/folders') return Response.json({ folders: [{ id: '789' }] });
    if (url.pathname === '/v2/folders/789/folders') return Response.json({ folders: [] });
    if (url.pathname === '/v2/folders/456/files') return Response.json({ files: [{ key: 'IgnoredFigjam', editor_type: 'figjam' }] });
    if (url.pathname === '/v2/folders/789/files') return Response.json({ files: [{ key: 'AndroidFile', editor_type: 'figma' }] });
    if (url.pathname === '/v1/files/AndroidFile') return Response.json({ name: 'Demo', version: '42', document: { ...document, children: document.children.slice(0, 1) } });
    if (url.pathname === '/v1/images/AndroidFile') {
      assert.equal(url.searchParams.get('ids'), '1:2,1:3');
      assert.equal(url.searchParams.get('version'), '42');
      return Response.json({ images: Object.fromEntries([...images.keys()].map(id => [id, 'https://figma-alpha-api.s3.us-west-2.amazonaws.com/' + id])) });
    }
    throw Error('Unexpected request ' + url.pathname);
  });
  const worker = path.join(root, 'engine.cjs'), fixture = path.join(root, 'evidence');
  fs.mkdirSync(fixture); fs.writeFileSync(path.join(fixture, '1.png'), login); fs.writeFileSync(path.join(fixture, '2.png'), exit);
  fs.writeFileSync(worker, `
const fs = require('fs'), path = require('path');
const config = JSON.parse(fs.readFileSync(process.argv[2]));
const emit = event => console.log('@@ANDROIDER@@'+JSON.stringify(event));
emit({phase:'running'});
emit({observedScreens:1, eventsWithoutNewScreen:100, endReason:'coverage'});
for (let id=1; id<=2; id++) {
  console.log('Sending monkeyEvent ('+id+' / 100)');
  fs.copyFileSync(path.join(${JSON.stringify(fixture)},id+'.png'), path.join(config.directory,'coverage/samples',id+'.png'));
  emit({screen:{id,event:id,texts:[id===1?'账号登录':'退出登录'],regions:[]}});
}
const timer=setInterval(()=>{
  if (!fs.existsSync(path.join(config.directory,'FIGMA_COMPLETE'))) return;
  clearInterval(timer);
  emit({observedScreens:2,eventsWithoutNewScreen:0,endReason:'figma'});
  emit({phase:'finished',exitCode:0});
},10);
`);
  fs.writeFileSync(path.join(root, 'python.exe'), '');
  const runner = new StabilityRunner(root, 'adb', root, worker, () => {}, { command: async () => '', launch: file => spawn(process.execPath, [worker, file], { windowsHide: true }) });
  const device = { id: 'fixture', label: 'MuMu Fixture', state: 'device' };
  const options = { exploratory: true, figmaLink: teamLink, minutes: 1, throttleMs: 300, maxEvents: 100, monitorPerformance: false, login: { username: 'tester', password: 'secret' } };
  assert.throws(() => runner.start(device, 'com.demo.fixture', options), /Figma 连接配置/);
  const started = runner.start(device, 'com.demo.fixture', options, 'fixture-secret-token');
  const deadline = Date.now() + 5000;
  while (runner.active && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 35));
  const result = runner.read(started.id);
  assert.equal(result.status, 'completed', result.logs.join('\n'));
  assert.equal(result.endReason, 'figma');
  assert.deepEqual(result.figmaCoverage, { total: 2, covered: 2, review: 0, pending: 0, unavailable: 0 });
  assert(requests.includes('/v2/folders/789/files'));
  const folder = runner.folder(started.id);
  assert(fs.existsSync(path.join(folder, 'coverage/evidence/2.png')));
  assert.match(fs.readFileSync(runner.reportFile(started.id), 'utf8'), /Figma 覆盖清单/);
  assert(!fs.readFileSync(path.join(folder, 'engine.json'), 'utf8').includes('fixture-secret-token'));
});
