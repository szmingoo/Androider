import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const cache = path.resolve('tools/apk-diff-build');
const runtime = path.resolve('tools/apk-diff-runtime');
const sourceDir = path.resolve('scripts/apk-diff');
const sources = ['ApkDiff.java', 'ProguardMapping.java'].map(name => path.join(sourceDir, name));
const google = 'https://dl.google.com/dl/android/maven2/com/android/tools/smali';
const version = '3.0.10';
const artifacts = {
  'dexlib2.jar': [`${google}/smali-dexlib2/${version}/smali-dexlib2-${version}.jar`, '688dee6a46962a4dd1774b64be926534b0b6504bfd5d5c9f89c0f5af284f50c1'],
  'baksmali.jar': [`${google}/smali-baksmali/${version}/smali-baksmali-${version}.jar`, '7d6578dfe5c44f1984b64268e91834432b0942d49e08186a501039dd92b58213'],
  'smali-util.jar': [`${google}/smali-util/${version}/smali-util-${version}.jar`, 'cc2ef8349765644e4b15371f2c9f77d69b5412a094a38fe5fd992a124b7322fe'],
  'jadx.zip': ['https://github.com/skylot/jadx/releases/download/v1.5.7/jadx-1.5.7.zip', '1755e4242ade71a077438723689f404079592ec7764a3a0572f98fef94ebcbf3'],
  'jdk.zip': ['https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jdk_x64_windows_hotspot_21.0.13.1_2.zip', 'bbebea1469996b276683c9299c227b294f85c847039c82633218186a4ad4fbf2']
};
const stamp = path.join(runtime, 'build.sha256');
const fingerprint = createHash('sha256');
for (const file of [new URL(import.meta.url), ...sources]) fingerprint.update(readFileSync(file));
const buildId = fingerprint.digest('hex');
const executable = name => `${name}.exe`;

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('The APK comparison runtime build requires Windows x64.');
if (existsSync(stamp) && readFileSync(stamp, 'utf8') === buildId && existsSync(path.join(runtime, 'bin/java.exe'))) {
  console.log('APK comparison runtime ready.');
  process.exit(0);
}

mkdirSync(cache, { recursive: true });
function download(name) {
  const file = path.join(cache, name);
  const [url, hash] = artifacts[name];
  const valid = candidate => existsSync(candidate) && createHash('sha256').update(readFileSync(candidate)).digest('hex') === hash;
  if (!valid(file)) {
    const partial = `${file}.${process.pid}.partial`;
    try {
      execFileSync('curl.exe', ['--fail', '--silent', '--show-error', '--location', '--retry', '2', '--max-time', '240', '-o', partial, url], { stdio: 'inherit' });
      if (!valid(partial)) throw new Error(`Checksum mismatch: ${name}`);
      renameSync(partial, file);
    } finally { rmSync(partial, { force: true }); }
  }
  return file;
}

const jdk = path.join(cache, 'jdk-21.0.13.1+2');
const jadx = path.join(cache, 'lib/jadx-1.5.7-all.jar');
for (const [archive, ready] of [['jdk.zip', path.join(jdk, 'bin/jlink.exe')], ['jadx.zip', jadx]]) {
  if (!existsSync(ready)) execFileSync('tar.exe', ['-xf', download(archive), '-C', cache], { stdio: 'inherit' });
}
const dependencies = ['dexlib2.jar', 'baksmali.jar', 'smali-util.jar'].map(download);
dependencies.push(jadx);
const build = (name, args) => execFileSync(path.join(jdk, 'bin', executable(name)), args, { stdio: 'inherit' });
const stage = `${runtime}-${process.pid}`;
try {
  build('jlink', ['--module-path', path.join(jdk, 'jmods'), '--add-modules', 'java.desktop,java.logging,java.management,java.naming,java.net.http,java.sql,jdk.crypto.ec,jdk.unsupported,jdk.zipfs', '--strip-debug', '--no-header-files', '--no-man-pages', '--compress=zip-6', '--output', stage]);
  const lib = path.join(stage, 'androider');
  mkdirSync(lib);
  for (const file of dependencies) cpSync(file, path.join(lib, file === jadx ? 'jadx.jar' : path.basename(file)));
  build('javac', ['-encoding', 'UTF-8', '-cp', dependencies.join(path.delimiter), '-d', lib, ...sources]);
  const notices = path.join(lib, 'notices');
  mkdirSync(notices);
  for (const file of ['LICENSE', 'NOTICE']) cpSync(path.join(cache, file), path.join(notices, `jadx-${file}`));
  for (const jar of dependencies.slice(0, -1)) {
    const license = execFileSync('tar.exe', ['-xOf', jar, 'LICENSE']);
    writeFileSync(path.join(notices, `${path.basename(jar, '.jar')}-LICENSE`), license);
  }
  writeFileSync(path.join(notices, 'components.txt'), `Google smali ${version}\nhttps://github.com/google/smali\nJADX 1.5.7\nhttps://github.com/skylot/jadx\nTemurin 21.0.13.1+2\nhttps://adoptium.net/\n`);
  writeFileSync(path.join(stage, 'build.sha256'), buildId);
  rmSync(runtime, { recursive: true, force: true });
  renameSync(stage, runtime);
  console.log('APK comparison runtime ready.');
} finally { rmSync(stage, { recursive: true, force: true }); }
