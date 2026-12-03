import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
const root = path.join(process.cwd(), '.test-data', `rules-${Date.now()}`);
fs.mkdirSync(root, { recursive: true });
const bundle = path.join(root, 'rules.mjs');
await build({ entryPoints: ['src/main/stability-rules.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { StabilityRules } = await import(pathToFileURL(bundle).href);
test('fresh install has no scripts; per-APK scripts persist independently across runtime replacement', () => {
  const rules = new StabilityRules(root);
  assert.equal(rules.read('com.app.alpha'), undefined);
  const alpha = { name: 'alpha_login.py', content: 'alpha login script' }, beta = { name: 'beta_rules.py', content: 'beta rules script' };
  rules.save('com.app.alpha', alpha); rules.save('com.app.beta', beta);
  const upgraded = new StabilityRules(root);
  assert.deepEqual(upgraded.read('com.app.alpha'), alpha); assert.deepEqual(upgraded.read('com.app.beta'), beta);
  upgraded.save('com.app.alpha', { name: 'alpha_new.py', content: 'replacement' });
  assert.equal(rules.read('com.app.alpha').name, 'alpha_new.py'); assert.deepEqual(rules.read('com.app.beta'), beta);
  upgraded.save('com.app.alpha', null); assert.equal(new StabilityRules(root).read('com.app.alpha'), null);
  assert.throws(() => rules.save('../outside', alpha), /包名/);
  assert.throws(() => rules.save('com.app.alpha', { name: 'bad.py', content: '' }), /规则脚本/);
});

test('saved library retains replaced scripts and applies any selection without changing another APK default', () => {
  const dataPath = path.join(root, 'selection'), rules = new StabilityRules(dataPath);
  const original = { name: 'login.py', content: 'original rules' }, replacement = { name: 'login.py', content: 'new rules' };
  rules.save('com.app.alpha', original);
  const originalEntry = rules.list()[0];
  rules.save('com.app.alpha', replacement);
  assert.equal(rules.list().length, 2, 'same filename with different content remains separately selectable');
  assert.ok(rules.list().every(item => !('content' in item) && !('script' in item)), 'picker metadata excludes source contents');
  assert.deepEqual(rules.apply('com.app.beta', originalEntry.id), original);
  assert.deepEqual(rules.read('com.app.alpha'), replacement);
  const upgraded = new StabilityRules(dataPath);
  assert.deepEqual(upgraded.read('com.app.beta'), original);
  upgraded.save('com.app.beta', null);
  assert.equal(upgraded.list().length, 2, 'disabling one APK keeps reusable scripts');
  assert.deepEqual(upgraded.apply('com.app.beta', originalEntry.id), original);
  assert.throws(() => upgraded.apply('com.app.beta', '../outside'), /标识/);
  assert.throws(() => upgraded.apply('com.app.beta', '0'.repeat(64)), /不存在/);
  assert.deepEqual(upgraded.read('com.app.beta'), original, 'invalid selection leaves the default unchanged');
});

test('upgrade makes existing per-APK scripts selectable before their defaults are replaced', () => {
  const dataPath = path.join(root, 'legacy'), directory = path.join(dataPath, 'stability', 'rules');
  fs.mkdirSync(directory, { recursive: true });
  const legacy = { name: 'legacy.py', content: 'legacy guide' };
  fs.writeFileSync(path.join(directory, 'com.app.legacy.json'), JSON.stringify(legacy));
  fs.writeFileSync(path.join(directory, 'com.app.disabled.json'), 'null');
  const rules = new StabilityRules(dataPath), entries = rules.list();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].packageName, 'com.app.legacy');
  rules.save('com.app.legacy', null);
  assert.deepEqual(rules.apply('com.app.other', entries[0].id), legacy);
  assert.equal(new StabilityRules(dataPath).read('com.app.disabled'), null);
});
