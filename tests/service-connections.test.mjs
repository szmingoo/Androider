import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const bundle = path.join(process.cwd(), '.test-data', 'service-connections.mjs');
await build({ entryPoints: ['src/main/service-connections.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { ServiceConnections } = await import(pathToFileURL(bundle).href);

const figmaLink = 'https://www.figma.com/design/abc123/Frame?node-id=1-2';

function fixture({ apiKey = '', token = '', verificationLink = '' } = {}) {
  const security = { value: { baseUrl: 'http://127.0.0.1:18000', apiKey }, save(config) { this.value = config; } };
  const figma = { token, verificationLink, save(value, link) { this.token = value; this.verificationLink = link || ''; } };
  const scanner = { test: async () => {} };
  const verify = {
    mobsf: async config => { if (config.apiKey === 'bad') throw new Error('wrong key'); },
    figma: async value => { if (value === 'bad') throw new Error('forbidden for figma-token'); }
  };
  return { service: new ServiceConnections({ security, figma, scanner, verify }), security, figma };
}

test('configured services are verified from local settings without a database', async () => {
  const { service, security, figma } = fixture({ apiKey: 'mobsf-key', token: 'figma-token', verificationLink: figmaLink });
  const status = await service.sync();
  assert.equal(status.mobsf.configured, true);
  assert.equal(status.mobsf.connected, true);
  assert.equal(status.figma.configured, true);
  assert.equal(status.figma.connected, true);
  assert.deepEqual(service.status, status);
  assert.equal(security.value.apiKey, 'mobsf-key');
  assert.equal(figma.token, 'figma-token');
});

test('missing credentials and verification links stay local and are reported clearly', async () => {
  const empty = await fixture().service.sync();
  assert.deepEqual(empty, {
    mobsf: { configured: false, connected: false },
    figma: { configured: false, connected: false }
  });
  const partial = await fixture({ token: 'figma-token' }).service.sync();
  assert.equal(partial.figma.configured, true);
  assert.equal(partial.figma.connected, false);
  assert.match(partial.figma.message, /缺少验证画板链接/);
});

test('unavailable services do not expose secrets or modify saved settings', async () => {
  const { service, security, figma } = fixture({ apiKey: 'bad', token: 'bad', verificationLink: figmaLink });
  const status = await service.sync();
  assert.equal(status.mobsf.connected, false);
  assert.equal(status.figma.connected, false);
  assert.ok(!status.mobsf.message.includes('bad'));
  assert.ok(!status.figma.message.includes('bad'));
  assert.equal(security.value.apiKey, 'bad');
  assert.equal(figma.token, 'bad');
  assert.equal(figma.verificationLink, figmaLink);
});

test('a failed status refresh never clears local credentials', async () => {
  const { service } = fixture({ apiKey: 'mobsf-key', token: 'figma-token', verificationLink: figmaLink });
  service.sync = async () => { throw new Error('network unavailable'); };
  await service.refreshQuietly();
  assert.deepEqual(service.status, {});
});
