# Integration

## Mobile (React Native)
1. Bundle or download the model chosen by `selectModel(detectCapability(info))`.
2. Wrap llama.rn: `new LocalLlamaProvider({ runtime: llama, modelPath, modelName })`.
3. `createIntelligence({ product: 'yfc-tutor', providers: [local, cloud?], store: AsyncStorage })`.
4. Register tools with `ai.registerTool`. Mark anything that sends, pays or deletes `requiresApproval: true` and pass an `approve` function that shows the user a prompt.
5. Call `ai.queue.enqueue` for work that needs the network and `ai.queue.process(handlers, isOnline)` when connectivity returns.

## Web
Same core. Use a `CloudProvider` with a server-side proxy so the key never ships in the browser. Use `localStorage` wrapped as the store.

## WhatsApp
Run the SDK on a server. Set `routing.localOnlyClasses` for personal data and keep the cloud provider off for those products. Voice notes go through a `Transcriber` then `extractVoiceNote`.

## Safeguards
| Area | Rule |
| --- | --- |
| Money maths | Deterministic code only |
| Fraud or claim decisions | A human decides; the model drafts |
| Payments, sends, deletes | `requiresApproval` |
| Personal data | `localOnlyClasses`, no cloud |
| Keys | Injected via `getApiKey`, never stored in the repo |
| Devices | Test on real Android hardware |
