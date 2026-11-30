import type { RealtimeEvent } from '@brain-hub/protocol';

export type RealtimeListener = (event: RealtimeEvent) => void;

export class RealtimeEventBus {
  private readonly listeners = new Set<RealtimeListener>();

  subscribe(listener: RealtimeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  publish(event: RealtimeEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Individual subscriber errors never break other SSE clients
      }
    }
  }

  get subscriberCount(): number {
    return this.listeners.size;
  }
}
