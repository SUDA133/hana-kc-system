import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {configureDataRoot} from '../app/lib/io-root.js';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'kc-resume-'));
configureDataRoot(root);
const {registerHooks}=await import('../app/lib/hooks.js');
const {summary,scopeOf,keyOf}=await import('../app/lib/capture-journal.js');
const {readCandidate}=await import('../app/lib/candidate-store.js');
const ledger=path.join(root,'capture-v1.json'),dir=path.join(root,'candidates');
const session={sessionId:'verify',sessionPath:'case-a'},hooks=new Map();
const sdk={config:{get:async()=>true},hooks:{onDecision:async(k,f)=>hooks.set(k,f)}};
await registerHooks(sdk);
const send=(toolName,details,content='')=>hooks.get('tools/post-execute')({session,toolName,details,content});
const accept=(taskId,agentId)=>send(agentId?'agent':'workflow',{taskId,streamStatus:'running',agentId});
const done=(taskId,result,type='workflow')=>send('task',{tasks:[{taskId,result,status:'resolved',type}]});
const note=(id,who='atlas')=>'[KNOWLEDGE_STORE]\nOnly review. Example '+id+'\n索引：kc--'+who+'-note--'+id+' | trial | Verify '+id+'\n[/KNOWLEDGE_STORE]';
const snapshot=()=>fs.existsSync(dir)?fs.readdirSync(dir).filter(x=>x.endsWith('.json')).sort().map(x=>[x,fs.readFileSync(path.join(dir,x),'utf8')]):[];
const load=()=>JSON.parse(fs.readFileSync(ledger,'utf8'));
const startup=()=>hooks.get('agent/before-start')({session});
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
test('wrong author must not consume the accepted task; final typed background response is not an ACK',async()=>{
 await accept('one','atlas');await send('agent',{agentId:'nova',taskId:'one',status:'resolved'},note('wrong','nova'));
 assert.equal(snapshot().length,0);await done('one',note('right'),'subagent');assert.equal(snapshot().length,1);
 await send('agent',{agentId:'atlas',taskId:'two',status:'resolved',backgroundTask:{type:'subagent',status:'resolved',taskId:'two'}},note('second'));
 assert.equal(snapshot().length,2);
});
test('mid-batch interruption credits first durable candidate on startup, then missing result on matching replay',async()=>{
 const text=note('batch-a')+'\n'+note('batch-b','nova'),old=summary().totals.created;
 await accept('many');let made=0;
 const real=fs.renameSync;fs.renameSync=function(a,b,...rest){if(path.dirname(b)===dir&&++made===2)throw Object.assign(Error('injected'),{code:'EIO'});return real.call(this,a,b,...rest)};
 try{await done('many',text)}finally{fs.renameSync=real}
 assert.equal(snapshot().length,old+1);await startup();assert.equal(summary().totals.created,old+1);
 const before=snapshot();await startup();assert.equal(summary().totals.created,old+1);await done('many',text);
 assert.equal(summary().totals.created,old+2);assert.equal(summary().retry,0);
 for(const [name,bytes] of before)assert.equal(fs.readFileSync(path.join(dir,name),'utf8'),bytes);
});
test('read EIO is not absence; old bytes and revision must be preserved',async()=>{
 const [name,bytes]=snapshot()[0];const candidateId=name.slice(0,-5),file=path.join(dir,name),orig=[];
 for(const method of ['statSync','lstatSync','existsSync']){const real=fs[method];orig.push([method,real]);fs[method]=function(p,...rest){if(p===file){if(method==='existsSync')return false;throw Object.assign(Error('injected read failure'),{code:'EIO'})}return real.call(this,p,...rest)}}
 let out;try{out=await readCandidate(candidateId)}finally{for(const [k,v]of orig)fs[k]=v}
 assert.notEqual(out?.code,'CANDIDATE_NOT_FOUND');assert.equal(out.ok,false);assert.equal(fs.readFileSync(file,'utf8'),bytes);
});
test('interrupted journal credit restored without a duplicate result; unresolved prefix is not starving later rows',async()=>{
 const id='recovery-last',old=summary().totals.created;await accept(id);
 const real=fs.renameSync;let n=0;fs.renameSync=function(a,b,...rest){if(b===ledger&&++n===2)throw Object.assign(Error('injected journal failure'),{code:'EIO'});return real.call(this,a,b,...rest)};
 try{await done(id,note('row-forty'))}finally{fs.renameSync=real}
 const x=load();const scope=scopeOf(session),last=x.entries[keyOf(scope,id)];assert.equal(last.state,'retry');
 const prefix={};for(let i=0;i<37;i++){const key=keyOf(scope,'gap-'+i);prefix[key]={...last,plan:[{id:'cand-'+key,fresh:true}]};}
 x.entries={...prefix,...x.entries};fs.writeFileSync(ledger,JSON.stringify(x));
 const other={sessionId:'other',sessionPath:'chat-b'};
 await hooks.get('tools/post-execute')({session:other,toolName:'agent',details:{taskId:'other-task',streamStatus:'running'},content:'accepted'});
 const withB=load(),scopeB=scopeOf(other);
 for(let i=0;i<35;i++){
  const bKey=keyOf(scopeB,'b-gap-'+i);
  withB.entries[bKey]={...last,scope:scopeB,plan:[{id:'cand-'+bKey,fresh:true}]};
 }
 fs.writeFileSync(ledger,JSON.stringify(withB));
 await startup();await hooks.get('agent/before-start')({session:other});await startup();assert.equal(summary().totals.created,old+1);assert.equal(load().entries[keyOf(scope,id)].state,'done');
});
test('older v1 metrics retain totals; illegal negative values fail closed',()=>{
 const x=load();delete x.totals.recovered;fs.writeFileSync(ledger,JSON.stringify(x));assert.equal(summary().available,true);assert.equal(summary().totals.recovered,0);
 x.totals.created=-3;fs.writeFileSync(ledger,JSON.stringify(x));assert.equal(summary().available,false);
});
