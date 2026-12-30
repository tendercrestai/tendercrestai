// MCP server tests: protocol handshake, tools/list, free tool calls through
// the real site handlers, auth gating, rate-limit admission, and the OAuth
// endpoints. No network, database, or provider is touched: fetch and the
// Supabase RPC helper are stubbed per test, following free-tools.test.js.
const { test } = require('node:test'), assert = require('node:assert/strict'), crypto = require('node:crypto');
const kb = require('../netlify/functions/lib/knowledge-base');
const mcp = require('../netlify/functions/mcp');
const mcpAuth = require('../netlify/functions/mcp-auth');
const mcpAuthLib = require('../netlify/functions/lib/mcp-auth');
const { TOOL_DEFINITIONS } = require('../netlify/functions/lib/mcp-tools');
const rateLimit = require('../netlify/functions/lib/rate-limit');
const entitlement = require('../netlify/functions/lib/entitlement');

process.env.SUPABASE_URL = 'https://database.invalid';
process.env.SUPABASE_PUBLISHABLE_KEY = 'fixture-publishable-key';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture-service-key';
process.env.FREE_TOOLS_ENABLED = 'true';
process.env.KB_ENABLED = 'true';
process.env.PROPOSAL_WORKSPACE_ENABLED = 'true';
process.env.ANALYTICS_SIGNING_SECRET = 'test-only-signing-secret-at-least-32-characters';
process.env.KB_WORKER_SECRET = 'test-only-worker-secret-at-least-32-characters';
process.env.SAM_GOV_API_KEY = 'fixture-sam-key';
process.env.URL = 'https://www.tendercrestai.com';
process.env.MCP_OAUTH_SIGNING_SECRET = 'test-only-oauth-secret-at-least-32-characters';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ORG_ID = '22222222-2222-4222-8222-222222222222';
const USER = { id: USER_ID, email: 'owner@example.invalid', email_confirmed_at: new Date().toISOString() };

function event(message, headers = {}) {
  return { httpMethod: 'POST', headers: { 'x-nf-client-connection-ip': '192.0.2.1', ...headers }, body: JSON.stringify(message) };
}
function initialize(version = '2025-06-18') {
  return { jsonrpc: '2.0', id: 'init-1', method: 'initialize', params: { protocolVersion: version, capabilities: {}, clientInfo: { name: 'test-client', version: '0' } } };
}
async function rpc(handler, message, headers) {
  const response = await handler(event(message, headers));
  return { response, body: response.body ? JSON.parse(response.body) : null };
}

test('initialize negotiates the client protocol version and describes the server', async () => {
  const { response, body } = await rpc(mcp.handler, initialize('2025-06-18'));
  assert.equal(response.statusCode, 200);
  assert.equal(body.result.protocolVersion, '2025-06-18');
  assert.equal(body.result.serverInfo.name, 'tendercrest-mcp');
  assert.equal(body.result.capabilities.tools.listChanged, false);
  assert.match(body.result.instructions, /human review/);
  const older = await rpc(mcp.handler, initialize('2025-03-26'));
  assert.equal(older.body.result.protocolVersion, '2025-03-26');
  const unknown = await rpc(mcp.handler, initialize('1999-01-01'));
  assert.equal(unknown.body.result.protocolVersion, '2025-06-18');
});

test('ping, notifications, and unknown methods follow JSON-RPC shape', async () => {
  const ping = await rpc(mcp.handler, { jsonrpc: '2.0', id: 1, method: 'ping' });
  assert.deepEqual(ping.body.result, {});
  const notification = await mcp.handler(event({ jsonrpc: '2.0', method: 'notifications/initialized' }));
  assert.equal(notification.statusCode, 202);
  assert.equal(notification.body, '');
  const unknown = await rpc(mcp.handler, { jsonrpc: '2.0', id: 2, method: 'resources/list' });
  assert.equal(unknown.body.error.code, -32601);
  const bad = await mcp.handler({ httpMethod: 'POST', headers: {}, body: '{not json' });
  assert.equal(JSON.parse(bad.body).error.code, -32700);
  const batch = await mcp.handler({ httpMethod: 'POST', headers: {}, body: '[]' });
  assert.equal(JSON.parse(batch.body).error.code, -32600);
  const get = await mcp.handler({ httpMethod: 'GET', headers: {}, body: '' });
  assert.equal(get.statusCode, 405);
});

test('tools/list exposes the free and account tools with honest limits', async () => {
  const { body } = await rpc(mcp.handler, { jsonrpc: '2.0', id: 3, method: 'tools/list' });
  assert.equal(body.result.tools.length, TOOL_DEFINITIONS.length);
  const names = body.result.tools.map((t) => t.name);
  for (const name of ['shred_rfp', 'get_shred_result', 'check_bid_fit', 'get_bid_check_result', 'search_opportunities', 'get_opportunity', 'list_organizations', 'list_evidence', 'read_evidence_source', 'search_evidence', 'list_proposals', 'read_proposal', 'list_proposal_records', 'get_proposal_revision']) assert.ok(names.includes(name), name);
  for (const tool of body.result.tools) {
    assert.equal(typeof tool.description, 'string');
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(tool.requiresAuth, undefined, 'requiresAuth is internal and must not leak into tools/list');
  }
  assert.match(body.result.tools.find((t) => t.name === 'shred_rfp').description, /human review/);
  assert.match(body.result.tools.find((t) => t.name === 'check_bid_fit').description, /never a win prediction/);
});

test('every tool carries a title and explicit annotation booleans in tools/list', async () => {
  // Every tool states readOnlyHint, destructiveHint, and openWorldHint as
  // direct boolean keys. The four free job tools are honestly NOT read-only:
  // they create server-side analysis jobs and consume shared quota (and can
  // restart a stalled job), so readOnlyHint is false there; the ten pure
  // reads stay true. Nothing deletes data, so destructiveHint is false
  // everywhere. openWorldHint is true only where the tool touches an
  // external system: live SAM.gov data, or the AI extraction pipeline.
  const jobTools = ['shred_rfp', 'get_shred_result', 'check_bid_fit', 'get_bid_check_result'];
  const openWorldTools = [...jobTools, 'search_opportunities', 'get_opportunity'];
  const { body } = await rpc(mcp.handler, { jsonrpc: '2.0', id: 3, method: 'tools/list' });
  assert.equal(body.result.tools.length, 14);
  for (const tool of body.result.tools) {
    assert.equal(typeof tool.title, 'string', tool.name + ' needs a title');
    assert.ok(tool.title.length > 0, tool.name + ' title must not be empty');
    assert.ok(tool.name.length <= 64, tool.name + ' must be 64 characters or fewer');
    for (const hint of ['readOnlyHint', 'destructiveHint', 'openWorldHint']) assert.equal(typeof tool.annotations[hint], 'boolean', tool.name + ' must state ' + hint + ' as a boolean');
    assert.equal(tool.annotations.readOnlyHint, !jobTools.includes(tool.name), tool.name + ' readOnlyHint must reflect its job side effect');
    assert.equal(tool.annotations.destructiveHint, false, tool.name + ' must not be destructive');
    assert.equal(tool.annotations.openWorldHint, openWorldTools.includes(tool.name), tool.name + ' openWorldHint must reflect external interaction');
  }
  for (const tool of TOOL_DEFINITIONS) {
    assert.equal(typeof tool.title, 'string', tool.name);
    for (const hint of ['readOnlyHint', 'destructiveHint', 'openWorldHint']) assert.equal(typeof tool.annotations[hint], 'boolean', tool.name + ' must state ' + hint + ' as a boolean');
  }
});

test('free tool call searches SAM.gov through the real handler and counts against the same admission limit', async () => {
  const saved = { fetch: global.fetch, rpc: kb.rpc };
  const admissions = [];
  kb.rpc = async (config, name, args) => { if (name === 'ft_admit') admissions.push(args); return null; };
  global.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/rest/v1/ft_cache')) return new Response('[]', { status: 200 });
    if (u.includes('api.sam.gov')) return new Response(JSON.stringify({ opportunitiesData: [{ noticeId: 'a'.repeat(32), title: 'Fixture generator notice', active: 'Yes' }], totalRecords: 1 }), { status: 200 });
    throw new Error('Unexpected fetch ' + u);
  };
  try {
    const { response, body } = await rpc(mcp.handler, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'search_opportunities', arguments: { keyword: 'generator' } } });
    assert.equal(response.statusCode, 200);
    assert.equal(body.error, undefined);
    const text = body.result.content[0].text;
    assert.match(text, /Fixture generator notice/);
    assert.equal(admissions.length, 1);
    assert.equal(admissions[0].p_kind, 'sam');
    assert.equal(admissions[0].p_limit, 10);
    assert.equal(admissions[0].p_global, 50);
  } finally { global.fetch = saved.fetch; kb.rpc = saved.rpc; }
});

test('free tool call starts a shred through the real handler and counts against the 5-per-day limit', async () => {
  const saved = { fetch: global.fetch, rpc: kb.rpc };
  const admissions = [];
  kb.rpc = async (config, name, args) => { if (name === 'ft_admit') admissions.push(args); return null; };
  global.fetch = async (url) => {
    const u = String(url);
    if (u.includes('free-tools-worker-background')) return new Response('', { status: 202 });
    if (u.includes('database.invalid')) return new Response('[]', { status: 200 });
    throw new Error('Unexpected fetch ' + u);
  };
  try {
    const text = 'SECTION C REQUIREMENTS\nThe contractor shall provide weekly reports.\nThe contractor must retain records for seven years.';
    const { response, body } = await rpc(mcp.handler, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'shred_rfp', arguments: { text, title: 'Fixture solicitation', source: 'Test only', processingConsent: true } } });
    assert.equal(response.statusCode, 200);
    const parsed = JSON.parse(body.result.content[0].text);
    assert.equal(parsed.status, 'Pending');
    assert.match(parsed.token, /^[0-9a-f-]+\.[a-f0-9]{64}$/);
    assert.equal(admissions.length, 1);
    assert.equal(admissions[0].p_kind, 'shred');
    assert.equal(admissions[0].p_limit, 5);
    assert.equal(admissions[0].p_global, 25);
  } finally { global.fetch = saved.fetch; kb.rpc = saved.rpc; }
});

test('bid check tool starts through the real handler with the five answers validated', async () => {
  const saved = { fetch: global.fetch, rpc: kb.rpc };
  kb.rpc = async () => null;
  global.fetch = async (url) => {
    const u = String(url);
    if (u.includes('free-tools-worker-background')) return new Response('', { status: 202 });
    if (u.includes('database.invalid')) return new Response('[]', { status: 200 });
    throw new Error('Unexpected fetch ' + u);
  };
  try {
    const call = { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'check_bid_fit', arguments: { text: 'SECTION C REQUIREMENTS\nThe contractor shall provide weekly reports.\nThe contractor must retain records for seven years.', title: 'Fixture bid', source: 'Test only', processingConsent: true, answers: { deadline: '2027-01-15', hours: 60, eligibility: 'yes', performance: 'similar', evidence: 'most' } } } };
    const { body } = await rpc(mcp.handler, call);
    const parsed = JSON.parse(body.result.content[0].text);
    assert.equal(parsed.status, 'Pending');
    assert.ok(parsed.token);
    const bad = await rpc(mcp.handler, { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'check_bid_fit', arguments: { text: 'x'.repeat(50), title: 'Bad', source: 'Test', processingConsent: true, answers: { deadline: 'not-a-date', hours: 1, eligibility: 'yes', performance: 'similar', evidence: 'most' } } } });
    assert.equal(bad.body.result.isError, true);
    assert.match(bad.body.result.content[0].text, /deadline/);
  } finally { global.fetch = saved.fetch; kb.rpc = saved.rpc; }
});

test('account tool without a token is rejected with 401 and never reaches the handler', async () => {
  let reached = false;
  const handler = mcp.createHandler({ tools: { knowledge: async () => { reached = true; return { statusCode: 200, body: '{}' }; } } });
  const { response, body } = await rpc(handler, { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'list_evidence', arguments: { orgId: ORG_ID } } });
  assert.equal(response.statusCode, 401);
  assert.equal(body.error.code, -32001);
  assert.match(body.error.message, /Sign in/);
  assert.equal(reached, false);
});

test('a presented Bearer token that does not verify is rejected before any tool runs', async () => {
  const saved = { fetch: global.fetch };
  global.fetch = async (url) => {
    if (String(url).includes('/auth/v1/user')) return new Response('{}', { status: 401 });
    throw new Error('Unexpected fetch ' + url);
  };
  try {
    const { response, body } = await rpc(mcp.handler, { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'search_opportunities', arguments: {} } }, { authorization: 'Bearer invalid-token' });
    assert.equal(response.statusCode, 401);
    assert.match(body.error.message, /invalid or expired/);
    assert.match(response.headers['WWW-Authenticate'], /oauth-protected-resource/);
  } finally { global.fetch = saved.fetch; }
});

test('a verified Bearer token reaches the account tool through the real verification path', async () => {
  const saved = { fetch: global.fetch, pat: process.env.AIRTABLE_PAT };
  process.env.AIRTABLE_PAT = 'fixture-pat';
  entitlement.clearEntitlementCache();
  global.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/auth/v1/user')) return new Response(JSON.stringify(USER), { status: 200 });
    if (u.includes('kb_memberships')) return new Response(JSON.stringify([{ org_id: ORG_ID, role: 'owner', kb_organizations: { id: ORG_ID, name: 'Fixture Org' } }]), { status: 200 });
    // Entitlement gate (Dec 27, 2026): active complimentary company.
    if (u.includes('api.airtable.com')) return new Response(JSON.stringify({ records: [{ id: 'recFixture', createdTime: new Date(Date.now() - 86400000).toISOString(), fields: { Status: 'Active', 'Complimentary Access': true, 'Calculated Tier': 'Pro ($299/mo)' } }] }), { status: 200 });
    if (u.includes('cc_')) return new Response(JSON.stringify([]), { status: 200 });
    throw new Error('Unexpected fetch ' + u);
  };
  try {
    const { response, body } = await rpc(mcp.handler, { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'list_organizations', arguments: {} } }, { authorization: 'Bearer ' + mcpAuthLib.issueAccessToken({ userId: USER_ID, clientId: 'test-client', supabaseAccessToken: 'fixture-access-token', expiresInSeconds: 3600 }).token });
    assert.equal(response.statusCode, 200);
    assert.match(body.result.content[0].text, /Fixture Org/);
  } finally { global.fetch = saved.fetch; if (saved.pat === undefined) delete process.env.AIRTABLE_PAT; else process.env.AIRTABLE_PAT = saved.pat; }
});

test('OAuth metadata needs the signing secret and describes the endpoints when configured', async () => {
  const meta = { httpMethod: 'GET', path: '/.well-known/oauth-authorization-server', headers: {}, body: '' };
  const ok = await mcpAuth.handler(meta);
  assert.equal(ok.statusCode, 200);
  const body = JSON.parse(ok.body);
  assert.equal(body.issuer, 'https://www.tendercrestai.com');
  assert.equal(body.authorization_endpoint, 'https://www.tendercrestai.com/oauth/authorize');
  assert.equal(body.token_endpoint, 'https://www.tendercrestai.com/oauth/token');
  assert.deepEqual(body.code_challenge_methods_supported, ['S256']);
  assert.deepEqual(body.grant_types_supported, ['authorization_code', 'refresh_token']);
  delete process.env.MCP_OAUTH_SIGNING_SECRET;
  try {
    const missing = await mcpAuth.handler(meta);
    assert.equal(missing.statusCode, 503);
    assert.match(JSON.parse(missing.body).error, /not configured/);
  } finally { process.env.MCP_OAUTH_SIGNING_SECRET = 'test-only-oauth-secret-at-least-32-characters'; }
});

test('dynamic client registration validates redirect URIs', async () => {
  const register = (redirect_uris) => mcpAuth.handler({ httpMethod: 'POST', path: '/oauth/register', headers: { 'x-nf-client-connection-ip': '192.0.2.21' }, body: JSON.stringify({ redirect_uris }) });
  const bad = await register(['https://evil.invalid/cb', 'javascript:alert(1)']);
  assert.equal(bad.statusCode, 400);
  const loopback = await register(['http://127.0.0.1:54321/callback']);
  assert.equal(loopback.statusCode, 201);
  assert.match(JSON.parse(loopback.body).client_id, /^[0-9a-f-]{36}$/);
  assert.equal(JSON.parse(loopback.body).token_endpoint_auth_method, 'none');
});

test('authorize page requires valid OAuth params and PKCE challenge', async () => {
  const base = { client_id: 'test-client', redirect_uri: 'https://client.example.invalid/callback', code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256', state: 'xyz' };
  const page = await mcpAuth.handler({ httpMethod: 'GET', path: '/oauth/authorize', queryStringParameters: { response_type: 'code', ...base }, headers: {}, body: '' });
  assert.equal(page.statusCode, 200);
  assert.match(page.headers['Content-Type'], /text\/html/);
  assert.match(page.body, /Connect TenderCrest AI/);
  assert.match(page.body, /test-client/);
  // The credential page must not be frameable, and its inline script/style
  // run under a per-response nonce (Netlify's own RUM script stays allowed
  // via 'self').
  assert.equal(page.headers['X-Frame-Options'], 'DENY');
  assert.equal(page.headers['Referrer-Policy'], 'strict-origin-when-cross-origin');
  assert.match(page.headers['Content-Security-Policy'], /frame-ancestors 'none'/);
  const nonce = page.headers['Content-Security-Policy'].match(/script-src 'nonce-([^']+)'/)[1];
  assert.ok(page.body.includes('<script nonce="' + nonce + '">'), 'inline script carries the CSP nonce');
  assert.ok(page.body.includes('<style nonce="' + nonce + '">'), 'inline style carries the CSP nonce');
  const bad = await mcpAuth.handler({ httpMethod: 'GET', path: '/oauth/authorize', queryStringParameters: { response_type: 'code', ...base, code_challenge_method: 'plain' }, headers: {}, body: '' });
  assert.equal(bad.statusCode, 400);
});

test('authorize page accepts a long client state, as OpenAI Connect sends', async () => {
  // OpenAI's Connect flow sends a long opaque state (base64-encoded context,
  // well over 500 characters). The old 500-character cap rejected it with
  // {"error":"Invalid state."} instead of the sign-in page, three times with
  // fresh states and no prior TenderCrest session. The state is only echoed
  // back after the user signs in and approves, so a long state must reach
  // the login page; a state past the cap is still rejected.
  const base = { client_id: 'test-client', redirect_uri: 'https://client.example.invalid/callback', code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256' };
  const openAiState = Buffer.from(JSON.stringify({ csrf: crypto.randomBytes(32).toString('hex'), s: 'oauth_s_' + crypto.randomBytes(16).toString('hex'), app: 'tendercrest-ai', pad: 'x'.repeat(400) })).toString('base64url');
  assert.ok(openAiState.length > 500, 'fixture state must exceed the old 500-character cap, got ' + openAiState.length);
  const page = await mcpAuth.handler({ httpMethod: 'GET', path: '/oauth/authorize', queryStringParameters: { response_type: 'code', ...base, state: openAiState }, headers: {}, body: '' });
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /Connect TenderCrest AI/);
  assert.ok(page.body.includes(openAiState), 'the long state must be echoed into the login page so consent returns it');
  const tooLong = await mcpAuth.handler({ httpMethod: 'GET', path: '/oauth/authorize', queryStringParameters: { response_type: 'code', ...base, state: 's'.repeat(4097) }, headers: {}, body: '' });
  assert.equal(tooLong.statusCode, 400);
  assert.match(JSON.parse(tooLong.body).error, /Invalid state/);
});

test('authorize page shows a consent step and a code needs explicit approval', async () => {
  const base = { client_id: 'test-client', redirect_uri: 'https://client.example.invalid/callback', code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256', state: 'xyz' };
  const page = await mcpAuth.handler({ httpMethod: 'GET', path: '/oauth/authorize', queryStringParameters: { response_type: 'code', ...base }, headers: {}, body: '' });
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /Review this connection/);
  assert.match(page.body, /Your connection code will be sent to/);
  assert.match(page.body, /mcp:read/);
  assert.match(page.body, /Approve and connect/);
  assert.match(page.body, /Deny/);
  assert.match(page.body, /consent:true/);
  const saved = { fetch: global.fetch };
  global.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/auth/v1/token')) return new Response(JSON.stringify({ access_token: 'new-access-token', refresh_token: 'new-refresh-token', expires_in: 3600 }), { status: 200 });
    if (u.includes('/auth/v1/user')) return new Response(JSON.stringify(USER), { status: 200 });
    if (u.includes('/auth/v1/user')) return new Response(JSON.stringify(USER), { status: 200 });
    throw new Error('Unexpected fetch ' + u);
  };
  try {
    const authorizeCall = (extra) => mcpAuth.handler({ httpMethod: 'POST', path: '/oauth/authorize', headers: { 'x-nf-client-connection-ip': '192.0.2.22' }, body: JSON.stringify({ ...base, refresh_token: 'fixture-refresh-token', ...extra }) });
    const withoutConsent = await authorizeCall({});
    assert.equal(withoutConsent.statusCode, 400);
    assert.match(JSON.parse(withoutConsent.body).error, /Approve this connection/);
    const approved = await authorizeCall({ consent: true });
    assert.equal(approved.statusCode, 200);
    const redirect = JSON.parse(approved.body).redirect;
    assert.ok(redirect.startsWith('https://client.example.invalid/callback?code='), redirect);
    assert.match(redirect, /state=xyz/);
  } finally { global.fetch = saved.fetch; }
});

test('token endpoint accepts form-encoded requests as RFC 6749 requires', async () => {
  const challenge = mcpAuthLib.pkceChallenge('fixture-verifier-0123456789-abcdefghijklmnopqrstuvwxyz');
  const code = mcpAuthLib.issueCode({ userId: USER_ID, clientId: 'test-client', redirectUri: 'https://client.example.invalid/callback', codeChallenge: challenge, refreshToken: 'fixture-refresh-token' });
  const saved = { fetch: global.fetch };
  global.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/auth/v1/token')) return new Response(JSON.stringify({ access_token: 'new-access-token', refresh_token: 'new-refresh-token', expires_in: 3600 }), { status: 200 });
    if (u.includes('/auth/v1/user')) return new Response(JSON.stringify(USER), { status: 200 });
    throw new Error('Unexpected fetch ' + u);
  };
  try {
    const formCall = (fields) => mcpAuth.handler({ httpMethod: 'POST', path: '/oauth/token', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-nf-client-connection-ip': '192.0.2.23' }, body: new URLSearchParams(fields).toString() });
    const good = await formCall({ grant_type: 'authorization_code', code, redirect_uri: 'https://client.example.invalid/callback', client_id: 'test-client', code_verifier: 'fixture-verifier-0123456789-abcdefghijklmnopqrstuvwxyz' });
    assert.equal(good.statusCode, 200);
    const tokens = JSON.parse(good.body);
    assert.notEqual(tokens.access_token, 'new-access-token', 'client must not receive the raw Supabase access token');
    assert.notEqual(tokens.refresh_token, 'new-refresh-token', 'client must not receive the raw Supabase refresh token');
    assert.ok(!tokens.access_token.includes('new-access-token'));
    const accessPayload = mcpAuthLib.decodeAccessToken(tokens.access_token);
    assert.equal(accessPayload.scope, 'mcp:read');
    assert.equal(accessPayload.userId, USER_ID);
    assert.equal(accessPayload.clientId, 'test-client');
    assert.equal(accessPayload.accessToken, 'new-access-token');
    assert.ok(accessPayload.exp - Date.now() <= 60 * 60 * 1000);
    const refreshPayload = mcpAuthLib.tryDecodeRefreshToken(tokens.refresh_token);
    assert.equal(refreshPayload.refreshToken, 'new-refresh-token');
    assert.equal(refreshPayload.clientId, 'test-client');
    assert.equal(tokens.token_type, 'Bearer');
    assert.equal(tokens.scope, 'mcp:read');
    const wrongVerifier = await formCall({ grant_type: 'authorization_code', code, redirect_uri: 'https://client.example.invalid/callback', client_id: 'test-client', code_verifier: 'wrong-verifier-0123456789-abcdefghijklmnopqrstuvwxyz' });
    assert.equal(wrongVerifier.statusCode, 400);
    assert.equal(JSON.parse(wrongVerifier.body).error, 'invalid_grant');
    const refreshed = await formCall({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: 'test-client' });
    assert.equal(refreshed.statusCode, 200);
    assert.equal(mcpAuthLib.decodeAccessToken(JSON.parse(refreshed.body).access_token).accessToken, 'new-access-token');
    const wrongClient = await formCall({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: 'other-client' });
    assert.equal(wrongClient.statusCode, 400);
    // Legacy migration: a raw pre-scoped refresh token exchanges into a scoped pair.
    const legacy = await formCall({ grant_type: 'refresh_token', refresh_token: 'new-refresh-token' });
    assert.equal(legacy.statusCode, 200);
    assert.notEqual(JSON.parse(legacy.body).access_token, 'new-access-token');
    // A form body sent without the form content type is still accepted.
    const noHeader = await mcpAuth.handler({ httpMethod: 'POST', path: '/oauth/token', headers: { 'x-nf-client-connection-ip': '192.0.2.23' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: 'new-refresh-token' }).toString() });
    assert.equal(noHeader.statusCode, 200);
    // A body that is neither valid JSON nor valid form data still fails 400.
    const garbage = await mcpAuth.handler({ httpMethod: 'POST', path: '/oauth/token', headers: { 'content-type': 'application/json', 'x-nf-client-connection-ip': '192.0.2.23' }, body: '{not json' });
    assert.equal(garbage.statusCode, 400);
    assert.equal(JSON.parse(garbage.body).error, 'Invalid JSON.');
  } finally { global.fetch = saved.fetch; }
});

test('authorization codes are opaque, bound, and expire; PKCE is enforced at the token endpoint', async () => {
  const challenge = mcpAuthLib.pkceChallenge('fixture-verifier-0123456789-abcdefghijklmnopqrstuvwxyz');
  assert.equal(challenge.length, 43);
  const code = mcpAuthLib.issueCode({ userId: USER_ID, clientId: 'test-client', redirectUri: 'https://client.example.invalid/callback', codeChallenge: challenge, refreshToken: 'fixture-refresh-token' });
  const payload = mcpAuthLib.decryptCode(code);
  assert.equal(payload.userId, USER_ID);
  assert.equal(payload.refreshToken, 'fixture-refresh-token');
  assert.ok(!code.includes('fixture-refresh-token'), 'the refresh token must not be readable in the code');
  assert.throws(() => mcpAuthLib.decryptCode(code.slice(0, -4) + 'AAAA'), (e) => e.status === 400);
  const expired = mcpAuthLib.encryptCode({ type: 'mcp_auth_code', userId: USER_ID, clientId: 'test-client', redirectUri: 'https://client.example.invalid/callback', codeChallenge: challenge, refreshToken: 'fixture-refresh-token', exp: Date.now() - 1000 });
  const saved = { fetch: global.fetch };
  global.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/auth/v1/token')) return new Response(JSON.stringify({ access_token: 'new-access-token', refresh_token: 'new-refresh-token', expires_in: 3600 }), { status: 200 });
    if (u.includes('/auth/v1/user')) return new Response(JSON.stringify(USER), { status: 200 });
    throw new Error('Unexpected fetch ' + u);
  };
  try {
    const tokenCall = (body) => mcpAuth.handler({ httpMethod: 'POST', path: '/oauth/token', headers: { 'x-nf-client-connection-ip': '192.0.2.24' }, body: JSON.stringify(body) });
    const wrongVerifier = await tokenCall({ grant_type: 'authorization_code', code, redirect_uri: 'https://client.example.invalid/callback', client_id: 'test-client', code_verifier: 'wrong-verifier-0123456789-abcdefghijklmnopqrstuvwxyz' });
    assert.equal(wrongVerifier.statusCode, 400);
    assert.equal(JSON.parse(wrongVerifier.body).error, 'invalid_grant');
    const expiredCall = await tokenCall({ grant_type: 'authorization_code', code: expired, redirect_uri: 'https://client.example.invalid/callback', client_id: 'test-client', code_verifier: 'fixture-verifier-0123456789-abcdefghijklmnopqrstuvwxyz' });
    assert.equal(expiredCall.statusCode, 400);
    const good = await tokenCall({ grant_type: 'authorization_code', code, redirect_uri: 'https://client.example.invalid/callback', client_id: 'test-client', code_verifier: 'fixture-verifier-0123456789-abcdefghijklmnopqrstuvwxyz' });
    assert.equal(good.statusCode, 200);
    const tokens = JSON.parse(good.body);
    assert.notEqual(tokens.access_token, 'new-access-token', 'client must not receive the raw Supabase access token');
    assert.notEqual(tokens.refresh_token, 'new-refresh-token', 'client must not receive the raw Supabase refresh token');
    assert.ok(!tokens.access_token.includes('new-access-token'));
    const accessPayload = mcpAuthLib.decodeAccessToken(tokens.access_token);
    assert.equal(accessPayload.scope, 'mcp:read');
    assert.equal(accessPayload.userId, USER_ID);
    assert.equal(accessPayload.clientId, 'test-client');
    assert.equal(accessPayload.accessToken, 'new-access-token');
    assert.ok(accessPayload.exp - Date.now() <= 60 * 60 * 1000);
    const refreshPayload = mcpAuthLib.tryDecodeRefreshToken(tokens.refresh_token);
    assert.equal(refreshPayload.refreshToken, 'new-refresh-token');
    assert.equal(refreshPayload.clientId, 'test-client');
    assert.equal(tokens.token_type, 'Bearer');
    const refreshed = await tokenCall({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: 'test-client' });
    assert.equal(refreshed.statusCode, 200);
    assert.equal(mcpAuthLib.decodeAccessToken(JSON.parse(refreshed.body).access_token).accessToken, 'new-access-token');
  } finally { global.fetch = saved.fetch; }
});

test('OAuth endpoints enforce per-IP admission', async () => {
  rateLimit.reset();
  const register = (ip) => mcpAuth.handler({ httpMethod: 'POST', path: '/oauth/register', headers: { 'x-nf-client-connection-ip': ip }, body: JSON.stringify({ redirect_uris: ['http://127.0.0.1:54321/callback'] }) });
  for (let i = 0; i < 10; i++) assert.equal((await register('192.0.2.25')).statusCode, 201);
  const limited = await register('192.0.2.25');
  assert.equal(limited.statusCode, 429);
  assert.match(JSON.parse(limited.body).error, /Too many requests/);
  // A different client is unaffected by the first client's budget.
  assert.equal((await register('192.0.2.26')).statusCode, 201);
  // Authorize POST and token are admitted on their own budgets: pre-fill them
  // directly, then one handler call each must answer 429 before any Supabase
  // call happens.
  const authorizeEvent = { headers: { 'x-nf-client-connection-ip': '192.0.2.27' } };
  for (let i = 0; i < 30; i++) rateLimit.admit(authorizeEvent, 'oauth_authorize', 30, 15 * 60 * 1000);
  const authorizeLimited = await mcpAuth.handler({ httpMethod: 'POST', path: '/oauth/authorize', headers: { 'x-nf-client-connection-ip': '192.0.2.27' }, body: JSON.stringify({ client_id: 'test-client', redirect_uri: 'https://client.example.invalid/callback', code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', state: 'xyz', refresh_token: 'fixture-refresh-token', consent: true }) });
  assert.equal(authorizeLimited.statusCode, 429);
  const tokenEvent = { headers: { 'x-nf-client-connection-ip': '192.0.2.28' } };
  for (let i = 0; i < 120; i++) rateLimit.admit(tokenEvent, 'oauth_token', 120, 15 * 60 * 1000);
  const tokenLimited = await mcpAuth.handler({ httpMethod: 'POST', path: '/oauth/token', headers: { 'x-nf-client-connection-ip': '192.0.2.28' }, body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: 'new-refresh-token' }) });
  assert.equal(tokenLimited.statusCode, 429);
});

test('MCP handshake methods enforce per-IP admission', async () => {
  rateLimit.reset();
  const listCall = (ip) => rpc(mcp.handler, { jsonrpc: '2.0', id: 'limit-1', method: 'tools/list' }, { 'x-nf-client-connection-ip': ip });
  for (let i = 0; i < 120; i++) assert.equal((await listCall('192.0.2.29')).response.statusCode, 200);
  const limited = await listCall('192.0.2.29');
  assert.equal(limited.response.statusCode, 429);
  assert.match(limited.body.error, /Too many requests/);
  // initialize shares the same handshake budget.
  const initLimited = await rpc(mcp.handler, initialize('2025-06-18'), { 'x-nf-client-connection-ip': '192.0.2.29' });
  assert.equal(initLimited.response.statusCode, 429);
  // A different client is unaffected.
  assert.equal((await listCall('192.0.2.30')).response.statusCode, 200);
});

test('scoped MCP tokens reject expiry, wrong scope, refresh-as-access, and cross-user binding', async () => {
  const expired = mcpAuthLib.encryptCode({ type: 'mcp_access_token', scope: 'mcp:read', userId: USER_ID, clientId: 'test-client', accessToken: 'fixture-access-token', exp: Date.now() - 1000 });
  const wrongScope = mcpAuthLib.encryptCode({ type: 'mcp_access_token', scope: 'mcp:write', userId: USER_ID, clientId: 'test-client', accessToken: 'fixture-access-token', exp: Date.now() + 60000 });
  const refresh = mcpAuthLib.issueRefreshToken({ userId: USER_ID, clientId: 'test-client', supabaseRefreshToken: 'fixture-refresh-token' });
  for (const token of [expired, wrongScope, refresh, 'raw-supabase-session-token']) {
    const { response } = await rpc(mcp.handler, { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'list_organizations', arguments: {} } }, { authorization: 'Bearer ' + token });
    assert.equal(response.statusCode, 401);
    assert.match(response.headers['WWW-Authenticate'], /scope="mcp:read"/);
  }
  // Token bound to another user: embedded session verifies as USER, binding differs.
  const saved = { fetch: global.fetch };
  global.fetch = async (url) => {
    if (String(url).includes('/auth/v1/user')) return new Response(JSON.stringify(USER), { status: 200 });
    throw new Error('Unexpected fetch ' + url);
  };
  try {
    const other = mcpAuthLib.issueAccessToken({ userId: '99999999-9999-4999-8999-999999999999', clientId: 'test-client', supabaseAccessToken: 'fixture-access-token', expiresInSeconds: 3600 }).token;
    const { response, body } = await rpc(mcp.handler, { jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'list_organizations', arguments: {} } }, { authorization: 'Bearer ' + other });
    assert.equal(response.statusCode, 401);
    assert.match(body.error.message, /does not match/);
  } finally { global.fetch = saved.fetch; }
});
