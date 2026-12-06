import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const directory = path.join(process.cwd(), '.test-data', `mobsf-chinese-${Date.now()}`);
fs.mkdirSync(directory, { recursive: true });
const bundle = path.join(directory, 'mobsf-chinese.mjs');
await build({ entryPoints: ['src/shared/mobsf-chinese.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm' });
const { chineseMobSF } = await import(pathToFileURL(bundle).href);

const finding = (overrides = {}) => ({
  id: 'test', category: 'Manifest 配置', severity: 'high',
  title: 'English title', description: 'This is an English description.',
  evidence: [], references: [], ...overrides
});

test('调试项输出中文标题、说明、原文翻译与规则解释', () => {
  const zh = chineseMobSF(finding({
    title: 'Debug Enabled For App [android:debuggable=true]',
    description: 'Debugging was enabled on the app which makes it easier for reverse engineers to hook a debugger to it.',
    references: ['app_is_debuggable']
  }));
  assert.equal(zh.title, '应用已开启调试模式');
  assert.match(zh.summary, /android:debuggable=true/);
  assert.match(zh.original, /逆向人员/);
  assert.match(zh.rawOriginal, /Debugging was enabled/);
  assert.deepEqual(zh.references, ['MobSF 规则：应用启用了调试模式（android:debuggable=true）']);
});

test('明文域名项的证据带可读标签，标题与描述重复时原文只保留一次', () => {
  const text = 'Domain config is insecurely configured to permit clear text traffic to these domains in scope.';
  const zh = chineseMobSF(finding({
    category: '网络安全配置', title: text, description: text,
    evidence: ['127.0.0.1', 'localhost', '10.0.2.2']
  }));
  assert.equal(zh.title, '域名配置允许明文通信');
  assert.match(zh.original, /域名/);
  assert.equal(zh.rawOriginal, text);
  assert.deepEqual(zh.evidence, ['允许明文通信的域名：', '  · 127.0.0.1', '  · localhost', '  · 10.0.2.2']);
});

test('旧 Android 版本与 CWE 参考信息也可读', () => {
  const zh = chineseMobSF(finding({
    title: 'App can be installed on a vulnerable unpatched Android version 6.0-6.0.1, [minSdk=23]',
    description: 'This application can be installed on an older version of android that has multiple unfixed vulnerabilities.',
    references: ['vulnerable_os_version', 'CWE-327', 'CWE-327']
  }));
  assert.equal(zh.title, 'Android 最低版本存在安全风险');
  assert.match(zh.original, /安全更新/);
  assert.deepEqual(zh.references, [
    'MobSF 规则：最低支持版本指向存在已知漏洞的旧 Android 系统',
    'CWE 参考：CWE-327'
  ]);
});

test('已经是中文且无需解释的发现不产生翻译详情', () => {
  assert.equal(chineseMobSF(finding({ title: '证书有效期检查', description: '证书仍在有效期内。' })), undefined);
});

test('未知英文项仍有中文概述', () => {
  const zh = chineseMobSF(finding({ title: 'Unexpected finding', description: 'Some unusual behavior was observed by the scanner.' }));
  assert.match(zh.summary, /AndroidManifest/);
  assert.equal(zh.original, zh.summary);
  assert.match(zh.rawOriginal, /Unexpected finding/);
});
