import { useEffect, useRef, useState } from 'react';
import { Bookmark, CircleHelp, Network, Trash2, X } from 'lucide-react';
import { delMany, get } from 'idb-keyval';
import type { Command, Saved, Update, View } from './results.js';
import { SitemapForm } from './components/SitemapForm.js';
import { Results } from './components/Results.js';

export default function App() {
  const [url, setUrl] = useState('');
  const [view, setView] = useState<View>();
  const [run, setRun] = useState(0);
  const [saved, setSaved] = useState<Saved>();
  const [restoring, setRestoring] = useState(false);
  const [notice, setNotice] = useState('');
  const worker = useRef<Worker | null>(null);
  const help = useRef<HTMLDialogElement>(null);
  const storage = useRef<HTMLDialogElement>(null);
  const running = run > 0 && (!view || view.status === 'running');

  useEffect(() => {
    void get<Saved>('meta-v1').then(setSaved).catch(() => undefined);
    return () => worker.current?.terminate();
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 3500);
    return () => clearTimeout(timer);
  }, [notice]);

  function send(command: Command) {
    worker.current?.postMessage(command);
  }
  function start(command: Command) {
    worker.current?.terminate();
    const next = new Worker(new URL('./results.worker.ts', import.meta.url), { type: 'module' });
    worker.current = next;
    setView(undefined);
    setRestoring(command.type === 'restore');
    setRun((id) => id + 1);
    next.onerror = () => {
      next.terminate();
      setRun(0);
      setNotice('The results worker stopped. Please retry.');
    };
    next.onmessage = ({ data }: MessageEvent<Update>) => {
      if (data.type === 'view') setView(data.view);
      if (data.type === 'saved') {
        setSaved(data.saved);
        setNotice('Crawl saved in this browser.');
      }
      if (data.type === 'error') setNotice(data.message);
      if (data.type === 'download') {
        if (data.format === 'copy') {
          void data.blob.text().then((text) => navigator.clipboard.writeText(text.trimEnd()))
            .then(() => setNotice('Matching URLs copied.')).catch(() => setNotice('Clipboard unavailable. Try a TXT download.'));
        } else {
          const link = document.createElement('a');
          link.href = URL.createObjectURL(data.blob);
          link.download = `sitemap-urls.${data.format}`;
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
        }
      }
    };
    send(command);
  }

  return (
    <>
      <header><nav>
        <a className="brand" href="./"><span><Network size={20} /></span>Sitemap Explorer</a>
        <div className="actions">
          {saved && <button className="subtle" disabled={running} onClick={() => storage.current?.showModal()}>
            <Bookmark /> Saved crawl
          </button>}
          <button className="subtle" aria-label="How it works" onClick={() => help.current?.showModal()}>
            <CircleHelp /><span className="wide">How it works</span>
          </button>
        </div>
      </nav></header>
      <main className={run ? 'workspace' : 'home'}>
        {!run && <div className="intro">
          <img src="/sitemap.svg" alt="" width="428" height="180" />
          <h1>Find any URL in a sitemap<span>.</span></h1>
          <p>Search across nested sitemaps, explore the tree, and export matching URLs.</p>
        </div>}
        <SitemapForm url={url} setUrl={setUrl} running={running} stop={() => send({ type: 'stop' })}
          onSubmit={(url, options) => start({ type: 'start', url, options })} />
        {run > 0 && <Results key={run} view={view} send={send} notify={setNotice} restored={restoring}
          hasSaved={!!saved} />}
      </main>
      <footer>
        Built by <a href="https://daniel-tenzler.de/" target="_blank" rel="noreferrer">Daniel Tenzler</a>
      </footer>
      <dialog ref={help}>
        <button className="icon close" aria-label="Close" onClick={() => help.current?.close()}><X /></button>
        <h2>How it works</h2>
        <p>Paste a public sitemap URL or domain with https://. A bare domain opens /sitemap.xml. Only sitemap files on the same host are fetched.</p>
        <p>Press <kbd>Ctrl F</kbd> or <kbd>⌘ F</kbd> to search all discovered URLs, even during a crawl. Search ignores case. Use <b>.*</b> for RE2 expressions.</p>
        <p>Deep explores up to 250 files, 500,000 URLs, 150 MiB and three minutes. Files are limited to 15 MiB and 50,000 entries. Check Issues if results are partial.</p>
        <p>Public sitemap responses may be cached on the server for 30 minutes. Save one crawl locally to reopen it later.</p>
      </dialog>
      <dialog ref={storage}>
        <button className="icon close" aria-label="Close" onClick={() => storage.current?.close()}><X /></button>
        {saved && <>
          <h2>Saved crawl</h2>
          <p>{saved.url}</p>
          <p>{saved.count.toLocaleString()} URLs · {new Date(saved.time).toLocaleString()}</p>
          <div className="actions">
            <button className="primary" onClick={() => {
              storage.current?.close();
              setUrl(saved.url);
              start({ type: 'restore' });
            }}>Open crawl</button>
            <button className="subtle" onClick={() => {
              void delMany(['meta-v1', 'crawl-v1']).then(() => {
                storage.current?.close();
                setSaved(undefined);
              }).catch(() => setNotice('Could not delete the saved crawl.'));
            }}><Trash2 /> Delete</button>
          </div>
        </>}
      </dialog>
      {notice && <div role="status" className="toast">{notice}</div>}
    </>
  );
}
