import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import sharp from 'sharp';
const directory = path.join(process.cwd(), '.test-data', `models-${Date.now()}`); fs.mkdirSync(directory, { recursive: true });
const bundle = path.join(directory, 'models.mjs');
await build({ entryPoints: ['src/main/models.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { generateCases, listModels, startLmStudioModel, testModelConnection } = await import(pathToFileURL(bundle).href);
const valid = { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ cases: [{ id: 1, name: '页面展示', steps: '打开页面', expected: '页面可见' }] }) } }] };
async function withServer(handler, run) {
  const server = http.createServer(async (request, response) => { let text = ''; for await (const chunk of request) text += chunk; handler(text ? JSON.parse(text) : undefined, request, response); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try { await run({ baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'test', apiKey: '' }); }
  finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}
test('LM Studio lists every loaded chat instance, including text-only models', async () => {
  await withServer((_body, request, response) => {
    assert.equal(request.url, '/api/v1/models');
    assert.equal(request.headers.authorization, 'Bearer local-token');
    response.end(JSON.stringify({ models: [
      { key: 'qwen', type: 'llm', capabilities: { vision: true }, loaded_instances: [{ id: 'vision-instance' }] },
      { key: 'text-model', type: 'llm', capabilities: { vision: false }, loaded_instances: [{ id: 'text-instance' }] },
      { key: 'downloaded', type: 'llm', loaded_instances: [] },
      { key: 'embedding', type: 'embedding', loaded_instances: [{ id: 'embedding' }] }
    ] }));
  }, async config => {
    assert.deepEqual(await listModels({ ...config, provider: 'local', apiKey: 'local-token' }), {
      ids: ['text-instance', 'vision-instance'], source: 'lm-studio'
    });
    assert.deepEqual(await listModels({ ...config, provider: 'local', apiKey: 'local-token' }, 'text'), { ids: ['text-instance'], source: 'lm-studio' });
    assert.deepEqual(await listModels({ ...config, provider: 'local', apiKey: 'local-token' }, 'vision'), { ids: ['vision-instance'], source: 'lm-studio' });
  });
});

test('LM Studio loads a downloaded model of the selected kind and reuses the returned instance', async () => {
  let loads = 0;
  await withServer((body, request, response) => {
    if (request.url === '/api/v1/models/load') {
      assert.equal(body.model, 'local-text');
      assert.equal(request.headers.authorization, 'Bearer fixture');
      loads++;
      return response.end(JSON.stringify({ status: 'loaded', instance_id: 'text-loaded' }));
    }
    assert.equal(request.url, '/api/v1/models');
    response.end(JSON.stringify({ models: [
      { key: 'local-text', type: 'llm', capabilities: { vision: false }, loaded_instances: loads ? [{ id: 'text-loaded' }] : [] },
      { key: 'local-vision', type: 'llm', capabilities: { vision: true }, loaded_instances: [] }
    ] }));
  }, async config => {
    const local = { ...config, provider: 'local', apiKey: 'fixture' };
    assert.deepEqual(await startLmStudioModel({ ...local, model: 'local-vision' }, 'text'), { models: ['local-text'] });
    assert.deepEqual(await startLmStudioModel({ ...local, model: '' }, 'text'), { models: ['local-text'], instanceId: 'text-loaded' });
    assert.deepEqual(await startLmStudioModel({ ...local, model: 'local-text' }, 'text'), { models: ['local-text'], instanceId: 'text-loaded' });
    assert.equal(loads, 1);
  });
});

test('text model validation sends a plain text request without image content', async () => {
  await withServer((body, _request, response) => {
    assert.equal(typeof body.messages[0].content, 'string');
    response.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }));
  }, async config => assert.match(await testModelConnection(config, 'text'), /已返回文本/));
});

test('local OpenAI-compatible services can still list model IDs without an LM Studio catalog', async () => {
  await withServer((_body, request, response) => {
    if (request.url === '/api/v1/models') {
      response.writeHead(404);
      return response.end();
    }
    assert.equal(request.url, '/v1/models');
    response.end(JSON.stringify({ data: [{ id: 'b' }, { id: 'a' }, { id: 'a' }] }));
  }, async config => {
    assert.deepEqual(await listModels({ ...config, provider: 'local' }), { ids: ['a', 'b'], source: 'compatible' });
  });
});

test('LM Studio structured output includes a case name and accepts unauthenticated local service', async () => {
  await withServer((body, request, response) => { assert.equal(request.headers.authorization, undefined); assert.equal(body.response_format.type, 'json_schema'); assert.deepEqual(body.response_format.json_schema.schema.properties.cases.items.required, ['id', 'name', 'steps', 'expected']); response.end(JSON.stringify(valid)); }, async config => assert.equal((await generateCases(config, 'JSON', '需求'))[0].name, '页面展示'));
});
test('cloud provider without JSON Schema support falls back to JSON mode', async () => {
  const formats = [];
  await withServer((body, request, response) => { formats.push(body.response_format.type); if (formats.length === 1) { response.writeHead(400); response.end('response_format json_schema not supported'); } else response.end(JSON.stringify(valid)); }, async config => assert.equal((await generateCases(config, 'JSON', '需求')).length, 1));
  assert.deepEqual(formats, ['json_schema', 'json_object']);
});
test('truncated model response is rejected before cases can be appended', async () => {
  await withServer((body, request, response) => response.end(JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '{"cases":[' } }] })), async config => assert.rejects(generateCases(config, 'JSON', '需求'), /截断/));
});
test('generation cancellation interrupts an outstanding request', async () => {
  await withServer(() => {}, async config => { const controller = new AbortController(); const pending = generateCases(config, 'JSON', '需求', controller.signal); setTimeout(() => controller.abort(), 40); await assert.rejects(pending, /已取消生成/); });
});
test('connection test checks the model understands the supplied image', async () => {
  await withServer(async (body, _request, response) => {
    const content = body.messages[0].content;
    const image = Buffer.from(content[1].image_url.url.split(',')[1], 'base64');
    const rgb = await sharp(image).raw().toBuffer();
    response.end(JSON.stringify({ choices: [{ message: { content: rgb[0] > rgb[2] ? 'Red' : 'Blue' } }] }));
  }, async config => assert.match(await testModelConnection(config), /已正确识别测试图片/));
});
test('connection test distinguishes a working text-only endpoint', async () => {
  await withServer((body, _request, response) => {
    if (Array.isArray(body.messages[0].content)) {
      response.writeHead(400);
      return response.end('This model does not accept images.');
    }
    response.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }));
  }, async config => assert.match(await testModelConnection(config), /文本连接成功.*拒绝接收图片/));
});
