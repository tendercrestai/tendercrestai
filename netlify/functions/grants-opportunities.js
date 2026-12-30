const kb = require('./lib/knowledge-base'), F = require('./lib/free-tools'), G = require('./lib/grants-opportunities');
exports.handler = async event => { try {
 const p = kb.parse(event, 10000); if (!F.feedsEnabled()) kb.fail(503, 'The opportunity feed is not active on this deployment.'); // 10,000 bytes covers the assistant description (up to 2,000 characters) plus answers.
 if (p.action === 'search') { kb.exact(p, ['action', 'keyword', 'page', 'cursor']); return kb.reply(200, await G.search(kb.configuration(), event, p)); }
 if (p.action === 'detail') { kb.exact(p, ['action', 'notice']); return kb.reply(200, await G.detail(kb.configuration(), event, p.notice)); }
 if (p.action === 'dossier') { kb.exact(p, ['action', 'notice', 'agency']); return kb.reply(200, await G.dossier(kb.configuration(), event, p.notice, undefined, p.agency)); }
 if (p.action === 'assistant') { kb.exact(p, ['action', 'description', 'answers', 'today']); return kb.reply(200, await G.assistant(kb.configuration(), event, p)); }
 kb.fail(400, 'Unknown action.');
} catch (e) {
 // Dec 9, 2026 fix: an exhausted ft_admit grants budget arrives here
 // as 429 with the shared "Knowledge usage or retry limit reached."
 // text (knowledge-base.js maps P0001 to it for every caller). That
 // text is wrong for this feed — the public grants feed never reads an
 // org allowance and never touches AI/knowledge quota — so name the
 // real daily limit and its UTC-midnight reset instead. The lib already
 // translates the same error at the admit call site; this is defence
 // in depth for any other 429 carrying that text out of this handler.
 // The shared mapping itself is untouched: other callers rely on it.
 if (e.status === 429 && e.message === 'Knowledge usage or retry limit reached.') return kb.reply(429, {error: G.GRANTS_LIMIT_MESSAGE});
 return kb.reply(e.status || 503, {error: e.status ? e.message : 'Grants.gov opportunities are temporarily unavailable. No grants are implied.'}); } };
