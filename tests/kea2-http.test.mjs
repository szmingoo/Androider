import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const python = path.resolve('tools/kea2-runtime/python.exe');
test('Kea2 applies HTTP timeout to ADB handshake and to an actually stalled response socket', { skip: !fs.existsSync(python) }, () => {
  const output = execFileSync(python, ['-B', '-c', String.raw`
import importlib.util, socket, threading, time
spec = importlib.util.spec_from_file_location('bridge', 'scripts/kea2-bridge.py')
bridge = importlib.util.module_from_spec(spec); spec.loader.exec_module(bridge)
bridge.configure_http_timeouts()
from uiautomator2.core import AdbHTTPConnection
server = socket.socket(); server.bind(('127.0.0.1', 0)); server.listen(1)
done = threading.Event()
def serve():
    connection, _ = server.accept()
    try:
        connection.recv(1024)
        done.wait(2)
    finally:
        connection.close(); server.close()
threading.Thread(target=serve, daemon=True).start()
class Transport:
    def __init__(self, connection): self.conn = connection
    def send_command(self, command): assert command == 'tcp:8090'
    def check_okay(self): pass
    def close(self): self.conn.close()
class Device:
    def open_transport(self, timeout):
        assert timeout == 0.15
        return Transport(socket.create_connection(server.getsockname()))
connection = AdbHTTPConnection(Device(), 8090); connection.timeout = 0.15
start = time.monotonic()
try:
    connection.request('GET', '/ping')
    assert connection.sock.gettimeout() == 0.15
    try:
        connection.getresponse()
        raise AssertionError('stalled response must time out')
    except TimeoutError:
        assert time.monotonic() - start < 1
finally:
    connection.close(); done.set()
print('PASS bounded ADB HTTP response')
`], { encoding: 'utf8', timeout: 10000, windowsHide: true });
  assert.match(output, /PASS bounded/);
});
