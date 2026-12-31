# Sentinel Mesh — Autonomous Incident Triage Agents

Five agents (Intake → Classifier → Risk → Planner → Verifier) turn raw production logs into a risk-scored, guardrailed remediation plan with a full execution trace. 100% on-device, zero dependencies, no API key.

## Run
Open `index.html`, load the sample incident, run the mesh. Or `python3 -m http.server`.

## Architecture
- **Intake Agent** parses up to 500 log lines into structured state.
- **Classifier Agent** matches 8 incident families (database, memory, storage, security, performance, deployment, payments, network), dedupes and counts frequency.
- **Risk Agent** scores 0–100 from severity, frequency and blast radius (affected users).
- **Planner Agent** emits ordered remediation steps with owner, ETA, rollback plan; destructive steps are gated behind human approval.
- **Verifier Agent** produces the verdict and escalates unknown patterns instead of guessing.
- **Tool registry** wraps tool calls with retry and a circuit-breaker fallback to cached runbooks.
- Trace export as JSON; last run persisted in localStorage.

Honest scope: the classifier is a deterministic rule engine (no LLM call, so it works offline and never hallucinates a remediation). Agent interfaces are model-pluggable — an LLM classifier can replace the rule engine without changing orchestration, guardrails or trace format.

## Tests
`node tests/core.test.js` — parsing, classification, risk ordering, approval gate, retry/circuit-breaker, end-to-end incident, empty-input guard.

Built during the Zyrelyx window (Dec 2026) with Muse, directed and reviewed by Rajesh Basak. No third-party code.
