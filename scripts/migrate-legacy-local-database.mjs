import fs from 'node:fs';
import pg from 'pg';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

// One-time migration for this project's existing local Docker database only.
// The old physical volume stays attached; no database or volume is deleted.
const envFile = '.env';
const envText = fs.readFileSync(envFile, 'utf8');
const password = envText.match(/(?:ANDROIDER|APPAUTO)_DB_PASSWORD=(.+)/)?.[1].trim();
assert(password, 'Missing local database credential');
const volume = execFileSync('docker', ['inspect', 'appauto-postgres', '--format', '{{range .Mounts}}{{if eq .Type "volume"}}{{.Name}}{{end}}{{end}}'], { encoding: 'utf8', windowsHide: true }).trim();
assert(/^[\w.-]+$/.test(volume), 'Unexpected volume name');
const base = { host: '127.0.0.1', port: 15432, password, database: 'postgres' };
let original = new pg.Client({ ...base, user: 'appauto' });
await original.connect();
const current = (await original.query('SELECT datname FROM pg_database WHERE datname IN ($1,$2)', ['appauto', 'androider'])).rows.map(row => row.datname);
assert(current.includes('appauto') && !current.includes('androider'), 'Expected exactly one legacy database');
const connections = await original.query("SELECT pid FROM pg_stat_activity WHERE datname=$1 AND backend_type='client backend'", ['appauto']);
assert.equal(connections.rowCount, 0, 'Close existing database clients before migrating');
const temporaryUser = 'androider_migration_' + Date.now();
await original.query(`CREATE ROLE ${original.escapeIdentifier(temporaryUser)} WITH LOGIN SUPERUSER PASSWORD ${original.escapeLiteral(password)}`);
await original.end();
const migration = new pg.Client({ ...base, user: temporaryUser });
await migration.connect();
try {
  await migration.query('ALTER DATABASE appauto RENAME TO androider');
  await migration.query('ALTER ROLE appauto RENAME TO androider');
  await migration.query(`ALTER ROLE androider PASSWORD ${migration.escapeLiteral(password)}`);
} finally { await migration.end(); }
const verified = new pg.Client({ ...base, user: 'androider', database: 'androider' });
await verified.connect();
await verified.query(`DROP ROLE ${verified.escapeIdentifier(temporaryUser)}`);
const before = (await verified.query('SELECT count(*)::int AS count FROM appauto_test_cases')).rows[0].count;
await verified.query(fs.readFileSync('database/migrate-legacy-names.sql', 'utf8'));
const after = (await verified.query('SELECT count(*)::int AS count FROM androider_test_cases')).rows[0].count;
assert.equal(after, before, 'Case count must be preserved');
await verified.end();
let nextEnv = envText.replace('APPAUTO_DB_PASSWORD=', 'ANDROIDER_DB_PASSWORD=');
if (!/^ANDROIDER_DB_VOLUME=/m.test(nextEnv)) nextEnv = nextEnv.trimEnd() + `\nANDROIDER_DB_VOLUME=${volume}\n`;
fs.writeFileSync(envFile, nextEnv);
execFileSync('docker', ['stop', 'appauto-postgres'], { stdio: 'ignore', windowsHide: true });
execFileSync('docker', ['rm', 'appauto-postgres'], { stdio: 'ignore', windowsHide: true });
execFileSync('docker', ['compose', 'up', '-d', '--wait'], { stdio: 'inherit', windowsHide: true, timeout: 180000 });
console.log(JSON.stringify({ migrated: true, database: 'androider', user: 'androider', casesPreserved: after, existingVolumeReused: true }));
