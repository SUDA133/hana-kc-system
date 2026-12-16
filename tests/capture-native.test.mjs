// Upstream example: openhanako 9a6cabf, lib/deferred-result-store.ts:137-144.
// Exercise native delivery using synthetic messages and an isolated data directory.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {configureDataRoot} from '../app/lib/io-root.js';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'kc-native-'));
configureDataRoot(root);
const {registerHooks}=await import('../app/lib/hooks.js');
const {summary}=await import('../app/lib/capture-journal.js');
const {fromEvent}=await import('../app/lib/capture-input.js');
const {execute}=await import('../app/tools/kc-status.js');
const session={sessionPath:'native-session-path',sessionId:'native-session-id'};
const hooks=new Map(),bus=new Set();
const sdk={dataDir:root,config:{get:async()=>true},hooks:{onDecision:async(k,f)=>hooks.set(k,f)},bus:{subscribe(fn,filter){assert.equal(filter.sessionPath,session.sessionPath);assert.ok(filter.types.includes('deferred_result'));bus.add(fn);return ()=>bus.delete(fn)}}};
import {dispatchSample as read} from './dispatch-sample.mjs';
const send=x=>hooks.get('tools/post-execute')({...x,session});
const emit=async(event,loc=session.sessionPath)=>{for(const fn of bus)await fn(event,loc)};
const snapshot=()=>{const dir=path.join(root,'candidates');return fs.existsSync(dir)?fs.readdirSync(dir).sort().map(n=>fs.readFileSync(path.join(dir,n),'utf8')):[]};
const envelope=(taskId,kind,result)=>({type:'deferred_result',sessionId:session.sessionId,sessionRef:{sessionId:session.sessionId},taskId,status:'success',result,meta:{type:kind}});
const samples=['direct','flow'].map(n=>{const start=read(n+'.receipt'),end=read(n+'.completion');const row=JSON.parse(end.content.map(z=>z.text).join('\n').split('\nScope:')[0]).tasks[0];return {start,end,event:envelope(row.taskId,row.type,row.result)}});
const reg=await registerHooks(sdk);
test.after(async()=>{for(const x of reg.receipts)if(typeof x.receipt==='function')await x.receipt();fs.rmSync(root,{force:true,recursive:true})});
test('Hana native metadata: direct and workflow completion create 3 pending candidates before any status call',async()=>{
 for(const row of samples)await send(row.start);
 assert.equal(summary().pending,2);assert.equal(snapshot().length,0);
 for(const row of samples)await emit(row.event);
 const snap=snapshot();assert.equal(snap.length,3);
 const cards=snap.map(s=>JSON.parse(s));
 assert.ok(cards.every(c=>c.status==='pending'&&c.revision===1));
 assert.deepEqual(cards.map(c=>c.proposed.agent).sort(),['atlas','delta','nova']);
 const directOrigin=cards.find(c=>c.proposed.agent==='atlas').origins[0];
 assert.equal(directOrigin.source,'auto-v1:agent:matched');
 const nodes=cards.filter(c=>c.proposed.agent!=='atlas');
 assert.ok(nodes.every(c=>c.origins.length===1&&c.origins[0].source==='auto-v1:workflow:unverified'));
 assert.equal(nodes[0].origins[0].taskId,nodes[1].origins[0].taskId);
 assert.notEqual(nodes[0].origins[0].taskId,directOrigin.taskId);
 assert.equal(summary().totals.unverified,2);
 const repo=(await execute()).details;
 assert.equal(repo.autoPublication,false);assert.equal(repo.repository.total,0);assert.equal(repo.candidates.total,3);
 const x=summary();assert.equal(x.totals.fromEvent,2);assert.equal(x.totals.fromStatus,0);assert.equal(x.totals.created,3);assert.equal(x.pending,0);
 for(const row of samples){await emit(row.event);await send(row.end)}
 assert.deepEqual(snapshot(),snap);assert.equal(summary().totals.replays,4);assert.equal(summary().totals.conflicts,0);assert.equal(summary().totals.fromStatus,0);
 assert.equal(summary().totals.unverified,2);assert.equal(summary().totals.created,3);
 assert.equal((await execute()).details.repository.total,0);
});
test('native receipt with an empty knowledge block closes once; normal chat and other sessions do not',async()=>{
 const taskId='subagent-native-no-note',note='[KNOWLEDGE_STORE]无新知识[/KNOWLEDGE_STORE]';
 const sent=()=>send({toolName:'agent',details:{action:'spawn',streamStatus:'running',taskId,agentId:'atlas',backgroundTask:{type:'subagent',taskId}},content:'accepted'});
 const e=envelope(taskId,'subagent',note);const before=summary();await sent();
 await emit(e,'other-session');await emit({...e,sessionId:'other-session'});await emit({...e,sessionRef:{sessionId:'other'}});
 await emit({type:'message_end',message:{role:'user',content:note}});await emit({...e,meta:{type:'subagent',executorAgentId:'other'}});
 assert.equal(summary().pending,before.pending+1);assert.equal(summary().totals.empty,before.totals.empty);
 await emit(e);await emit(e);assert.equal(summary().pending,before.pending);assert.equal(summary().totals.empty,before.totals.empty+1);
});
test('reject mismatched and unrelated host identifiers, preserve legacy envelope',()=>{
 const e=envelope('subagent-native-validation','subagent','done');
 for(const bad of [{taskType:'workflow'},{task:{type:'workflow'}},{taskType:'agent',meta:{type:'build'}},{meta:{type:'subagent',taskId:'other'}},{meta:{type:'subagent',agentId:'atlas',executorAgentId:'delta'}},{meta:{type:'subagent',agentId:'delta'},agentId:'atlas'},{sessionRef:{sessionId:'another'}}])assert.equal(fromEvent({...e,...bad}),null,JSON.stringify(bad));
 assert.equal(fromEvent({...e,meta:undefined,taskType:'agent'})?.kind,'agent');assert.equal(fromEvent({...e,meta:{type:'subagent',executorAgentId:'atlas'}})?.author,'atlas');
});
test('failure and retry paths use the metadata kind; skip invalid or incomplete delivery',async()=>{
 const taskId='subagent-native-failure';await send({toolName:'agent',details:{action:'spawn',streamStatus:'running',taskId,agentId:'atlas',backgroundTask:{type:'subagent',taskId}},content:'accepted'});
 const e=envelope(taskId,'subagent','[KNOWLEDGE_STORE]无新知识[/KNOWLEDGE_STORE]');const x=summary();
 await emit({...e,status:'failed',meta:{...e.meta,agentId:'other'}});await emit({...e,meta:{...e.meta,truncated:true}});assert.equal(summary().pending,x.pending);
 await emit({...e,status:'aborted',result:undefined});assert.equal(summary().pending,x.pending-1);assert.equal(summary().totals.failed,x.totals.failed+1);
});
