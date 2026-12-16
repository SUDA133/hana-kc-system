// Only unwrap a host custom message with a bound delivery and canonical envelope.
// Chat text, prompt echoes, and user-visible lookalikes never enter this path.
const pattern=/^<hana-background-result((?: [a-z][a-z0-9-]*="[A-Za-z0-9_.:-]+")+)>\r?\n([^<>]*)\r?\n<\/hana-background-result>$/;
const entities={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"};
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export function unwrapNotification(message){
  const d=message.details;
  if(d.schemaVersion!==1||typeof d.taskId!=='string'||typeof d.deliveryId!=='string'||message.display===true)return null;
  const prefix='deferred-delivery:'+d.taskId+':';
  if(!d.deliveryId.startsWith(prefix)||!uuid.test(d.deliveryId.slice(prefix.length)))return null;
  let text=message.content;
  if(Array.isArray(text)){
    if(!text.length||text.length>100||text.some(t=>t?.type!=='text'||typeof t.text!=='string'||t.partial||t.truncated||t.isError)||text.reduce((n,t)=>n+t.text.length,0)>400000)return null;
    text=text.map(t=>t.text).join('');
  }
  if(typeof text!=='string'||text.length>400000)return null;
  const normalized=text.trim(),parts=pattern.exec(normalized);
  if(!parts||parts[1].length>768)return null;
  const attrs=Object.create(null);
  for(const pair of parts[1].matchAll(/ ([a-z][a-z0-9-]*)="([A-Za-z0-9_.:-]+)"/g)){
    const key=pair[1];
    if(!['task-id','type','status','thread-id','continue'].includes(key)||key in attrs)return null;
    attrs[key]=pair[2];
  }
  const type=attrs.type,status=attrs.status;
  if(attrs['task-id']!==d.taskId||!['subagent','workflow','agent','subagent-reply','agent-reply'].includes(type)||!['success','failed','aborted'].includes(status))return null;
  if(d.status!=null&&d.status!==status||d.threadId!=null&&attrs['thread-id']!=null&&d.threadId!==attrs['thread-id'])return null;
  if(d.taskType!=null&&d.taskType!==type||d.type!=null&&d.type!==type)return null;
  const result=parts[2].replace(/&(amp|quot|lt|gt|apos);/g,(_,key)=>entities[key]);
  if(d.result!=null&&d.result!==result)return null;
  return {...d,taskType:type,status,result};
}
