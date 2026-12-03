import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
const directory = path.join(process.cwd(), '.test-data', `profile-${Date.now()}`);
fs.mkdirSync(directory, { recursive: true });
const bundle = path.join(directory, 'profile.mjs');
await build({ entryPoints: ['src/main/profile.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { prepareRuntimeProfile } = await import(pathToFileURL(bundle).href);
test('runtime migration preserves the legacy encryption key without copying browser preferences', () => {
  const legacy = path.join(directory, 'legacy'); fs.mkdirSync(legacy);
  fs.writeFileSync(path.join(legacy, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: 'key-fixture' }, browser: { unrelated: true } }));
  const runtime = prepareRuntimeProfile(path.join(directory, 'data'), legacy);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(runtime, 'Local State'), 'utf8')), { os_crypt: { encrypted_key: 'key-fixture' } });
  fs.writeFileSync(path.join(legacy, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: 'different-key' } }));
  prepareRuntimeProfile(path.join(directory, 'data'), legacy);
  assert.equal(JSON.parse(fs.readFileSync(path.join(runtime, 'Local State'), 'utf8')).os_crypt.encrypted_key, 'key-fixture');
});
test('missing or malformed legacy state allows a fresh runtime to start', () => {
  const legacy = path.join(directory, 'broken'); fs.mkdirSync(legacy);
  fs.writeFileSync(path.join(legacy, 'Local State'), 'broken-json');
  const runtime = prepareRuntimeProfile(path.join(directory, 'fresh-data'), legacy);
  assert(fs.existsSync(runtime));
  assert(!fs.existsSync(path.join(runtime, 'Local State')));
});
test('renamed portable profiles can recover the encryption key from an older runtime', () => {
  const legacy = path.join(directory, 'older-runtime'); fs.mkdirSync(path.join(legacy, 'runtime'), { recursive: true });
  fs.writeFileSync(path.join(legacy, 'runtime', 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: 'runtime-key-fixture' } }));
  const runtime = prepareRuntimeProfile(path.join(directory, 'portable-profile'), path.join(directory, 'missing'), [legacy]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(runtime, 'Local State'), 'utf8')).os_crypt.encrypted_key, 'runtime-key-fixture');
});
