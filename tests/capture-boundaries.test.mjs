import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {configureDataRoot} from '../app/lib/io-root.js';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'kc-capture-scope-'));
configureDataRoot(root);
const {registerHooks}=await import('../app/lib/hooks.js');
const {summary}=await import('../app/lib/capture-journal.js');
const {execute}=await import('../app/tools/kc-status.js');
const ledger=path.join(root,'capture-v1.json'),dir=path.join(root,'candidates');
const files=()=>fs.existsSync(dir)?fs.readdirSync(dir).sort().map(n=>fs.readFileSync(path.join(dir,n),'utf8')):[];
const A={sessionId:'kc-s1',sessionPath:'/fixtures/sample'},B={sessionId:'kc-s2',sessionPath:A.sessionPath};
let flag=true;
const hooks=new Map();
const sdk={config:{get:async()=>flag},hooks:{onDecision:async(k,h)=>hooks.set(k,h)}};
const invoke=(toolName,details={},s='',session=A,more={})=>hooks.get('tools/post-execute')({toolName,details,session,content:[{type:'text',text:s}],...more});
const block=id=>'[KNOWLEDGE_STORE]\nThis method applies to an isolated case: '+id+'\n索引：kc--atlas-note--'+id+' | lifecycle,task | Verify '+id+'\n[/KNOWLEDGE_STORE]';
const status=(taskId,result,session=A,more={})=>invoke('task',{},JSON.stringify({tasks:[{taskId,result,type:'subagent',status:'resolved',...more}]}),session);
const accept=(taskId,extra={})=>invoke('agent',{taskId,agentId:'atlas',streamStatus:'running',...extra},'accepted');
await registerHooks(sdk);
test.after(()=>{fs.rmSync(root,{recursive:true,force:true})});
test('disabled, error, non-team calls, control actions and missing session do not write',async()=>{
 flag=false;await invoke('agent',{},block('disabled'));flag=true;
 await invoke('workflow',{},block('error'),A,{isError:true});
 await invoke('read',{},block('read'));await invoke('agent',{action:'close'},block('ctrl'));await invoke('agent',{},block('empty'),{});
 assert.deepEqual(files(),[]);assert.equal(fs.existsSync(ledger),false);
});
test('supported aliases and bridged replies remain idempotent without task id',async()=>{
 const b=block('sync-one');for(const name of ['agent','subagent','subagent-reply','agent_reply','functions.agent','core.subagent'])await invoke(name,{},b);
 await invoke('tool_call',{bridgedTool:{name:'agent'}},block('sync-two'));
 assert.equal(files().length,2);assert.equal(summary().totals.created,2);
});
test('host receipt and result must share session, task kind and author; partial is recoverable',async()=>{
 const id='subagent-222-scope';await accept(id);const n=files().length;
 await status(id,block('other'),B);await status(id,block('partial'),A,{partial:true});
 await status(id,block('wrong-kind'),A,{type:'workflow'});await status('subagent-missing',block('new'));
 assert.equal(files().length,n);assert.equal(summary().retry,1);
 await status(id,block('accepted-one'));const old=files();assert.equal(old.length,n+1);
 await status(id,block('wrong-body'));assert.deepEqual(files(),old);assert.ok(summary().totals.conflicts>=2);
 await accept('subagent-223');await status('subagent-223',block('bad-author').replace('atlas-note','delta-note'));
 assert.deepEqual(files(),old);
});
test('failure, explicit no knowledge and malformed completion remain distinct',async()=>{
 const n=files().length;
 await accept('subagent-030');await status('subagent-030',block('failed'),A,{status:'failed'});await status('subagent-030',block('failed'));
 await accept('subagent-031');await status('subagent-031','[KNOWLEDGE_STORE]无新知识[/KNOWLEDGE_STORE]');
 await accept('subagent-032');await status('subagent-032','[KNOWLEDGE_STORE]broken');
 const c=summary().totals;assert.equal(c.failed,1);assert.ok(c.malformed>=1);assert.ok(c.empty>=1);assert.equal(files().length,n);
});
test('restart maintains digest and task binding without raw transcript metadata',async()=>{
 const id='subagent-t332';await accept(id);await registerHooks(sdk);await status(id,block('replayed'));
 const raw=fs.readFileSync(ledger,'utf8');for(const secret of [A.sessionPath,A.sessionId,'replayed',id,'KNOWLEDGE_STORE'])assert.ok(!raw.includes(secret));
 const old=files();await registerHooks(sdk);await status(id,block('replayed'));assert.deepEqual(files(),old);
 const r=await execute();assert.equal(r.details.capture.totals.created,old.length);assert.equal(r.details.repository.total,0);
});
test('malformed journal is not overwritten and never blocks ordinary calls',async()=>{
 const saved=fs.readFileSync(ledger);const n=files().length;fs.writeFileSync(ledger,'invalid');
 try{await invoke('agent',{},block('not-committed'));assert.equal(files().length,n);assert.equal(summary().available,false);assert.equal(fs.readFileSync(ledger,'utf8'),'invalid');}
 finally{fs.writeFileSync(ledger,saved);}
});
