import { useState } from 'react';
import { ArrowRight, Globe2, SlidersHorizontal, Square } from 'lucide-react';
import { CONFIGURABLE_CRAWL_OPTION_MAXIMUMS, type CrawlOptions } from '../../shared/types.js';
import { CRAWL_PRESETS, type AdvancedCrawlFields, type CrawlPresetId, buildCrawlOptions } from '../crawlOptions.js';

const labels: AdvancedCrawlFields = {
  maxDepth: 'Depth', maxSitemaps: 'Sitemaps', maxUrls: 'URLs', maxRequestsPerSecond: 'Requests / sec',
};

type Props = {
  url: string;
  setUrl: (url: string) => void;
  running: boolean;
  idle: boolean;
  stop: () => void;
  onSubmit: (url: string, options: CrawlOptions) => void;
};

export function SitemapForm({ url, setUrl, running, idle, stop, onSubmit }: Props) {
  const [preset, setPreset] = useState<CrawlPresetId>('deep');
  const [fields, setFields] = useState<Partial<AdvancedCrawlFields>>({});
  const [advanced, setAdvanced] = useState(false);
  const [error, setError] = useState('');

  return (
    <form onSubmit={(event) => {
      event.preventDefault();
      const value = url.trim();
      if (running) return;
      if (!/^https?:\/\//i.test(value) || !URL.canParse(value)) {
        setError('Enter an HTTP or HTTPS sitemap URL.');
        return;
      }
      setError('');
      setAdvanced(false);
      onSubmit(value, buildCrawlOptions(preset, fields));
    }}>
      <div className="address">
        <Globe2 size={21} />
        <input aria-label="Sitemap URL" placeholder="https://example.com/sitemap.xml" type="url" required
          maxLength={4096} value={url} onChange={(e) => setUrl(e.target.value)} disabled={running} />
        {running
          ? <button type="button" className="primary stop" key="stop" onClick={stop}><Square size={14} fill="currentColor" /> Stop</button>
          : <button type="submit" className="primary" key="explore">Explore <ArrowRight size={18} /></button>}
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="form-meta">
        {idle && <span>Try <button type="button" className="example"
          onClick={() => setUrl('https://handwerk.check24.de/sitemap.xml')}>handwerk.check24.de</button></span>}
        <button type="button" aria-expanded={advanced} className="subtle" disabled={running}
          onClick={() => setAdvanced(!advanced)}><SlidersHorizontal /> Crawl settings</button>
      </div>
      {advanced && <fieldset className="options">
        <label>Profile
          <select value={preset} onChange={(event) => {
            setPreset(event.target.value as CrawlPresetId);
            setFields({});
          }}>
            {Object.entries(CRAWL_PRESETS).map(([id, value]) => <option key={id} value={id}>{value.label}</option>)}
          </select>
        </label>
        {(Object.keys(labels) as Array<keyof AdvancedCrawlFields>).map((key) => (
          <label key={key}>{labels[key]}
            <input type="number" min={1} max={CONFIGURABLE_CRAWL_OPTION_MAXIMUMS[key]} step={1}
              placeholder={String(CRAWL_PRESETS[preset].options[key])} value={fields[key] ?? ''}
              onChange={(e) => setFields({ ...fields, [key]: e.target.value })} />
          </label>
        ))}
      </fieldset>}
    </form>
  );
}
