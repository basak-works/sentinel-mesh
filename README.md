# Sentinel Mesh — Five-Stage Incident Triage Pipeline

**▶ Live demo: https://basak-works.github.io/sentinel-mesh/**
Source: https://github.com/basak-works/sentinel-mesh

Five deterministic pipeline stages (Intake → Classifier → Risk → Planner → Verifier) turn raw production logs into a risk-scored, approval-gated remediation plan with a full execution trace. 100% on-device, zero dependencies, no API key.

## Honest scope
These are sequential rule-based stages over shared structured state — **not autonomous LLM agents**, and nothing is ever executed against real infrastructure. Approving a gated step only records a simulated decision in the browser. The classifier is a deterministic rule engine (no LLM call, so it works offline and never hallucinates a remediation); the stage interfaces are model-pluggable, so an LLM classifier could replace the rule engine without changing the approval gate or trace format.

## Run
Open the [live demo](https://basak-works.github.io/sentinel-mesh/), or `index.html` locally (the sample incident auto-runs: Risk 88/100, CRITICAL), or `python3 -m http.server`.

## Architecture
- **Intake stage** parses up to 500 log lines into structured state.
- **Classifier stage** matches 8 incident families (database, memory, storage, security, performance, deployment, payments, network), dedupes and counts frequency. INFO/DEBUG lines and negated or already-resolved mentions ("no payment failed", "pool not exhausted", "…now resolved") are ignored; unknown error patterns are surfaced and escalated instead of dropped or guessed.
- **Risk stage** scores 0–100 from severity, frequency and blast radius (affected users).
- **Planner stage** emits ordered remediation steps with owner, ETA and rollback plan. Destructive steps render real **Approve (simulate) / Reject** buttons; the decision is recorded in the trace and export, and runs nothing.
- **Verifier stage** produces the verdict and escalates unknown patterns to a human with the full trace.
- **Runbook tool wrapper** has retry plus a stateful circuit breaker (CLOSED → OPEN after 2 consecutive failed calls → HALF_OPEN trial after a 15 s cooldown) with a cached-runbook fallback. Tick "Simulate runbook-service failure" and run a few times to watch it open and short-circuit; the breaker state is shown on every result.
- All log text is rendered via `textContent`/DOM nodes — no `innerHTML` — so pasted logs cannot inject markup.
- Trace export as JSON (including approval decisions); the last run is restored from localStorage on reload.

## Tests
`node tests/core.test.js` — 70 assertions: parsing, classification, INFO/negation/resolved handling, unknown-pattern escalation, risk ordering, approval decisions (approve/reject/double-decide/invalid), retry + full circuit-breaker state machine (open, short-circuit, half-open recovery, re-open), breaker state across runs, HTML escaping, end-to-end sample incident (88/100), empty-input guard.

Built during the Zyrelyx window (Dec 2026) with Muse, directed and reviewed by Rajesh Basak. No third-party code.
