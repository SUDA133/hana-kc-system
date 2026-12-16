import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {configureDataRoot} from '../app/lib/io-root.js';
const root=fs.mkdtempSync(join(tmpdir(),'kc-final-'));configureDataRoot(root);
const {registerHooks}=await import('../app/lib/hooks.js');
const {summary}=await import('../app/lib/capture-journal.js');
const hooks=new Map(),session={sessionId:'target',sessionPath:'fixture-a'};
await registerHooks({hooks:{onDecision:async(k,f)=>hooks.set(k,f)},config:{get:async()=>true}});
const send=(toolName,details,content='')=>hooks.get('tools/post-execute')({toolName,details,session,content});
const ack=taskId=>send('agent',{taskId,agentId:'atlas',streamStatus:'running'});
const note=id=>'[KNOWLEDGE_STORE]\nEvidence '+id+'\n索引：kc--atlas-note--'+id+' | acceptance | Case '+id+'\n[/KNOWLEDGE_STORE]';
const complete=(taskId,extra={})=>send('task',{tasks:[{taskId,status:'resolved',type:'subagent',agentId:'atlas',result:note(taskId),...extra}]});
const count=()=>summary().totals.created;
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
test('failure for a different author cannot end an accepted task',async()=>{
 const id='incorrect-terminal',prev=count();await ack(id);await complete(id,{agentId:'nova',status:'failed',result:null});await complete(id);assert.equal(count(),prev+1);
});
test('outer success means only acceptance while the inner task still runs',async()=>{
 const id='outer-success',prev=count();await send('agent',{action:'spawn',agentId:'atlas',taskId:id,status:'success',backgroundTask:{taskId:id,type:'subagent',status:'running'}},note('do-not-capture'));
 assert.equal(count(),prev);await complete(id);assert.equal(count(),prev+1);
});
test('a non-empty receipt or summary does not poison a later full result',async()=>{
 const id='receipt-only',prev=count();await ack(id);await complete(id,{result:'background task accepted; result pending'});await complete(id);assert.equal(count(),prev+1);
});
test('no-new-knowledge with matching author is terminal',async()=>{
 const id='explicit-empty',prev=count();await ack(id);await complete(id,{result:'[KNOWLEDGE_STORE]无新知识[/KNOWLEDGE_STORE]'});await complete(id);assert.equal(count(),prev);
});
