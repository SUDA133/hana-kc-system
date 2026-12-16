import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readdirSync,existsSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
const worker=String.raw`
import fs from 'node:fs';
import path from 'node:path';
import {configureDataRoot} from './app/lib/io-root.js';
const [root,op]=process.argv.slice(1);configureDataRoot(root);
const {registerHooks}=await import('./app/lib/hooks.js');
const hooks=new Map(),session={sessionPath:'subdir/chat',sessionId:'one'};
await registerHooks({config:{get:async()=>true},hooks:{onDecision:async(k,f)=>hooks.set(k,f)}});
const send=(name,details,content)=>hooks.get('tools/post-execute')({session,toolName:name,details,content});
const taskId='subagent-99-xyz',result='[KNOWLEDGE_STORE]\nRestart case\n索引：kc--atlas-note--restart-case | restart | verify recovery\n[/KNOWLEDGE_STORE]';
if(op==='accept')await send('agent',{agentId:'atlas',taskId,streamStatus:'running'},'accepted');
else {
 if(op==='interrupt'){
  const rename=fs.renameSync;
  fs.renameSync=function(src,dest,...rest){
   if(path.basename(dest)==='capture-v1.json'&&fs.existsSync(path.join(root,'candidates'))&&fs.readdirSync(path.join(root,'candidates')).some(n=>n.endsWith('.json')))throw Object.assign(Error('injected journal failure'),{code:'EIO'});
   return rename.call(this,src,dest,...rest);
  };
 }
 await send('task',{},JSON.stringify({tasks:[{taskId,type:'subagent',status:'resolved',result}]}));
}
`;
function run(root,op){return new Promise((resolve,reject)=>{
 const p=spawn(process.execPath,['--input-type=module','-e',worker,root,op],{cwd:new URL('../',import.meta.url),windowsHide:true});
 let log='';p.stderr.on('data',b=>log+=b);p.once('error',reject);p.once('exit',code=>code===0?resolve():reject(Error(log||String(code))));
});}
function setup(t){const root=mkdtempSync(join(tmpdir(),'kc-receipt-check-'));t.after(()=>rmSync(root,{recursive:true,force:true}));return root;}
const state=root=>JSON.parse(readFileSync(join(root,'capture-v1.json'),'utf8'));
const files=root=>readdirSync(join(root,'candidates')).filter(n=>n.endsWith('.json')).map(n=>readFileSync(join(root,'candidates',n),'utf8'));
test('candidate persisted before final journal write: fresh worker recovers exactly one credit',async t=>{
 const root=setup(t);await run(root,'accept');await run(root,'interrupt');
 const before=files(root);assert.equal(before.length,1);assert.equal(state(root).totals.created,0);
 await run(root,'retry');await run(root,'retry');assert.deepEqual(files(root),before);
 const x=state(root);assert.equal(x.totals.created,1);assert.equal(x.totals.duplicates,0);assert.equal(x.totals.received,1);assert.equal(Object.values(x.entries)[0].state,'done');
 assert.equal(existsSync(join(root,'data','index.json')),false);
});
test('two separate Node processes race to deliver the same accepted task',async t=>{
 const root=setup(t);await run(root,'accept');await Promise.all([run(root,'one'),run(root,'two')]);
 assert.equal(files(root).length,1);assert.equal(JSON.parse(files(root)[0]).revision,1);
 const x=state(root);assert.equal(x.totals.created,1);assert.equal(x.totals.duplicates,0);assert.equal(x.totals.received,1);assert.equal(x.totals.replays,1);
});
