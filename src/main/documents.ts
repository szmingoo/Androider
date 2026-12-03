import fs from 'node:fs/promises';
import path from 'node:path';
import mammoth from 'mammoth';

export async function readRequirement(file: string) {
  const stat = await fs.stat(file);
  if (stat.size > 30 * 1024 * 1024) throw new Error('需求文件不能超过 30 MB。');
  const extension = path.extname(file).toLowerCase();
  let text = '';
  if (['.md', '.txt'].includes(extension)) {
    const data = await fs.readFile(file);
    text = data[0] === 0xff && data[1] === 0xfe ? data.toString('utf16le').replace(/^\uFEFF/, '') : new TextDecoder('utf-8', { fatal: true }).decode(data);
  } else if (extension === '.docx') {
    text = (await mammoth.extractRawText({ path: file })).value;
  } else if (extension === '.pdf') {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const task = pdfjs.getDocument({ data: new Uint8Array(await fs.readFile(file)), useSystemFonts: true });
    const pdf = await task.promise;
    try {
      if (pdf.numPages > 500) throw new Error('PDF 不能超过 500 页。');
      const pages = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        const content = await (await pdf.getPage(i)).getTextContent();
        pages.push(content.items.map((item: any) => item.str + (item.hasEOL ? '\n' : ' ')).join(''));
      }
      text = pages.join('\n\n');
    } finally { await task.destroy(); }
  } else throw new Error('支持 TXT、Markdown、DOCX 和含文字层的 PDF 文件。');
  text = text.trim();
  if (!text) throw new Error('文件未提取到文字。扫描版 PDF 请先进行 OCR 或转成文字文档。');
  if (text.length > 500000) throw new Error('提取的文字超过 50 万字符，请拆分文档。');
  return { name: path.basename(file), text };
}
