import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';

const outfile = path.join(process.cwd(), '.test-data', `loop-native-${Date.now()}.mjs`);
fs.mkdirSync(path.dirname(outfile), { recursive: true });
await build({ entryPoints: ['src/shared/stability-loop.ts'], outfile, bundle: true, platform: 'node', format: 'esm' });
const { loopNativeReportLabel } = await import(pathToFileURL(outfile).href);

test('稳定性测试按运行方式选择原生报告名称', () => {
  assert.equal(loopNativeReportLabel({ mode: 'script' }), 'Midscene 报告');
  assert.equal(loopNativeReportLabel({ mode: 'kea2' }), 'Kea2 报告');
});
