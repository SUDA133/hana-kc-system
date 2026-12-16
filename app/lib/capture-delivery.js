import {scopeOf,change,add,reserve,keyOf,hashResult} from './capture-journal.js';
import {parseProposals,isActionableDiagnostic} from './proposal-parser.js';
import {capturePlan,captureProbe,captureCreate} from './candidate-store.js';
import {fromTool,fromEvent} from './capture-input.js';

// Only a correlated, already completed result is eligible. No raw result in the WAL.
const fingerprint=x=>typeof x==='string'&&x.length?hashResult(x):null;
const originFor=(entry,key)=>({source:'auto-v1:'+entry.kind+(entry.author?':matched':':unverified'),taskId:key});
function materialize(msg){
  if(msg.state!=='result')return {};
  const parsed=parseProposals(msg.body);
  const plans=parsed.proposals.map(capturePlan);
  const invalid=parsed.truncated||parsed.diagnostics.some(e=>isActionableDiagnostic(e.kind))||plans.some(x=>!x);
  return {plans,invalid,hash:hashResult(msg.body)};
}
function settle(x,entry,key,plans,now,signal){
  // The preparation record specifies which identities did not exist when this task
  // obtained the lock. A later process credits them only if the first origin matches.
  const origin=originFor(entry,key);
  let created=0,duplicates=entry.repeat||0,recovered=0,missing=false;
  entry.repeat=0;
  for(const item of entry.plan){
    if(item.counted)continue;
    if(signal?.aborted){missing=true;break;}
    if(!item.fresh){duplicates++;item.counted=true;continue;}
    try{
      const state=captureProbe(item.id,origin);
      if(state==='own'){created++;recovered++;}
      else if(state==='exists')duplicates++;
      else {
        const plan=plans?.get(item.id);
        if(!plan){missing=true;continue;}
        captureCreate(plan,origin);created++;
      }
      item.counted=true;
    }catch{add(x,'writeErrors');missing=true;}
  }
  if(duplicates)add(x,'duplicates',duplicates);
  if(!entry.author&&created)add(x,'unverified',created);
  if(recovered)add(x,'recovered',recovered);
  if(created)add(x,'created',created);
  if(!missing){delete entry.plan;delete entry.repeat;entry.at=now;entry.state='done';}
  return {ok:!missing,created,duplicates};
}
export async function recoverScope(session){
  const scope=scopeOf(session);if(!scope)return;
  return change((x,now)=>{
    const pending=Object.entries(x.entries).filter(([,v])=>v.scope===scope&&v.state==='retry'&&v.plan);
    // Each scope's cursor is a bit on one of its pending entries, not a shared offset.
    const start=pending.findIndex(([,v])=>v.scanNext===true);
    const ordered=start<1?pending:pending.slice(start).concat(pending.slice(0,start));
    for(const [,v] of pending)delete v.scanNext;
    for(const [k,v] of ordered.slice(0,32))settle(x,v,k,null,now);
    if(ordered.length>32)ordered[32][1].scanNext=true;
    return Math.min(32,ordered.length);
  });
}
async function deliver(msg,scope,signal,allowed){
  if(!scope||signal?.aborted)return {skipped:true};
  const {kind,id,state,body,source}=msg;
  const sync=source==='synchronous';
  const {plans,invalid,hash}=materialize(msg);
  const key=keyOf(scope,id??('sync:'+kind+':'+hash));
  if(allowed&&!await allowed())return {skipped:true};
  return change((x,now,prepare)=>{
    let entry=x.entries[key];
    if(signal?.aborted)return {skipped:true};
    if(entry&&entry.kind!==kind){add(x,'conflicts');return {ok:false};}
    if(state==='accepted'){
      if(!entry){
        if(!reserve(x,key,{scope,kind,state:'pending',at:now,author:fingerprint(msg.author)}))return {ok:false};
        add(x,'accepted');
      }else if(msg.author&&fingerprint(msg.author)!==entry.author){add(x,'conflicts');return {ok:false};}
      return {ok:true,accepted:true};
    }
    if(!entry&&!sync){add(x,'unmatched');return {unmatched:true};}
    if(!entry){entry={scope,kind,state:'pending',at:now,author:fingerprint(msg.author)};if(!reserve(x,key,entry))return {ok:false};}
    const reported=fingerprint(msg.author);
    const expected=entry.author||reported;
    if(entry.author&&reported&&reported!==entry.author){add(x,'conflicts');return {ok:false};}
    if(expected&&plans?.some(p=>p&&fingerprint(p.value.agent)!==expected)){add(x,'conflicts');return {ok:false};}
    // Late identity can qualify an unsigned receipt, but must never change an existing WAL origin.
    if(reported&&!entry.author&&!entry.hash&&state==='result'&&!invalid&&plans?.length)entry.author=reported;
    if(entry.hash&&hash&&entry.hash!==hash){add(x,'conflicts');return {ok:false};}
    if(entry.state==='failed'||entry.state==='done'){add(x,'replays');return {skipped:true,replayed:true};}
    if(state==='failed'){if(entry.plan){add(x,'conflicts');return {ok:false};}entry.state='failed';entry.at=now;add(x,'failed');return {ok:false};}
    if(state==='partial'||!body?.trim()||!body.includes('[KNOWLEDGE_STORE]')){entry.state='retry';add(x,'partial');return {ok:false};}
    if(!entry.hash){entry.hash=hash;add(x,'received');add(x,source);}
    if(invalid||entry.author&&plans.some(p=>fingerprint(p.value.agent)!==entry.author)){
      entry.state='done';add(x,'malformed');return {ok:false};
    }
    if(!plans.length){entry.state='done';add(x,'empty');return {ok:true};}
    const unique=new Map(plans.map(p=>[p.ident.candidateId,p]));
    if(!entry.plan){
      entry.state='retry';entry.repeat=plans.length-unique.size;
      entry.plan=[...unique.keys()].map(id=>({id,fresh:captureProbe(id,originFor(entry,key))==='absent'}));
      prepare();
    }
    try{return settle(x,entry,key,unique,now,signal);}
    catch{add(x,'writeErrors');return {ok:false};}
  });
}
export async function routeBatch(payload,event=false,allowed){
  const messages=event?[fromEvent(payload.event)].filter(Boolean):fromTool(payload);
  if(!messages.length)return {handled:false};
  const scope=scopeOf(payload.session);
  let ok=true,created=0,duplicates=0,unmatched=false,accepted=false,replayed=false,skipped=false;
  for(const msg of messages){
    const r=await deliver(msg,scope,payload.signal,allowed);
    if(r.replayed)replayed=true;
    if(r.skipped)skipped=true;
    if(r.ok===false)ok=false;
    if(r.unmatched)unmatched=true;
    if(r.accepted)accepted=true;
    created+=r.created||0;duplicates+=r.duplicates||0;
  }
  return {handled:true,report:{ok,created,duplicates,unmatched,accepted,replayed,skipped}};
}
