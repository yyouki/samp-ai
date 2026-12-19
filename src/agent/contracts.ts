import type { ApprovalReceipt, JsonSchema } from "../shared/contracts.js";

export type AgentMessage =
  | {
      readonly role: "user" | "assistant";
      readonly content: string;
      readonly toolCalls?: readonly ProviderToolCall[];
    }
  | {
      readonly role: "tool";
      readonly toolCallId: string;
      readonly name: string;
      readonly content: string;
    };

export interface ProviderToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments: unknown;
}

export interface ProviderTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
}

export interface ModelProviderRequest {
  readonly systemInstructions: string;
  readonly messages: readonly AgentMessage[];
  readonly tools: readonly ProviderTool[];
  readonly maxOutputTokens?: number;
  readonly signal: AbortSignal;
}

export interface ModelProviderUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens?: number;
}

export interface ModelProviderResponse {
  readonly content: string;
  readonly toolCalls?: readonly ProviderToolCall[];
  /** Omit only when the provider does not return usage metadata. */
  readonly usage?: ModelProviderUsage;
}

export interface ModelProvider {
  /** Stable, lowercase provider identifier used for usage policies. */
  readonly providerId?: string;
  /** Exact model identifier used for usage policies and configured pricing. */
  readonly modelId?: string;
  /** Provider-enforced output ceiling, when the adapter has a configured limit. */
  readonly maxOutputTokens?: number;
  complete(request: ModelProviderRequest): Promise<ModelProviderResponse>;
}

export interface ConversationTurnLock {
  /** Releases the conversation turn; repeated calls must be safe. */
  release(): Promise<void>;
}

export interface ConversationStore {
  load(conversationKey: string): Promise<readonly AgentMessage[]>;
  append(conversationKey: string, messages: readonly AgentMessage[]): Promise<void>;
  /** Holds an exclusive lock across one complete AgentRunner turn. */
  acquireTurn(conversationKey: string, signal?: AbortSignal): Promise<ConversationTurnLock>;
}

export interface AgentRunLimits {
  readonly maxSteps?: number;
  readonly maxToolCalls?: number;
  readonly timeoutMs?: number;
  readonly maxOutputTokens?: number;
}

export interface AgentRunRequest extends AgentRunLimits {
  readonly principal: { readonly subject: string };
  readonly serverInstanceId: string;
  readonly projectId?: string;
  readonly sessionId: string;
  readonly userMessage: string;
  /** Approval receipt loaded by trusted backend approval storage, never from model output. */
  readonly approval?: ApprovalReceipt;
  readonly draftHash?: string;
  readonly signal?: AbortSignal;
}

export interface AgentRunResult {
  readonly conversationKey: string;
  readonly response: string;
  readonly steps: number;
  readonly toolCalls: number;
  readonly stoppedBecause: "completed" | "max_steps" | "max_tool_calls" | "timeout" | "cancelled";
}
