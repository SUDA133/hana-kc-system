// Scoped ingress counters for this App process. No identifiers, messages or arbitrary keys.
const stats={observed:0,deferred:0,notification:0,scopeRejected:0,shapeRejected:0,parsed:0,disabled:0,matched:0,unmatched:0,rejected:0,faults:0,replayed:0,drained:0,buffered:0,earlySkipped:0,expired:0,batched:0,drainRejected:0};
export function bump(key){if(Object.hasOwn(stats,key)&&stats[key]<Number.MAX_SAFE_INTEGER)stats[key]++;}
export function traceSnapshot(){return {...stats};}
