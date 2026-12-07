/** How sensitive a piece of data is. Drives routing and permissions. */
export type DataClass = 'public' | 'internal' | 'personal' | 'special' | 'evidence';

export type Locality = 'local' | 'cloud';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  name?: string;
}

export interface CompletionRequest {
  messages: ChatMessage[];
  maxTokens?: number;
  temperature?: number;
  stop?: string[];
  /** Ask the model for a single JSON value. */
  json?: boolean;
  onToken?: (token: string) => void;
  signal?: AbortSignal;
}

export interface CompletionResult {
  text: string;
  provider: string;
  model: string;
  locality: Locality;
  latencyMs: number;
  usage?: { promptTokens?: number; completionTokens?: number };
}

/** Who is acting. Every permission check and audit entry carries one. */
export interface Principal {
  product: string;
  /** Agent id, or 'user' / 'system'. */
  actor: string;
  /** Optional human the action is for. Never put secrets here. */
  userRef?: string;
}

export class IntelligenceError extends Error {
  constructor(
    public readonly code:
      | 'NO_PROVIDER'
      | 'LOCAL_REQUIRED'
      | 'PERMISSION_DENIED'
      | 'APPROVAL_DENIED'
      | 'INVALID_ARGS'
      | 'UNKNOWN_TOOL'
      | 'PRODUCT_FROZEN'
      | 'UNKNOWN_PRODUCT'
      | 'MAX_STEPS'
      | 'PROVIDER_FAILED'
      | 'LICENCE'
      | 'AUDIT_FAILED'
      | 'AUDIT_REQUIRED'
      | 'QUEUE_WRITE_FAILED',
    message: string,
  ) {
    super(message);
    this.name = 'IntelligenceError';
  }
}
