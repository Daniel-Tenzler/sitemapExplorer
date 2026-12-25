import { once } from 'node:events';
import type { OutgoingHttpHeaders } from 'node:http';
import { openSitemap, type RequestContext } from './fetchSitemap.js';

type CachedFile = {
  expires: number;
  lifetime: number;
  validators: OutgoingHttpHeaders;
  chunks: Buffer[];
  bytes: number;
};

const maxBytes = 96 * 1024 * 1024;
const ttl = 30 * 60_000;

export class SitemapCache {
  private files = new Map<string, CachedFile>();
  private pending = new Map<string, Promise<void>>();
  private bytes = 0;

  constructor(private load = openSitemap) {}

  private store(url: string, file?: CachedFile) {
    this.bytes -= this.files.get(url)?.bytes ?? 0;
    this.files.delete(url);
    if (!file) return;
    this.files.set(url, file);
    this.bytes += file.bytes;
    for (const [key, value] of this.files) {
      if (this.files.size <= 500 && this.bytes <= maxBytes) break;
      this.bytes -= value.bytes;
      this.files.delete(key);
    }
  }

  async *read(url: string, context: RequestContext): AsyncGenerator<Buffer> {
    // Followers replay the completed file. If its owner stops, one follower
    // becomes the new owner, using its own deadline and transfer budget.
    while (this.pending.has(url)) {
      context.signal.throwIfAborted();
      const waiter = new AbortController();
      try {
        await Promise.race([
          this.pending.get(url),
          once(context.signal, 'abort', { signal: waiter.signal }),
        ]);
      } finally {
        waiter.abort();
      }
    }
    context.signal.throwIfAborted();
    const saved = this.files.get(url);
    if (saved && saved.expires > Date.now()) {
      this.store(url, saved);
      yield* saved.chunks;
      return;
    }

    let release!: () => void;
    this.pending.set(url, new Promise<void>((resolve) => { release = resolve; }));
    try {
      const result = await this.load(url, context, saved?.validators ?? {});
      if (!result) {
        if (!saved || !Object.keys(saved.validators).length) throw new Error('Unexpected HTTP 304.');
        this.store(url, { ...saved, expires: Date.now() + saved.lifetime });
        yield* saved.chunks;
        return;
      }
      this.store(url);
      const { headers, chunks, redirected } = result;
      const policy = headers['cache-control'] ?? '';
      const cacheable = !/\b(no-store|private)\b/i.test(policy) && !headers['set-cookie'];
      const seconds = policy.match(/\bmax-age=(\d+)/i)?.[1];
      const lifetime = /\bno-cache\b/i.test(policy) ? 0 : Math.min(ttl, Number(seconds ?? 1800) * 1000);
      const validators: OutgoingHttpHeaders = {};
      if (!redirected && headers.etag) validators['if-none-match'] = headers.etag;
      if (!redirected && headers['last-modified']) validators['if-modified-since'] = headers['last-modified'];
      const parts: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of chunks) {
        if (cacheable && parts.length < 4096) parts.push(chunk);
        bytes += chunk.length;
        yield chunk;
      }
      if (cacheable && parts.length < 4096 && !context.signal.aborted) {
        this.store(url, { expires: Date.now() + lifetime, lifetime, validators, chunks: [Buffer.concat(parts)], bytes });
      }
    } finally {
      this.pending.delete(url);
      release();
    }
  }
}
