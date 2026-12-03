import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = path.join(process.cwd(), '.test-data', `security-unit-${Date.now()}`); fs.mkdirSync(root, { recursive: true });
const bundle = path.join(root, 'security.mjs');
await build({ entryPoints: ['src/main/security.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { SecurityScanner, securityFindings, validateSecurityConfig } = await import(pathToFileURL(bundle).href);
const apk = Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.from('test-only APK fixture')]);
const apkFile = path.join(root, 'fixture.apk'); fs.writeFileSync(apkFile, apk);
const hash = createHash('md5').update(apk).digest('hex');
const report = {
  md5: hash, package_name: 'com.example.security', app_name: '<script>alert(1)</script>', version_name: '1.0',
  manifest_analysis: { manifest_findings: [{ severity: 'high', title: 'Debuggable enabled', description: '<b>Disable debugging</b>', rule: 'debug' }] },
  code_analysis: { findings: { weak_crypto: { metadata: { severity: 'warning', description: 'Weak algorithm & avoid <b>legacy</b>', cwe: 'CWE-327' }, files: { 'src/Main.java': '12,34' } } } },
  certificate_analysis: { certificate_findings: [['info', 'Signed APK', 'Certificate found']] },
  network_security: { network_findings: [{ severity: 'secure', description: 'Cleartext disabled', scope: ['base-config'] }] },
  permissions: { 'android.permission.CAMERA': { status: 'dangerous', info: 'Camera', description: 'Business review needed' } },
  secrets: ['example suspicious constant'], file_analysis: [], firebase_urls: [], binary_analysis: []
};
const until = async check => { const deadline = Date.now() + 6000; while (!check()) { if (Date.now() > deadline) throw new Error('Security test timed out'); await new Promise(resolve => setTimeout(resolve, 10)); } };

async function fixture(mode = 'normal') {
  let complete = false, taskPolls = 0;
  const calls = [], server = http.createServer(async (request, response) => {
    const chunks = []; for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks), endpoint = new URL(request.url, 'http://localhost').pathname.split('/').at(-1);
    calls.push({ endpoint, authorization: request.headers.authorization, body: body.toString() });
    const reply = (status, data) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(data)); };
    if (request.headers.authorization !== 'test-secret') return reply(401, { error: 'Unauthorized' });
    if (endpoint === 'scans') return reply(200, { content: [], count: 0 });
    if (endpoint === 'upload') { assert(body.includes(apk)); return reply(200, { hash: mode === 'wrong-hash' ? '0'.repeat(32) : hash, scan_type: 'apk' }); }
    if (endpoint === 'scan_logs') return reply(200, { logs: ['analysis running test-secret'] });
    if (endpoint === 'scan') {
      if (mode === 'hang') { response.writeHead(200, { 'Content-Type': 'application/json' }); response.write('{'); return; }
      if (mode === 'async') return reply(200, { task_id: 'task-a' });
      if (mode === 'error') return reply(200, { error: 'engine error test-secret' });
      if (mode === 'redirect') { response.writeHead(302, { Location: '/leak' }); return response.end(); }
      await new Promise(resolve => setTimeout(resolve, 40)); complete = true; return reply(200, report);
    }
    if (endpoint === 'tasks') { if (++taskPolls > 1) complete = true; return reply(200, [{ task_id: 'task-a', checksum: hash, completed_at: complete ? new Date().toISOString() : null, status: 'Success' }]); }
    if (endpoint === 'report_json') return reply(complete ? 200 : 404, complete ? report : { report: 'Report not Found' });
    if (endpoint === 'download_pdf') { if (mode === 'bad-pdf') return reply(200, { error: 'PDF unavailable' }); response.writeHead(200, { 'Content-Type': 'application/pdf' }); return response.end('%PDF-1.4\nfixture'); }
    return reply(404, { error: 'Unknown endpoint' });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const config = { baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: 'test-secret' };
  return { config, calls, close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }) };
}
test('configuration and APK selection validate inputs and findings retain evidence without treating permissions as proven vulnerabilities', () => {
  assert.throws(() => validateSecurityConfig({ baseUrl: 'file:///etc', apiKey: 'key' }), /HTTP/);
  assert.throws(() => validateSecurityConfig({ baseUrl: 'http://user:pass@localhost', apiKey: 'key' }), /账号/);
  assert.throws(() => validateSecurityConfig({ baseUrl: 'http://localhost', apiKey: '' }), /API Key/);
  const scanner = new SecurityScanner(path.join(root, 'validation'), () => {});
  const invalid = path.join(root, 'invalid.apk'); fs.writeFileSync(invalid, 'not zip');
  assert.throws(() => scanner.select(invalid), /APK\/ZIP/);
  assert.throws(() => scanner.read('../outside'), /不存在/);
  const findings = securityFindings(report);
  assert.equal(findings.filter(item => item.severity === 'high').length, 1);
  assert.equal(findings.find(item => item.category === '敏感权限').severity, 'info');
  assert.deepEqual(findings.find(item => item.category === '代码安全').evidence, ['src/Main.java：12,34']);
  assert.equal(findings[0].description, 'Disable debugging');
  const native = securityFindings({ ...report, binary_analysis: { 'lib/test.so': { nx: { severity: 'high', description: 'NX disabled' } } }, firebase_urls: [{ url: 'https://example.invalid', open: false }] });
  assert(native.some(item => item.category === '原生库安全' && item.severity === 'high'));
  assert.equal(native.find(item => item.category === 'Firebase 配置').severity, 'unknown', 'missing native severity must not invent a vulnerability rating');
});

test('combined scans run MobSF static analysis only and keep the device lock', async () => {
  const server = await fixture('error');
  const data = path.join(root, 'combined-partial');
  try {
    const scanner = new SecurityScanner(data, () => {});
    const device = { id: 'emulator-5554', label: 'MuMu', state: 'device' };
    const started = scanner.startCombined(server.config, device, report.package_name, {
      async captureApk(file) { fs.copyFileSync(apkFile, file); return false; }
    });
    assert.equal(scanner.activeDevice, device.id);
    await until(() => !scanner.state().activeId);
    const restored = new SecurityScanner(data, () => {}).read(started.id);
    assert.equal(restored.status, 'failed');
    assert.match(restored.staticError, /engine error \*\*\*/);
    assert.equal(restored.runtime, undefined);
    assert.equal(restored.deviceId, device.id);
    assert.equal(restored.deviceLabel, device.label);
    assert.match(fs.readFileSync(scanner.report(started.id, 'html'), 'utf8'), /MobSF 静态分析失败/);
    assert.equal(fs.existsSync(path.join(data, 'security', 'scans', started.id, 'input.apk')), false);
  } finally { await server.close(); }
});

test('stopping a combined scan keeps the completed MobSF report and clears the device lock', async () => {
  const server = await fixture();
  try {
    const scanner = new SecurityScanner(path.join(root, 'combined-stop'), () => {});
    const device = { id: 'emulator-5554', label: 'MuMu', state: 'device' };
    const started = scanner.startCombined(server.config, device, report.package_name, {
      async captureApk(file) { fs.copyFileSync(apkFile, file); return true; }
    });
    await until(() => scanner.read(started.id).phase === 'scanning');
    const stopped = await scanner.cancel(started.id);
    assert.equal(stopped.status, 'cancelled');
    assert.equal(stopped.deviceId, device.id);
    assert.equal(scanner.activeDevice, undefined);
    assert.equal(stopped.runtime, undefined);
    assert.equal(stopped.reportReady, false);
  } finally { await server.close(); }
});

test('real HTTP upload/scan/report contract, first-scan versus rescan, local artifacts and history survive restart', async () => {
  const service = await fixture(), dataPath = path.join(root, 'complete'), events = [];
  try {
    const scanner = new SecurityScanner(dataPath, update => events.push(update), { pollMs: 10 });
    assert.match(await scanner.test(service.config), /连接成功/);
    const selected = scanner.select(apkFile);
    for (let n = 0; n < 2; n++) {
      const started = scanner.start(selected.id, service.config);
      assert.throws(() => scanner.start(selected.id, service.config), /正在进行/);
      await until(() => !scanner.state().activeId);
      const result = scanner.read(started.id);
      assert.equal(result.status, 'completed', result.error); assert(result.reportReady && result.pdfReady);
      assert.equal(result.counts.high, 1); assert.equal(result.findingCount, 6);
      assert(!result.logs.join('\n').includes('test-secret'));
      const html = fs.readFileSync(scanner.report(started.id, 'html'), 'utf8');
      assert.equal(result.appName, 'alert(1)'); assert(!html.includes('<script>')); assert(html.includes('Weak algorithm &amp; avoid legacy'));
      assert(fs.readFileSync(scanner.report(started.id, 'pdf')).subarray(0, 5).equals(Buffer.from('%PDF-')));
      assert.equal(JSON.parse(fs.readFileSync(scanner.report(started.id, 'json'), 'utf8')).md5, hash);
      assert(!fs.existsSync(path.join(dataPath, 'security/scans', started.id, 'input.apk')), 'only temporary snapshot is removed');
      assert(fs.existsSync(apkFile), 'original user APK remains untouched');
    }
    assert.deepEqual(service.calls.filter(call => call.endpoint === 'scan').map(call => new URLSearchParams(call.body).get('re_scan')), ['0', '1']);
    const [scan] = scanner.state().scans;
    const folder = path.join(dataPath, 'security', 'scans', scan.id);
    const findingsFile = path.join(folder, 'findings.json');
    const findings = JSON.parse(fs.readFileSync(findingsFile, 'utf8'));
    fs.writeFileSync(findingsFile, JSON.stringify([...findings, { ...findings[0], category: '外部来源' }]));
    fs.writeFileSync(path.join(folder, 'session.json'), JSON.stringify({
      ...scan, findingCount: scan.findingCount + 1, counts: { ...scan.counts, high: scan.counts.high + 1 }
    }));
    const importedId = '00000000-0000-0000-0000-000000000001';
    const importedFolder = path.join(dataPath, 'security', 'scans', importedId);
    fs.mkdirSync(importedFolder);
    fs.writeFileSync(path.join(importedFolder, 'session.json'), JSON.stringify({ ...scan, id: importedId, serviceUrl: '' }));
    const restored = new SecurityScanner(dataPath, () => {});
    assert.equal(restored.state().scans.length, 2);
    const result = restored.read(scan.id);
    assert.deepEqual(result.findings, findings);
    assert.equal(result.findingCount, scan.findingCount);
    assert.equal(result.counts.high, scan.counts.high);
    assert(events.some(item => item.phase === 'scanning'));
  } finally { await service.close(); }
});
test('authentication, mismatched upload, scan errors, and redirects fail without leaking credentials or following redirects', async () => {
  for (const mode of ['wrong-hash', 'error', 'redirect']) {
    const service = await fixture(mode);
    try {
      const scanner = new SecurityScanner(path.join(root, mode), () => {});
      const selected = scanner.select(apkFile), record = scanner.start(selected.id, service.config);
      await until(() => !scanner.state().activeId);
      const result = scanner.read(record.id); assert.equal(result.status, 'failed'); assert(!result.error.includes('test-secret'));
      assert(!service.calls.some(item => item.endpoint === 'leak'));
      await assert.rejects(scanner.test({ ...service.config, apiKey: 'wrong-key' }), /API Key/);
    } finally { await service.close(); }
  }
});
test('body timeouts and cancellation stop waiting, freeze records, and allow a new scan', async () => {
  const service = await fixture('hang');
  try {
    const scanner = new SecurityScanner(path.join(root, 'timeout'), () => {}, { scanTimeout: 100, pollMs: 20 });
    const apk = scanner.select(apkFile), first = scanner.start(apk.id, service.config);
    await until(() => !scanner.state().activeId);
    assert.equal(scanner.read(first.id).status, 'failed'); assert.match(scanner.read(first.id).error, /超时/);
    const next = scanner.start(apk.id, service.config); await until(() => scanner.read(next.id).phase === 'scanning');
    const cancelled = await scanner.cancel(next.id); assert.equal(cancelled.status, 'cancelled'); assert(!scanner.state().activeId);
    await new Promise(resolve => setTimeout(resolve, 60)); assert.deepEqual(scanner.read(next.id), cancelled);
  } finally { await service.close(); }
});
test('async tasks wait for completion and PDF failure preserves the successful HTML/JSON report', async () => {
  for (const mode of ['async', 'bad-pdf']) {
    const service = await fixture(mode);
    try {
      const scanner = new SecurityScanner(path.join(root, mode), () => {}, { pollMs: 10 });
      const apk = scanner.select(apkFile), record = scanner.start(apk.id, service.config);
      await until(() => !scanner.state().activeId);
      const result = scanner.read(record.id); assert.equal(result.status, 'completed', result.error); assert(result.reportReady);
      if (mode === 'bad-pdf') { assert(!result.pdfReady); assert(result.reportWarning); }
      else assert(service.calls.filter(item => item.endpoint === 'tasks').length >= 2);
    } finally { await service.close(); }
  }
});
