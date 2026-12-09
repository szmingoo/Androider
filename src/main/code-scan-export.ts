import { AlignmentType, BorderStyle, Document, ExternalHyperlink, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow, TextRun, VerticalAlign, WidthType } from 'docx';
import type { CodeScanReport, CodeScanRow } from '../shared/code-scan';
import { buildReport, type ReportBlock, type ReportLink, type ReportText } from '../shared/scan-report';

const purple = '6D507E';
const gray = '5D5068';
const border = { style: BorderStyle.SINGLE, size: 4, color: 'D9CFE6' };

type Inline = TextRun | ExternalHyperlink;
function runs(text: ReportText): Inline[] {
  if (typeof text === 'string') return [new TextRun({ text, color: gray })];
  return text.flatMap((link: ReportLink, index): Inline[] => [
    ...(index ? [new TextRun({ text: ' ' })] : []),
    new ExternalHyperlink({
      link: link.href,
      children: [new TextRun({ text: link.text, style: 'Hyperlink', color: '6A4DB3', underline: {} })]
    })
  ]);
}

function paragraph(block: Extract<ReportBlock, { kind: 'paragraph' }>): Paragraph {
  const children: Inline[] = [];
  if (block.label) children.push(new TextRun({ text: `${block.label}：`, bold: true, color: purple }));
  children.push(...runs(block.text));
  return new Paragraph({ children, spacing: { after: 100, line: 300 } });
}

function cell(content: ReportText, header = false): TableCell {
  return new TableCell({
    children: [new Paragraph({ children: header
      ? [new TextRun({ text: typeof content === 'string' ? content : content.map(link => link.text).join(' '), bold: true, color: purple })]
      : runs(content), spacing: { before: 40, after: 40 } })],
    verticalAlign: VerticalAlign.CENTER,
    shading: header ? { fill: 'F4F0FA' } : undefined,
    margins: { top: 80, bottom: 80, left: 100, right: 100 },
    borders: { top: border, bottom: border, left: border, right: border }
  });
}

function codeBlock(block: Extract<ReportBlock, { kind: 'code' }>): Paragraph[] {
  const result: Paragraph[] = [];
  if (block.label) result.push(new Paragraph({
    spacing: { after: 40 },
    children: [new TextRun({ text: `${block.label}：`, bold: true, color: purple })]
  }));
  for (const line of block.text.split('\n')) result.push(new Paragraph({
    shading: { fill: 'F6F5FA' },
    spacing: { after: 0, line: 240 },
    indent: { left: 120 },
    children: [new TextRun({ text: line || ' ', font: 'Consolas', size: 19, color: '3F3A4A' })]
  }));
  return result;
}

function table(block: Extract<ReportBlock, { kind: 'table' }>): Table {
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    columnWidths: block.widths.map(width => Math.round(width * 92)),
    rows: [
      new TableRow({ tableHeader: true, children: block.headers.map(header => cell(header, true)) }),
      ...block.rows.map(row => new TableRow({ children: row.map(value => cell(value)) }))
    ]
  });
}

function blockToParagraphs(block: ReportBlock): (Paragraph | Table)[] {
  if (block.kind === 'heading') return [new Paragraph({
    heading: HeadingLevel.HEADING_2, spacing: { before: 200, after: 100 },
    children: [new TextRun({ text: block.text, bold: true, color: purple, size: 24 })]
  })];
  if (block.kind === 'paragraph') return [paragraph(block)];
  if (block.kind === 'code') return codeBlock(block);
  return [table(block)];
}

export function codeScanDocument(row: CodeScanRow, report: CodeScanReport) {
  const { title, sections } = buildReport(row, report);
  const children: (Paragraph | Table)[] = [
    new Paragraph({ heading: HeadingLevel.TITLE, alignment: AlignmentType.CENTER,
      children: [new TextRun({ text: title, bold: true, color: purple, size: 36 })], spacing: { after: 240 } })
  ];
  sections.forEach((section, index) => {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1,
      children: [new TextRun({ text: `${index + 1}. ${section.title}`, bold: true, color: purple, size: 28 })],
      spacing: { before: 280, after: 140 } }));
    for (const block of section.blocks) children.push(...blockToParagraphs(block));
  });
  return Packer.toBuffer(new Document({
    sections: [{ children, properties: { page: { margin: { top: 1000, bottom: 1000, left: 1000, right: 1000 } } } }]
  }));
}
