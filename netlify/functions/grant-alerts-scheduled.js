// Native Netlify scheduled function: one daily alert run for every saved
// Grants.gov search (Feature 5). The runner emails at most one alert per
// saved search per day, at most 5 per organization per day, and nothing
// when a run finds no new matches. No email is sent during a build or a
// test: the runner only runs here, on the platform schedule.
const A = require('./lib/grant-alerts');
const kb = require('./lib/knowledge-base');
exports.handler = async () => {
 try {
  const result = await A.run(kb.configuration());
  return {statusCode: 200, body: JSON.stringify(result)};
 } catch (error) {
  console.warn('Grant alerts unavailable', {status: error.status || 503});
  return {statusCode: 503, body: 'Grant alerts unavailable'};
 }
};
