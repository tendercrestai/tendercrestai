import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

// RLS coverage check (Dec 23, 2026). Supabase advisor reported
// rls_disabled_in_public in production: a public table predating the
// migration history had no Row-Level Security. Every migration-created
// table already enabled RLS, so the guard migration
// 20261223090000_rls_guard_public_tables.sql closes any public table
// still missing RLS at apply time. This test keeps both halves true:
// (1) every table a migration creates enables RLS in some migration
// (explicit alter, or the pw_* dynamic array loops), and
// (2) the guard migration exists and scans pg_class for tables with
// relrowsecurity = false, revoking anon/authenticated access.

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'supabase', 'migrations');
const files = readdirSync(MIGRATIONS_DIR).filter(f => f.endsWith('.sql')).sort();
const sql = files.map(f => readFileSync(join(MIGRATIONS_DIR, f), 'utf8')).join('\n');

test('every migration-created public table enables RLS', () => {
  const created = new Set();
  for (const m of sql.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?public\.([a-z_][a-z0-9_]*)/gi)) created.add(m[1]);
  const rls = new Set();
  for (const m of sql.matchAll(/alter\s+table\s+(?:if\s+exists\s+)?public\.([a-z_][a-z0-9_]*)\s+enable\s+row\s+level\s+security/gi)) rls.add(m[1]);
  // Dynamic loops: array['a','b',...] followed shortly by enable RLS.
  for (const m of sql.matchAll(/array\[([^\]]+)\][\s\S]{0,400}?enable\s+row\s+level\s+security/gi)) {
    for (const t of m[1].matchAll(/'([a-z_][a-z0-9_]*)'/g)) rls.add(t[1]);
  }
  const missing = [...created].filter(t => !rls.has(t));
  assert.deepEqual(missing, [], `public tables created without RLS: ${missing.join(', ')}`);
  assert.ok(created.size >= 53, `expected at least 53 migration tables, saw ${created.size}`);
});

test('RLS guard migration closes pre-migration public tables', () => {
  const guard = files.find(f => f.endsWith('_rls_guard_public_tables.sql'));
  assert.ok(guard, 'guard migration missing');
  const body = readFileSync(join(MIGRATIONS_DIR, guard), 'utf8');
  assert.match(body, /not\s+c\.relrowsecurity/i);
  assert.match(body, /enable\s+row\s+level\s+security/i);
  assert.match(body, /revoke\s+all\s+on\s+public\.%I\s+from\s+public,\s*anon,\s*authenticated/i);
  assert.match(body, /alter\s+default\s+privileges\s+in\s+schema\s+public\s+revoke\s+all\s+on\s+tables\s+from\s+public,\s*anon,\s*authenticated/i);
});

test('guard hardening covers views, partitioned tables, defaults, rfp bucket', () => {
  const guard = files.find(f => f.endsWith('_security_guard_hardening.sql'));
  assert.ok(guard, 'hardening migration missing');
  const body = readFileSync(join(MIGRATIONS_DIR, guard), 'utf8');
  assert.match(body, /relkind = 'p'/);
  assert.match(body, /security_invoker = true/);
  assert.match(body, /revoke all on public\.%I from public, anon, authenticated/);
  assert.match(body, /alter default privileges in schema public revoke all on functions from public, anon, authenticated/);
  assert.match(body, /alter default privileges in schema public revoke all on sequences from public, anon, authenticated/);
  for (const p of ['rfp_storage_read_boundary','rfp_storage_insert_boundary','rfp_storage_no_update','rfp_storage_no_delete']) {
    assert.match(body, new RegExp(`create policy ${p} on storage\\.objects as restrictive`));
  }
  assert.match(body, /bucket_id <> 'rfp-documents'/);
});
