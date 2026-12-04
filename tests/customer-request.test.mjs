import {test} from 'node:test';import assert from 'node:assert/strict';import {customerFetch,withTimeout} from '../assets/customer-request.mjs';
test('an interrupted request preserves mutation uncertainty and never automatically retries',async()=>{let calls=0;await assert.rejects(()=>customerFetch('/protected',{method:'POST',body:'fictional'},async(url,options)=>{calls++;assert.ok(options.signal instanceof AbortSignal);throw new DOMException('Timeout','TimeoutError');}),/server may have saved/);assert.equal(calls,1);});
test('server validation and authorization failures remain available to the caller unchanged',async()=>{const response=new Response('{"error":"Conflict"}',{status:409});assert.equal(await customerFetch('/protected',{},async()=>response),response);});

test('withTimeout resolves with the value when the work finishes in time',async()=>{assert.equal(await withTimeout(Promise.resolve('done'),100,'late'),'done');});
test('withTimeout rejects with the given message when the work never settles',async()=>{await assert.rejects(()=>withTimeout(new Promise(()=>{}),10,'Sign-in check timed out. Reload to retry.'),/Sign-in check timed out/);});
test('withTimeout passes through the original error when the work fails fast',async()=>{await assert.rejects(()=>withTimeout(Promise.reject(Error('boom')),100,'late'),/boom/);});
