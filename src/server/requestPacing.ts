import { setTimeout as delay } from 'node:timers/promises';
import { DEFAULT_CRAWL_LIMITS } from './limits.js';

// Each check and reservation is synchronous. After sleeping, compete for the
// next slot again so an aborted waiter never consumes a future reservation.
const nextByHost = new Map<string, number>();
export function createPacer(rate: number, shared = true) {
  let next = 0;
  return async (url: string, signal: AbortSignal) => {
    const host = new URL(url).hostname.toLowerCase().replace(/\.$/, '');
    while (true) {
      signal.throwIfAborted();
      const now = performance.now();
      const wait = Math.max(next, shared ? nextByHost.get(host) ?? 0 : 0) - now;
      if (wait <= 0) {
        next = now + 1000 / rate;
        if (shared) {
          for (const [key, time] of nextByHost) if (time <= now) nextByHost.delete(key);
          nextByHost.set(host, now + 1000 / DEFAULT_CRAWL_LIMITS.maxRequestsPerSecond);
        }
        return;
      }
      await delay(Math.ceil(wait), undefined, { signal });
    }
  };
}
