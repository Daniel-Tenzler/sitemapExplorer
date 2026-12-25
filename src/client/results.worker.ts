import { get, setMany } from 'idb-keyval';
import type { CrawlEvent } from '../shared/types.js';
import { exportRows, makeMatcher, readLines } from './results.js';
import type { Command, Filter, Row, Saved, Snapshot, Update } from './results.js';

// Each crawl owns one worker. Only visible rows and the small sitemap tree
// cross the worker boundary, even when a query matches every URL.
const rows: Row[] = [];
const files = new Map<string, number>();
const state: Snapshot = { status: 'running', sources: [], errors: [], issueCount: 0, duration: 0 };
const controller = new AbortController();
let filter: Filter = { query: '', regex: false };
let matcher = makeMatcher(filter);
let filterError: string | undefined;
let offset = 0;
let scanned = 0;
let matches: number[] = [];
let timer: number | undefined;
let scanPending = false;
const started = performance.now();

function send(update: Update) {
  self.postMessage(update);
}

function publish() {
  clearTimeout(timer);
  timer = undefined;
  if (state.status === 'running') state.duration = performance.now() - started;
  send({ type: 'view', view: {
    ...state, matches: matches.length, total: rows.length, offset,
    searching: !filterError && scanned < rows.length, filterError,
    rows: matches.slice(offset, offset + 80).map((id) => ({
      ...rows[id], highlights: matcher.highlights(rows[id].url),
    })),
  } });
}

function refresh() {
  timer ??= self.setTimeout(publish, 80);
}

function scan() {
  if (scanPending || filterError) return;
  const until = performance.now() + 16;
  while (scanned < rows.length) {
    const row = rows[scanned];
    if ((!filter.source || state.sources[row.file].url === filter.source) && (!filter.query || matcher.test(row.url))) {
      matches.push(scanned);
    }
    scanned++;
    if (scanned % 512 === 0 && performance.now() > until) {
      scanPending = true;
      self.setTimeout(() => {
        scanPending = false;
        scan();
      }, 0);
      break;
    }
  }
  refresh();
}

function receive(event: CrawlEvent) {
  if (event.type === 'sitemap') {
    const index = files.get(event.url);
    if (index === undefined) {
      files.set(event.url, state.sources.length);
      state.sources.push({ url: event.url, parent: event.parent, status: event.status, count: 0 });
    } else state.sources[index].status = event.status;
  } else if (event.type === 'urls') {
    const file = files.get(event.source)!;
    state.sources[file].count += event.entries.length;
    for (const entry of event.entries) rows.push(Object.assign(entry, { file }));
    scan();
  } else if (event.type === 'issue') {
    state.errors.push(event.error);
    state.issueCount++;
  } else {
    state.status = event.summary.complete ? 'complete' : 'partial';
    state.issueCount = event.summary.errors;
    state.duration = event.summary.durationMs;
  }
  refresh();
}

type Stored = { state: Snapshot; data: Blob };

async function save() {
  const chunks: string[] = [];
  for (let i = 0; i < rows.length; i += 1000) chunks.push(JSON.stringify(rows.slice(i, i + 1000)) + '\n');
  const saved: Saved = { url: state.sources[0].url, time: Date.now(), count: rows.length };
  await setMany([['crawl-v1', { state, data: new Blob(chunks) }], ['meta-v1', saved]]);
  send({ type: 'saved', saved });
}

async function start(command: Extract<Command, { type: 'start' }> | { type: 'restore' }) {
  const clock = self.setInterval(publish, 1000);
  try {
    if (command.type === 'restore') {
      const stored = await get<Stored>('crawl-v1');
      if (!stored) throw new Error('Saved crawl unavailable.');
      state.sources = stored.state.sources;
      await readLines(stored.data.stream(), (line) => {
        rows.push(...JSON.parse(line) as Row[]);
        scan();
      }, controller.signal);
      Object.assign(state, stored.state);
    } else {
      const response = await fetch('/api/sitemap/crawl', {
        method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
        body: JSON.stringify({ url: command.url, options: command.options }),
      });
      if (!response.ok || !response.body) {
        const error = await response.json().catch(() => null);
        throw new Error(error?.error ?? `Crawl failed (HTTP ${response.status}).`);
      }
      await readLines(response.body, (line) => receive(JSON.parse(line)));
      if (state.status === 'running') throw new Error('Connection closed before the crawl finished.');
    }
  } catch (error) {
    state.duration = performance.now() - started;
    if (controller.signal.aborted) state.status = 'stopped';
    else {
      state.status = 'failed';
      state.failure = error instanceof Error ? error.message : 'Unable to load sitemap.';
    }
  } finally {
    clearInterval(clock);
    for (const source of state.sources) if (source.status === 'pending') source.status = 'skipped';
    publish();
  }
}

self.onmessage = ({ data }: MessageEvent<Command>) => {
  switch (data.type) {
    case 'start':
    case 'restore':
      void start(data);
      break;
    case 'stop':
      controller.abort();
      break;
    case 'window':
      offset = data.offset;
      publish();
      break;
    case 'filter':
      filter = data.filter;
      matches = [];
      scanned = offset = 0;
      try {
        matcher = makeMatcher(filter);
        filterError = undefined;
      } catch {
        filterError = 'Invalid regular expression. Use RE2 syntax.';
      }
      scan();
      publish();
      break;
    case 'export':
      send({ type: 'download', format: data.format, blob: exportRows(rows, state.sources, matches, data.format) });
      break;
    case 'save':
      void save().catch(() => send({ type: 'error', message: 'Could not save crawl. Check browser storage.' }));
      break;
  }
};
