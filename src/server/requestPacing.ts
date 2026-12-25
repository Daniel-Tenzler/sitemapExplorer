import { setTimeout as delay } from 'node:timers/promises';
import { MAX_REQUESTS_PER_SECOND_PER_HOST } from './limits.js';

// Each check and reservation is synchronous. After sleeping, compete for the
// next slot again so an aborted waiter never consumes a future reservation.
const sharedSlots = new Map<string, number>();
export function createPacer(shared = true) {
  const nextByHost = shared ? sharedSlots : new Map<string, number>();
  return async (url: string, signal: AbortSignal) => {
    const host = new URL(url).hostname.toLowerCase().replace(/\.$/, '');
    while (true) {
      signal.throwIfAborted();
      const now = performance.now();
      const wait = (nextByHost.get(host) ?? 0) - now;
      if (wait <= 0) {
        for (const [key, time] of nextByHost) if (time <= now) nextByHost.delete(key);
        nextByHost.set(host, now + 1000 / MAX_REQUESTS_PER_SECOND_PER_HOST);
        return;
      }
      await delay(Math.ceil(wait), undefined, { signal });
    }
  };
}
