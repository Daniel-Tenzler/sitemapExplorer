import { setImmediate } from 'node:timers/promises';
import type { CrawlError, CrawlEvent, CrawlOptions, CrawlResult, SitemapNode, UrlNode } from '../shared/types.js';
import type { FetchSitemap } from './fetchSitemap.js';
import { DEFAULT_CRAWL_LIMITS } from './limits.js';
import { createPacer } from './requestPacing.js';
import { SitemapCache } from './sitemapCache.js';
import { createSitemapParser } from './sitemapParser.js';
import { normalizeInitialSitemapUrl, normalizeSitemapUrl } from './urlUtils.js';

type CrawlDeps = {
  signal?: AbortSignal;
  onEvent?: (event: CrawlEvent) => Promise<void> | void;
  fetcher?: FetchSitemap;
  cache?: SitemapCache;
};
type Job = { node: SitemapNode; depth: number; parent?: string };
const cache = new SitemapCache();

export async function crawlSitemap(url: string, options: CrawlOptions = {}, deps: CrawlDeps = {}): Promise<CrawlResult> {
  const startedAt = Date.now();
  const rootUrl = normalizeInitialSitemapUrl(url);
  const limits = { ...DEFAULT_CRAWL_LIMITS, ...options };
  const controller = new AbortController();
  const signal = deps.signal ? AbortSignal.any([controller.signal, deps.signal]) : controller.signal;
  const timeout = setTimeout(() => controller.abort(new Error('Crawl timeout.')), limits.maxCrawlDurationMs);
  const pace = createPacer(limits.maxRequestsPerSecond, !deps.fetcher);
  const visited = new Set([rootUrl]);
  const root: SitemapNode = { type: 'sitemap', url: rootUrl, status: 'pending', children: [] };
  const jobs: Job[] = [{ node: root, depth: 0 }];
  const errors: CrawlError[] = [];
  let issueCount = 0;
  let incomplete = false;
  let urlCount = 0;
  let wireBytes = 0;
  let decodedBytes = 0;
  let urlBytes = 0;

  function checkBudget(bytes: number) {
    if (bytes > limits.maxTotalResponseBytes) {
      const error = new Error('Crawl response budget exceeded.');
      controller.abort(error);
      throw error;
    }
  }
  const context = {
    signal, pace,
    chargeWire: (bytes: number) => checkBudget(wireBytes += bytes),
  };
  async function* download(target: string) {
    if (deps.fetcher) {
      await pace(target, signal);
      yield Buffer.from(await deps.fetcher(target, signal));
    } else {
      yield* (deps.cache ?? cache).read(target, context);
    }
  }
  async function issue(target: string, message: string, code?: string) {
    if (code !== 'DUPLICATE_SITEMAP') incomplete = true;
    issueCount++;
    // A wide index must not produce an unbounded error response.
    if (errors.length >= 250) return;
    const error = { url: target, message, code };
    errors.push(error);
    await deps.onEvent?.({ type: 'issue', error });
  }
  function announce({ node, parent }: Job) {
    return deps.onEvent?.({ type: 'sitemap', url: node.url, status: node.status, parent });
  }
  async function schedule(loc: string, { node, depth }: Job) {
    let target: string;
    try {
      target = normalizeSitemapUrl(loc, node.url);
    } catch (error) {
      return issue(loc, (error as Error).message, 'INVALID_URL');
    }
    if (visited.has(target)) return issue(target, 'Duplicate or cyclic sitemap reference skipped.', 'DUPLICATE_SITEMAP');
    if (depth >= limits.maxDepth) return issue(target, 'Maximum sitemap depth exceeded.', 'LIMIT_DEPTH');
    if (visited.size >= limits.maxSitemaps) return issue(target, 'Maximum sitemap count exceeded.', 'LIMIT_SITEMAPS');
    visited.add(target);
    const child: SitemapNode = { type: 'sitemap', url: target, status: 'pending', children: [] };
    node.children.push(child);
    const job = { node: child, depth: depth + 1, parent: node.url };
    jobs.push(job);
    await announce(job);
  }

  async function run(job: Job) {
    const { node } = job;
    const write = createSitemapParser(node.url);
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let invalid = 0;
    async function consume(text: string | null) {
      signal.throwIfAborted();
      const batch = write(text);
      invalid += batch.invalid;
      const entries: UrlNode[] = [];
      let limitError: string | undefined;
      for (const { loc, ...metadata } of batch.entries) {
        // Some publishers use a urlset as an index. Never probe arbitrary pages.
        if (batch.kind === 'sitemapindex' || /\/sitemap(?:\d+|[-._][^/]*)?\.xml(?:\.gz)?$/i.test(new URL(loc).pathname)) {
          await schedule(loc, job);
        } else {
          if (urlCount >= limits.maxUrls) {
            limitError = 'Maximum URL count exceeded.';
            break;
          }
          // Relative paths may expand substantially when resolved.
          urlBytes += Buffer.byteLength(loc);
          if (urlBytes > limits.maxTotalResponseBytes) {
            limitError = 'Crawl response budget exceeded.';
            break;
          }
          urlCount++;
          entries.push({ type: 'url', url: loc, ...metadata });
        }
      }
      if (entries.length) {
        if (deps.onEvent) await deps.onEvent({ type: 'urls', source: node.url, entries });
        else node.children.push(...entries);
      }
      if (limitError) {
        controller.abort(new Error(limitError));
        signal.throwIfAborted();
      }
    }
    try {
      signal.throwIfAborted();
      if (urlCount >= limits.maxUrls) {
        controller.abort(new Error('Maximum URL count exceeded.'));
        signal.throwIfAborted();
      }
      let sinceYield = 0;
      for await (const chunk of download(node.url)) {
        checkBudget(decodedBytes += chunk.byteLength);
        for (let i = 0; i < chunk.length; i += 32_768) {
          const part = chunk.subarray(i, i + 32_768);
          await consume(decoder.decode(part, { stream: true }));
          sinceYield += part.length;
          if (sinceYield >= 131_072) {
            await setImmediate();
            sinceYield = 0;
          }
        }
      }
      await consume(decoder.decode());
      await consume(null);
      if (invalid) await issue(node.url, `${invalid} missing or invalid URL entries skipped.`, 'INVALID_URL');
      node.status = 'success';
    } catch (error) {
      node.status = 'error';
      const message: string = controller.signal.reason?.message ?? (error instanceof Error ? error.message : 'Crawl failed.');
      node.error = message;
      const code = urlCount >= limits.maxUrls ? 'LIMIT_URLS' : undefined;
      await issue(node.url, message, code);
    }
    await announce(job);
  }

  try {
    await announce(jobs[0]);
    // Breadth-first traversal with one worker pool across all nested indexes.
    let cursor = 0;
    while (cursor < jobs.length && !signal.aborted) {
      const end = jobs.length;
      async function worker() {
        while (cursor < end && !signal.aborted) await run(jobs[cursor++]);
      }
      await Promise.all(Array.from({ length: Math.min(limits.concurrency, end - cursor) }, worker));
    }
    if (signal.aborted) {
      if (!incomplete) await issue(rootUrl, signal.reason.message ?? 'Crawl interrupted.');
      for (const job of jobs.slice(cursor)) {
        job.node.status = 'skipped';
        await announce(job);
      }
    }
    const summary = {
      rootUrl, sitemapsDiscovered: visited.size, urlsDiscovered: urlCount, errors: issueCount,
      durationMs: Date.now() - startedAt, complete: !incomplete && !signal.aborted,
    };
    await deps.onEvent?.({ type: 'done', summary });
    return { root, summary, errors };
  } finally {
    clearTimeout(timeout);
  }
}
