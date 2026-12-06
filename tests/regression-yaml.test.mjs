import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import Module from 'node:module';
import { buildSync } from 'esbuild';
import { parse } from 'yaml';

function load(entry) {
  const { outputFiles } = buildSync({ entryPoints: [entry], bundle: true, packages: 'external', platform: 'node', format: 'cjs', write: false });
  const filename = path.resolve('regression-test-bundle.cjs');
  const compiled = new Module(filename);
  compiled.paths = Module._nodeModulePaths(process.cwd());
  compiled._compile(outputFiles[0].text, filename);
  return compiled.exports;
}

const { validateRegressionYaml } = load('src/main/regression-yaml.ts');
const { scaleRegressionGestures, playbackRegressionGestures } = load('src/main/regression-recorder.ts');

test('replay binds to the selected Android instance and retains the original stored YAML', () => {
  const source = [
    'android:', '  deviceId: "127.0.0.1:16416"', '  remoteAdbPort: 15037', '  launch: com.example.app', '  output: C:/other/output.json',
    'agent:', '  generateReport: false', 'tasks:', '  - name: 验证列表', '    flow:', '      - sleep: 200'
  ].join('\n');
  const { launch, name, playback } = validateRegressionYaml(source);
  assert.deepEqual(parse(playback).android, { launch: 'com.example.app' });
  assert.deepEqual(parse(playback).agent, {});
  assert.match(source, /127\.0\.0\.1/);
  assert.equal(launch, 'com.example.app');
  const override = validateRegressionYaml(source, 'com.example.override');
  assert.equal(override.launch, 'com.example.override');
  assert.deepEqual(parse(override.playback).android, { launch: 'com.example.override' });
  assert.equal(validateRegressionYaml(source).launch, 'com.example.app');
  assert.equal(name, '验证列表');
  assert.throws(() => validateRegressionYaml('android: {}\nweb: {}\ntasks: [{flow: [{sleep: 10}]}]'), /一个 Android 目标/);
  assert.throws(() => validateRegressionYaml('android: {}\ntasks: ['), /YAML 第 \d+ 行/);
});

test('recorded gestures scale to another MuMu resolution without changing manually edited commands', () => {
  const source = [
    'android: {}', 'tasks:', '  - name: 操作列表', '    flow:',
    '      - runAdbShell: input tap 300 800 # androider-screen: 600x1200',
    '      - runAdbShell: input swipe 300 1000 300 400 250 # androider-screen: 600x1200',
    '      - runAdbShell: input tap 22 33'
  ].join('\n');
  const { playback } = validateRegressionYaml(source);
  const scaled = parse(scaleRegressionGestures(playback, { width: 900, height: 1800 }));
  assert.deepEqual(scaled.tasks[0].flow.map(step => step.runAdbShell), [
    'input tap 450 1200', 'input swipe 450 1500 450 600 250', 'input tap 22 33'
  ]);
  assert.throws(() => scaleRegressionGestures(playback, { width: 1800, height: 900 }), /屏幕方向不同/);
});

test('playback input commands are routed to the app display, including key events', () => {
  const source = [
    'android: {}', 'tasks:', '  - name: 操作列表', '    flow:',
    '      - runAdbShell: input tap 300 800 # androider-screen: 600x1200',
    '      - runAdbShell: input keyevent 4',
    '      - runAdbShell: input swipe 300 1000 300 400 250 # androider-screen: 600x1200'
  ].join('\n');
  const { playback } = validateRegressionYaml(source);
  const result = parse(playbackRegressionGestures(playback, { width: 600, height: 1200 }, 6));
  assert.deepEqual(result.tasks[0].flow.map(step => step.runAdbShell), [
    'input -d 6 tap 300 800', 'input -d 6 keyevent 4', 'input -d 6 swipe 300 1000 300 400 250'
  ]);
});

test('playback respects an existing -d flag and ignores display 0', () => {
  const source = [
    'android: {}', 'tasks:', '  - name: 操作列表', '    flow:',
    '      - runAdbShell: input -d 5 tap 12 34',
    '      - runAdbShell: input keyevent 66'
  ].join('\n');
  const { playback } = validateRegressionYaml(source);
  const result = parse(playbackRegressionGestures(playback, { width: 0, height: 0 }, 6));
  assert.deepEqual(result.tasks[0].flow.map(step => step.runAdbShell), [
    'input -d 5 tap 12 34', 'input -d 6 keyevent 66'
  ]);
  const noDisplay = parse(playbackRegressionGestures(playback, { width: 0, height: 0 }, 0));
  assert.equal(noDisplay.tasks[0].flow[1].runAdbShell, 'input keyevent 66');
});
