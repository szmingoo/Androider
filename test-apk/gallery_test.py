"""Verify the real Android document-picker path and copied avatar persistence."""
import json
import struct
import zlib
import xml.etree.ElementTree as ET
from ui_driver import (ROOT, OUT, SERIAL, PACKAGE, checks, adb, tree, nodes, find, tap, tap_node,
                       check, screenshot, login)

def sample_png():
    width = height = 256
    pixels = bytearray()
    for y in range(height):
        pixels.append(0)
        for x in range(width):
            if (x - 128) ** 2 + (y - 105) ** 2 < 40 ** 2 or (68 < x < 188 and 164 < y < 214):
                pixels.extend((255, 255, 255))
            else:
                pixels.extend((55 + x // 5, 140 + y // 6, 194 + x // 8))
    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(bytes(pixels))) + chunk(b'IEND', b'')

try:
    fixture = OUT / 'Androider-avatar.png'
    fixture.write_bytes(sample_png())
    adb('push', fixture, '/sdcard/Download/Androider-avatar.png')
    adb('shell', 'am', 'broadcast', '-a', 'android.intent.action.MEDIA_SCANNER_SCAN_FILE', '-d', 'file:///sdcard/Download/Androider-avatar.png')
    adb('shell', 'am', 'force-stop', PACKAGE)
    adb('shell', 'am', 'start', '-W', '-f', '0x10008000', '-n', PACKAGE + '/.MainActivity')
    if find(resource='login_button', optional=True) is not None:
        login('123456')
    tap(resource='nav_profile')
    tap(resource='change_avatar_button')
    tap(resource='android:id/button2')
    check('Cancelling built-in avatar chooser keeps current avatar', find(resource='avatar_name').get('text') == '当前头像：天空蓝')
    tap(resource='change_avatar_button')
    tap(resource='avatar_gallery')
    (OUT / 'gallery-picker.xml').write_text(ET.tostring(tree(), encoding='unicode'), encoding='utf-8')
    screenshot('07-gallery-picker.png')
    adb('shell', 'input', 'keyevent', '4')
    check('Cancelling Android image picker keeps current avatar', find(resource='avatar_name').get('text') == '当前头像：天空蓝')
    tap(resource='change_avatar_button')
    tap(resource='avatar_gallery')
    tile = next(node for node in nodes() if node.get('content-desc', '').startswith('Androider-avatar.png,'))
    tap_node(tile)
    check('Gallery image becomes the current avatar', find(resource='avatar_name').get('text') == '当前头像：相册图片')
    image = adb('exec-out', 'run-as', PACKAGE, 'cat', 'files/avatar.png', binary=True)
    check('Selected image is copied into private app storage', image.startswith(b'\x89PNG\r\n\x1a\n') and len(image) > 100)
    screenshot('08-gallery-avatar.png')
    adb('shell', 'am', 'force-stop', PACKAGE)
    adb('shell', 'am', 'start', '-W', '-f', '0x10008000', '-n', PACKAGE + '/.MainActivity')
    tap(resource='nav_profile')
    check('Gallery avatar survives process restart', find(resource='avatar_name').get('text') == '当前头像：相册图片')
    tap(resource='reset_data_button')
    tap(resource='android:id/button1')
    login('123456')
    tap(resource='nav_profile')
    check('Reset replaces gallery avatar with the default avatar', find(resource='avatar_name').get('text') == '当前头像：天空蓝')
    tap(resource='logout_button')
    tap(resource='android:id/button1')
    screenshot('09-final-login.png')
    (OUT / 'gallery-result.json').write_text(json.dumps({'device': SERIAL, 'passed': len(checks), 'checks': checks, 'initialStateRestored': True}, ensure_ascii=False, indent=2), encoding='utf-8')
    print(f'COMPLETE: {len(checks)} real-device gallery checks passed.', flush=True)
except Exception:
    try:
        screenshot('gallery-failure.png')
        (OUT / 'gallery-failure.xml').write_text(ET.tostring(tree(), encoding='unicode'), encoding='utf-8')
    except Exception:
        pass
    raise
