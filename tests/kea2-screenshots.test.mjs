import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const python = path.resolve('tools/kea2-runtime/python.exe');
test('screenshot switch is parsed by the bundled Kea2 CLI as all-step capture, with and without rules', { skip: !fs.existsSync(python) }, () => {
  const output = execFileSync(python, ['-B', '-c', String.raw`
import importlib.util
from kea2.kea_launcher import parse_args, _sanitize_args
spec = importlib.util.spec_from_file_location('bridge', 'scripts/kea2-bridge.py')
bridge = importlib.util.module_from_spec(spec); spec.loader.exec_module(bridge)
base = dict(deviceId='127.0.0.1:16384', packageName='com.example.test', directory='C:/test output',
            id='test', minutes=1, throttleMs=300, maxEvents=5, deviceRoot='/sdcard/test')
for enabled in (None, False, True):
    for rules in (False, True):
        config = dict(base, script=rules)
        if enabled is not None: config['takeScreenshots'] = enabled
        args = parse_args(bridge.run_arguments(config)[1:]); _sanitize_args(args)
        assert args.take_screenshots is bool(enabled)
        assert args.pre_failure_screenshots == 0 and args.post_failure_screenshots == 0
        assert args.profile_period == 25
        assert bool(args.propertytest_args) is rules
        assert args.output_dir == base['directory']
print('PASS real Kea2 screenshot arguments')
`], { encoding: 'utf8', timeout: 10000, windowsHide: true });
  assert.match(output, /PASS real Kea2/);
});
