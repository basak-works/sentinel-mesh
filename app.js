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

  const GAUGE_ARC = 251.3; // length of the semicircle path in index.html
  const STATUS = {
    'pending-approval': { label: '⏳ Pending approval', badge: 'medium', item: 'is-pending' },
    'approved-simulated': { label: '✓ Approved (simulated)', badge: 'ok', item: 'is-approved' },
    'rejected-simulated': { label: '✕ Rejected (simulated)', badge: 'crit', item: 'is-rejected' },
    'ready-simulated': { label: 'Ready (simulated)', badge: 'ok', item: '' },
  };

  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  function badge(text, className) { return el('span', text, 'badge' + (className ? ' ' + className : '')); }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function announce(msg) { $('announcer').textContent = msg; }

  function save() {
    try { localStorage.setItem('sentinel-last', JSON.stringify(last)); } catch (e) { /* storage optional */ }
  }

  // Pipeline strip: mark every stage done on a successful run, flag Intake
  // when there was nothing to parse.
  function setStages(state) {
    document.querySelectorAll('#pipeline li').forEach(li => {
      const num = li.querySelector('.stage-num');
      li.classList.remove('is-done', 'is-error');
      li.removeAttribute('aria-current');
      if (state === 'done') {
        li.classList.add('is-done');
        num.textContent = '✓';
      } else if (state === 'error' && li.dataset.stage === '1') {
        li.classList.add('is-error');
        num.textContent = '!';
      } else {
        num.textContent = li.dataset.stage;
      }
    });
  }

  function updateCircuitBadge(breaker, fallbackUsed) {
    const badgeEl = $('circuit-badge');
    const state = breaker ? breaker.state : 'CLOSED';
    badgeEl.className = 'circuit-badge ' +
      (state === 'OPEN' ? 'state-open' : state === 'HALF_OPEN' ? 'state-half' : 'state-closed');
    let text = 'Runbook circuit: ' + state;
    if (breaker) text += ' · failures ' + breaker.failures + '/' + breaker.failureThreshold;
    if (fallbackUsed) text += ' · cached-runbook fallback';
    $('circuit-badge-text').textContent = text;
  }

  function updateGauge(risk) {
    const score = Math.max(0, Math.min(100, risk.score));
    $('gauge').dataset.level = risk.level;
    $('gauge-fill').setAttribute('stroke-dashoffset', String(GAUGE_ARC * (1 - score / 100)));
    $('gauge-score').textContent = String(score);
    $('gauge-level').textContent = risk.level + ' RISK';
    const meter = $('gauge-meter');
    meter.setAttribute('aria-valuenow', String(score));
    meter.setAttribute('aria-valuetext', score + ' out of 100, ' + risk.level);
  }

  function severityDots(sev) {
    const wrap = el('span', null, 'sev');
    wrap.dataset.sev = String(sev);
    wrap.setAttribute('role', 'img');
    wrap.setAttribute('aria-label', 'Severity ' + sev + ' of 5');
    for (let i = 1; i <= 5; i++) {
      const dot = el('span', null, 'sev-dot' + (i <= sev ? ' on' : ''));
      dot.setAttribute('aria-hidden', 'true');
      wrap.appendChild(dot);
    }
    return wrap;
  }

  function render(r) {
    last = r;
    $('out').hidden = false;

    if (!r.ok) {
      setStages('error');
      updateGauge({ score: 0, level: 'LOW' });
      $('verdict').textContent = '⚠️ ' + r.error + ' — paste at least one log line, or load the sample incident.';
      clear($('risk'));
      clear($('findings')); $('findings').appendChild(el('p', 'No findings — the pipeline stopped at Intake.', 'empty'));
      $('approval-summary').hidden = true;
      clear($('steps')); $('steps').appendChild(el('p', 'No remediation steps.', 'empty'));
      clear($('trace'));
      announce(r.error);
      return;
    }

    setStages('done');
    updateGauge(r.risk);
    updateCircuitBadge(r.tool.breaker, r.tool.fallbackUsed);

    const pending = r.steps.filter(s => s.status === 'pending-approval').length;
    $('verdict').textContent = r.verdict + (pending
      ? ' ⚠️ ' + pending + ' step(s) awaiting approval (simulated — nothing executes).'
      : '');

    const riskBox = $('risk'); clear(riskBox);
    riskBox.appendChild(badge('Risk ' + r.risk.score + '/100 · ' + r.risk.level,
      r.risk.level === 'CRITICAL' ? 'crit' : r.risk.level === 'HIGH' ? 'high'
        : r.risk.level === 'MEDIUM' ? 'medium' : 'ok'));
    riskBox.appendChild(badge(r.lines + ' lines'));
    riskBox.appendChild(badge(r.ignored + ' benign/negated ignored'));
    if (r.unknownCount) riskBox.appendChild(badge(r.unknownCount + ' unknown error line(s)', 'high'));
    riskBox.appendChild(badge(r.ms + ' ms'));
    const b = r.tool.breaker;
    riskBox.appendChild(badge('Runbook circuit: ' + b.state +
      ' (failures ' + b.failures + '/' + b.failureThreshold + ')' +
      (r.tool.fallbackUsed ? ' · cached-runbook fallback' : ''),
      b.state === 'OPEN' ? 'crit' : b.state === 'HALF_OPEN' ? 'medium' : 'ok'));

    const findingsBox = $('findings'); clear(findingsBox);
    if (!r.findings.length) findingsBox.appendChild(el('p', 'No pattern matched — nothing to remediate.', 'empty'));
    for (const f of r.findings) {
      const item = el('article', null, 'item');
      const head = el('div', null, 'item-head');
      head.appendChild(el('span', f.cat, 'item-title'));
      head.appendChild(el('span',
        f.rule + ' ×' + f.count + ' · severity ' + f.sev + '/5' +
        (f.matched ? ' · matched “' + f.matched + '”' : ' · no known rule'), 'item-meta'));
      head.appendChild(severityDots(f.sev));
      item.appendChild(head);
      item.appendChild(el('code', f.evidence, 'evidence')); // textContent: evidence cannot inject HTML
      findingsBox.appendChild(item);
    }

    // Approval summary banner above the plan.
    const gated = r.steps.filter(s => s.requiresApproval).length;
    const summary = $('approval-summary');
    summary.hidden = false;
    if (pending) {
      summary.className = 'approval-summary is-pending';
      summary.textContent = '⚠️ Approval gate active: ' + pending + ' destructive step(s) awaiting your decision. ' +
        'Approve/Reject only records a simulated decision — nothing runs against real infrastructure.';
    } else if (gated) {
      summary.className = 'approval-summary is-clear';
      summary.textContent = '✓ Approval gate clear: every gated step has a recorded (simulated) decision. Nothing was executed.';
    } else {
      summary.className = 'approval-summary is-neutral';
      summary.textContent = 'No destructive steps in this plan — nothing needs approval, and nothing is auto-executed.';
    }

    const stepsBox = $('steps'); clear(stepsBox);
    if (!r.steps.length) stepsBox.appendChild(el('p', 'No remediation steps.', 'empty'));
    for (const s of r.steps) {
      const status = STATUS[s.status] || { label: 'status: ' + s.status, badge: '', item: '' };
      const item = el('article', null, 'item' + (status.item ? ' ' + status.item : ''));
      const head = el('div', null, 'item-head');
      const num = el('span', String(s.step), 'step-num');
      num.setAttribute('aria-hidden', 'true');
      head.appendChild(num);
      head.appendChild(el('span', 'Step ' + s.step + ': ' + s.action, 'step-action'));
      head.appendChild(badge(s.owner));
      head.appendChild(badge('⏱ ' + s.etaMin + ' min'));
      head.appendChild(badge(status.label, status.badge));
      item.appendChild(head);

      const detail = el('div', null, 'step-detail');
      const guard = el('p'); guard.appendChild(el('b', 'Guardrail: '));
      guard.appendChild(document.createTextNode(s.guardrail + '.'));
      const roll = el('p'); roll.appendChild(el('b', 'Rollback: '));
      roll.appendChild(document.createTextNode(s.rollback));
      detail.appendChild(guard); detail.appendChild(roll);
      item.appendChild(detail);

      if (s.requiresApproval) {
        const row = el('div', null, 'row decision-row');
        const approve = el('button', '✓ Approve (simulate)', 'btn-approve');
        const reject = el('button', '✕ Reject', 'btn-reject');
        approve.type = 'button'; reject.type = 'button';
        approve.setAttribute('aria-label', 'Approve step ' + s.step + ' (simulated): ' + s.action);
        reject.setAttribute('aria-label', 'Reject step ' + s.step + ': ' + s.action);
        const decided = s.status !== 'pending-approval';
        approve.disabled = decided;
        reject.disabled = decided;
        approve.onclick = () => decide(s.step, 'approved');
        reject.onclick = () => decide(s.step, 'rejected');
        row.appendChild(approve);
        row.appendChild(reject);
        if (decided) row.appendChild(el('span',
          'Decision recorded ' + (s.decidedAt || '') + ' — simulated only, nothing was executed.', 'decision-note'));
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
    announce('Step ' + stepNumber + ' ' + decision + ' (simulated). Nothing was executed.');
    // The clicked button was re-rendered away; land focus on the summary
    // instead of dropping keyboard users back at the top of the page.
    const summary = $('approval-summary');
    summary.setAttribute('tabindex', '-1');
    summary.focus({ preventScroll: true });
  }

  function runPipeline(focusResult) {
    const r = Sentinel.runIncident({
      text: $('logs').value,
      users: +$('users').value || 0,
      simulateToolFailure: $('toolfail').checked,
    });
    render(r);
    save();
    if (r.ok) announce('Pipeline complete. Risk ' + r.risk.score + ' of 100, ' + r.risk.level + '. ' + r.verdict);
    if (focusResult) $('verdict-heading').focus({ preventScroll: false });
  }

  $('sample').onclick = () => {
    $('logs').value = SAMPLE;
    announce('Sample incident loaded. Press Run pipeline.');
    $('run').focus();
  };
  $('run').onclick = () => runPipeline(true);
  $('reset-circuit').onclick = () => {
    Sentinel.resetCircuit();
    updateCircuitBadge(Sentinel.circuitState(), false);
    $('circuit-note').textContent = 'Circuit reset to CLOSED. Run the pipeline to see the new state.';
    announce('Circuit breaker reset to CLOSED.');
  };
  $('export').onclick = () => {
    if (!last) {
      announce('Run the pipeline first, then export the trace.');
      $('run').focus();
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(last, null, 2)], { type: 'application/json' }));
    a.download = 'sentinel-trace.json';
    a.click();
    URL.revokeObjectURL(a.href);
    announce('Trace JSON exported.');
  };

  // Restore the last run if there is one; otherwise auto-run the sample so the
  // demo shows a full result immediately (without stealing focus on load).
  let restored = null;
  try { restored = JSON.parse(localStorage.getItem('sentinel-last') || 'null'); } catch (e) { restored = null; }
  if (restored && restored.ok && Array.isArray(restored.steps)) {
    render(restored);
  } else {
    $('logs').value = SAMPLE;
    runPipeline(false);
  }
})();
