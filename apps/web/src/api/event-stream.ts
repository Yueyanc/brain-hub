import type { RealtimeEvent } from '@brain-hub/protocol';

const EVENT_TYPES: ReadonlyArray<RealtimeEvent['type']> = [
  'task.created',
  'task.updated',
  'task.moved',
  'task.deleted',
  'trigger.run.updated',
  'chat.turn.updated',
  'node.status.changed',
  'system.heartbeat'
];

export function subscribeRealtimeEvents(
  onEvent: (event: RealtimeEvent) => void,
  onConnectionChange?: (connected: boolean) => void
): () => void {
  const source = new EventSource('/api/events', { withCredentials: true });

  source.onopen = () => {
    onConnectionChange?.(true);
  };

  source.onerror = () => {
    onConnectionChange?.(false);
  };

  const handler = (raw: MessageEvent<string>) => {
    try {
      const parsed = JSON.parse(raw.data) as RealtimeEvent;
      onEvent(parsed);
    } catch {
      // Ignore malformed SSE payloads
    }
  };

  for (const type of EVENT_TYPES) {
    source.addEventListener(type, handler as EventListener);
  }

  return () => {
    for (const type of EVENT_TYPES) {
      source.removeEventListener(type, handler as EventListener);
    }
    source.close();
  };
}
