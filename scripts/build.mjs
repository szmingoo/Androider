import { build } from 'esbuild';
import { mkdir, copyFile, readFile, writeFile } from 'node:fs/promises';
import sharp from 'sharp';
const { version } = JSON.parse(await readFile('package.json', 'utf8'));
await mkdir('dist', { recursive: true });
// Keep the user-facing SQL copy in release in sync with the script the app actually runs.
await mkdir('release', { recursive: true });
await copyFile('database/init.sql', 'release/数据库初始化.sql');
const png = await sharp('assets/icon.svg').resize(256, 256).png().toBuffer();
const icon = Buffer.alloc(22); icon.writeUInt16LE(1, 2); icon.writeUInt16LE(1, 4); icon[6] = 0; icon[7] = 0; icon.writeUInt16LE(1, 10); icon.writeUInt16LE(32, 12); icon.writeUInt32LE(png.length, 14); icon.writeUInt32LE(22, 18);
await writeFile('assets/icon.ico', Buffer.concat([icon, png]));
await Promise.all([
  build({ entryPoints: ['src/main/index.ts'], outfile: 'dist/main.cjs', bundle: true, platform: 'node', format: 'cjs', packages: 'external', sourcemap: true }),
  build({ entryPoints: ['src/main/preload.ts'], outfile: 'dist/preload.cjs', bundle: true, platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ entryPoints: ['src/main/worker.ts'], outfile: 'dist/worker.cjs', bundle: true, platform: 'node', format: 'cjs', packages: 'external', sourcemap: true }),
  build({ entryPoints: ['src/renderer/main.tsx'], outfile: 'dist/renderer.js', bundle: true, platform: 'browser', format: 'iife', minify: true, sourcemap: true, define: { ANDROIDER_VERSION: JSON.stringify(version) } })
]);
await copyFile('src/renderer/index.html', 'dist/index.html');
