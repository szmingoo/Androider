import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const root = path.resolve('tools/kea2-runtime');
const archive = path.resolve('tools/python-3.12.10-embed-amd64.zip');
const python = process.env.ANDROIDER_BUILD_PYTHON || 'python';
const lockHash = createHash('sha256').update(fs.readFileSync('scripts/kea2-requirements.txt')).digest('hex');
const manifest = path.join(root, 'runtime.json');
function copyBridge() {
  fs.copyFileSync('scripts/kea2-bridge.py', path.join(root, 'bridge.py'));
  fs.copyFileSync('scripts/kea2_crud.py', path.join(root, 'kea2_crud.py'));
  fs.copyFileSync('scripts/kea2_login.py', path.join(root, 'kea2_login.py'));
}
fs.mkdirSync(root, { recursive: true });
if (fs.existsSync(manifest) && JSON.parse(fs.readFileSync(manifest, 'utf8')).lockHash === lockHash) {
  copyBridge();
  execFileSync(path.join(root, 'python.exe'), ['-B', '-c', "import kea2, uiautomator2, rtree; from importlib.metadata import version; print('Kea2 runtime ready:', version('kea2-python'))"], { stdio: 'inherit' });
  process.exit(0);
}
if (!fs.existsSync(archive)) {
  const response = await fetch('https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip');
  if (!response.ok) throw new Error(`Python download: ${response.status}`);
  fs.writeFileSync(archive, Buffer.from(await response.arrayBuffer()));
}
if (createHash('sha256').update(fs.readFileSync(archive)).digest('hex') !== '4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3') throw new Error('Python archive checksum mismatch.');
if (!fs.existsSync(path.join(root, 'python.exe'))) execFileSync(python, ['-c', 'import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])', archive, root], { stdio: 'inherit' });
fs.writeFileSync(path.join(root, 'python312._pth'), 'python312.zip\n.\nLib/site-packages\nimport site\n');
execFileSync(python, ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-compile', '--upgrade', '--target', path.join(root, 'Lib/site-packages'), '--python-version', '3.12', '--platform', 'win_amd64', '--implementation', 'cp', '--abi', 'cp312', '--only-binary=:all:', '-r', 'scripts/kea2-requirements.txt'], { stdio: 'inherit' });
copyBridge();
execFileSync(path.join(root, 'python.exe'), ['-B', '-c', "import kea2, uiautomator2, rtree; from importlib.metadata import version; print('Kea2 runtime ready:', version('kea2-python'))"], { stdio: 'inherit' });
fs.writeFileSync(manifest, JSON.stringify({ version: '1.2.4', python: '3.12.10', lockHash }));
