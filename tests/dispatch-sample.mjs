// Synthetic Hana task envelopes. No copied receipts or session data.
const block = (agent, id) => [
  '[KNOWLEDGE_STORE]',
  'Synthetic example: ' + id,
  '索引：kc--' + agent + '-note--' + id + ' | example, capture | Example ' + id,
  '[/KNOWLEDGE_STORE]',
].join('\n');

export function dispatchSample(key) {
  const [name, stage] = key.split('.');
  if (!['direct', 'flow'].includes(name)) throw Error('unknown fixture');
  const direct = name === 'direct';
  const type = direct ? 'subagent' : 'workflow';
  const taskId = type + '-000-sample';
  const agent = direct ? { agentId: 'atlas' } : {};
  if (stage === 'receipt') return {
    toolName: direct ? 'agent' : 'workflow',
    details: { ...agent, streamStatus: 'running', taskId, backgroundTask: { type, taskId } },
    content: [{ type: 'text', text: 'accepted' }],
  };
  if (stage !== 'completion') throw Error('unknown sample stage');
  const result = direct ? block('atlas', 'direct-example') :
    [block('delta', 'first-node'), block('nova', 'second-node')].join('\n');
  const tasks = [{ taskId, type, ...agent, status: 'resolved', result }];
  return { toolName: 'task', content: [
    { type: 'text', text: JSON.stringify({ tasks }) + '\nScope: current session only' },
  ] };
}
