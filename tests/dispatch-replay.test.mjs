// Synthetic receipt and status text blocks, without direct candidate-store calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import * as path from 'node:path';
import {createHash} from 'node:crypto';
import {configureDataRoot} from '../app/lib/io-root.js';
import {dispatchSample as input} from './dispatch-sample.mjs';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'kc-live-replay-'));
configureDataRoot(root);
const session={sessionId:'local-dispatch-replay',sessionPath:'isolated-dispatch-session'};
const {registerHooks}=await import('../app/lib/hooks.js');
const {execute}=await import('../app/tools/kc-status.js');
const hooks=new Map(),bus=new Set();
const sdk={dataDir:root,config:{get:async()=>true},hooks:{onDecision:async(k,f)=>hooks.set(k,f)},bus:{subscribe(fn){bus.add(fn);return ()=>bus.delete(fn)}}};
const send=msg=>hooks.get('tools/post-execute')({...msg,session});
const snapshot=()=>{const dir=path.join(root,'candidates');return fs.existsSync(dir)?fs.readdirSync(dir).sort().map(n=>fs.readFileSync(path.join(dir,n),'utf8')):[]};
const sha=x=>createHash('sha256').update(x).digest('hex');
test('synthetic dispatch: receipt to status hook, 3 pending, 0 formal, replay after registration keeps file bytes',async t=>{
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const inputs=['direct','flow'].map(n=>({start:input(n+'.receipt'),end:input(n+'.completion')}));
 const regs=await registerHooks(sdk);
 for(const item of inputs){const row=JSON.parse(item.end.content.map(x=>x.text).join('\n').split('\nScope:')[0]).tasks[0];assert.equal(row.taskId,item.start.details.taskId);assert.equal(row.status,'resolved');await send(item.start);}
 assert.equal(snapshot().length,0);assert.equal((await execute()).details.capture.pending,2);
 for(const i of inputs)await send(i.end);
 const rows=snapshot(), cards=rows.map(x=>JSON.parse(x));
 assert.equal(rows.length,3);assert.deepEqual(cards.map(c=>c.proposed.agent).sort(),['atlas','delta','nova']);
 assert.ok(cards.every(c=>c.status==='pending'&&c.revision===1));
 const before=(await execute()).details;
 assert.equal(before.capture.totals.created,3);assert.equal(before.capture.totals.received,2);assert.equal(before.capture.pending,0);
 for(const reg of regs.receipts)if(typeof reg.receipt==='function')await reg.receipt();
 await registerHooks(sdk);await Promise.all(inputs.map(i=>send(i.end)));assert.deepEqual(snapshot(),rows);
 const after=(await execute()).details;assert.equal(after.capture.totals.replays,2);assert.equal(after.capture.totals.created,3);
 assert.equal(after.repository.total,0);assert.equal(after.candidates.total,3);assert.equal(after.autoPublication,false);
 console.log(JSON.stringify({authors:cards.map(c=>c.identity),before:rows.map(sha),after:snapshot().map(sha),replays:after.capture.totals.replays,formal:after.repository.total}));
});
