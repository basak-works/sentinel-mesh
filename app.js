// Sentinel Mesh UI. All user/log text is rendered with textContent / DOM
// nodes only — no innerHTML anywhere, so pasted log lines cannot inject markup.
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  let last = null;

  const SAMPLE = [
    '2026-12-26T14:01 ERROR db: connection pool exhausted - too many connections',
    '2026-12-26T14:02 WARN api p99 latency spike 4200ms slow query',
    '2026-12-26T14:03 ERROR checkout payment failed, webhook failing x12',
    '2026-12-26T14:04 ERROR pod api-7 OOMKilled out of memory',
  ].join('\n');

  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  function badge(text, className) { return el('span', text, 'badge' + (className ? ' ' + className : '')); }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }

  function save() {
    try { localStorage.setItem('sentinel-last', JSON.stringify(last)); } catch (e) { /* storage optional */ }
  }

  function render(r) {
    last = r;
    $('out').hidden = false;
    if (!r.ok) { $('verdict').textContent = r.error; return; }

    const pending = r.steps.filter(s => s.status === 'pending-approval').length;
    $('verdict').textContent = r.verdict + (pending
      ? ' ⚠️ ' + pending + ' step(s) awaiting approval (simulated — nothing executes).'
      : '');

    const riskBox = $('risk'); clear(riskBox);
    riskBox.appendChild(badge('Risk ' + r.risk.score + '/100 · ' + r.risk.level,
      r.risk.level === 'CRITICAL' ? 'crit' : r.risk.level === 'HIGH' ? 'high' : ''));
    riskBox.appendChild(badge(r.lines + ' lines'));
    riskBox.appendChild(badge(r.ignored + ' benign/negated ignored'));
    if (r.unknownCount) riskBox.appendChild(badge(r.unknownCount + ' unknown error line(s)', 'high'));
    riskBox.appendChild(badge(r.ms + ' ms'));
    const b = r.tool.breaker;
    riskBox.appendChild(badge('Runbook circuit: ' + b.state +
      ' (failures ' + b.failures + '/' + b.failureThreshold + ')' +
      (r.tool.fallbackUsed ? ' · cached-runbook fallback' : ''),
      b.state === 'OPEN' ? 'crit' : b.state === 'HALF_OPEN' ? 'high' : ''));

    const findingsBox = $('findings'); clear(findingsBox);
    if (!r.findings.length) findingsBox.appendChild(el('p', 'No pattern matched.'));
    for (const f of r.findings) {
      const item = el('div', null, 'item');
      const head = el('div');
      head.appendChild(el('b', f.cat));
      head.appendChild(document.createTextNode(
        ' · ' + f.rule + ' ×' + f.count + ' · severity ' + f.sev + '/5' +
        (f.matched ? ' · matched “' + f.matched + '”' : ' · no known rule')));
      item.appendChild(head);
      item.appendChild(el('small', f.evidence)); // textContent: evidence cannot inject HTML
      findingsBox.appendChild(item);
    }

    const stepsBox = $('steps'); clear(stepsBox);
    if (!r.steps.length) stepsBox.appendChild(el('p', 'No remediation steps.'));
    for (const s of r.steps) {
      const item = el('div', null, 'item');
      const head = el('div');
      head.appendChild(el('b', 'Step ' + s.step + ': '));
      head.appendChild(document.createTextNode(s.action + ' '));
      head.appendChild(badge(s.owner));
      head.appendChild(badge(s.etaMin + ' min'));
      head.appendChild(badge('status: ' + s.status,
        s.status === 'pending-approval' ? 'high' : s.status === 'rejected-simulated' ? 'crit' : ''));
      item.appendChild(head);
      item.appendChild(el('small', s.guardrail + '. Rollback: ' + s.rollback));

      if (s.requiresApproval) {
        const row = el('div', null, 'row');
        const approve = el('button', '✓ Approve (simulate)');
        const reject = el('button', '✕ Reject', 'ghost');
        const decided = s.status !== 'pending-approval';
        approve.disabled = decided;
        reject.disabled = decided;
        approve.onclick = () => decide(s.step, 'approved');
        reject.onclick = () => decide(s.step, 'rejected');
        row.appendChild(approve);
        row.appendChild(reject);
        if (decided) row.appendChild(el('span', 'Decision recorded ' + (s.decidedAt || '') + ' — simulated only, nothing was executed.', 'note'));
        item.appendChild(row);
      }
      stepsBox.appendChild(item);
    }

    const traceBox = $('trace'); clear(traceBox);
    for (const t of r.trace) {
      const li = el('li');
      li.appendChild(el('b', t.stage));
      li.appendChild(document.createTextNode(' — ' + t.msg));
      traceBox.appendChild(li);
    }
  }

  function decide(stepNumber, decision) {
    if (!last || !last.ok) return;
    last.steps = Sentinel.decideApproval(last.steps, stepNumber, decision);
    last.approvalGate = last.steps.some(s => s.status === 'pending-approval');
    last.trace.push({
      t: new Date().toISOString(), stage: 'Approval (simulated)',
      msg: 'Step ' + stepNumber + ' ' + decision + ' by human — recorded only, no infrastructure was touched',
      data: null,
    });
    save();
    render(last);
  }

  $('sample').onclick = () => { $('logs').value = SAMPLE; };
  $('run').onclick = () => {
    const r = Sentinel.runIncident({
      text: $('logs').value,
      users: +$('users').value || 0,
      simulateToolFailure: $('toolfail').checked,
    });
    render(r);
    save();
  };
  $('reset-circuit').onclick = () => {
    Sentinel.resetCircuit();
    $('circuit-note').textContent = 'Circuit reset to CLOSED. Run the mesh to see the new state.';
  };
  $('export').onclick = () => {
    if (!last) return alert('Run the mesh first');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(last, null, 2)], { type: 'application/json' }));
    a.download = 'sentinel-trace.json';
    a.click();
    URL.revokeObjectURL(a.href);
  };

  // Restore the last run if there is one; otherwise auto-run the sample so the
  // demo shows a full result immediately.
  let restored = null;
  try { restored = JSON.parse(localStorage.getItem('sentinel-last') || 'null'); } catch (e) { restored = null; }
  if (restored && restored.ok && Array.isArray(restored.steps)) {
    render(restored);
  } else {
    $('logs').value = SAMPLE;
    $('run').click();
  }
})();
