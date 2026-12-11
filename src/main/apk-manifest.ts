import { buffer } from 'node:stream/consumers';
import { openPromise } from 'yauzl';
import type { ApkVersion } from '../shared/installation';
import { validatePackageName } from './performance-probe';

const androidNamespace = 'http://schemas.android.com/apk/res/android';
const maxManifestBytes = 8 * 1024 * 1024;
const noString = 0xffffffff;
const versionAttributes = new Map([
  [0x0101021b, 'versionCode'], [0x0101021c, 'versionName'], [0x01010576, 'versionCodeMajor']
]);

function invalidXml(): never {
  throw new Error('AndroidManifest.xml 的二进制格式无效。');
}

function readChunk(data: Buffer, offset: number) {
  if (offset + 8 > data.length) invalidXml();
  const headerSize = data.readUInt16LE(offset + 2);
  const size = data.readUInt32LE(offset + 4);
  if (headerSize < 8 || size < headerSize || offset + size > data.length) invalidXml();
  return { type: data.readUInt16LE(offset), headerSize, size };
}

function readStringPool(chunk: Buffer, headerSize: number) {
  if (headerSize < 28) invalidXml();
  const count = chunk.readUInt32LE(8);
  const utf8 = Boolean(chunk.readUInt32LE(16) & 0x100);
  const start = chunk.readUInt32LE(20);
  const end = chunk.readUInt32LE(24) || chunk.length;
  if (start < headerSize + count * 4 || start > end || end > chunk.length) invalidXml();

  function utf8Length(offset: number) {
    if (offset >= end) invalidXml();
    const first = chunk[offset];
    if ((first & 0x80) === 0) return { length: first, next: offset + 1 };
    if (offset + 2 > end) invalidXml();
    return { length: ((first & 0x7f) << 8) | chunk[offset + 1], next: offset + 2 };
  }

  return (index: number) => {
    if (index === noString) return undefined;
    if (index >= count) invalidXml();
    const position = start + chunk.readUInt32LE(headerSize + index * 4);
    if (utf8) {
      const { length, next } = utf8Length(utf8Length(position).next);
      if (next + length >= end || chunk[next + length] !== 0) invalidXml();
      return chunk.toString('utf8', next, next + length);
    }
    if (position + 2 > end) invalidXml();
    let length = chunk.readUInt16LE(position);
    let text = position + 2;
    if (length & 0x8000) {
      if (text + 2 > end) invalidXml();
      length = (length & 0x7fff) * 0x10000 + chunk.readUInt16LE(text);
      text += 2;
    }
    const terminator = text + length * 2;
    if (terminator + 2 > end || chunk.readUInt16LE(terminator) !== 0) invalidXml();
    return chunk.toString('utf16le', text, terminator);
  };
}

function readManifestElement(chunk: Buffer, headerSize: number, string: ReturnType<typeof readStringPool>, resources: Buffer): ApkVersion & { packageName: string } {
  if (headerSize < 16 || headerSize + 20 > chunk.length || string(chunk.readUInt32LE(headerSize + 4)) !== 'manifest') invalidXml();
  const start = chunk.readUInt16LE(headerSize + 8);
  const size = chunk.readUInt16LE(headerSize + 10);
  const count = chunk.readUInt16LE(headerSize + 12);
  if (start < 20 || size < 20 || headerSize + start + count * size > chunk.length) invalidXml();
  let packageName: string | undefined;
  let versionName: string | undefined;
  let versionCode = 0;
  let versionCodeMajor = 0;
  const seen = new Set<string>();
  for (let offset = headerSize + start, index = 0; index < count; index++, offset += size) {
    const namespace = string(chunk.readUInt32LE(offset));
    const nameIndex = chunk.readUInt32LE(offset + 4);
    const name = string(nameIndex);
    const raw = chunk.readUInt32LE(offset + 8);
    const type = chunk[offset + 15];
    const value = chunk.readUInt32LE(offset + 16);
    if (!namespace && (name === 'package' || name === 'split')) {
      if (seen.has(name)) invalidXml();
      seen.add(name);
      const text = string(type === 3 ? value : raw);
      if (name === 'package') packageName = text;
      else if (text) throw new Error('所选文件是拆分 APK，请选择可独立安装的完整 APK。');
    }
    const id = nameIndex < resources.length / 4 ? resources.readUInt32LE(nameIndex * 4) : 0;
    const attribute = versionAttributes.get(id);
    if (!attribute) {
      if (namespace === androidNamespace && (name === 'versionCode' || name === 'versionName' || name === 'versionCodeMajor')) invalidXml();
      continue;
    }
    if (namespace !== androidNamespace || name !== attribute || seen.has(attribute)) invalidXml();
    seen.add(attribute);
    // Resource-backed version names are resolved by Android after installation.
    if (name === 'versionName' && type === 3) versionName = string(value);
    if (name === 'versionCode' || name === 'versionCodeMajor') {
      if (type !== 0x10 && type !== 0x11) invalidXml();
      if (name === 'versionCode') versionCode = value;
      else versionCodeMajor = value;
    }
  }
  if (!packageName || versionCodeMajor > 0x7fffffff) invalidXml();
  return {
    packageName: validatePackageName(packageName),
    versionCode: ((BigInt(versionCodeMajor) << 32n) | BigInt(versionCode)).toString(),
    versionName
  };
}

function parseManifest(data: Buffer) {
  const root = readChunk(data, 0);
  if (root.type !== 3 || root.size !== data.length) invalidXml();
  let string: ReturnType<typeof readStringPool> | undefined;
  let resources: Buffer = Buffer.alloc(0);
  for (let offset = root.headerSize; offset < root.size;) {
    const { type, headerSize, size } = readChunk(data, offset);
    const chunk = data.subarray(offset, offset + size);
    if (type === 0x0001) string = readStringPool(chunk, headerSize);
    if (type === 0x0180) {
      if ((size - headerSize) % 4 || resources.length) invalidXml();
      resources = chunk.subarray(headerSize);
    }
    if (type === 0x0102) {
      if (!string) invalidXml();
      return readManifestElement(chunk, headerSize, string, resources);
    }
    offset += size;
  }
  return invalidXml();
}

export async function readApkManifest(file: string) {
  const zip = await openPromise(file, { validateEntrySizes: true });
  try {
    let manifest: Buffer | undefined;
    for await (const entry of zip.eachEntry()) {
      if (entry.fileName !== 'AndroidManifest.xml') continue;
      if (manifest) throw new Error('APK 中含有重复的 AndroidManifest.xml。');
      if (!entry.uncompressedSize || entry.uncompressedSize > maxManifestBytes) throw new Error('APK 清单大小无效。');
      manifest = await buffer(await zip.openReadStreamPromise(entry));
    }
    if (!manifest) throw new Error('APK 中缺少 AndroidManifest.xml。');
    return parseManifest(manifest);
  } finally {
    zip.close();
  }
}
