import { describe, expect, it } from 'vitest';

import { sanitizeCrawlOptions } from './crawlOptions.js';

describe('sanitizeCrawlOptions', () => {
  it('keeps valid configurable crawl options', () => {
    expect(sanitizeCrawlOptions({ maxDepth: 4, maxSitemaps: 25, maxUrls: 500 })).toEqual({
      maxDepth: 4,
      maxSitemaps: 25,
      maxUrls: 500,
    });
  });

  it.each([1, 3, 1000])('ignores a client-supplied rate of %i requests per second', (maxRequestsPerSecond) => {
    expect(sanitizeCrawlOptions({ maxDepth: 4, maxRequestsPerSecond })).toEqual({ maxDepth: 4 });
  });

  it('drops invalid fields without discarding the whole options object', () => {
    expect(sanitizeCrawlOptions({ maxDepth: 4, maxSitemaps: null, maxUrls: 500 })).toEqual({
      maxDepth: 4,
      maxUrls: 500,
    });
  });

  it('clamps values to the server limits', () => {
    expect(
      sanitizeCrawlOptions({
        maxDepth: 51,
        maxSitemaps: 5_001,
        maxUrls: 500_001,
        maxCrawlDurationMs: 200_000,
        maxTotalResponseBytes: 200 * 1024 * 1024,
        concurrency: 10,
      }),
    ).toEqual({
      maxDepth: 8,
      maxSitemaps: 250,
      maxUrls: 500_000,
      maxCrawlDurationMs: 180_000,
      maxTotalResponseBytes: 150 * 1024 * 1024,
    });
  });
});
