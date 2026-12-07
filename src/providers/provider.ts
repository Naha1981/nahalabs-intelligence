import type { CompletionRequest, CompletionResult, Locality } from '../types.js';

export interface ModelProvider {
  readonly id: string;
  readonly locality: Locality;
  /** True when the provider can answer right now (model loaded or network up). */
  isAvailable(): Promise<boolean>;
  complete(req: CompletionRequest): Promise<CompletionResult>;
}
