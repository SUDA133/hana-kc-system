import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {configureDataRoot} from '../app/lib/io-root.js';
const root=fs.mkdtempSync(join(tmpdir(),'kc-author-and-writer-'));
configureDataRoot(root);
const {registerHooks}=await import('../app/lib/hooks.js');
const {summary,scopeOf,keyOf}=await import('../app/lib/capture-journal.js');
const {proposeCandidate,publishCandidate}=await import('../app/lib/candidate-store.js');
const entries=new Map(),session={sessionId:'a',sessionPath:'test-fixture-a'};
await registerHooks({hooks:{onDecision:async(k,f)=>entries.set(k,f)},config:{get:async()=>true}});
const send=(details,content='',sess=session)=>entries.get('tools/post-execute')({toolName:'agent',details,content,session:sess});
const block=(a,id)=>'[KNOWLEDGE_STORE]\nEvidence '+id+'\n索引：kc--'+a+'-note--'+id+' | test | Confirm '+id+'\n[/KNOWLEDGE_STORE]';
const ledger=join(root,'capture-v1.json');
const read=()=>JSON.parse(fs.readFileSync(ledger,'utf8'));
const files=()=>{const c=join(root,'candidates');return fs.existsSync(c)?fs.readdirSync(c).filter(l=>l.endsWith('.json')).map(l=>JSON.parse(fs.readFileSync(join(c,l),'utf8'))):[]};
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
test('author supplied only at completion must match the proposal and must not poison correction',async()=>{
 const taskId='late-author';await send({taskId,streamStatus:'running'});
 const before=files().length;const result={taskId,agentId:'atlas',status:'completed'};
 await send(result,block('nova','wrong'));assert.equal(files().length,before);
 assert.equal(summary().pending,1);await send(result,block('atlas','right'));
 const row=files().find(c=>c.identity==='atlas::right');assert.ok(row);assert.equal(row.revision,1);assert.equal(row.status,'pending');
 await send(result,block('atlas','right'));assert.equal(files().length,before+1);
});
test('both active sessions independently recover beyond the first 32 entries',async()=>{
 const sessions=[session,{sessionId:'b',sessionPath:'test-fixture-b'}];
 const tokens=[];
 for(const [idx,s] of sessions.entries()){
  const id='recover-'+idx;await send({taskId:id,streamStatus:'running',agentId:'atlas'},'',s);
  const rename=fs.renameSync;let writes=0;
  fs.renameSync=function(a,b,...args){if(b===ledger&&++writes===2)throw Object.assign(Error('injected journal write fault'),{code:'EIO'});return rename.call(this,a,b,...args)};
  try{await send({taskId:id,status:'resolved',agentId:'atlas'},block('atlas',id),s)}finally{fs.renameSync=rename;}
  tokens.push(keyOf(scopeOf(s),id));
 }
 const x=read(),prefix={};for(const [idx,s] of sessions.entries()){
  const row=x.entries[tokens[idx]];assert.equal(row.state,'retry');
  for(let j=0;j<35;j++){const k=keyOf(scopeOf(s),'missing-'+j);prefix[k]={...row,plan:[{id:'cand-'+k,fresh:true}]};}
 }
 x.entries={...prefix,...x.entries};fs.writeFileSync(ledger,JSON.stringify(x));const before=summary().totals.created;
 for(const s of [...sessions,...sessions])await entries.get('agent/before-start')({session:s});
 const after=read();assert.deepEqual(tokens.map(k=>after.entries[k].state),['done','done']);assert.equal(after.totals.created,before+2);
 for(const s of sessions)await entries.get('agent/before-start')({session:s});assert.equal(summary().totals.created,before+2);
});
for(const failAt of [2,3,4])test('receipt read failure at write boundary '+failAt+' aborts before formal write',async()=>{
 const id='late-error-'+failAt;
 const r=await proposeCandidate({proposed:{agent:'delta',id,summary:'test',keywords:['fixture'],content:'fault injection '+failAt},origin:{source:'manual'}});
 assert.equal(r.ok,true);const stat=fs.lstatSync;let counter=0,hit=false;
 fs.lstatSync=function(name,...args){if(String(name).endsWith(r.candidateId+'__rev1.json')&&++counter===failAt){hit=true;throw Object.assign(Error('fixture fault'),{code:'EIO'})}return stat.call(this,name,...args)};
 try{const res=await publishCandidate({candidateId:r.candidateId,expectedRevision:1,expectedTargetDigest:'absent',reviewSummary:'isolated precommit write failure test'});
 assert.ok(hit,'fault not reached '+counter);assert.notEqual(res.committed,true);assert.equal(res.ok,false);assert.equal(fs.existsSync(join(root,'data','delta.notes.jsonl')),false);
 }finally{fs.lstatSync=stat;}
});
