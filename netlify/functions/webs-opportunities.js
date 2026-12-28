const kb = require('./lib/knowledge-base'), F = require('./lib/free-tools'), W = require('./lib/webs-opportunities');
exports.handler = async event => { try {
 const p = kb.parse(event, 2000); if (!F.feedsEnabled()) kb.fail(503, 'The opportunity feed is not active on this deployment.');
 if (p.action === 'search') { kb.exact(p, ['action', 'keyword', 'page']); return kb.reply(200, await W.search(kb.configuration(), event, p)); }
 if (p.action === 'detail') { kb.exact(p, ['action', 'notice']); return kb.reply(200, await W.detail(kb.configuration(), event, p.notice)); }
 kb.fail(400, 'Unknown action.');
} catch (e) { return kb.reply(e.status || 503, {error: e.status ? e.message : 'Washington WEBS opportunities are temporarily unavailable. No notices are implied.'}); } };
