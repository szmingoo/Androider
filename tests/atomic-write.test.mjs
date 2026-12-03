import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const directory = path.resolve('.test-data', 'atomic-write-' + Date.now());
fs.mkdirSync(directory, { recursive: true });
const bundle = path.join(directory, 'atomic-write.mjs');
await build({ entryPoints: ['src/main/atomic-write.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm' });
const { atomicWrite } = await import(pathToFileURL(bundle).href);

test('workspace replacement retries transient Windows locks without deleting the previous snapshot', t => {
  const file = path.join(directory, 'workspace.json');
  fs.writeFileSync(file, 'before');
  const originalRename = fs.renameSync;
  let calls = 0;
  t.mock.method(fs, 'renameSync', (source, target) => {
    assert.equal(fs.readFileSync(target, 'utf8'), 'before');
    if (++calls < 3) throw Object.assign(new Error('locked'), { code: 'EPERM' });
    return originalRename(source, target);
  });
  atomicWrite(file, 'after');
  assert.equal(calls, 3);
  assert.equal(fs.readFileSync(file, 'utf8'), 'after');
  assert(!fs.readdirSync(directory).some(name => name.endsWith('.tmp')));
});

test('a permanent replacement error preserves the previous snapshot and discards the staged file', t => {
  const file = path.join(directory, 'protected.json');
  fs.writeFileSync(file, 'before');
  t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('I/O failure'), { code: 'EIO' }); });
  assert.throws(() => atomicWrite(file, 'after'), /I\/O failure/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'before');
  assert(!fs.readdirSync(directory).some(name => name.endsWith('.tmp')));
});
