import { once } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import cors from 'cors';
import express from 'express';

import { isAllowedSitemapHost, readCsvEnv, readPositiveIntegerEnv } from './accessControl.js';
import { sanitizeCrawlOptions } from './crawlOptions.js';
import { MAX_CRAWL_LIMITS } from './limits.js';
import { crawlSitemap } from './sitemapCrawler.js';
import { normalizeInitialSitemapUrl } from './urlUtils.js';

const app = express();
const port = Number(process.env.PORT ?? 4174);
const dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDist = path.resolve(dirname, '../../client');
const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
const allowedSitemapHosts = readCsvEnv('ALLOWED_SITEMAP_HOSTS');
const rateLimitWindowMs = readPositiveIntegerEnv('RATE_LIMIT_WINDOW_MS', 60_000, 3_600_000);
const maxRequestsPerWindow = readPositiveIntegerEnv('MAX_CRAWL_REQUESTS_PER_WINDOW', 20, 1_000);
const maxGlobalRequestsPerWindow = readPositiveIntegerEnv('MAX_GLOBAL_CRAWL_REQUESTS_PER_WINDOW', 60, 5_000);
const maxActiveCrawls = readPositiveIntegerEnv('MAX_ACTIVE_CRAWLS', 3, MAX_CRAWL_LIMITS.maxSitemaps);
const maxActiveCrawlsPerIp = readPositiveIntegerEnv('MAX_ACTIVE_CRAWLS_PER_IP', 1, maxActiveCrawls);
const crawlRequestsByIp = new Map<string, { count: number; resetAt: number }>();
const globalCrawlRequests = { count: 0, resetAt: 0 };
const activeCrawlsByIp = new Map<string, number>();
let activeCrawls = 0;

app.set('trust proxy', 'loopback');

app.use((_request, response, next) => {
  response.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
  next();
});

app.use(
  cors({
    origin: allowedOrigins.length > 0 ? allowedOrigins : false,
  }),
);
app.use(express.json({ limit: '16kb' }));

app.post('/api/sitemap/crawl', async (request, response) => {
  const body = request.body as { url?: unknown; options?: unknown };
  const clientIp = request.ip ?? 'unknown';

  if (!allowRequest(clientIp)) {
    response.status(429).json({ error: 'Too many crawl requests. Try again later.' });
    return;
  }

  if (activeCrawls >= maxActiveCrawls || (activeCrawlsByIp.get(clientIp) ?? 0) >= maxActiveCrawlsPerIp) {
    response.status(503).json({ error: 'Crawler is busy. Try again shortly.' });
    return;
  }

  if (typeof body?.url !== 'string' || body.url.trim().length === 0) {
    response.status(400).json({ error: 'A sitemap URL is required.' });
    return;
  }

  if (!isAllowedSitemapHost(body.url, allowedSitemapHosts)) {
    response.status(403).json({ error: 'Sitemap host is not allowed.' });
    return;
  }

  activeCrawls += 1;
  activeCrawlsByIp.set(clientIp, (activeCrawlsByIp.get(clientIp) ?? 0) + 1);
  const controller = new AbortController();
  response.once('close', () => controller.abort());
  try {
    const url = normalizeInitialSitemapUrl(body.url);
    const options = sanitizeCrawlOptions(body.options);
    const { signal } = controller;
    if (request.get('accept')?.includes('application/x-ndjson')) {
      response.set({
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-store, no-transform',
        'X-Accel-Buffering': 'no',
      });
      response.flushHeaders();
      await crawlSitemap(url, options, {
        signal,
        async onEvent(event) {
          if (signal.aborted) return;
          if (!response.write(`${JSON.stringify(event)}\n`)) {
            const stall = setTimeout(() => response.destroy(), MAX_CRAWL_LIMITS.requestTimeoutMs);
            try {
              await once(response, 'drain', { signal });
            } catch {
              controller.abort();
            } finally {
              clearTimeout(stall);
            }
          }
        },
      });
      response.end();
    } else {
      // Bound the legacy, fully materialized JSON response independently.
      options.maxUrls = Math.min(options.maxUrls ?? 10_000, 10_000);
      options.maxTotalResponseBytes = Math.min(options.maxTotalResponseBytes ?? Infinity, 25 * 1024 * 1024);
      response.json(await crawlSitemap(url, options, { signal }));
    }
  } catch (error) {
    if (response.headersSent || response.destroyed) {
      response.end();
      return;
    }
    response.status(400).json({ error: error instanceof Error ? error.message : 'Unable to crawl sitemap.' });
  } finally {
    activeCrawls -= 1;
    releaseActiveCrawl(clientIp);
  }
});

app.use(express.static(clientDist));
app.get(/.*/, (_request, response) => {
  response.sendFile(path.join(clientDist, 'index.html'));
});

app.listen(port, '127.0.0.1', () => {
  console.log(`Sitemap Explorer API listening at http://127.0.0.1:${port}`);
});

function allowRequest(key: string): boolean {
  const now = Date.now();
  const entry = crawlRequestsByIp.get(key);

  if (!entry || entry.resetAt <= now) {
    if (!allowGlobalRequest(now)) {
      return false;
    }

    crawlRequestsByIp.set(key, { count: 1, resetAt: now + rateLimitWindowMs });
    cleanupExpiredRateLimits(now);
    return true;
  }

  if (entry.count >= maxRequestsPerWindow) {
    return false;
  }

  if (!allowGlobalRequest(now)) {
    return false;
  }

  entry.count += 1;
  return true;
}

function allowGlobalRequest(now: number): boolean {
  if (globalCrawlRequests.resetAt <= now) {
    globalCrawlRequests.count = 1;
    globalCrawlRequests.resetAt = now + rateLimitWindowMs;
    return true;
  }

  if (globalCrawlRequests.count >= maxGlobalRequestsPerWindow) {
    return false;
  }

  globalCrawlRequests.count += 1;
  return true;
}

function cleanupExpiredRateLimits(now: number): void {
  for (const [ip, entry] of crawlRequestsByIp) {
    if (entry.resetAt <= now) {
      crawlRequestsByIp.delete(ip);
    }
  }
}

function releaseActiveCrawl(ip: string): void {
  const count = activeCrawlsByIp.get(ip) ?? 0;

  if (count <= 1) {
    activeCrawlsByIp.delete(ip);
    return;
  }

  activeCrawlsByIp.set(ip, count - 1);
}
