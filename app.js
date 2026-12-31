const $=id=>document.getElementById(id);let last=null;
const SAMPLE=`2026-12-26T14:01 ERROR db: connection pool exhausted - too many connections
2026-12-26T14:02 WARN api p99 latency spike 4200ms slow query
2026-12-26T14:03 ERROR checkout payment failed, webhook failing x12
2026-12-26T14:04 ERROR pod api-7 OOMKilled out of memory`;
$('sample').onclick=()=>{$('logs').value=SAMPLE};
$('run').onclick=()=>{
 const r=Sentinel.runIncident({text:$('logs').value,users:+$('users').value||0});last=r;
 $('out').hidden=false;
 if(!r.ok){$('verdict').textContent=r.error;return}
 $('verdict').textContent=r.verdict+(r.approvalGate?' ⚠️ Approval gate active.':'');
 $('risk').innerHTML=`<span class="badge ${r.risk.level==='CRITICAL'?'crit':r.risk.level==='HIGH'?'high':''}">Risk ${r.risk.score}/100 · ${r.risk.level}</span><span class="badge">${r.lines} lines</span><span class="badge">${r.ms} ms</span>`;
 $('findings').innerHTML=r.findings.map(f=>`<div class="item"><b>${f.cat}</b> · ${f.rule} ×${f.count} · severity ${f.sev}/5<br><small>${f.evidence}</small></div>`).join('')||'No pattern matched.';
 $('steps').innerHTML=r.steps.map(s=>`<div class="item"><b>Step ${s.step}:</b> ${s.action} <span class="badge">${s.owner}</span><span class="badge">${s.etaMin} min</span><br><small>${s.guardrail}. Rollback: ${s.rollback}</small></div>`).join('');
 $('trace').innerHTML=r.trace.map(t=>`<li><b>${t.agent}</b> — ${t.msg}</li>`).join('');
 localStorage.setItem('sentinel-last',JSON.stringify(r));
};
$('export').onclick=()=>{if(!last)return alert('Run the mesh first');
 const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(last,null,2)],{type:'application/json'}));a.download='sentinel-trace.json';a.click()};
