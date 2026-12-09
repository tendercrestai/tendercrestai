import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

// Migration reference check (Dec 9, 2026). PR #138's migration
// (20261209000000_proposal_share_track_price.sql) failed in the production
// Supabase SQL Editor with: relation "public.workspaces" does not exist,
// while creating a function that queried public.workspaces. Diagnosis from
// a fresh clone proved the file on main was clean (200 lines, no
// proposal_share_tier_ok, no workspaces reference) — the browser had run
// a wrong copy fetched from the web minutes after the merge. No code fix
// was needed, but the defect class must be guarded: a migration must never
// reference a public table that no migration creates. This test parses every
// migration in supabase/migrations in filename order and asserts every
// public.<table> it references resolves to a relation created by that
// migration or an earlier one.

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'supabase', 'migrations');

// Remove -- line comments and /* */ block comments, keeping string
// literals (single-quoted, double-quoted, dollar-quoted) verbatim so a
// 'public.<table>'::regclass literal still counts as a reference.
export function stripComments(sql) {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const two = sql.slice(i, i + 2);
    if (two === '--') {
      const end = sql.indexOf('\n', i);
      i = end === -1 ? sql.length : end;
      out += '\n';
    } else if (two === '/*') {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? sql.length : end + 2;
      out += ' ';
    } else if (sql[i] === "'") {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") { j += 2; continue; }
          j += 1;
          break;
        }
        j += 1;
      }
      out += sql.slice(i, j);
      i = j;
    } else if (sql[i] === '"') {
      let j = i + 1;
      while (j < sql.length && sql[j] !== '"') j += 1;
      out += sql.slice(i, j + 1);
      i = j + 1;
    } else if (sql[i] === '$') {
      // Dollar-quoted body: $tag$ ... $tag$ (tag may be empty).
      const tag = /^\$[a-zA-Z_][a-zA-Z0-9_]*\$|^\$\$/.exec(sql.slice(i));
      if (tag) {
        const close = sql.indexOf(tag[0], i + tag[0].length);
        const end = close === -1 ? sql.length : close + tag[0].length;
        out += sql.slice(i, end);
        i = end;
      } else {
        out += sql[i];
        i += 1;
      }
    } else {
      out += sql[i];
      i += 1;
    }
  }
  return out;
}

const DEFINITION_PATTERNS = [
  /\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?public\.([a-z_][a-z0-9_]*)/gi,
  /\bcreate\s+(?:or\s+replace\s+)?view\s+public\.([a-z_][a-z0-9_]*)/gi,
  /\bcreate\s+materialized\s+view\s+(?:if\s+not\s+exists\s+)?public\.([a-z_][a-z0-9_]*)/gi,
  /\bcreate\s+sequence\s+(?:if\s+not\s+exists\s+)?public\.([a-z_][a-z0-9_]*)/gi,
  /\bcreate\s+(?:or\s+replace\s+)?function\s+public\.([a-z_][a-z0-9_]*)/gi,
  /\bcreate\s+type\s+public\.([a-z_][a-z0-9_]*)/gi,
];

// Table references only. Function names (create function, on function,
// perform/select calls) are deliberately excluded: public.kb_require() and
// friends are functions, not tables, and a call is not a table reference.
const REFERENCE_PATTERNS = [
  /\bfrom\s+public\.([a-z_][a-z0-9_]*)/gi,
  /\bjoin\s+public\.([a-z_][a-z0-9_]*)/gi,
  /\binsert\s+into\s+public\.([a-z_][a-z0-9_]*)/gi,
  /\bupdate\s+public\.([a-z_][a-z0-9_]*)/gi,
  /\bdelete\s+from\s+public\.([a-z_][a-z0-9_]*)/gi,
  /\breferences\s+public\.([a-z_][a-z0-9_]*)/gi,
  /\balter\s+table\s+(?:if\s+exists\s+)?public\.([a-z_][a-z0-9_]*)/gi,
  /\bdrop\s+table\s+(?:if\s+exists\s+)?public\.([a-z_][a-z0-9_]*)/gi,
  /\btruncate\s+(?:table\s+)?public\.([a-z_][a-z0-9_]*)/gi,
  /\breturns\s+(?:setof\s+)?public\.([a-z_][a-z0-9_]*)/gi,
  /\bon\s+(?:table\s+)?(?!function\b)\s*public\.([a-z_][a-z0-9_]*)/gi,
  /\bdeclare\s+[a-z_][a-z0-9_]*\s+public\.([a-z_][a-z0-9_]*)/gi,
  /\bon\s+sequence\s+public\.([a-z_][a-z0-9_]*)/gi,
  /'(public\.[a-z_][a-z0-9_]*)'::regclass/gi,
];

function collect(sql, patterns) {
  const names = new Set();
  for (const re of patterns) {
    re.lastIndex = 0;
    for (const m of sql.matchAll(re)) names.add(m[1].replace(/^public\./, ''));
  }
  return names;
}

export function collectDefinitions(sql) {
  return collect(sql, DEFINITION_PATTERNS);
}

export function collectTableReferences(sql) {
  return collect(sql, REFERENCE_PATTERNS);
}

// Check a map of filename -> SQL, in filename order. Returns an array of
// {file, missing[]} — one entry per file with at least one unresolvable
// reference. A relation defined anywhere in the same file counts for that
// file: plpgsql validates lazily, so same-file forward references are legal.
// A relation defined only by a LATER migration does not count: that would
// fail at real apply time.
export function checkMigrations(files) {
  const known = new Set();
  const problems = [];
  for (const file of Object.keys(files).sort()) {
    const sql = stripComments(files[file]);
    for (const d of collectDefinitions(sql)) known.add(d);
    const missing = [...collectTableReferences(sql)].filter((r) => {
      if (known.has(r)) return false;
      // Serial/bigserial columns auto-create a <table>_id_seq sequence.
      if (r.endsWith('_id_seq') && known.has(r.slice(0, -7))) return false;
      return true;
    });
    if (missing.length) problems.push({file, missing: missing.sort()});
  }
  return problems;
}

test('migration references: every public table referenced resolves to a relation created by that migration or an earlier one', () => {
  const files = {};
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql'))) {
    files[file] = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
  }
  assert.ok(Object.keys(files).length > 0, 'expected migration files to exist');
  assert.ok('20261209000000_proposal_share_track_price.sql' in files, 'PR #138 migration must be checked');
  const problems = checkMigrations(files);
  assert.deepEqual(problems, [], `migrations reference tables no migration creates: ${JSON.stringify(problems)}`);
});

test('migration references: the detector flags a reference to a table no migration creates', () => {
  const bad = checkMigrations({
    '20261209000000_a.sql': 'create table public.kb_organizations (id uuid primary key);',
    '20261209000001_b.sql': [
      'create function public.pw_proposal_share_tier_ok(p_org uuid) returns boolean',
      'language plpgsql as $$ begin',
      '  return exists(select 1 from public.workspaces w where w.org_id = p_org);',
      'end $$;',
    ].join('\n'),
  });
  assert.deepEqual(bad, [{file: '20261209000001_b.sql', missing: ['workspaces']}]);
});

test('migration references: a table created by a later migration does not count', () => {
  const bad = checkMigrations({
    '20261209000000_a.sql': 'select 1 from public.later_table;',
    '20261209000001_b.sql': 'create table public.later_table (id uuid primary key);',
  });
  assert.deepEqual(bad, [{file: '20261209000000_a.sql', missing: ['later_table']}]);
});

test('migration references: same-file forward references and function calls are not flagged', () => {
  const problems = checkMigrations({
    '20261209000000_a.sql': [
      'create function public.pw_share_open(p_id uuid) returns setof public.proposal_shares',
      'language plpgsql as $$ declare s public.proposal_shares; begin',
      '  perform public.kb_require(p_org, p_user, array[]::text[]);',
      '  return query select * from public.proposal_shares where id = p_id;',
      'end $$;',
      'create table public.proposal_shares (id uuid primary key);',
    ].join('\n'),
  });
  assert.deepEqual(problems, []);
});
