// Sentinel Mesh core — deterministic five-stage incident-triage pipeline.
// Honest scope: these are sequential pipeline stages over shared structured
// state, not autonomous LLM agents. No network, no API keys, nothing is ever
// executed against real infrastructure — approvals are simulated in-browser.
(function (g) {
  'use strict';

  const RULES = [
    { id: 'db-pool', cat: 'database', sev: 4, keys: ['connection pool', 'too many connections', 'deadlock', 'db timeout'], action: 'Scale read replicas and drain the connection pool', destructive: false },
    { id: 'oom', cat: 'memory', sev: 5, keys: ['out of memory', 'oomkilled', 'heap space'], action: 'Restart the affected pod and raise memory limit', destructive: true },
    { id: 'disk', cat: 'storage', sev: 4, keys: ['no space left', 'disk full', '100% disk'], action: 'Rotate and compress old logs, expand volume', destructive: false },
    { id: 'auth', cat: 'security', sev: 5, keys: ['brute force', 'credential stuffing', 'unauthorized admin', 'token leak'], action: 'Block source IPs and rotate exposed credentials', destructive: true },
    { id: 'latency', cat: 'performance', sev: 3, keys: ['p99', 'latency spike', 'slow query'], action: 'Enable cache and shed non-critical traffic', destructive: false },
    { id: 'deploy', cat: 'deployment', sev: 4, keys: ['crashloopbackoff', 'failed rollout', 'imagepullbackoff'], action: 'Roll back to last healthy release', destructive: true },
    { id: 'payment', cat: 'payments', sev: 5, keys: ['payment failed', 'checkout error', 'webhook failing'], action: 'Replay failed webhooks and notify payment provider', destructive: false },
    { id: 'dns', cat: 'network', sev: 4, keys: ['dns', 'nxdomain', 'connection refused'], action: 'Fail over to secondary DNS and check records', destructive: false },
  ];

  const UNKNOWN = {
    id: 'unknown-pattern', cat: 'unknown', sev: 3,
    action: 'Escalate to a human with the full trace — do not guess a fix',
    destructive: false,
  };

  // Lines at these levels are informational, even if they mention a keyword
  // (e.g. "INFO payment failed check: ok").
  const BENIGN_LEVEL = /^\W*(?:\d{4}-\d{2}-\d{2}[t ][\d:.]+(?:z|[+-]\d{2}:?\d{2})?\s*)?\[?(info|debug|trace|notice)\b/i;
  // An error-ish line that matches no rule is surfaced as unknown, not dropped.
  const ERRORISH = /\b(error|fatal|critical|exception|panic|failed|failure|crash(?:ed)?|unhandled)\b/i;
  // Negation immediately before a keyword ("no payment failed", "pool not
  // exhausted" style) or a resolution marker after it ("payment failed — resolved").
  // Negation within the last few words before the keyword, so
  // "no retry left, payment failed" still counts as a live incident.
  const NEG_BEFORE = /\b(no|not|never|without|isn't|aren't|wasn't|weren't|ruled out|false alarm)(?:\s+\w+){0,3}\s*$/i;
  // "connection pool not exhausted" — negation right after a noun-phrase key.
  // Deliberately narrow ("dns not resolving" is a real incident and still fires).
  const NEG_AFTER = /^\s+(?:is\s+|was\s+|are\s+|were\s+)?not\s+(exhausted|full|detected|found|present|observed|an issue|a problem)\b/i;
  const RESOLVED_AFTER = /\b(resolved|recovered|cleared|fixed|back to normal|healthy again|no longer)\b/i;

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function parseLines(text) {
    return String(text || '').split(/\n+/).map(s => s.trim()).filter(Boolean).slice(0, 500);
  }

  function keyRegex(key) {
    const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('(?<![a-z0-9])' + esc + '(?![a-z0-9])', 'gi');
  }

  // A match counts only if at least one occurrence is not negated/resolved.
  function liveMatch(low, key) {
    const re = keyRegex(key);
    let m;
    while ((m = re.exec(low)) !== null) {
      const before = low.slice(Math.max(0, m.index - 48), m.index);
      const after = low.slice(m.index + key.length, m.index + key.length + 48);
      if (!NEG_BEFORE.test(before) && !NEG_AFTER.test(after) && !RESOLVED_AFTER.test(after)) return true;
    }
    return false;
  }

  function classifyDetailed(lines) {
    const hits = [];
    let ignored = 0; // INFO/DEBUG lines + negated/resolved mentions
    for (const line of lines) {
      if (BENIGN_LEVEL.test(line)) { ignored++; continue; }
      const low = line.toLowerCase();
      let matchedAny = false;
      let mentionedAny = false;
      for (const r of RULES) {
        const key = r.keys.find(k => keyRegex(k).test(low));
        if (!key) continue;
        mentionedAny = true;
        if (liveMatch(low, key)) {
          matchedAny = true;
          hits.push({ rule: r.id, cat: r.cat, sev: r.sev, evidence: line.slice(0, 180), matched: key, action: r.action, destructive: r.destructive });
        }
      }
      if (!matchedAny && mentionedAny) ignored++; // negated / already resolved
      if (!matchedAny && !mentionedAny && ERRORISH.test(line)) {
        hits.push({ rule: UNKNOWN.id, cat: UNKNOWN.cat, sev: UNKNOWN.sev, evidence: line.slice(0, 180), matched: null, action: UNKNOWN.action, destructive: false });
      }
    }
    const by = {};
    for (const h of hits) { by[h.rule] = by[h.rule] || { ...h, count: 0 }; by[h.rule].count++; }
    const findings = Object.values(by).sort((a, b) => b.sev * b.count - a.sev * a.count);
    return { findings, ignored, unknownCount: (by[UNKNOWN.id] || {}).count || 0 };
  }

  function classify(lines) { return classifyDetailed(lines).findings; }

  function riskScore(findings, users) {
    if (!findings.length) return { score: 0, level: 'LOW' };
    const base = Math.max(...findings.map(f => f.sev)) * 14;
    const freq = Math.min(20, findings.reduce((s, f) => s + f.count, 0) * 2);
    const u = Math.max(0, Number(users) || 0);
    const blast = u > 10000 ? 15 : u > 1000 ? 10 : u > 100 ? 5 : 0;
    const score = Math.min(100, base + freq + blast);
    return { score, level: score >= 80 ? 'CRITICAL' : score >= 60 ? 'HIGH' : score >= 35 ? 'MEDIUM' : 'LOW' };
  }

  function plan(findings) {
    return findings.map((f, i) => ({
      step: i + 1, rule: f.rule, action: f.action,
      owner: f.destructive ? 'Incident lead (human)' : 'On-call engineer',
      requiresApproval: f.destructive,
      // Simulated only: approving a step records a decision, runs nothing.
      status: f.destructive ? 'pending-approval' : 'ready-simulated',
      guardrail: f.destructive
        ? 'Human approval required — Approve/Reject below only simulates the decision'
        : 'Reversible step — shown as ready, not auto-executed',
      rollback: 'Snapshot state before step; revert if error rate rises >2% in 5 min',
      etaMin: 5 + f.sev * 3,
    }));
  }

  // Pure approval decision: returns a new steps array, never executes anything.
  function decideApproval(steps, stepNumber, decision) {
    if (decision !== 'approved' && decision !== 'rejected') {
      throw new Error('decision must be "approved" or "rejected"');
    }
    let found = false;
    const next = steps.map(s => {
      if (s.step !== stepNumber) return s;
      found = true;
      if (!s.requiresApproval) throw new Error('step ' + stepNumber + ' does not require approval');
      if (s.status !== 'pending-approval') throw new Error('step ' + stepNumber + ' already decided: ' + s.status);
      return { ...s, status: decision + '-simulated', decidedAt: new Date().toISOString() };
    });
    if (!found) throw new Error('no step ' + stepNumber);
    return next;
  }

  // --- Circuit breaker with real, persistent state -------------------------
  // CLOSED --(failureThreshold consecutive failed calls)--> OPEN
  // OPEN   --(cooldownMs elapsed, next call is a trial)--> HALF_OPEN
  // HALF_OPEN --trial ok--> CLOSED (counters reset); --trial fails--> OPEN.
  // While OPEN, calls short-circuit (attempts: 0) to the cached-runbook fallback.
  function createCircuitBreaker(opts) {
    const o = opts || {};
    const threshold = o.failureThreshold == null ? 2 : o.failureThreshold;
    const cooldownMs = o.cooldownMs == null ? 15000 : o.cooldownMs;
    const now = o.now || (() => Date.now());
    let state = 'CLOSED', failures = 0, openedAt = null, totalCalls = 0, shortCircuits = 0;

    function snapshot() {
      return { state, failures, failureThreshold: threshold, cooldownMs, openedAt, totalCalls, shortCircuits };
    }
    function reset() { state = 'CLOSED'; failures = 0; openedAt = null; totalCalls = 0; shortCircuits = 0; }

    function call(name, fn, callOpts) {
      const retries = (callOpts && callOpts.retries != null) ? callOpts.retries : 2;
      const fallback = callOpts && callOpts.fallback;
      totalCalls++;
      if (state === 'OPEN') {
        if (now() - openedAt >= cooldownMs) {
          state = 'HALF_OPEN';
        } else {
          shortCircuits++;
          return { name, ok: false, attempts: 0, error: 'circuit open — call short-circuited', circuit: 'OPEN — fallback to cached runbook', fallbackUsed: true, result: fallback, breaker: snapshot() };
        }
      }
      const maxAttempts = state === 'HALF_OPEN' ? 1 : retries + 1; // one trial probe
      let attempts = 0, lastErr = null;
      while (attempts < maxAttempts) {
        attempts++;
        try {
          const result = fn(attempts);
          state = 'CLOSED'; failures = 0; openedAt = null;
          return { name, ok: true, attempts, result, circuit: 'CLOSED', fallbackUsed: false, breaker: snapshot() };
        } catch (e) { lastErr = e && e.message ? e.message : String(e); }
      }
      failures++;
      if (state === 'HALF_OPEN' || failures >= threshold) { state = 'OPEN'; openedAt = now(); }
      return {
        name, ok: false, attempts, error: lastErr, fallbackUsed: state === 'OPEN',
        circuit: state === 'OPEN' ? 'OPEN — fallback to cached runbook' : state,
        result: state === 'OPEN' ? fallback : undefined, breaker: snapshot(),
      };
    }
    return { call, snapshot, reset };
  }

  // One breaker for the runbook lookup, kept across runs so its state is real
  // and visible in the UI (not recreated per call).
  const runbookBreaker = createCircuitBreaker({ failureThreshold: 2, cooldownMs: 15000 });

  function toolCall(name, fn, opts) {
    // Standalone helper (tests / one-off calls): threshold 1 so an exhausted
    // retry sequence reports the breaker OPEN, as before.
    const breaker = (opts && opts.breaker) || createCircuitBreaker({ failureThreshold: 1 });
    return breaker.call(name, fn, opts);
  }

  function runIncident(input) {
    const t0 = Date.now();
    const trace = [];
    const log = (stage, msg, data) => trace.push({ t: new Date().toISOString(), stage, msg, data: data || null });
    const lines = parseLines(input && input.text);
    log('1 · Intake', 'Parsed ' + lines.length + ' log lines');
    if (!lines.length) return { ok: false, error: 'No log lines provided', trace };

    const { findings, ignored, unknownCount } = classifyDetailed(lines);
    log('2 · Classifier', findings.length + ' incident pattern(s) matched, ' + ignored + ' benign/negated line(s) ignored, ' + unknownCount + ' unknown error line(s)', findings.map(f => f.rule));

    const risk = riskScore(findings, input.users || 0);
    log('3 · Risk', 'Risk ' + risk.score + '/100 (' + risk.level + ')');

    const steps = plan(findings);
    log('4 · Planner', steps.length + ' remediation step(s), ' + steps.filter(s => s.requiresApproval).length + ' gated behind (simulated) human approval');

    const cachedRunbooks = findings.map(f => f.rule);
    const tool = runbookBreaker.call('runbook.lookup', () => {
      if (input.simulateToolFailure) throw new Error('runbook service unavailable (simulated)');
      return cachedRunbooks;
    }, { retries: 1, fallback: cachedRunbooks });
    log('Tool registry', tool.ok
      ? 'Runbooks retrieved (circuit ' + tool.breaker.state + ')'
      : 'Runbook lookup failed after ' + tool.attempts + ' attempt(s); circuit ' + tool.breaker.state + (tool.fallbackUsed ? ', cached-runbook fallback used' : ''));

    const known = findings.filter(f => f.rule !== UNKNOWN.id);
    let verdict;
    if (known.length) verdict = 'Primary: ' + known[0].cat + ' (' + known[0].rule + ') x' + known[0].count + '. ' + risk.level + ' risk.';
    else if (unknownCount) verdict = 'Unknown error pattern — escalate to a human with the full trace instead of guessing.';
    else verdict = 'No incident pattern matched — nothing to remediate.';
    if (unknownCount && known.length) verdict += ' Plus ' + unknownCount + ' unknown error line(s) to escalate.';
    log('5 · Verifier', verdict);

    return {
      ok: true, lines: lines.length, ignored, unknownCount, findings, risk, steps,
      tool: { name: tool.name, ok: tool.ok, attempts: tool.attempts, circuit: tool.circuit, fallbackUsed: tool.fallbackUsed, breaker: tool.breaker },
      verdict, trace, ms: Date.now() - t0,
      approvalGate: steps.some(s => s.status === 'pending-approval'),
      simulated: true,
    };
  }

  const api = {
    RULES, UNKNOWN, escapeHtml, parseLines, classify, classifyDetailed, riskScore,
    plan, decideApproval, createCircuitBreaker, toolCall, runIncident,
    circuitState: () => runbookBreaker.snapshot(),
    resetCircuit: () => runbookBreaker.reset(),
  };
  if (typeof module !== 'undefined') module.exports = api;
  g.Sentinel = api;
})(typeof window !== 'undefined' ? window : globalThis);
