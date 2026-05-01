/**
 * Minimal LLM client interface.
 *
 * The agent depends on this abstraction so you can plug in any provider
 * (Anthropic, OpenAI, Google, Mistral, a local model via Ollama) or a mock
 * for testing. The package itself ships zero provider-specific dependencies.
 *
 * The shape mirrors the tool-use contract every modern LLM provider exposes:
 * the model receives a system prompt + a conversation, may emit tool calls,
 * and signals when it's done by returning text without further tool calls.
 */

export type LlmTool = {
  name: string;
  description: string;
  /** JSON Schema describing the tool's input. */
  inputSchema: Record<string, unknown>;
};

export type LlmMessage =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: LlmContentBlock[] }
  | {
      role: 'tool_result';
      toolUseId: string;
      content: string;
      isError?: boolean;
    };

export type LlmContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown };

export type LlmRequest = {
  systemPrompt: string;
  messages: LlmMessage[];
  tools: LlmTool[];
  /** Optional override — agent has its own default. */
  maxOutputTokens?: number;
};

export type LlmResponse = {
  content: LlmContentBlock[];
  /** Provider's stop reason normalized. `tool_use` means the model wants to
   * call a tool; `end_turn` means it's finished. */
  stopReason: 'end_turn' | 'tool_use' | 'max_tokens' | 'other';
  usage: {
    inputTokens: number;
    outputTokens: number;
  };
};

export interface LlmClient {
  complete(req: LlmRequest): Promise<LlmResponse>;
}
