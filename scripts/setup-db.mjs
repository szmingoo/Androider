import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

function docker(args) {
  const result = spawnSync('docker', args, { encoding: 'utf8', windowsHide: true });
  if (result.error) throw result.error;
  return result;
}

if (!fs.existsSync('.env')) fs.writeFileSync('.env', `ANDROIDER_DB_PASSWORD=${randomBytes(24).toString('hex')}\n`, { mode: 0o600 });
const composed = docker(['compose', 'config', '--format', 'json']);
if (composed.status !== 0) throw new Error('无法读取 PostgreSQL Compose 配置。请检查 Docker 和本机 .env。');
const config = JSON.parse(composed.stdout);
const volume = config.volumes['androider-postgres-data']?.name;
if (volume !== 'androider-postgres16-data') throw new Error('检测到旧 PostgreSQL 数据卷配置。请先迁移数据库，再使用 PostgreSQL 16 数据卷。');
const existing = docker(['container', 'inspect', '--format', '{{.Config.Image}}', config.services.postgres.container_name]);
if (existing.status === 0 && existing.stdout.trim() !== config.services.postgres.image) {
  throw new Error('现有 Androider PostgreSQL 容器使用旧镜像。请先迁移数据库，再部署 PostgreSQL 16。');
}
if (existing.status !== 0 && !/no such (?:container|object)/i.test(existing.stderr)) throw new Error('无法检查现有 PostgreSQL 容器。');
const result = spawnSync('docker', ['compose', 'up', '-d', '--wait'], { stdio: 'inherit', windowsHide: true, shell: false });
if (result.error) throw result.error;
process.exitCode = result.status || 0;
if (!result.status) console.log('PostgreSQL ready: 127.0.0.1:15432 / androider / androider. Password is stored in local .env.');
