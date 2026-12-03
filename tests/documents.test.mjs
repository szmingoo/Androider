import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
const directory = path.join(process.cwd(), '.test-data', `documents-${Date.now()}`);
fs.mkdirSync(directory, { recursive: true });
const bundle = path.join(directory, 'documents.cjs');
await build({ entryPoints: ['src/main/documents.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'cjs', packages: 'external' });
const { readRequirement } = createRequire(import.meta.url)(bundle);
function fixture(name, content) { const file = path.join(directory, name); fs.writeFileSync(file, content); return file; }
function zip(files) {
  const locals = [], central = []; let offset = 0;
  for (const [filename, content] of Object.entries(files)) {
    const name = Buffer.from(filename), data = Buffer.from(content); let crc = 0xffffffff;
    for (const byte of data) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); } crc = (crc ^ 0xffffffff) >>> 0;
    const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt32LE(crc, 14); header.writeUInt32LE(data.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(name.length, 26);
    locals.push(header, name, data);
    const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt32LE(crc, 16); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(data.length, 24); entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(offset, 42); central.push(entry, name); offset += header.length + name.length + data.length;
  }
  const entries = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10); end.writeUInt32LE(entries.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, entries, end]);
}
test('requirements read UTF-8 Markdown and UTF-16 text, reject empty/nontext input', async () => {
  assert.equal((await readRequirement(fixture('需求.md', '# 登录\n用户可登录。'))).text, '# 登录\n用户可登录。');
  assert.equal((await readRequirement(fixture('unicode.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('中文需求', 'utf16le')])))).text, '中文需求');
  await assert.rejects(readRequirement(fixture('empty.txt', '   ')), /未提取到文字/);
  await assert.rejects(readRequirement(fixture('unsupported.exe', 'data')), /支持/);
});
test('DOCX text is extracted from actual ZIP/XML structure', async () => {
  const file = fixture('需求.docx', zip({
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    'word/document.xml': '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>登录后显示首页。</w:t></w:r></w:p></w:body></w:document>'
  }));
  assert.equal((await readRequirement(file)).text, '登录后显示首页。');
});
test('PDF text is extracted using the packaged parser', async () => {
  const stream = 'BT /F1 12 Tf 50 100 Td (Login requirements) Tj ET';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>', `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let pdf = '%PDF-1.4\n', offsets = [0];
  for (let i = 0; i < objects.length; i++) { offsets.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`; }
  const xref = Buffer.byteLength(pdf); pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  assert.match((await readRequirement(fixture('需求.pdf', pdf))).text, /Login requirements/);
});
