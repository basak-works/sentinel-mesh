// Sentinel Mesh core — deterministic multi-agent incident triage. No network, no API keys.
(function(g){
const RULES=[
 {id:'db-pool',cat:'database',sev:4,keys:['connection pool','too many connections','deadlock','db timeout'],action:'Scale read replicas and drain the connection pool',destructive:false},
 {id:'oom',cat:'memory',sev:5,keys:['out of memory','oomkilled','heap space'],action:'Restart the affected pod and raise memory limit',destructive:true},
 {id:'disk',cat:'storage',sev:4,keys:['no space left','disk full','100% disk'],action:'Rotate and compress old logs, expand volume',destructive:false},
 {id:'auth',cat:'security',sev:5,keys:['brute force','credential stuffing','unauthorized admin','token leak'],action:'Block source IPs and rotate exposed credentials',destructive:true},
 {id:'latency',cat:'performance',sev:3,keys:['p99','latency spike','slow query','timeout'],action:'Enable cache and shed non-critical traffic',destructive:false},
 {id:'deploy',cat:'deployment',sev:4,keys:['crashloopbackoff','failed rollout','imagepullbackoff'],action:'Roll back to last healthy release',destructive:true},
 {id:'payment',cat:'payments',sev:5,keys:['payment failed','checkout error','webhook failing'],action:'Replay failed webhooks and notify payment provider',destructive:false},
 {id:'dns',cat:'network',sev:4,keys:['dns','nxdomain','connection refused'],action:'Fail over to secondary DNS and check records',destructive:false},
];
function parseLines(text){return String(text||'').split(/\n+/).map(s=>s.trim()).filter(Boolean).slice(0,500)}
function classify(lines){
 const hits=[];
 for(const line of lines){const low=line.toLowerCase();
  for(const r of RULES){const k=r.keys.find(k=>low.includes(k));if(k)hits.push({rule:r.id,cat:r.cat,sev:r.sev,evidence:line.slice(0,180),matched:k,action:r.action,destructive:r.destructive})}}
 // dedupe by rule, count frequency
 const by={};for(const h of hits){by[h.rule]=by[h.rule]||{...h,count:0};by[h.rule].count++}
 return Object.values(by).sort((a,b)=>b.sev*b.count-a.sev*a.count);
}
function riskScore(findings,users){
 if(!findings.length)return{score:5,level:'LOW'};
 const base=Math.max(...findings.map(f=>f.sev))*14;
 const freq=Math.min(20,findings.reduce((s,f)=>s+f.count,0)*2);
 const blast=users>10000?15:users>1000?10:users>100?5:0;
 const score=Math.min(100,base+freq+blast);
 return{score,level:score>=80?'CRITICAL':score>=60?'HIGH':score>=35?'MEDIUM':'LOW'};
}
function plan(findings){
 return findings.map((f,i)=>({step:i+1,rule:f.rule,action:f.action,owner:['Remediation Agent','Verifier Agent'][i%2],
  requiresApproval:f.destructive,guardrail:f.destructive?'Human approval required before execution':'Safe to auto-execute, reversible',
  rollback:'Snapshot state before step; revert if error rate rises >2% in 5 min',etaMin:5+f.sev*3}));
}
// Circuit breaker + retry simulation for tool calls
function toolCall(name,fn,opts={}){
 const max=opts.retries??2;let attempts=0,lastErr=null;
 while(attempts<=max){attempts++;try{return{name,ok:true,attempts,result:fn(attempts)}}catch(e){lastErr=e.message}}
 return{name,ok:false,attempts,error:lastErr,circuit:'OPEN — fallback to cached runbook'};
}
function runIncident(input){
 const t0=Date.now();const trace=[];
 const log=(agent,msg,data)=>trace.push({t:new Date().toISOString(),agent,msg,data:data||null});
 const lines=parseLines(input.text);log('Intake Agent',`Parsed ${lines.length} log lines`);
 if(!lines.length)return{ok:false,error:'No log lines provided',trace};
 const findings=classify(lines);log('Classifier Agent',`${findings.length} incident patterns matched`,findings.map(f=>f.rule));
 const risk=riskScore(findings,input.users||0);log('Risk Agent',`Risk ${risk.score}/100 (${risk.level})`);
 const steps=plan(findings);log('Planner Agent',`${steps.length} remediation steps, ${steps.filter(s=>s.requiresApproval).length} need approval`);
 const tool=toolCall('runbook.lookup',()=>findings.map(f=>f.rule));log('Tool Registry',tool.ok?'Runbooks retrieved':'Tool failed, fallback used');
 const verdict=findings.length?`Primary: ${findings[0].cat} (${findings[0].rule}) x${findings[0].count}. ${risk.level} risk.`:'No known pattern — escalate to human with full trace.';
 log('Verifier Agent',verdict);
 return{ok:true,lines:lines.length,findings,risk,steps,tool:{name:tool.name,ok:tool.ok,attempts:tool.attempts},verdict,trace,ms:Date.now()-t0,
  approvalGate:steps.some(s=>s.requiresApproval)};
}
const api={RULES,parseLines,classify,riskScore,plan,toolCall,runIncident};
if(typeof module!=='undefined')module.exports=api;g.Sentinel=api;
})(typeof window!=='undefined'?window:globalThis);
