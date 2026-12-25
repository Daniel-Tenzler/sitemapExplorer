import { RE2JS } from 're2js';
import type { CrawlError, CrawlOptions, SitemapNodeStatus, UrlNode } from '../shared/types.js';

export type Source = { url: string; parent?: string; status: SitemapNodeStatus; count: number };
export type Row = UrlNode & { file: number };
export type Filter = { query: string; regex: boolean; source?: string };
export type Format = 'csv' | 'txt' | 'copy';
export type Snapshot = {
  sources: Source[];
  errors: CrawlError[];
  issueCount: number;
  status: 'running' | 'complete' | 'partial' | 'stopped' | 'failed';
  duration: number;
  failure?: string;
};
export type View = Snapshot & {
  total: number;
  matches: number;
  offset: number;
  rows: (Row & { highlights: [number, number][] })[];
  searching: boolean;
  filterError?: string;
};
export type Saved = { url: string; time: number; count: number };
export type Command =
  | { type: 'start'; url: string; options: CrawlOptions }
  | { type: 'restore' }
  | { type: 'stop' }
  | { type: 'save' }
  | { type: 'filter'; filter: Filter }
  | { type: 'window'; offset: number }
  | { type: 'export'; format: Format };
export type Update =
  | { type: 'view'; view: View }
  | { type: 'saved'; saved: Saved }
  | { type: 'error'; message: string }
  | { type: 'download'; format: Format; blob: Blob };

export function makeMatcher({ query, regex }: Filter) {
  const pattern = query && regex ? RE2JS.compile(query, RE2JS.CASE_INSENSITIVE) : null;
  const needle = query.toLowerCase();
  return {
    test(url: string) {
      return pattern ? pattern.test(url) : url.toLowerCase().includes(needle);
    },
    highlights(url: string) {
      const ranges: [number, number][] = [];
      if (pattern) {
        const matcher = pattern.matcher(url);
        while (matcher.find() && ranges.length < 100) {
          if (matcher.end() > matcher.start()) ranges.push([matcher.start(), matcher.end()]);
        }
      } else if (needle) {
        const text = url.toLowerCase();
        for (let i = text.indexOf(needle); i >= 0 && ranges.length < 100; i = text.indexOf(needle, i + needle.length)) {
          ranges.push([i, i + needle.length]);
        }
      }
      return ranges;
    },
  };
}

export function exportRows(rows: Row[], sources: Source[], matches: number[], format: Format) {
  const csv = format === 'csv';
  const parts: string[] = csv ? ['URL,Sitemap\r\n'] : [];
  let chunk = '';
  for (const index of matches) {
    const row = rows[index];
    chunk += csv
      ? `"${row.url.replaceAll('"', '""')}","${sources[row.file].url.replaceAll('"', '""')}"\r\n`
      : `${row.url}\n`;
    if (chunk.length > 256_000) {
      parts.push(chunk);
      chunk = '';
    }
  }
  parts.push(chunk);
  return new Blob(parts, { type: csv ? 'text/csv;charset=utf-8' : 'text/plain' });
}

export async function readLines(stream: ReadableStream<Uint8Array<ArrayBuffer>>, accept: (line: string) => void, signal?: AbortSignal) {
  const reader = stream.pipeThrough(new TextDecoderStream(), { signal }).getReader();
  let pending = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const lines = (pending + value).split('\n');
      pending = lines.pop()!;
      for (const line of lines) if (line) accept(line);
    }
    if (pending) accept(pending);
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
