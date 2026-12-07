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
| Governance | `src/governance` | default-deny permissions, hash-chained audit, approval gate |
| Product config | `src/config` | YFC Tutor pilot; NahaHands, FamilyMember planned; ClaimTrace frozen |

Run: `npm install && npm test` (20 tests, no network, no paid service).

## Honest limits

- The local adapter is tested against a fake runtime shaped like llama.rn. It is not yet run on a real phone. Test on real Android hardware before any claim.
- Financial calculations must be deterministic code, never model output. Fraud decisions need human review. Payments need approval.
- Model licences: only models with a verified licence are chosen for commercial use. The 3B model is unverified and excluded.
- Frozen products (ClaimTrace) cannot be instantiated.

See `docs/INTEGRATION.md`.
