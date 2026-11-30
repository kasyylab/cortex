import type { ChatStreamEvent, IndexProgress, PublicSettings } from '../shared/schemas';

export interface CortexEvents {
  'index.progress': IndexProgress;
  'docs.changed': { docIds: string[]; removed: string[] };
  'chat.stream': ChatStreamEvent;
  'settings.changed': PublicSettings;
}

type Listener<T> = (payload: T) => void;

/** Minimal typed event bus; main forwards these to renderer windows. */
export class EventBus {
  private readonly listeners = new Map<keyof CortexEvents, Set<Listener<never>>>();

  on<E extends keyof CortexEvents>(event: E, listener: Listener<CortexEvents[E]>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    return () => set.delete(listener);
  }

  emit<E extends keyof CortexEvents>(event: E, payload: CortexEvents[E]): void {
    for (const l of this.listeners.get(event) ?? []) {
      try {
        (l as Listener<CortexEvents[E]>)(payload);
      } catch (err) {
        console.error(`[events] listener for ${event} failed`, err);
      }
    }
  }
}
