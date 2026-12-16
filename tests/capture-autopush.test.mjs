import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {configureDataRoot} from '../app/lib/io-root.js';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'kc-bus-'));configureDataRoot(root);
const {registerHooks}=await import('../app/lib/hooks.js');
const {summary}=await import('../app/lib/capture-journal.js');
const {fromEvent}=await import('../app/lib/capture-input.js');
const session={sessionId:'s-123',sessionPath:'/fixtures/team.jsonl'};
const hooks=new Map(),listeners=new Set();let enabled=true;
const sdk={config:{get:async()=>enabled},dataDir:root,hooks:{onDecision:async(k,fn)=>hooks.set(k,fn)},bus:{subscribe(fn,filter){assert.equal(filter.sessionPath,session.sessionPath);const handler=async(e,p)=>{if(filter.types.includes(e.type))await fn(e,p)};listeners.add(handler);return ()=>listeners.delete(handler)}}};
const {receipts}=await registerHooks(sdk);
test.after(async()=>{for(const x of receipts)if(typeof x.receipt==='function')await x.receipt();fs.rmSync(root,{recursive:true,force:true})});
const post=x=>hooks.get('tools/post-execute')({...x,session});
const emit=async(e,p=session.sessionPath)=>{for(const fn of [...listeners])await fn(e,p)};
const snapshot=()=>{const d=path.join(root,'candidates');return fs.existsSync(d)?fs.readdirSync(d).sort().map(x=>fs.readFileSync(path.join(d,x),'utf8')):[]};
const note=(id,by='atlas-note-lab')=>'[KNOWLEDGE_STORE]\nA < B & B > C; &lt; stays escaped; '+id+'\n索引：kc--'+by+'-note--'+id+' | push,contract | Event '+id+'\n[/KNOWLEDGE_STORE]';
const accept=(id,type='subagent')=>post({toolName:type==='workflow'?'workflow':'agent',content:'ack',details:{taskId:id,streamStatus:'running',backgroundTask:{taskId:id,type},...(type==='workflow'?{}:{agentId:'atlas-note-lab'})}});
const escape=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const msg=(id,body,type='subagent')=>({type:'message_end',message:{role:'custom',customType:'hana-background-result',display:false,details:{schemaVersion:1,taskId:id,deliveryId:'deferred-delivery:'+id+':00000000-0000-4000-8000-000000000001'},content:'<hana-background-result task-id="'+id+'" status="success" type="'+type+'">\n'+escape(body)+'\n</hana-background-result>'}});
const tasks=[['subagent-111-n','subagent',note('push-direct')],['workflow-222-n','workflow',note('push-wf-m','nova')+'\n'+note('push-wf-l','delta')]];
test('typed host deliveries capture three before any task call, replay does not alter bytes',async()=>{
 for(const [id,kind] of tasks)await accept(id,kind);
 for(const [id,kind,body] of tasks)await emit(msg(id,body,kind));
 const before=snapshot();assert.equal(before.length,3);assert.equal(summary().totals.fromEvent,2);assert.equal(summary().totals.fromStatus,0);assert.equal(summary().pending,0);
 assert.ok(before.map(x=>JSON.parse(x)).every(c=>c.status==='pending'&&c.revision===1&&c.proposed.content.includes('A < B & B > C; &lt; stays escaped;')));
 for(const [id,type,result] of tasks){await emit({type:'deferred_result',meta:{type},taskId:id,status:'success',result});await post({toolName:'task',content:'',details:{tasks:[{taskId:id,type,status:'resolved',result}]}})}
 assert.deepEqual(snapshot(),before);assert.equal(summary().totals.replays,4);assert.equal(summary().totals.conflicts,0);
});
test('plain text, wrong delivery linkage, conflicting fields and incomplete messages never count',async()=>{
 const id='subagent-333-n',body=note('not-allowed'),e=msg(id,body),m=e.message;
 for(const patch of [{role:'user'},{role:'assistant'},{customType:'note'},{details:{}},{details:{...m.details,taskId:'other'}},{details:{...m.details,deliveryId:'other'}},{details:{...m.details,status:'failed'}},{details:{...m.details,type:'workflow'}},{partial:true},{content:m.content+' text'},{content:m.content.replace('success','running')},{content:m.content.replace('type="subagent"','type="subagent" type="workflow"')}])assert.equal(fromEvent({...e,message:{...m,...patch}}),null);
 await accept(id);const prior=snapshot();await emit(e,'different');await emit({...e,sessionId:'different'});assert.deepEqual(snapshot(),prior);
 const valid=msg(id,'[KNOWLEDGE_STORE]无新知识[/KNOWLEDGE_STORE]');const n=summary().totals.empty;await emit(valid);assert.equal(summary().totals.empty,n+1);
});
test('callback diagnostics are available and do not contain content, paths or IDs',()=>{
 const d=summary().eventTrace;assert.ok(d);assert.ok(d.observed>=3&&d.parsed>=3&&d.scopeRejected>=1);
 const s=JSON.stringify(d);assert.ok(!s.includes('subagent-111')&&!s.includes('team.jsonl')&&!s.includes('push-direct'));
});
// Each delivery has one ingress classification. Replays and memory drains are distinct.
const changed=(before,k)=>summary().eventTrace[k]-before[k];
const abort=id=>({type:'deferred_result',taskId:id,status:'aborted',meta:{type:'subagent',executorAgentId:'atlas-note-lab'}});
test('same failure twice controls replay without a false match',async()=>{
 const id='subagent-444-n';await accept(id);const x=summary().eventTrace,failed=summary().totals.failed;
 await emit(abort(id));await emit(abort(id));
 assert.equal(changed(x,'matched'),0);assert.equal(changed(x,'replayed'),1);assert.equal(changed(x,'rejected'),1);assert.equal(summary().totals.failed,failed+1);
});
test('early failure closes only after the correct receipt, no duplicate ingress',async()=>{
 const id='subagent-555-n',a=summary();await emit(abort(id));assert.equal(summary().totals.failed,a.totals.failed);
 await accept(id);assert.equal(summary().pending,a.pending);assert.equal(summary().totals.failed,a.totals.failed+1);
 assert.equal(changed(a.eventTrace,'observed'),1);assert.equal(changed(a.eventTrace,'matched'),0);assert.equal(changed(a.eventTrace,'drained'),1);
});
test('early success counts one external observation and one internal drain',async()=>{
 const id='subagent-666-n',x=summary(),before=snapshot();await emit(msg(id,note('early-success')));assert.deepEqual(snapshot(),before);
 await accept(id);assert.equal(snapshot().length,before.length+1);assert.equal(changed(x.eventTrace,'observed'),1);assert.equal(changed(x.eventTrace,'unmatched'),1);assert.equal(changed(x.eventTrace,'drained'),1);assert.equal(changed(x.eventTrace,'matched'),0);
});
test('typed notification in a completed agent batch without a separate message_end',async()=>{
 const id='subagent-777-n';await accept(id);const x=summary();const e=msg(id,note('final-batch'));
 await emit({type:'agent_end',messages:[{role:'user',content:e.message.content},{role:'assistant',content:'no'},e.message]});
 assert.equal(summary().totals.fromEvent,x.totals.fromEvent+1);assert.equal(summary().totals.fromStatus,x.totals.fromStatus);assert.equal(summary().totals.created,x.totals.created+1);
 const same=snapshot();await emit(e);assert.deepEqual(snapshot(),same);
});
test('notification with continuation metadata and split content keeps escaped payload intact',()=>{
 const id='subagent-888-n',body=note('continuation'),e=msg(id,body);const s=e.message.content.replace('type="subagent"','type="subagent" thread-id="subagent-111-n" continue="agent"');
 const content=[{type:'text',text:s.slice(0,75)},{type:'text',text:s.slice(75)}];const y=fromEvent({...e,message:{...e.message,content}});assert.equal(y.body,body);assert.equal(y.id,id);
});
test('a short summary cannot displace a later complete delivery before acknowledgment',async()=>{
 const id='subagent-999-early',prev=summary(),n=snapshot().length;
 await emit(msg(id,'completed, see report'));await emit(msg(id,note('later-full')));
 assert.equal(snapshot().length,n);await accept(id);assert.equal(summary().pending,prev.pending);
 assert.equal(snapshot().length,n+1);assert.equal(summary().totals.created,prev.totals.created+1);
});
test('a batch may not substitute its own session or user prose for the notification',async()=>{
 const id='subagent-555-batch',n=snapshot().length;await accept(id);const e=msg(id,note('batched'));
 await emit({type:'agent_end',sessionId:'another',messages:[e.message]});
 await emit({type:'agent_end',messages:[{...e.message,role:'user'},{...e.message,details:{...e.message.details,sessionId:'another'}}]});
 assert.equal(snapshot().length,n);await emit(e);assert.equal(snapshot().length,n+1);
});
test('agent_end keeps head notifications across 256 ordinary messages and is idempotent',async()=>{
 const id='subagent-112-head',kind='workflow-112-mid';
 await accept(id);await accept(kind,'workflow');
 const ordinary=Array.from({length:256},()=>({role:'assistant',content:'plain'}));
 const head=msg(id,note('long-head')).message;
 const middle=msg(kind,note('long-nova','nova')+'\n'+note('long-delta','delta'),'workflow').message;
 const batch={type:'agent_end',messages:[head,...ordinary,{...head,role:'user'},middle,...ordinary]};
 const a=summary(),n=snapshot().length;
 await emit(batch);
 const rows=snapshot();assert.equal(rows.length,n+3);assert.equal(summary().pending,a.pending-2);
 assert.equal(summary().totals.fromEvent,a.totals.fromEvent+2);assert.equal(summary().totals.fromStatus,a.totals.fromStatus);
 assert.equal(changed(a.eventTrace,'batched'),2);assert.equal(changed(a.eventTrace,'matched'),2);
 await emit(batch);assert.deepEqual(snapshot(),rows);assert.equal(changed(a.eventTrace,'replayed'),2);
});
