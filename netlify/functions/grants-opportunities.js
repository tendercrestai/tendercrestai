const kb = require('./lib/knowledge-base'), F = require('./lib/free-tools'), G = require('./lib/grants-opportunities');
exports.handler = async event => { try {
 const p = kb.parse(event, 10000); if (!F.enabled()) kb.fail(503, 'The opportunity feed is not active on this deployment.'); // 10,000 bytes covers the assistant description (up to 2,000 characters) plus answers.
 if (p.action === 'search') { kb.exact(p, ['action', 'keyword', 'page']); return kb.reply(200, await G.search(kb.configuration(), event, p)); }
 if (p.action === 'detail') { kb.exact(p, ['action', 'notice']); return kb.reply(200, await G.detail(kb.configuration(), event, p.notice)); }
 if (p.action === 'dossier') { kb.exact(p, ['action', 'notice', 'agency']); return kb.reply(200, await G.dossier(kb.configuration(), event, p.notice, undefined, p.agency)); }
 if (p.action === 'assistant') { kb.exact(p, ['action', 'description', 'answers', 'today']); return kb.reply(200, await G.assistant(kb.configuration(), event, p)); }
 kb.fail(400, 'Unknown action.');
} catch (e) { return kb.reply(e.status || 503, {error: e.status ? e.message : 'Grants.gov opportunities are temporarily unavailable. No grants are implied.'}); } };
