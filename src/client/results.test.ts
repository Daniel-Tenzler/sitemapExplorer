import { describe, expect, it } from 'vitest';
import { exportRows, makeMatcher, readLines, type Row, type Source } from './results.js';

describe('search and export', () => {
  it('finds case-insensitive literal matches without interpreting punctuation', () => {
    const matcher = makeMatcher({ query: 'A.B', regex: false });
    expect(matcher.test('axb')).toBe(false);
    expect(matcher.highlights('a.b/A.b')).toEqual([[0, 3], [4, 7]]);
  });

  it('matches RE2 expressions and rejects malformed expressions', () => {
    const matcher = makeMatcher({ query: '/page-\\d+$', regex: true });
    expect(matcher.test('https://example.com/PAGE-123')).toBe(true);
    expect(matcher.highlights('/page-123')).toEqual([[0, 9]]);
    expect(() => makeMatcher({ query: '[', regex: true })).toThrow();
  });

  it('exports only filtered rows with their source, even outside the viewport', async () => {
    const sources: Source[] = [{ url: 'https://example.com/index.xml', count: 100, status: 'success' }];
    const rows: Row[] = Array.from({ length: 100 }, (_, i) => ({ type: 'url', file: 0, url: `https://example.com/a,${i}` }));
    expect(await exportRows(rows, sources, [99], 'txt').text()).toBe('https://example.com/a,99\n');
    expect(await exportRows(rows, sources, [99], 'csv').text()).toBe(
      'URL,Sitemap\r\n"https://example.com/a,99","https://example.com/index.xml"\r\n',
    );
  });

  it('preserves split multibyte characters and line boundaries', async () => {
    const bytes = new TextEncoder().encode('ü\nline 2\nlast');
    const stream = new ReadableStream({
      start(controller) {
        for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
        controller.close();
      },
    });
    const lines: string[] = [];
    await readLines(stream, (line) => lines.push(line));
    expect(lines).toEqual(['ü', 'line 2', 'last']);
  });
});
