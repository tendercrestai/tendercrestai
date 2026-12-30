import test from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);const {planCompanyMerge}=require('../netlify/functions/lib/company-merge-plan.js');
const row=(id,fields={},createdTime='2026-01-01T00:00:00Z')=>({id,createdTime,fields});
test('dry-run preserves all rows, no actions',()=>{const p=planCompanyMerge({companies:[row('a'),row('b')]});assert.deepEqual(p.actions,[]);assert.deepEqual(p.preserve,['a','b']);assert.equal(p.canonicalId,'a')});
test('bound row canonical',()=>{const p=planCompanyMerge({companies:[row('a'),row('b')],bindings:[{company_id:'b'}]});assert.equal(p.canonicalId,'b')});
test('distinct subscriptions blocker',()=>{const p=planCompanyMerge({companies:[row('a',{'Stripe Subscription ID':'s1'}),row('b',{'Stripe Subscription ID':'s2'})]});assert.ok(p.blockers.includes('distinct_live_subscriptions'))});
test('complimentary without expiry warning',()=>{const p=planCompanyMerge({companies:[row('a',{'Complimentary Access':true}),row('b')]});assert.ok(p.warnings.length)});
