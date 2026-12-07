# NahaLabs Intelligence SDK

One TypeScript core that NahaLabs products share for AI: local-first model access, optional cloud, tools, voice, offline sync and governance.

```
Products (YFC Tutor, NahaHands, FamilyMember)
        |
   Intelligence SDK  (this repo)
        |
 Local runtime (llama.rn / PocketPal)  or  Cloud runtime (OpenAI-compatible)
        |
 Governance: permissions, audit log, human approvals
```

## What is here and tested

| Part | File | Proven by tests |
| --- | --- | --- |
| Provider abstraction | `src/providers` | local + cloud behind one interface |
| Router | `router.ts` | personal data never reaches cloud; offline falls back to local |
| Local adapter | `local.ts` | llama.rn-shaped runtime, lazy load once, streaming |
| Agents + tool registry | `src/agents` | permission, arg validation, approval, max steps |
| Voice | `src/voice` | Whisper adapter, task extraction with rules fallback |
| Device capability | `src/device` | RAM/ABI/storage tiers, licence-gated model choice |
| Offline queue | `src/queue` | persists, dedupes, backs off, dead-letters |
| Governance | `src/governance` | default-deny permissions, hash-chained audit with retry and fail-closed durable writes, approval gate |
| Product config | `src/config` | YFC Tutor pilot; NahaHands, FamilyMember planned; ClaimTrace unlocked in SDK only (building) |

Run: `npm install && npm test` (35 tests, no network, no paid service).

## Honest limits

- The local adapter is tested against a fake runtime shaped like llama.rn. It is not yet run on a real phone. Test on real Android hardware before any claim.
- Financial calculations must be deterministic code, never model output. Fraud decisions need human review. Payments need approval.
- Model licences: only models with a verified licence are chosen for commercial use. The 3B model is unverified and excluded.
- Frozen products cannot be instantiated. ClaimTrace is unlocked here as `building`: local models only, and it will not start without a durable audit sink.
- Claim decisions: register the tool with `claimDecision: true`. It always needs a human approval, the approval and the outcome must be stored in the audit sink, and if a write fails the tool does not run or its result is withheld. An approval step that errors counts as "no".
- Failure handling: audit writes that fail are kept and retried in order (`flush`), a corrupt stored audit log is refused (`AuditLog.restore`), the offline queue recovers from a backup copy, quarantines bad data instead of deleting it, refuses to start if storage cannot be read, and stops at once when the disk is full.

Licence: MIT.

See `docs/INTEGRATION.md`.
