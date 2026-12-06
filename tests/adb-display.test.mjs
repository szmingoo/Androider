import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const directory = path.join(process.cwd(), '.test-data', `adb-display-${Date.now()}`);
fs.mkdirSync(directory, { recursive: true });
const bundle = path.join(directory, 'adb.mjs');
await build({ entryPoints: ['src/main/adb.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm' });
const { parseFocusedDisplay, parseDisplayTokens, screenshotArgs } = await import(pathToFileURL(bundle).href);

const windowDump = `
  Display{#7 state=ON size=720x1280 ROTATION_0}:
  Display{#5 state=ON size=720x1280 ROTATION_0}:
  Display{#0 state=ON size=720x1280 ROTATION_0}:
  Display{#6 state=ON size=720x1280 ROTATION_0}:
  mLayoutSeq=1
  mCurrentFocus=null
  mFocusedApp=null
  displayId=7
  mLayoutSeq=10
  mCurrentFocus=null
  mFocusedApp=null
  displayId=5
  mLayoutSeq=79
  mCurrentFocus=null
  mFocusedApp=ActivityRecord{184801862 u0 app.lawnchair/.LawnchairLauncher t2}
  displayId=0
  mLayoutSeq=10
  mCurrentFocus=Window{98bd3b0 u0 com.androider.testlab/com.androider.testlab.MainActivity}
  mFocusedApp=ActivityRecord{130462915 u0 com.androider.testlab/.MainActivity t38}
  displayId=6
`;

test('parseFocusedDisplay 跳过桌面与空焦点，找到应用所在 display', () => {
  assert.equal(parseFocusedDisplay(windowDump), 6);
});

test('parseFocusedDisplay 只有桌面/系统界面时返回 undefined', () => {
  assert.equal(parseFocusedDisplay('  mCurrentFocus=null\n  displayId=0\n  mCurrentFocus=Window{... com.android.systemui ...}\n  displayId=0\n'), undefined);
});

test('parseDisplayTokens 把小 displayId 映射到 screencap 需要的唯一 ID', () => {
  const tokens = parseDisplayTokens(`DisplayViewport{type=INTERNAL, valid=true, displayId=0, uniqueId='local:4619827820427265280', physicalPort=0}, DisplayViewport{type=INTERNAL, valid=true, displayId=6, uniqueId='local:4619827203584079877', physicalPort=5}`);
  assert.equal(tokens.get(0), '4619827820427265280');
  assert.equal(tokens.get(6), '4619827203584079877');
  const fallback = parseDisplayTokens('  mDisplayId=6\n  mPrimaryDisplayDevice=mumuscreen005(local:4619827203584079877)\n');
  assert.equal(fallback.get(6), '4619827203584079877');
});

test('screenshotArgs 仅在指定 display 时追加 -d，且忽略非法 token', () => {
  assert.deepEqual(screenshotArgs('127.0.0.1:16384'), ['-s', '127.0.0.1:16384', 'exec-out', 'screencap -p 2>/dev/null']);
  assert.deepEqual(screenshotArgs('127.0.0.1:16384', '4619827203584079877'), ['-s', '127.0.0.1:16384', 'exec-out', 'screencap -p -d 4619827203584079877 2>/dev/null']);
  assert.deepEqual(screenshotArgs('127.0.0.1:16384', '6; rm -rf /'), ['-s', '127.0.0.1:16384', 'exec-out', 'screencap -p 2>/dev/null']);
});
