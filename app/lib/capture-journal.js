// Only digests, fixed enums, counts and timestamps. Never store a chat message or task body here.
import fs from 'node:fs';
import {traceSnapshot} from './capture-trace.js';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {APP_DATA_DIR, atomicWriteFile, enqueueDataWrite} from './jsonl-io.js';
import {withDataLock} from './data-lock.js';

const file=path.join(APP_DATA_DIR,'capture-v1.json');
const MAX=1024, TTL=7*86400000, MAX_BYTES=768*1024;
const fields=['accepted','received','created','duplicates','replays','empty','malformed','failed','partial','conflicts','expired','unmatched','synchronous','fromStatus','fromEvent','writeErrors','unverified','recovered','early','invalidReceipt'];
const reasons=new Set([...fields,'off','aborted','bad-envelope','full','retry','changed','storage-error']);
const zero=()=>Object.fromEntries(fields.map(k=>[k,0]));
const digest=s=>createHash('sha256').update(s).digest('hex');
export function scopeOf(session){
  const id=session?.sessionId, loc=session?.sessionPath;
  if(typeof id==='string' && id.trim())return digest(JSON.stringify(['id',id,typeof loc==='string'?loc:null]));
  if(typeof loc==='string' && loc.trim())return digest('path:'+loc);
  return null;
}
export const keyOf=(scope,id)=>digest(scope+'\0'+id);
export const hashResult=body=>digest(body.replace(/\r\n/g,'\n').trim());
const wanted=x=>/^[a-f0-9]{64}$/.test(x);
function read(){
  let raw;
  try{
    const meta=fs.lstatSync(file);
    if(!meta.isFile()||meta.isSymbolicLink()||meta.size>MAX_BYTES)throw Error('capture journal invalid');
    raw=fs.readFileSync(file,'utf8');
  }catch(e){if(e.code==='ENOENT')return {version:1,totals:zero(),entries:{},last:null};throw e;}
  const x=JSON.parse(raw);
  if(x?.version===1&&x.totals&&typeof x.totals==='object'){
    for(const key of ['recovered','unverified','early','invalidReceipt'])if(!(key in x.totals))x.totals[key]=0;
  }
  if(x.version!==1||!x.totals||!x.entries||Array.isArray(x.entries)||typeof x.entries!=='object'||Object.keys(x.entries).length>MAX||fields.some(f=>!Number.isSafeInteger(x.totals[f])||x.totals[f]<0))throw Error('capture journal invalid');
  for(const [k,v] of Object.entries(x.entries)){
    if(v?.repeat!==undefined&&(!Number.isSafeInteger(v.repeat)||v.repeat<0||v.repeat>20))throw Error('bad repeat count');
    if(v?.plan!=null&&(!Array.isArray(v.plan)||v.plan.length>20||v.plan.some(item=>!/^cand-[a-f0-9]{64}$/.test(item?.id)||typeof item.fresh!=='boolean'||item.counted!==undefined&&typeof item.counted!=='boolean')))throw Error('capture plan invalid');
    if(v?.author!=null&&!wanted(v.author))throw Error('author invalid');
    if(!wanted(k)||!Number.isSafeInteger(v?.at)||!['agent','workflow'].includes(v.kind)||!['pending','done','failed','retry'].includes(v.state)||!wanted(v.scope)||v.hash&&!wanted(v.hash))throw Error('capture record invalid');
  }
  return x;
}
let fault=false,errors=0,enabled=null;
export function markEnabled(flag){enabled=flag;}
export function observeFault(){fault=true;errors++;}
export function summary(){
  try{
    const x=read(), entries=Object.values(x.entries),last=x.last;
    return {available:true,enabled,healthy:!fault,processErrors:errors,eventTrace:traceSnapshot(),totals:Object.fromEntries(fields.map(f=>[f,x.totals[f]])),
      pending:entries.filter(v=>v.state==='pending'||v.state==='retry').length,
      retry:entries.filter(v=>v.state==='retry').length,
      last:last&&reasons.has(last.reason)&&Number.isSafeInteger(last.at)?{reason:last.reason,at:last.at}:null,limit:MAX,retentionDays:7};
  }catch{return {available:false,enabled,healthy:false,processErrors:errors,eventTrace:traceSnapshot(),error:'capture-journal-unreadable'};}
}
export function seenScope(scope){return !!scope&&Object.values(read().entries).some(v=>v.scope===scope&&v.at>Date.now()-TTL);}
export function add(x,reason,n=1){
  if(fields.includes(reason))x.totals[reason]+=n;
  if(reasons.has(reason))x.last={at:Date.now(),reason};
}
// Write-ahead receipt and synchronous candidate insertions share the same cross-process lock.
function save(x){
  const data=JSON.stringify(x);
  if(Buffer.byteLength(data)>MAX_BYTES)throw Error('capture limit');
  atomicWriteFile(file,data);
}
export async function change(fn){
  for(let n=0;;n++)try{return await enqueueDataWrite(()=>withDataLock(()=>{
    const x=read(), now=Date.now();
    for(const [k,v] of Object.entries(x.entries))if(now-v.at>=TTL){
      if(v.state==='pending'||v.state==='retry')add(x,'expired');
      delete x.entries[k];
    }
    const value=fn(x,now,()=>save(x));
    if(value?.then)throw Error('async transaction');
    save(x);
    return value;
  }));}catch(e){
    if(n<5&&['E_LOCKED','LOCK_BUSY','LOCK_HELD','E_LOCK_BUSY','ELOCKED','E_LOCK_HELD'].includes(e?.code)){
      await new Promise(resolve=>setTimeout(resolve,8*(n+1)));continue;
    }
    observeFault();throw e;
  }
}
export function reserve(x,key,row){
  const keys=Object.keys(x.entries);
  if(keys.length>=MAX){
    const evict=keys.filter(k=>['done','failed'].includes(x.entries[k].state)).sort((a,b)=>x.entries[a].at-x.entries[b].at)[0];
    if(!evict){add(x,'writeErrors');add(x,'full');return false;}
    delete x.entries[evict];
  }
  x.entries[key]=row;
  return true;
}
