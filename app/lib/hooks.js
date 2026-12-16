// App decisions never modify messages or replace ordinary tool replies.
import {noteFailure,noteSuccess,noteRegistration} from './runtime-health.js';
import {markEnabled,scopeOf,seenScope,add,change,keyOf} from './capture-journal.js';
import {fromTool,fromEvent} from './capture-input.js';
import {bump} from './capture-trace.js';
import {routeBatch,recoverScope} from './capture-delivery.js';
export const NO_OPINION=Object.freeze({});
const dispose=async r=>{if(typeof r?.disposeAsync==='function')await r.disposeAsync();else if(typeof r==='function')await r();else await r?.dispose?.();};
export async function registerHooks(sdk){
 const receipts=[],failures=[],scopes=new Map(),early=new Map();let closed=false;
 function forget(k){const prev=early.get(k);if(prev)clearTimeout(prev.timer);early.delete(k);}
 function clearEarly(){for(const k of early.keys())forget(k);}
 function hold(session,msg){
   if(closed||!msg||!['result','failed'].includes(msg.state))return;
   // Summaries must never take the only slot before the actual report arrives.
   if(msg.state==='result'&&(!msg.body?.includes('[KNOWLEDGE_STORE]')||!msg.body.includes('[/KNOWLEDGE_STORE]')))return;
   const key=keyOf(scopeOf(session),msg.id);
   if(early.has(key)||early.size>=16){bump('earlySkipped');return;}
   const timer=setTimeout(()=>{forget(key);bump('expired');},15000);timer.unref?.();
   early.set(key,{event:{type:'deferred_result',taskId:msg.id,taskType:msg.kind,status:msg.state==='failed'?'failed':'success',agentId:msg.author,result:msg.body},timer});
   bump('buffered');
 }
 async function register(word,fn){try{const receipt=await sdk.hooks.onDecision(word,fn);receipts.push({word,receipt});noteRegistration(word,true);}catch(e){failures.push({word,error:String(e?.message||e)});noteRegistration(word,false,e);}}
 async function allowed(){
   let enabled=false;
   try{const v=await sdk.config?.get?.('autoCapture');if(v!==undefined&&typeof v!=='boolean')throw Error('invalid setting');enabled=v!==false;noteSuccess('auto-capture-config');}
   catch{noteFailure('auto-capture-config','config unavailable');}
   markEnabled(enabled);
   if(!enabled){clearEarly();const old=[...scopes.values()];scopes.clear();await Promise.allSettled(old.map(async x=>dispose(await x.handle)));}
   return !closed&&enabled;
 }
 async function receive(payload,event,draining=false){
   try{
     if(closed||payload.signal?.aborted)return;
     const out=await routeBatch(payload,event,allowed);
     if(!out.handled)return;
     if(event){
       const report=out.report;
       if(draining){bump('drained');if(!report.ok||report.unmatched||report.skipped)bump('drainRejected');}
       else {
         bump(report.unmatched?'unmatched':report.replayed?'replayed':report.skipped?'disabled':report.ok?'matched':'rejected');
         if(report.unmatched)hold(payload.session,fromEvent(payload.event));
       }
     }
     if(!event&&out.report.accepted){
       for(const item of fromTool(payload).filter(x=>x.state==='accepted')){
         const key=keyOf(scopeOf(payload.session),item.id),saved=early.get(key);
         if(!saved)continue;
         forget(key);await change(x=>add(x,'early'));
         await receive({event:saved.event,session:payload.session},true,true);
       }
     }
     if(!out.report.ok)noteFailure('candidate-capture','capture incomplete; see capture totals');else noteSuccess('candidate-capture');
     if(out.report.created&&typeof sdk.publicData?.publish==='function'){
       const {publishReviewSummary}=await import('./public-projection.js');await publishReviewSummary(sdk);
     }
   }catch{if(event)bump('faults');noteFailure('candidate-capture','capture unavailable; check journal and lock');}
 }
 async function watch(session){
   const scope=scopeOf(session),loc=session?.sessionPath;
   if(!scope||!loc||!sdk.bus?.subscribe||closed)return;
   const now=Date.now();
   for(const [k,b] of scopes)if(now-b.touched>86400000){scopes.delete(k);await dispose(await b.handle).catch(()=>{});}
   const previous=scopes.get(scope);
   if(previous?.loc===loc){previous.touched=now;return;}
   if(previous){scopes.delete(scope);await dispose(await previous.handle).catch(()=>{});}
   if(scopes.size>=64){noteFailure('capture-subscription','session limit');return;}
   const entry={loc,touched:now};
   scopes.set(scope,entry);
   const invalidScope=part=>part?.sessionId!=null&&part.sessionId!==session.sessionId||part?.sessionPath!=null&&part.sessionPath!==loc;
   const relevant=m=>m?.role==='custom'&&['deferred_result','hana-background-result','background_task_result'].includes(m.customType);
   const consume=async(e,path)=>{
     if(closed||scopes.get(scope)!==entry)return;
     const custom=e?.type==='message_end'&&relevant(e.message);
     if(!custom&&e?.type!=='deferred_result')return;
     bump('observed');bump(custom?'notification':'deferred');
     const details=custom?e.message.details:e;
     const parts=[e,e.sessionRef,e.message,e.message?.sessionRef,details,details?.sessionRef,details?.task,details?.meta];
     if(path!==loc||parts.some(invalidScope)){
       bump('scopeRejected');return;
     }
     if(!fromEvent(e)){bump('shapeRejected');return;}
     bump('parsed');
     if(!await allowed()){bump('disabled');return;}
     await receive({event:e,session},true);
   };
   const callback=async(e,path)=>{
     if(closed||scopes.get(scope)!==entry)return;
     try{
       if(e?.type==='tool_execution_end'){
         if(path!==loc||invalidScope(e)||invalidScope(e.sessionRef))return;
         if(e.toolName!=='task'||e.isError!==false||!e.result||e.result.isError||!await allowed())return;
         await receive({toolName:'task',session,content:e.result.content,details:e.result.details},false);return;
       }
       if(e?.type==='agent_end'){
         if(!Array.isArray(e.messages)||e.aborted||e.isError||e.partial||e.truncated)return;
         // Pi's batch contains messages for this run. Ignore all ordinary messages.
         // A host notification can be anywhere in the batch, including before a long tool run.
         // Filter in one pass; skip ordinary messages without copying or reading their bodies.
         for(const message of e.messages){
           if(!relevant(message))continue;
           bump('batched');
           await consume({type:'message_end',sessionId:e.sessionId,sessionRef:e.sessionRef,sessionPath:e.sessionPath,message},path);
         }
         return;
       }
       await consume(e,path);
     }catch{bump('faults');noteFailure('capture-subscription','event unreadable');}
   };
   try{entry.handle=Promise.resolve(sdk.bus.subscribe(callback,{types:['deferred_result','message_end','agent_end','tool_execution_end'],sessionPath:loc}));await entry.handle;noteSuccess('capture-subscription');}
   catch{scopes.delete(scope);noteFailure('capture-subscription','deferred subscription unavailable; task status supported');}
 }
 async function shutdown(){closed=true;clearEarly();const handles=[...scopes.values()];scopes.clear();await Promise.allSettled(handles.map(async x=>dispose(await x.handle)));}
 shutdown.disposeAsync=shutdown;receipts.push({word:'capture-subscriptions',receipt:shutdown});
 await register('tools/pre-execute',async(payload={})=>{
   try{
     const {effectiveCall}=await import('./contracts.js');
     const {kindOf}=await import('./capture-input.js');
     const call=effectiveCall(payload),kind=kindOf(call.name);
     if(!call.malformed&&['agent','workflow'].includes(kind)&&!payload.signal?.aborted&&await allowed()){
       const s=payload.session;await watch({sessionPath:s?.sessionPath,sessionId:s?.sessionId});
     }
     noteSuccess('hook:tools/pre-execute');
   }catch{noteFailure('hook:tools/pre-execute','disabled for this result');}
   return NO_OPINION;
 });
 await register('agent/before-start',async(payload={})=>{
   try{if(await allowed()&&seenScope(scopeOf(payload.session))){await watch(payload.session);await recoverScope(payload.session);}noteSuccess('hook:agent/before-start');}
   catch{noteFailure('hook:agent/before-start','journal unavailable');}return NO_OPINION;
 });
 await register('tools/post-execute',async(payload={})=>{
   try{
     if(payload.isError||payload.signal?.aborted||!await allowed()||!fromTool(payload).length)return NO_OPINION;
     const session={sessionId:payload.session?.sessionId,sessionPath:payload.session?.sessionPath};
     const registration=watch(session);await receive({...payload,session},false);await registration;
     noteSuccess('hook:tools/post-execute');
   }catch{noteFailure('hook:tools/post-execute','capture unavailable');}
   return NO_OPINION;
 });
 return {receipts,failures};
}
export function reviewPendingExists(){return false;}
