import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';

import { DEFAULT_CRAWL_LIMITS } from './limits.js';
import { normalizeSitemapUrl } from './urlUtils.js';
import type { createPacer } from './requestPacing.js';

export type FetchSitemap = (url: string, signal?: AbortSignal) => Promise<string>;

type PinnedUrl = {
  url: URL;
  address: string;
};

type PinnedResponse = {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: http.IncomingMessage;
};

const maxRedirects = 5;

export type RequestContext = {
  signal: AbortSignal;
  pace: ReturnType<typeof createPacer>;
  chargeWire: (bytes: number) => void;
};

export async function openSitemap(url: string, context: RequestContext, validators: http.OutgoingHttpHeaders) {
  let currentUrl = normalizeSitemapUrl(url);

  for (let redirectCount = 0; redirectCount <= maxRedirects; redirectCount += 1) {
    context.signal.throwIfAborted();
    const pinnedUrl = await resolveSafeHttpUrl(currentUrl);
    await context.pace(currentUrl, context.signal);
    const signal = AbortSignal.any([context.signal, AbortSignal.timeout(DEFAULT_CRAWL_LIMITS.requestTimeoutMs)]);
    const response = await getPinned(pinnedUrl, signal, redirectCount === 0 ? validators : {});
    if (response.status >= 200 && response.status < 300) {
      return { headers: response.headers, chunks: unpack(response.body, context.chargeWire), redirected: redirectCount > 0 };
    }
    response.body.destroy();
    if (response.status === 304 && !redirectCount) return null;
    if (![301, 302, 303, 307, 308].includes(response.status)) {
      throw new Error(`Remote server returned HTTP ${response.status}.`);
    }
    const location = headerValue(response.headers.location);
    if (!location) {
      throw new Error('Remote server returned a redirect without a location.');
    }

    currentUrl = normalizeSitemapUrl(location, currentUrl);
  }

  throw new Error('Too many redirects.');
}

async function resolveSafeHttpUrl(value: string): Promise<PinnedUrl> {
  const url = new URL(value);

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Only http and https sitemap URLs are supported.');
  }

  const addresses = await lookup(url.hostname, { all: true, verbatim: true });
  if (addresses.length === 0 || addresses.some(({ address }) => isBlockedAddress(address))) {
    throw new Error('Sitemap URL resolves to a private or reserved network address.');
  }

  return { url, address: addresses[0].address };
}

function getPinned({ url, address }: PinnedUrl, signal: AbortSignal, validators: http.OutgoingHttpHeaders): Promise<PinnedResponse> {
  const client = url.protocol === 'https:' ? https : http;
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;

  return new Promise((resolve, reject) => {
    const request = client.request(
      {
        protocol: url.protocol,
        hostname: address,
        port,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: {
          ...validators,
          accept: 'application/xml,text/xml,*/*',
          host: url.host,
        },
        servername: url.hostname,
        signal,
      },
      (response) => {
        resolve({ status: response.statusCode ?? 0, headers: response.headers, body: response });
      },
    );

    request.on('error', reject);
    request.end();
  });
}

// Peek at gzip magic even when the first two bytes arrive separately.
// Both wire and decompressed sizes are limited as data arrives.
export async function* unpack(body: Readable, charge: (bytes: number) => void, max = DEFAULT_CRAWL_LIMITS.maxResponseBytes) {
  let wire = 0;
  const iterator = body[Symbol.asyncIterator]();
  async function read() {
    const next = await iterator.next();
    if (next.done) return null;
    const value = next.value as Buffer;
    charge(value.length);
    if ((wire += value.length) > max) throw new Error('Response too large.');
    return value;
  }
  try {
    let first = await read();
    if (!first) return;
    if (first.length === 1) first = Buffer.concat([first, await read() ?? Buffer.alloc(0)]);
    async function* raw(initial: Buffer) {
      yield initial;
      for (let part = await read(); part; part = await read()) yield part;
    }
    const input = raw(first);
    const stream = hasGzipMagic(first) ? Readable.from(input).compose(createGunzip()) : input;
    let decoded = 0;
    for await (const chunk of stream) {
      if ((decoded += chunk.length) > max) throw new Error('Response too large.');
      yield chunk as Buffer;
    }
  } finally {
    body.destroy();
  }
}

function headerValue(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value.join(',') : value ?? '';
}

function hasGzipMagic(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

export function isBlockedAddress(address: string): boolean {
  const ipVersion = net.isIP(address);
  if (ipVersion === 4) {
    return isBlockedIpv4(address);
  }

  if (ipVersion === 6) {
    return isBlockedIpv6(address);
  }

  return true;
}

function isBlockedIpv4(address: string): boolean {
  const [first = 0, second = 0, third = 0, fourth = 0] = address.split('.').map(Number);

  return (
    first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 0 && third === 0) ||
    (first === 192 && second === 0 && third === 2) ||
    (first === 192 && second === 168) ||
    (first === 198 && (second === 18 || second === 19)) ||
    (first === 198 && second === 51 && third === 100) ||
    (first === 203 && second === 0 && third === 113) ||
    (first === 255 && second === 255 && third === 255 && fourth === 255) ||
    first >= 224
  );
}

function isBlockedIpv6(address: string): boolean {
  const normalized = address.toLowerCase();

  if (normalized.startsWith('::ffff:')) {
    return isBlockedAddress(normalized.slice('::ffff:'.length));
  }

  return (
    normalized === '::' ||
    normalized === '::1' ||
    normalized.startsWith('64:ff9b:') ||
    normalized.startsWith('fc') ||
    normalized.startsWith('fd') ||
    /^fe[89ab]/.test(normalized) ||
    normalized.startsWith('ff') ||
    normalized.startsWith('2001:2:') ||
    normalized.startsWith('2001:db8:') ||
    normalized.startsWith('2002:')
  );
}
