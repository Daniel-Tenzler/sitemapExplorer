import { CONFIGURABLE_CRAWL_OPTION_MAXIMUMS } from '../shared/types.js';

export type CrawlLimits = {
  maxDepth: number;
  maxSitemaps: number;
  maxUrls: number;
  requestTimeoutMs: number;
  maxCrawlDurationMs: number;
  maxResponseBytes: number;
  maxTotalResponseBytes: number;
  concurrency: number;
};

export const DEFAULT_CRAWL_LIMITS: CrawlLimits = {
  ...CONFIGURABLE_CRAWL_OPTION_MAXIMUMS,
  requestTimeoutMs: 15_000,
  maxCrawlDurationMs: 180_000,
  maxResponseBytes: 15 * 1024 * 1024,
  maxTotalResponseBytes: 150 * 1024 * 1024,
  concurrency: 3,
};

export const MAX_CRAWL_LIMITS = DEFAULT_CRAWL_LIMITS;
export const MAX_FILE_ENTRIES = 50_000;
export const MAX_REQUESTS_PER_SECOND_PER_HOST = 3;
