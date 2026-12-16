// Interpret only typed host outputs. A completion is never authoritative without a same-session receipt.
import {effectiveResultName,object,resultText} from './contracts.js';
import {parseProposals} from './proposal-parser.js';
import {unwrapNotification} from './notification.js';
export const DIRECT=['agent','agent-reply','subagent','subagent-reply','workflow'];
export function kindOf(name){
  if(typeof name!=='string')return '';
  const n=name.trim().toLowerCase().replace(/^(?:functions|core)[._-]/,'').replace(/_/g,'-');
  if(n==='task')return 'task';
  return DIRECT.includes(n)?n==='workflow'?'workflow':'agent':'';
}
export function validId(id){return typeof id==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9:_.-]{0,127}$/.test(id);}
const isBad=x=>x?.isError===true||x?.ok===false||x?.success===false||!!x?.error||x?.partial===true||x?.truncated===true||!!x?.partialReason;
const terminal=['success','resolved','completed','succeeded'];
const ended=['cancelled','canceled','aborted','rejected','failed','error'];
const waiting=['pending','running','queued','accepted','deferred'];
function output(x,level=0){
  if(level>5)return null;
  if(typeof x==='string')return x;
  if(Array.isArray(x)){
    if(x.length>100||x.some(r=>!object(r)||isBad(r)))return null;
    if(x.every(r=>r.type==='text'))return resultText(x);
    const parts=x.map(r=>output(r,level+1));
    return parts.some(v=>v===null)?null:parts.join('\n');
  }
  if(!object(x)||isBad(x)||x.status!=null&&!terminal.includes(x.status))return null;
  if(Array.isArray(x.reports))return output(x.reports,level+1);
  if(typeof x.text==='string'||Array.isArray(x.content)||typeof x.content==='string'){
    const body=output(x.text??x.content,level+1);
    const author=x.executorAgentId??x.agentId??x.agentType;
    if(body===null||author&&parseProposals(body).proposals.some(p=>p.agent!==author))return null;
    return body;
  }
  if(typeof x.result==='string')return x.result;
  return null;
}
function completion(x,source){
  if(!object(x))return null;
  const id=x.taskId??x.task_id,kind=kindOf(x.type??x.taskType);
  if(!validId(id)||!['workflow','agent'].includes(kind)||x.task_id&&x.taskId&&x.task_id!==x.taskId)return null;
  const actor=kind==='agent'?(x.executorAgentId??x.meta?.agentId??x.agentId):null;
  if(kind==='agent'&&[x.executorAgentId,x.meta?.agentId,x.agentId].some(v=>v!=null&&v!==actor))return null;
  if(ended.includes(x.status))return {id,kind,source,state:'failed',author:actor};
  if(!terminal.includes(x.status))return null;
  const body=isBad(x)?null:output(x.result);
  if(actor&&body&&parseProposals(body).proposals.some(p=>p.agent!==actor))return {id,kind,source,state:'partial'};
  if(body===null||body.length>65536)return {id,kind,source,state:'partial'};
  return {id,kind,body,source,state:'result',author:actor};
}
export function fromEvent(event){
  if(!object(event)||isBad(event))return null;
  let x=event;
  if(event.type==='message_end'){
    const m=event.message;
    if(m?.role!=='custom'||!['deferred_result','hana-background-result','background_task_result'].includes(m.customType)||!object(m.details)||isBad(m))return null;
    if(isBad(m.details))return null;
    if(m.customType==='hana-background-result'){
      x=unwrapNotification(m);
      if(!x)return null;
    }else x={...m.details,result:m.details.result??m.content};
  }else if(event.type!=='deferred_result')return null;
  // Hana DeferredResultStore emits {type:'deferred_result', taskId, status, result, meta:{type}}.
  // The outer type identifies the bus event; it is never the executor type.
  const task=x.task??{},meta=x.meta??{};
  if(!object(task)||!object(meta)||isBad(task)||isBad(meta))return null;
  const supplied=xs=>xs.filter(v=>v!=null);
  const agrees=xs=>xs.every(v=>v===xs[0]);
  const ids=supplied([x.taskId,x.task_id,task.taskId,task.task_id,meta.taskId,meta.task_id]);
  const statuses=supplied([x.status,task.status]);
  const types=supplied([x.taskType,task.type,task.taskType,meta.type,meta.taskType,x.type==='deferred_result'?null:x.type]).map(kindOf);
  const scopes=supplied([event.sessionId,event.sessionRef?.sessionId,x.sessionId,x.sessionRef?.sessionId,task.sessionId,meta.sessionId]);
  if(!validId(ids[0])||!agrees(ids)||!agrees(statuses)||!agrees(scopes)||!agrees(types)||!['agent','workflow'].includes(types[0]))return null;
  if(x.result!=null&&task.result!=null&&x.result!==task.result)return null;
  const actors=types[0]==='agent'?supplied([x.executorAgentId,x.agentId,meta.executorAgentId,meta.agentId,task.executorAgentId,task.agentId]):[];
  if(!agrees(actors)||actors.some(id=>typeof id!=='string'||!id.trim()))return null;
  return completion({...x,type:types[0],taskId:ids[0],status:statuses[0],executorAgentId:actors[0],result:x.result??task.result},'fromEvent');
}
function json(s){try{return JSON.parse(s);}catch{return null;}}
export function fromTool(payload){
  const kind=kindOf(effectiveResultName(payload));
  if(!kind||payload.isError||payload.signal?.aborted)return [];
  const d=payload.details??{},plain=resultText(payload.content);
  if(isBad(d)||plain.length>1048576)return [];
  if(kind==='task'){
    const envelope=Array.isArray(d.tasks)?d:json(plain.split(/\r?\nScope:/,1)[0]);
    if(!Array.isArray(envelope?.tasks)||isBad(envelope)||envelope.tasks.length>100)return [];
    return envelope.tasks.map(x=>completion(x,'fromStatus')).filter(Boolean);
  }
  if(d.action&&!['spawn','reply','run','execute','subagent','subagent-reply'].includes(d.action))return [];
  // The body may quote a receipt. Only host details can open a task.
  const bg=d.backgroundTask??d.background_task;
  const ids=[d.taskId,bg?.taskId,bg?.task_id].filter(x=>x!=null);
  const id=ids[0];
  if(ids.some(v=>!validId(v)||v!==id)||bg?.type&&kindOf(bg.type)!==kind)return [];
  const status=d.streamStatus??d.status??bg?.status;
  if(isBad(bg)||[d.streamStatus,d.status,bg?.status].some(v=>ended.includes(v)))return [];
  if(!bg&&status!=null&&!waiting.includes(status)&&!terminal.includes(status))return [];
  const author=kind==='agent'?(d.executorAgentId??d.agentId??bg?.agentId):null;
  if(kind==='agent'&&[d.executorAgentId,d.agentId,bg?.agentId].some(v=>v!=null&&v!==author))return [];
  const final=bg?.status!=null?terminal.includes(bg.status):!waiting.includes(status)&&terminal.includes(status);
  if(bg?.status!=null&&!final&&!waiting.includes(bg.status))return [];
  if(!final&&(bg||waiting.includes(status)))return validId(id)?[{kind,id,state:'accepted',author}]:[];
  if(final&&validId(id)){
    const body=output(d.result??bg?.result??plain);
    if(!body?.trim()||body.length>65536)return [{kind,id,state:'partial',source:'synchronous',author}];
    return [{kind,id,body,state:'result',source:'synchronous',author}];
  }
  if(plain.includes('"background_task"')||d.action==='spawn'&&!terminal.includes(status))return [];
  if(!plain.includes('[KNOWLEDGE_STORE]'))return [];
  if(plain.length>65536)return [];
  return [{kind,id,body:plain,source:'synchronous',state:'result',author}];
}
