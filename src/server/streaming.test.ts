import { describe, expect, it, vi } from 'vitest';
import type { CrawlEvent } from '../shared/types.js';
import { createPacer } from './requestPacing.js';
import { SitemapCache } from './sitemapCache.js';
import { crawlSitemap } from './sitemapCrawler.js';
import { normalizeSitemapUrl } from './urlUtils.js';

const root = 'https://example.com/sitemap.xml';
const pages = (...paths: string[]) => `<urlset>${paths.map((path) => `<url><loc>${path}</loc></url>`).join('')}</urlset>`;

describe('streaming crawls', () => {
  it('follows sitemap filenames in a urlset without requesting ordinary URLs or off-host files', async () => {
    const requested: string[] = [];
    const events: CrawlEvent[] = [];
    const result = await crawlSitemap(root, { maxRequestsPerSecond: 1000 }, {
      fetcher: async (url) => {
        requested.push(url);
        return url === root
          ? pages('/sitemap-pages.xml?lang=de', '/sitemap-1.xml.gz', '/page', '/data.xml', 'https://other.example/sitemap.xml')
          : pages('/nested');
      },
      onEvent: (event) => { events.push(event); },
    });
    expect(requested).toEqual([root, 'https://example.com/sitemap-pages.xml?lang=de', 'https://example.com/sitemap-1.xml.gz']);
    expect(result.summary).toMatchObject({ complete: false, urlsDiscovered: 4, errors: 1 });
    expect(result.root.children.every((node) => node.type === 'sitemap')).toBe(true);
    expect(events.at(-1)?.type).toBe('done');
    expect(events.find((event) => event.type === 'urls')).toMatchObject({ source: root });
  });

  it('streams a large urlset in bounded batches without retaining page nodes', async () => {
    const xml = pages(...Array.from({ length: 12_870 }, (_, i) => `/page-${i}`));
    const sizes: number[] = [];
    const result = await crawlSitemap(root, {}, {
      fetcher: async () => xml,
      onEvent(event) { if (event.type === 'urls') sizes.push(event.entries.length); },
    });
    expect(result.summary).toMatchObject({ complete: true, urlsDiscovered: 12_870 });
    expect(sizes.length).toBeGreaterThan(1);
    expect(sizes.reduce((a, b) => a + b)).toBe(12_870);
    expect(result.root.children).toHaveLength(0);
  });

  it('retains the first batch and stops reading when the client disconnects', async () => {
    const client = new AbortController();
    const cache = new SitemapCache(async () => ({
      headers: {}, redirected: false,
      chunks: (async function* () {
        yield Buffer.from('<urlset><url><loc>/first</loc></url>');
        yield Buffer.from('<url><loc>/later</loc></url></urlset>');
      })(),
    }));
    const { summary } = await crawlSitemap(root, {}, {
      cache, signal: client.signal, onEvent(event) {
        if (event.type === 'urls') client.abort();
      },
    });
    expect(summary).toMatchObject({ complete: false, urlsDiscovered: 1 });
  });

  it('applies the same host and port policy to resolved children and redirects', () => {
    for (const loc of ['//elsewhere.test/index.xml', 'https://example.com:8443/sitemap.xml', 'https://username@example.com']) {
      expect(() => normalizeSitemapUrl(loc, root)).toThrow();
    }
    expect(normalizeSitemapUrl('/sub.xml', root)).toBe('https://example.com/sub.xml');
  });

  it('shares the outbound rate across independent crawls to one hostname', async () => {
    const signal = new AbortController().signal;
    const started = performance.now();
    await Promise.all([createPacer(3)(root, signal), createPacer(3)(root, signal)]);
    expect(performance.now() - started).toBeGreaterThanOrEqual(320);
  });

  it('revalidates cached XML with an ETag when stale', async () => {
    const load = vi.fn(async () => ({
      headers: { etag: '"a"', 'cache-control': 'max-age=0' }, redirected: false,
      chunks: (async function* () { yield Buffer.from(pages('/one')); })(),
    }));
    const cache = new SitemapCache(async (url, ctx, validators) => {
      if (validators['if-none-match'] === '"a"') return null;
      return load();
    });
    await crawlSitemap(root, {}, { cache });
    const result = await crawlSitemap(root, {}, { cache });
    expect(result.summary.urlsDiscovered).toBe(1);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
