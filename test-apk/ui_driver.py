"""Real MuMu UI regression of the isolated com.androider.testlab application."""
from pathlib import Path
import json
import os
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parent
ADB = ROOT.parent / 'tools' / 'platform-tools' / 'adb.exe'
SERIAL = os.environ.get('ANDROIDER_TEST_DEVICE', '127.0.0.1:16384')
PACKAGE = 'com.androider.testlab'
OUT = ROOT / 'test-results'
OUT.mkdir(parents=True, exist_ok=True)
checks = []

def adb(*args, binary=False, allow_error=False):
    result = subprocess.run([str(ADB), '-s', SERIAL, *map(str, args)], stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
    if result.returncode and not allow_error:
        raise RuntimeError(result.stderr.decode('utf-8', errors='replace') or result.stdout.decode('utf-8', errors='replace'))
    return result.stdout if binary else result.stdout.decode('utf-8', errors='replace')

def tree():
    result = adb('shell', 'uiautomator', 'dump', '--compressed', '/sdcard/androider-test-window.xml', allow_error=True)
    if 'dumped to:' not in result:
        raise RuntimeError('UI hierarchy capture failed: ' + result)
    raw = adb('exec-out', 'cat', '/sdcard/androider-test-window.xml')
    return ET.fromstring(raw[raw.index('<?xml'):])

def nodes():
    return list(tree().iter('node'))

def find(resource=None, text=None, description=None, optional=False):
    for node in nodes():
        if resource and node.get('resource-id') != (resource if ':' in resource else PACKAGE + ':id/' + resource):
            continue
        if text is not None and node.get('text') != text:
            continue
        if description is not None and node.get('content-desc') != description:
            continue
        bounds = list(map(int, re.findall(r'\d+', node.get('bounds', ''))))
        if len(bounds) == 4 and bounds[2] > bounds[0] and bounds[3] > bounds[1]:
            return node
    if optional:
        return None
    raise AssertionError(f'UI element missing: resource={resource}, text={text}, description={description}')

def tap(resource=None, text=None, description=None):
    node = find(resource, text, description)
    tap_node(node)

def tap_node(node):
    left, top, right, bottom = map(int, re.findall(r'\d+', node.get('bounds')))
    adb('shell', 'input', 'tap', (left + right) // 2, (top + bottom) // 2)

def fill(resource, value):
    tap(resource=resource)
    adb('shell', 'input', 'keycombination', '113', '29')
    adb('shell', 'input', 'keyevent', '67')
    if value:
        adb('shell', 'input', 'text', value.replace(' ', '%s'))

def hide_keyboard():
    state = adb('shell', 'dumpsys', 'input_method')
    if 'mInputShown=true' in state or 'mIsInputViewShown=true' in state:
        adb('shell', 'input', 'keyevent', '4')

def screen(title):
    assert find(resource='screen_title').get('text') == title

def check(name, condition=True):
    assert condition, name
    checks.append(name)
    print('PASS:', name, flush=True)

def screenshot(name):
    (OUT / name).write_bytes(adb('exec-out', 'screencap', '-p', binary=True))

def login(password):
    fill('login_username', 'test')
    fill('login_password', password)
    hide_keyboard()
    tap(resource='login_button')
