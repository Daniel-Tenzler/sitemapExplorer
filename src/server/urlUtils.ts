export function normalizeSitemapUrl(value: string, baseUrl?: string): string {
  const url = baseUrl ? new URL(value, baseUrl) : new URL(value);

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Only http and https sitemap URLs are supported.');
  }
  if (url.username || url.password || url.port || url.href.length > 4096) {
    throw new Error('Use a sitemap URL without credentials and with the default HTTP or HTTPS port.');
  }
  if (baseUrl && url.hostname !== new URL(baseUrl).hostname) {
    throw new Error('Sitemaps and redirects must stay on the original hostname.');
  }

  url.hash = '';
  return url.toString();
}

export function normalizeInitialSitemapUrl(value: string): string {
  const url = new URL(normalizeSitemapUrl(value));

  if (isBareDomainUrl(url)) {
    url.pathname = '/sitemap.xml';
  }

  return url.toString();
}

function isBareDomainUrl(url: URL): boolean {
  return url.hostname.includes('.') && url.pathname === '/' && url.search === '';
}
