// Pilot wiring for YFC Tutor. Run after `npm run build`: node dist/examples/yfc-tutor.js
import { createIntelligence, type ModelProvider } from '../src/index.js';

const stubLocal: ModelProvider = {
  id: 'stub-local',
  locality: 'local',
  isAvailable: async () => true,
  complete: async () => ({ text: 'Try splitting 12 into 3 + 9 first.', provider: 'stub-local', model: 'stub', locality: 'local', latencyMs: 0 }),
};
const store = new Map<string, string>();
const ai = createIntelligence({
  product: 'yfc-tutor',
  providers: [stubLocal], // on a phone: new LocalLlamaProvider({ runtime: llama.rn, modelPath, modelName })
  store: { getItem: async (k) => store.get(k) ?? null, setItem: async (k, v) => void store.set(k, v) },
});
const first = ai.product.agents[0];
if (first) console.log((await ai.runAgent(first.id, 'How do I do 12 divided by 3?')).text);
console.log('audit chain intact:', ai.audit.verify() === -1);
