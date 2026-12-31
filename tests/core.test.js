const S = require('../core.js');
const assert = require('assert');
let n = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); n++; };
const eq = (a, b, msg) => { assert.strictEqual(a, b, msg); n++; };

// Parsing
eq(S.parseLines('a\n\nb').length, 2, 'parseLines drops blanks');
eq(S.parseLines('x\n'.repeat(600)).length, 500, 'parseLines caps at 500');

// Classification basics + ordering
const f = S.classify(['ERROR connection pool exhausted', 'p99 latency spike']);
eq(f.length, 2); eq(f[0].rule, 'db-pool', 'higher severity first');
ok(S.riskScore(f, 20000).score > S.riskScore(f, 0).score, 'blast radius raises risk');
eq(S.riskScore([], 99999).score, 0, 'no findings = 0 risk');

// INFO / DEBUG lines never classify, even when they mention a keyword
eq(S.classify(['INFO payment failed check: ok']).length, 0, 'INFO ignored');
eq(S.classify(['2026-12-26T14:01 INFO db: connection pool healthy']).length, 0, 'timestamped INFO ignored');
eq(S.classify(['DEBUG out of memory handler registered']).length, 0, 'DEBUG ignored');
eq(S.classifyDetailed(['INFO payment failed check: ok']).ignored, 1, 'ignored counted');

// Negation and already-resolved mentions do not classify
eq(S.classify(['ERROR no payment failed in the last hour']).length, 0, '"no X" negated');
eq(S.classify(['WARN connection pool not exhausted, usage normal']).length, 0, '"not" negated');
eq(S.classify(['ERROR payment failed earlier — now resolved']).length, 0, 'resolved mention ignored');
eq(S.classify(['ERROR no sign of brute force activity']).length, 0, '"no sign of" negated');
// ...but the disk rule's own "no space left" still fires, and a live second mention wins
eq(S.classify(['ERROR no space left on device'])[0].rule, 'disk', '"no space left" still matches');
eq(S.classify(['payment failed check ok; ERROR payment failed again'])[0].rule, 'payment', 'live occurrence wins');
// Word boundaries: "dns" inside another token is not a match
eq(S.classify(['ERROR adnsx subsystem weird']).filter(x => x.rule === 'dns').length, 0, 'no substring match');

// Unknown error patterns escalate instead of vanishing or being guessed
const unk = S.classifyDetailed(['ERROR frobnicate subsystem exploded mysteriously']);
eq(unk.findings.length, 1); eq(unk.findings[0].rule, 'unknown-pattern'); eq(unk.unknownCount, 1);
eq(S.classify(['just a normal sentence']).length, 0, 'plain text is not an incident');
const unkRun = S.runIncident({ text: 'FATAL quantum flux capacitor unhandled exception', users: 0 });
ok(unkRun.verdict.includes('Unknown error pattern'), 'unknown verdict escalates');
ok(unkRun.risk.score >= 35, 'unknown still scores risk');

// Approval gate: real (simulated) decisions, pure and validated
const p = S.plan(S.classify(['OOMKilled out of memory']));
eq(p[0].requiresApproval, true); eq(p[0].status, 'pending-approval');
const approved = S.decideApproval(p, 1, 'approved');
eq(approved[0].status, 'approved-simulated'); ok(approved[0].decidedAt, 'decision timestamped');
eq(p[0].status, 'pending-approval', 'decideApproval does not mutate input');
eq(S.decideApproval(p, 1, 'rejected')[0].status, 'rejected-simulated');
assert.throws(() => S.decideApproval(approved, 1, 'approved'), /already decided/); n++;
assert.throws(() => S.decideApproval(p, 99, 'approved'), /no step/); n++;
assert.throws(() => S.decideApproval(p, 1, 'maybe'), /approved.*rejected/); n++;
const safe = S.plan(S.classify(['p99 latency spike']));
eq(safe[0].status, 'ready-simulated', 'non-destructive step is ready, not executed');
assert.throws(() => S.decideApproval(safe, 1, 'approved'), /does not require approval/); n++;

// Retry + circuit breaker state machine (injected clock)
let flaky = 0;
const t = S.toolCall('x', () => { if (++flaky < 3) throw new Error('flaky'); return 'ok'; });
eq(t.ok, true); eq(t.attempts, 3, 'retries until success');
const fail = S.toolCall('y', () => { throw new Error('down'); });
eq(fail.ok, false); ok(fail.circuit.includes('OPEN'), 'exhausted retries open the breaker');

let clock = 1000;
const cb = S.createCircuitBreaker({ failureThreshold: 2, cooldownMs: 5000, now: () => clock });
const down = () => { throw new Error('down'); };
eq(cb.call('svc', down, { retries: 0 }).breaker.state, 'CLOSED', '1st failure: still closed');
eq(cb.call('svc', down, { retries: 0 }).breaker.state, 'OPEN', '2nd failure: opens at threshold');
const shorted = cb.call('svc', () => 'should not run', { retries: 0, fallback: 'cached' });
eq(shorted.attempts, 0, 'OPEN short-circuits without calling');
eq(shorted.fallbackUsed, true); eq(shorted.result, 'cached', 'cached-runbook fallback served');
eq(cb.snapshot().shortCircuits, 1);
clock += 5001; // cooldown elapsed -> next call is a HALF_OPEN trial
const trial = cb.call('svc', () => 'recovered', { retries: 0 });
eq(trial.ok, true); eq(trial.breaker.state, 'CLOSED', 'successful trial closes breaker');
eq(trial.breaker.failures, 0, 'counters reset on close');
// Half-open trial that fails re-opens immediately
cb.call('svc', down, { retries: 0 }); cb.call('svc', down, { retries: 0 });
eq(cb.snapshot().state, 'OPEN');
clock += 5001;
eq(cb.call('svc', down, { retries: 0 }).breaker.state, 'OPEN', 'failed trial re-opens');

// End-to-end: sample incident keeps its documented score
S.resetCircuit();
const sample = S.runIncident({
  text: [
    '2026-12-26T14:01 ERROR db: connection pool exhausted - too many connections',
    '2026-12-26T14:02 WARN api p99 latency spike 4200ms slow query',
    '2026-12-26T14:03 ERROR checkout payment failed, webhook failing x12',
    '2026-12-26T14:04 ERROR pod api-7 OOMKilled out of memory',
  ].join('\n'), users: 2500,
});
eq(sample.ok, true); eq(sample.risk.score, 88, 'sample = 88'); eq(sample.risk.level, 'CRITICAL');
eq(sample.findings.length, 4); eq(sample.approvalGate, true, 'OOM step gated');
ok(sample.trace.length >= 5, 'five stages traced');
ok(sample.trace.every(x => x.stage && !/Agent/.test(x.stage)), 'honest stage wording, no "Agent"');
eq(sample.tool.breaker.state, 'CLOSED');

// Breaker state persists across runs and is visible in the result
S.resetCircuit();
const failRun = () => S.runIncident({ text: 'ERROR payment failed', users: 0, simulateToolFailure: true });
eq(failRun().tool.breaker.state, 'CLOSED', 'run 1 failure: closed');
eq(failRun().tool.breaker.state, 'OPEN', 'run 2 failure: open');
const third = failRun();
eq(third.tool.attempts, 0, 'run 3 short-circuits');
eq(third.tool.fallbackUsed, true, 'run 3 uses cached runbooks');
S.resetCircuit();
eq(S.circuitState().state, 'CLOSED', 'reset works');

// XSS: evidence is data; escapeHtml neutralises it (UI also uses textContent only)
eq(S.escapeHtml('<img src=x onerror="alert(1)">'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
const xss = S.runIncident({ text: 'ERROR <script>alert(1)</script> payment failed', users: 0 });
ok(xss.findings[0].evidence.includes('<script>'), 'evidence preserved verbatim as data');
ok(!S.escapeHtml(xss.findings[0].evidence).includes('<script>'), 'escaped evidence has no live tag');

// Guards
eq(S.runIncident({ text: '' }).ok, false, 'empty input guarded');
eq(S.runIncident({}).ok, false, 'missing input guarded');
const benign = S.runIncident({ text: 'INFO all systems nominal\nDEBUG cache warm', users: 5000 });
eq(benign.findings.length, 0); eq(benign.risk.score, 0); eq(benign.ignored, 2);

console.log('All Sentinel Mesh tests passed (' + n + ' assertions)');
