import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import JSZip from 'jszip';

const directory = path.join(process.cwd(), '.test-data', `code-scan-export-${Date.now()}`);
fs.mkdirSync(directory, { recursive: true });
const bundle = path.join(directory, 'code-scan-export.mjs');
await build({ entryPoints: ['src/main/code-scan-export.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { codeScanDocument } = await import(pathToFileURL(bundle).href);

const row = kind => ({
  id: 'r1', input: kind === 'review' ? { kind, mode: 'mr', url: 'https://gitlab.example.com/group/my-repo/-/merge_requests/1' }
    : { kind, url: 'https://gitlab.example.com/group/my-repo', branch: 'main' },
  status: 'completed', createdAt: '2026-12-05T10:00:00.000Z', finishedAt: '2026-12-05T10:05:00.000Z',
  headSha: 'a'.repeat(40), targetUrl: 'https://gitlab.example.com/group/my-repo', hasReport: true,
});
const report = extra => ({
  status: 'completed', summary: '', findings: [], total: 0, tools: 'semgrep', notes: [], checks: [], explanations: [], ...extra,
});

async function documentXml(kind, data) {
  const { xml, rels } = await documentParts(kind, data);
  return xml;
}

async function documentParts(kind, data) {
  const buffer = await codeScanDocument(row(kind), report(data));
  const zip = await JSZip.loadAsync(buffer);
  return {
    xml: await zip.file('word/document.xml').async('string'),
    rels: await zip.file('word/_rels/document.xml.rels').async('string'),
  };
}

test('安全报告 Word 导出与抽屉章节一致', async () => {
  const xml = await documentXml('security', {
    total: 1, files: 3,
    findings: [{ path: 'app.py', line: 7, severity: 'high', category: 'subprocess-shell-true', message: 'subprocess call with shell=True' }],
  });
  for (const text of ['代码安全扫描报告', '扫描摘要', '问题明细', '修复优先级', '扫描范围与局限', '复核步骤',
    '子进程通过命令解释器启动', '安01', '高风险']) {
    assert.match(xml, new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `Word 缺少：${text}`);
  }
  assert.equal((xml.match(/代码安全扫描报告/g) || []).length, 1, '标题不应重复渲染');
  assert.doesNotMatch(xml, /高风险[\s\S]{0,400}high/);
});

test('性能报告 Word 导出与抽屉章节一致', async () => {
  const xml = await documentXml('performance', { summary: '本次性能扫描已完成。' });
  for (const text of ['代码性能扫描报告', '扫描摘要', '建议实施顺序', '验证计划', '扫描结论与限制']) {
    assert.match(xml, new RegExp(text), `Word 缺少：${text}`);
  }
});

test('代码审查报告 Word 导出与抽屉章节一致', async () => {
  const xml = await documentXml('review', {
    summary: '本次变更影响范围有限。',
    findings: [{ path: 'a.py', line: 3, severity: 'high', category: 'eval-detected', message: 'eval used' }],
  });
  for (const text of ['代码审查报告', '审查概况', '缺陷发现（1）', '变更影响']) {
    assert.match(xml, new RegExp(text), `Word 缺少：${text}`);
  }
});

test('Word 中的源码链接是可点击超链接', async () => {
  const { xml, rels } = await documentParts('security', {
    total: 1, files: 1,
    findings: [{ path: 'app.py', line: 7, severity: 'high', category: 'eval-detected', message: 'x' }],
  });
  assert.match(xml, /<w:hyperlink/);
  assert.match(rels, /gitlab\.example\.com/);
});
