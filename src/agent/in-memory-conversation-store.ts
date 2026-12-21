import { SampAiError } from "../core/errors.js";
import type {
  ConversationStore,
  ConversationTurnLock,
  AgentMessage
} from "./contracts.js";

interface TurnWaiter {
  readonly resolve: (lock: ConversationTurnLock) => void;
  readonly reject: (error: Error) => void;
  readonly signal?: AbortSignal;
  onAbort?: () => void;
}

interface TurnState {
  readonly waiters: TurnWaiter[];
}

function cancelledLockError(): SampAiError {
  return new SampAiError("Conversation turn lock acquisition was cancelled.", "CONVERSATION_TURN_LOCK_CANCELLED");
}

export class InMemoryAgentConversationStore implements ConversationStore {
  private readonly sessions = new Map<string, AgentMessage[]>();
  private readonly turnStates = new Map<string, TurnState>();

  async load(conversationKey: string): Promise<readonly AgentMessage[]> {
    return structuredClone(this.sessions.get(conversationKey) ?? []);
  }

  async append(
    conversationKey: string,
    messages: readonly AgentMessage[]
  ): Promise<void> {
    const current = this.sessions.get(conversationKey) ?? [];
    current.push(...structuredClone(messages));
    this.sessions.set(conversationKey, current);
  }

  async acquireTurn(
    conversationKey: string,
    signal?: AbortSignal
  ): Promise<ConversationTurnLock> {
    if (typeof conversationKey !== "string" || conversationKey.length === 0) {
      throw new SampAiError("Conversation key is required for turn locking.", "CONVERSATION_KEY_INVALID");
    }
    if (signal?.aborted) throw cancelledLockError();

    const existing = this.turnStates.get(conversationKey);
    if (!existing) {
      const state: TurnState = { waiters: [] };
      this.turnStates.set(conversationKey, state);
      return this.createLock(conversationKey, state);
    }

    return new Promise<ConversationTurnLock>((resolve, reject) => {
      const waiter: TurnWaiter = {
        resolve,
        reject,
        ...(signal ? { signal } : {})
      };
      waiter.onAbort = () => {
        const index = existing.waiters.indexOf(waiter);
        if (index >= 0) existing.waiters.splice(index, 1);
        reject(cancelledLockError());
      };
      existing.waiters.push(waiter);
      signal?.addEventListener("abort", waiter.onAbort, { once: true });
      if (signal?.aborted) waiter.onAbort();
    });
  }

  async clear(conversationKey: string): Promise<void> {
    const lock = await this.acquireTurn(conversationKey);
    try {
      this.sessions.delete(conversationKey);
    } finally {
      await lock.release();
    }
  }

  private createLock(conversationKey: string, state: TurnState): ConversationTurnLock {
    let released = false;
    return {
      release: async () => {
        if (released) return;
        released = true;

        while (state.waiters.length > 0) {
          const next = state.waiters.shift()!;
          if (next.onAbort) next.signal?.removeEventListener("abort", next.onAbort);
          if (next.signal?.aborted) {
            next.reject(cancelledLockError());
            continue;
          }
          next.resolve(this.createLock(conversationKey, state));
          return;
        }

        this.turnStates.delete(conversationKey);
      }
    };
  }
}
