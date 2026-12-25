import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  Bookmark, ChevronDown, ChevronRight, CircleAlert, Copy, Download, ExternalLink, FileCode2,
  FileSpreadsheet, FileText, List, Network, Search, X,
} from 'lucide-react';
import type { Command, Filter, Format, Source, View } from '../results.js';

type Props = {
  view?: View;
  send: (command: Command) => void;
  notify: (message: string) => void;
  restored: boolean;
  hasSaved: boolean;
};
const tabs = ['All URLs', 'Sitemap tree', 'Issues'] as const;
const icons = [List, Network, CircleAlert];
const height = 60;
const number = (value: number) => value.toLocaleString();
const urls = (count: number) => `${number(count)} ${count === 1 ? 'URL' : 'URLs'}`;
const filename = (url: string) => new URL(url).pathname.split('/').pop() || url;

export function Results({ view, send, notify, restored, hasSaved }: Props) {
  const [tab, setTab] = useState(0);
  const [filter, setFilter] = useState<Filter>({ query: '', regex: false });
  const [selection, setSelection] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDetailsElement>(null);
  const running = !view || view.status === 'running';
  const pending = view?.sources.filter((file) => file.status === 'pending' || file.status === 'skipped').length ?? 0;
  const count = view?.matches ?? 0;
  // Keep the scroll track within browser layout limits, including Firefox.
  const trackHeight = Math.min(8_000_000, count * height);
  const offset = view?.offset ?? 0;

  function scrollRatio(el: HTMLDivElement) {
    return Math.max(1, (count * height - el.clientHeight) / Math.max(1, trackHeight - el.clientHeight));
  }
  function position(el: HTMLDivElement) {
    const logical = el.scrollTop * scrollRatio(el);
    const start = Math.floor(logical / height);
    // Keep absolute coordinates within browser limits too, even near row 500,000.
    el.style.setProperty('--top', `${offset * height + el.scrollTop - logical}px`);
    if (start < offset + 10 || start > offset + 35) {
      const next = Math.max(0, start - 20);
      if (next !== offset) send({ type: 'window', offset: next });
    }
  }
  useLayoutEffect(() => {
    if (list.current) position(list.current);
  });

  function search(next: Filter) {
    setFilter(next);
    setTab(0);
    setSelection(-1);
    if (list.current) list.current.scrollTop = 0;
    send({ type: 'filter', filter: next });
  }
  useEffect(() => {
    function find(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'f') return;
      event.preventDefault();
      if (filter.source || tab !== 0) search({ ...filter, source: undefined });
      input.current?.focus();
      input.current?.select();
    }
    function close(event: MouseEvent) {
      if (menu.current && !menu.current.contains(event.target as Node)) menu.current.open = false;
    }
    window.addEventListener('keydown', find);
    window.addEventListener('click', close);
    return () => {
      window.removeEventListener('keydown', find);
      window.removeEventListener('click', close);
    };
  });

  function download(format: Format) {
    if (menu.current) menu.current.open = false;
    send({ type: 'export', format });
  }
  function move(back: boolean) {
    if (!count || !list.current) return;
    const next = back ? (selection <= 0 ? count - 1 : selection - 1) : (selection + 1) % count;
    setSelection(next);
    const el = list.current;
    el.scrollTop = (next * height - (el.clientHeight - height) / 2) / scrollRatio(el);
  }
  const status = running ? (restored ? 'Opening' : 'Crawling')
    : ({ complete: 'Complete', stopped: 'Stopped · partial results', partial: 'Partial results', failed: 'Interrupted' } as Record<string, string>)[view!.status];

  return (
    <section aria-label="Crawl results">
      <div className="metrics" aria-live="polite">
        <strong className={`status ${view?.status ?? 'running'}`}>{status}</strong>
        <span><b>{number(view?.total ?? 0)}</b> {view?.total === 1 ? 'URL' : 'URLs'}</span>
        <span><b>{view ? `${view.sources.length - pending}${pending ? ` / ${view.sources.length}` : ''}` : 0}</b> {view?.sources.length === 1 ? 'sitemap' : 'sitemaps'}</span>
        <span>{((view?.duration ?? 0) / 1000).toFixed(1)}s</span>
        {restored && !running && <span>Saved snapshot</span>}
      </div>
      {view?.failure && <p role="alert">{view.failure} Results may be incomplete.</p>}
      <div className="panel">
        <div className="searchbox">
          <Search size={20} />
          <input ref={input} aria-label="Search URLs" placeholder={filter.source ? 'Search this sitemap' : 'Search all URLs'} maxLength={filter.regex ? 256 : 4096}
            value={filter.query} onFocus={() => { if (tab !== 0) search({ ...filter, source: undefined }); }}
            onChange={(e) => search({ ...filter, query: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') move(e.shiftKey);
              if (e.key === 'Escape') search({ ...filter, query: '' });
            }} />
          {filter.query ? <button className="icon" aria-label="Clear search" onClick={() => search({ ...filter, query: '' })}><X /></button>
            : <kbd className="wide">{/Mac/.test(navigator.platform) ? '⌘ F' : 'Ctrl F'}</kbd>}
          <button className="regex" aria-label="Regular expression" title="Regular expression (RE2)"
            aria-pressed={filter.regex} onClick={() => search({ ...filter, regex: !filter.regex })}>.*</button>
        </div>
        {view?.filterError && <p role="alert">{view.filterError}</p>}
        <div className="toolbar">
          <div className="tabs">{tabs.map((name, i) => {
            const Icon = icons[i];
            return <button key={name} aria-pressed={i === tab} onClick={() => {
              if (!i) search({ ...filter, source: undefined });
              else setTab(i);
            }}><Icon />{name}{i === 2 && !!view?.issueCount && <b>{number(view.issueCount)}</b>}</button>;
          })}</div>
          <div className="actions">
            {!running && !!view?.total && <button className="subtle" aria-label="Save crawl" title="Save crawl in this browser" onClick={() => {
              if (!hasSaved || window.confirm('Replace the saved crawl in this browser?')) send({ type: 'save' });
            }}><Bookmark /><span className="wide">Save</span></button>}
            {tab === 0 && !!count && !view?.searching && <details ref={menu}>
              <summary><Download /><span className="wide">Export</span><ChevronDown /></summary>
              <div className="menu">
                <small>{number(count)} matching {count === 1 ? 'URL' : 'URLs'}</small>
                <button onClick={() => download('copy')}><Copy />Copy URLs</button>
                <button onClick={() => download('txt')}><FileText />Download TXT</button>
                <button onClick={() => download('csv')}><FileSpreadsheet />Download CSV</button>
              </div>
            </details>}
          </div>
        </div>
        {tab === 0 && <>
          <div className="result-info">
            <span>{view?.searching ? 'Searching…' : filter.query ? `${number(count)} ${count === 1 ? 'match' : 'matches'}` : urls(count)}</span>
            {filter.source && <button title={filter.source} onClick={() => search({ ...filter, source: undefined })}>
              {filename(filter.source)} <X size={14} /></button>}
            {selection >= 0 && <span>{number(selection + 1)} of {number(count)}</span>}
          </div>
          <div ref={list} className="viewport" role="list" aria-label="Matching URLs" tabIndex={0}
            onScroll={(e) => position(e.currentTarget)}>
            {!count && <p className="empty">{running ? 'Waiting for matching URLs…' : view?.searching ? 'Searching…' :
              view?.status === 'complete' ? 'No matching URLs.' : 'No matches in the available results.'}</p>}
            <div className="track" style={{ height: trackHeight }}>
              {view?.rows.map((row, i) => {
                const source = view.sources[row.file].url;
                const index = view.offset + i;
                return <div key={index} role="listitem" aria-posinset={index + 1} aria-setsize={count}
                  className={`row ${selection === index ? 'selected' : ''}`} style={{ top: `calc(var(--top, 0px) + ${i * height}px)` }}>
                  <div className="row-main">
                    <UrlLink url={row.url} source={source} ranges={row.highlights} />
                    <div className="metadata">
                      <button title={`Filter by ${source}`} onClick={() => search({ ...filter, source })}>
                        <FileCode2 size={12} />{filename(source)}
                      </button>
                      {row.lastmod && <span>Modified {row.lastmod.slice(0, 10)}</span>}
                      {row.changefreq && <span>{row.changefreq}</span>}
                      {row.priority && <span>Priority {row.priority}</span>}
                    </div>
                  </div>
                  <button className="icon" aria-label="Copy URL" title="Copy URL" onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(row.url);
                      notify('URL copied.');
                    } catch { notify('Clipboard unavailable.'); }
                  }}><Copy /></button>
                  <a className="icon" href={row.url} title="Open URL" target="_blank" rel="noreferrer"><ExternalLink /></a>
                </div>;
              })}
            </div>
          </div>
        </>}
        {tab === 1 && <div className="branches">{view?.sources[0] &&
          <Branch file={view.sources[0]} sources={view.sources} select={(source) => search({ query: '', regex: false, source })} />}
        </div>}
        {tab === 2 && <div className="issues">
          {!view?.issueCount && <p className="empty">{running ? 'No issues so far.' : 'No sitemap issues recorded.'}</p>}
          {!!view && view.issueCount > view.errors.length && <p>Showing the first {view.errors.length} issues.</p>}
          {view?.errors.map((error, i) => <div key={i}><strong>{error.message}</strong><p>{error.url}</p></div>)}
        </div>}
      </div>
    </section>
  );
}

function UrlLink({ url, source, ranges }: { url: string; source: string; ranges: [number, number][] }) {
  const link = useRef<HTMLAnchorElement>(null);
  const first = ranges[0]?.[0];
  useLayoutEffect(() => {
    const el = link.current;
    if (!el) return;
    const mark = el.querySelector('mark');
    el.scrollLeft = mark && mark.offsetLeft + mark.offsetWidth > el.clientWidth
      ? Math.max(0, mark.offsetLeft - el.clientWidth / 4) : 0;
  }, [url, first]);
  const origin = new URL(source).origin;
  const parts: ReactNode[] = [];
  let cursor = 0;
  if (url.startsWith(`${origin}/`) && url.length > origin.length + 1 && (first === undefined || first >= origin.length)) {
    parts.push(<span className="wide" key="origin">{origin}</span>);
    cursor = origin.length;
  }
  for (const [start, end] of ranges) {
    parts.push(url.slice(cursor, start), <mark key={start}>{url.slice(start, end)}</mark>);
    cursor = end;
  }
  parts.push(url.slice(cursor));
  return <a ref={link} className="url" href={url} target="_blank" rel="noreferrer" title={url} aria-label={url}>{parts}</a>;
}

function Branch({ file, sources, select }: { file: Source; sources: Source[]; select: (url: string) => void }) {
  const [open, setOpen] = useState(!file.parent);
  const children = sources.filter((s) => s.parent === file.url);
  return <div className="branch">
    <div>
      {children.length ? <button className="icon" aria-expanded={open} aria-label={`Toggle ${filename(file.url)}`}
        onClick={() => setOpen(!open)}>{open ? <ChevronDown /> : <ChevronRight />}</button> : <FileCode2 size={16} />}
      <a className="url" href={file.url} target="_blank" rel="noreferrer" title={file.url}>{file.url}</a>
      {file.status !== 'success' && <small>{file.status}</small>}
      {!!children.length && <small>{children.length} {children.length === 1 ? 'file' : 'files'}</small>}
      {!!file.count && <button className="subtle" onClick={() => select(file.url)}>{urls(file.count)} <ChevronRight /></button>}
    </div>
    {open && children.map((child) => <Branch key={child.url} file={child} sources={sources} select={select} />)}
  </div>;
}
