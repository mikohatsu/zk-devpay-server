# Local AI Metering — Design

Status: **IMPLEMENTED** (opt-in modes + dual billing + prompt purge policy).

Developers choose how (or whether) local AI usage is metered. Employers can
always escrow and pay for **work product** alone. Token charges apply only when
the developer opts into metering and tokens are recorded.

Related: [WEB_PLATFORM_DESIGN.md](./WEB_PLATFORM_DESIGN.md).

---

## Consent modes

| Mode | Local behavior | Server data | Billing |
|------|----------------|-------------|---------|
| **off** | No bridge routing / no MITM | Deliverables only | Work budget only |
| **basic** | OpenAI-compatible loopback proxy + API-base redirect | Token totals + E2EE ciphertext | Work + measured tokens |
| **deep** | Opt-in local CA + mitmproxy (allowlisted AI hosts). Does **not** force Cursor settings — Cursor Agent streaming breaks under MITM. | Same as basic when traffic actually hits the proxy | Work + measured tokens |

**Cursor limitation:** Agent/Chat traffic cannot reliably be metered via Deep MITM today. Use **basic** (OpenAI-compatible base URL / curl to the local gateway) for token billing tests. Deep remains for CLIs/tools that voluntarily use an HTTP proxy.

- API keys are never collected, stored, or sent to zk-DevPay servers.
- Bridge **Stop** / exit / revoke consent restores proxy, CA, env, and editor settings.

Deep requires an explicit developer consent (local CA warning). Certificate-pinned
apps may still evade Deep; the UI states that coverage is best-effort.

---

## Dual escrow / payout

Job fields:

- `workBudgetUsdc` — paid for the deliverable even if metering is **off**
- `tokenRateUsdcPer1k` — USDC per 1 000 tokens when metering is on (0 = tokens free)
- `tokenBudgetUsdc` — max token-side escrow locked at deposit time
- `budgetUsdc` — **escrow total** = `workBudgetUsdc + tokenBudgetUsdc` (legacy alias / display)
- `requireMetering` — if true, developer must use basic/deep (default false)

Payout when settled:

```
tokenComponent = min(accumulatedTokens, floor(tokenBudgetUsdc / rate * 1000)) / 1000 * rate
payout = min(workBudgetUsdc + tokenComponent, budgetUsdc)
```

If metering is off or rate is 0: `payout = workBudgetUsdc`.

Core session stores the same billing fields at register time and pays that
computed amount on-chain (not a fixed `SETTLEMENT_USDC_AMOUNT` when session
budgets are present).

---

## Prompt lifecycle (employer-blind)

1. Client uploads **ciphertext only** to core `POST /api/session/log`.
2. Employer web/API never receives prompt plaintext or ciphertext lists —
   only `accumulatedTokens`, verification score, audit result, payout tx.
3. At settle, the AI verifier decrypts **in memory** (V1) or inside TEE (V2),
   scores, then discards plaintext.
4. `finalizeVerification` always calls `purgeEncryptedLogs` and deletes the
   session private key. Audit trail keeps tokens, score, and tx only.

Copy for product UI: *Employers never see prompts. Prompts are used only during
AI verification and then deleted.*

---

## Client without metering

Flow: `accept → start (optional) → submit → verify/review → payout(work only)`.

Settle with **zero** encrypted logs is allowed when the session has
`allowEmptyLogs: true` (registered from jobs that do not require metering).
Verification then runs with an empty prompt set against GitHub/context only.

---

## Deep MITM (Windows-first)

On Deep + Start Bridge:

1. Ensure local CA; install into Current User trust store (backed up).
2. Set system proxy to `127.0.0.1:MITM_PORT`.
3. Run mitmproxy addon; decrypt **allowlisted AI hosts only**; passthrough else.
4. Parse usage + prompt text → same E2EE + heartbeat paths as Basic.

On Stop: uninstall CA if we installed it, restore proxy, restore Basic redirects.

Allowlist (maintained in client): OpenAI, Google Generative Language, Anthropic,
Cursor API hosts, etc.
