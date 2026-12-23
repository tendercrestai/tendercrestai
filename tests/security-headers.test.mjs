import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

// Security audit Dec 23, 2026, M2 + M3 regression checks.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('CSP connect-src pins the exact Supabase project, no wildcard', () => {
  const toml = readFileSync(join(ROOT, 'netlify.toml'), 'utf8');
  assert.ok(!toml.includes('*.supabase.co'), 'wildcard supabase connect-src must not return');
  assert.match(toml, /connect-src[^"]*https:\/\/vfdwaqgfepvoujprtuww\.supabase\.co/);
});

test('auth.html never injects error.message via innerHTML', () => {
  const html = readFileSync(join(ROOT, 'auth.html'), 'utf8');
  assert.ok(!/innerHTML\s*=\s*[^;]*error\.message/.test(html),
    'error.message must go through textContent, not innerHTML');
  assert.match(html, /p\.textContent="Notification settings could not be loaded: "/);
});
