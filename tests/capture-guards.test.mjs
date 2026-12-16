import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {configureDataRoot} from '../app/lib/io-root.js';
const root=fs.mkdtempSync(join(tmpdir(),'kc-guard-'));configureDataRoot(root);
const {registerHooks}=await import('../app/lib/hooks.js');
const {summary}=await import('../app/lib/capture-journal.js');
const {proposeCandidate,publishCandidate}=await import('../app/lib/candidate-store.js');
const hooks=new Map(),session={sessionId:'guard',sessionPath:'chat'};
const note=(id,author='atlas')=>'[KNOWLEDGE_STORE]\nEvidence '+id+'\n索引：kc--'+author+'-note--'+id+' | signal | Summary '+id+'\n[/KNOWLEDGE_STORE]';
const setup=async()=>registerHooks({hooks:{onDecision:async(k,f)=>hooks.set(k,f)},config:{get:async()=>true}});
const send=(toolName,details,content='')=>hooks.get('tools/post-execute')({toolName,details,content,session});
const accept=id=>send('agent',{taskId:id,agentId:'atlas',streamStatus:'running'});
const count=()=>summary().totals.created;
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
test('read error on receipt prevents a fresh publishing transaction',async()=>{
 const r=await proposeCandidate({proposed:{agent:'atlas',id:'test-guard',summary:'isolated evidence',keywords:['test'],content:'isolated content'},origin:{source:'manual'}});
 assert.equal(r.ok,true);let faults=0;const orig=fs.lstatSync;
 fs.lstatSync=function(p,...args){if(String(p).includes('publish-receipts')){faults++;throw Object.assign(Error('EIO'),{code:'EIO'})}return orig.call(this,p,...args)};
 try{const out=await publishCandidate({candidateId:r.candidateId,expectedRevision:r.revision,expectedTargetDigest:'absent',reviewSummary:'isolated failure injection test only'});assert.ok(faults>0);assert.equal(out.ok,false);assert.notEqual(out.committed,true);assert.equal(fs.existsSync(join(root,'data','atlas.notes.jsonl')),false);}finally{fs.lstatSync=orig;}
});
test('unrelated task rows and already running receipt never yield fresh candidates',async()=>{
 await setup();const id='quoted-item',before=count();await accept(id);
 await send('task',{tasks:[{taskId:id,type:'unrelated',status:'resolved',result:note(id)}]});
 await send('workflow',{action:'run',streamStatus:'running',taskId:'work-1',backgroundTask:{type:'workflow',status:'running'}},note(id));
 assert.equal(count(),before);
});
test('compatible old tool name: a reply with completed text inserts exactly once',async()=>{
 await setup();const before=count();const details={action:'reply',agentId:'atlas',taskId:'reply-one',streamStatus:'completed'};
 await send('subagent-reply',details,note('reply-evidence'));await send('functions.agent',details,note('reply-evidence'));
 assert.equal(count(),before+1);
});
