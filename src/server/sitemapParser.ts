import { SaxesParser } from 'saxes';
import { MAX_FILE_ENTRIES } from './limits.js';

type Entry = { loc: string; lastmod?: string; changefreq?: string; priority?: string };
type ParseLimits = { maxUrls: number; maxSitemaps: number };

// Keep only the current field and the entries from the last input chunk.
export function createSitemapParser(source: string, limits: ParseLimits = {
  maxUrls: MAX_FILE_ENTRIES, maxSitemaps: MAX_FILE_ENTRIES,
}) {
  const parser = new SaxesParser();
  let kind: 'urlset' | 'sitemapindex';
  let depth = 0;
  let count = 0;
  let invalid = 0;
  let entry: Entry | undefined;
  let field: keyof Entry | undefined;
  let text = '';
  let entries: Entry[] = [];

  parser.on('doctype', () => { throw new Error('XML document types are not supported.'); });
  parser.on('opentag', (tag) => {
    const name = tag.name.split(':').pop();
    if (++depth > 32) throw new Error('XML nesting is too deep.');
    if (depth === 1) {
      if (name !== 'sitemapindex' && name !== 'urlset') {
        throw new Error('XML is neither a sitemapindex nor a urlset.');
      }
      kind = name;
    } else if (depth === 2 && name === (kind === 'urlset' ? 'url' : 'sitemap')) {
      const pages = kind === 'urlset';
      if (++count > (pages ? limits.maxUrls : limits.maxSitemaps)) {
        throw new Error(`Sitemap contains more ${pages ? 'URL' : 'sitemap'} entries than the configured limit.`);
      }
      entry = { loc: '' };
    } else if (depth === 3 && entry &&
      (name === 'loc' || name === 'lastmod' || name === 'changefreq' || name === 'priority')) {
      field = name;
      text = '';
    }
  });
  function append(value: string) {
    if (field && depth === 3) {
      text += value;
      if (text.length > 4096) throw new Error('Sitemap field too long.');
    }
  }
  parser.on('text', append);
  parser.on('cdata', append);
  parser.on('closetag', () => {
    if (depth === 3 && entry && field) {
      entry[field] = text.trim();
      field = undefined;
    }
    if (depth === 2 && entry) {
      const url = entry.loc && URL.canParse(entry.loc, source) && new URL(entry.loc, source);
      if (url && /^https?:$/.test(url.protocol) && !url.username && !url.password && url.href.length <= 4096) {
        entry.loc = url.href;
        entries.push(entry);
      } else {
        invalid++;
      }
      entry = undefined;
    }
    depth--;
  });
  return (chunk: string | null) => {
    parser.write(chunk);
    const batch = { kind, entries, invalid };
    entries = [];
    invalid = 0;
    return batch;
  };
}

export function parseSitemapXml(xml: string, source: string, limits?: ParseLimits) {
  const write = createSitemapParser(source, limits);
  const { kind, entries } = write(xml);
  write(null);
  return kind === 'urlset' ? { kind, urls: entries } : { kind, sitemaps: entries };
}
