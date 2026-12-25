# Sitemap Explorer

Paste a public HTTP(S) sitemap URL or a domain such as `https://example.com`.
The server reads sitemap files and streams their entries to the browser. It
doesn't visit the individual pages.

## Explore

- Press **Ctrl+F** or **Cmd+F** to search across all loaded URLs as results arrive.
  **Enter** and **Shift+Enter** move between matches. **Escape** clears the query.
  Search ignores case. Toggle **.\*** for [RE2 syntax](https://github.com/google/re2/wiki/Syntax).
- Select a source filename or a URL count in **Sitemap tree** to restrict search
  to that file. **All URLs** clears the restriction.
- **Export** copies or downloads the current matches, including rows outside
  the viewport. CSV includes both the URL and source file. Each listing counts
  separately, including URLs listed in multiple files.
- **Stop** keeps what arrived so far. Check the completion status before
  interpreting an empty search. **Issues** shows the first 250 problems.
- **Save** stores one snapshot in this browser's IndexedDB. **Saved crawl**
  reopens or deletes it. Saving another crawl replaces it after confirmation.

## Run locally

Use Node.js 22.12+ and `npm ci`. `npm run dev` starts Vite and the API.
For a production build, run `npm run build` then `npm start`. The server binds to
`127.0.0.1:4174` by default. Checks: `npm test`, `npm run typecheck`, `npm run lint`.

## Crawl policy

Deep is the default profile. Its ceilings are 250 files, depth 8, 500,000 URLs
and 180 seconds. Each file is limited to 50,000 entries and 15 MiB. Wire bytes,
decompressed XML and resolved URL bytes each have a 150 MiB crawl budget.
Cached data still counts against processing limits.

Child sitemaps and redirects must use the root hostname and the default HTTP(S)
port. The server checks DNS addresses and pins connections to a checked
address. It follows standard sitemap indexes and recognizes filenames such as
`sitemap-1.xml` and `sitemap-pages.xml.gz` inside URL sets. This heuristic
can miss unusually named files in nonstandard URL sets. Cross-host sitemap
references, failed files and limits produce partial results.

The server shares a limit of three outgoing HTTP request starts per second
per hostname, including redirects. It caches up to 500 public files (96 MiB
of decoded XML) in memory for up to 30 minutes and can revalidate expired files
with ETags or Last-Modified. Concurrent readers of the same file wait for the
first download. Avoid submitting sensitive URLs.

| Environment variable | Default |
|---|---|
| `PORT` | `4174` |
| `ALLOWED_SITEMAP_HOSTS` | Any public host; optionally list comma-separated hosts, including their subdomains |
| `ALLOWED_ORIGINS` | No cross-origin browser access |
| `RATE_LIMIT_WINDOW_MS` | `60000` |
| `MAX_CRAWL_REQUESTS_PER_WINDOW` | `20` per IP |
| `MAX_GLOBAL_CRAWL_REQUESTS_PER_WINDOW` | `60` |
| `MAX_ACTIVE_CRAWLS` | `3` |
| `MAX_ACTIVE_CRAWLS_PER_IP` | `1` |

These limits and the cache are per Node process. For multiple processes,
enforce shared quotas at the network boundary. Configure a loopback reverse
proxy to set the client IP correctly, forward disconnects and allow streaming
without buffering. The API sends `X-Accel-Buffering: no` for nginx.

## API

`POST /api/sitemap/crawl` accepts JSON such as
`{"url":"https://example.com/sitemap.xml","options":{"maxSitemaps":50}}`.
Send `Accept: application/x-ndjson` for the full limits. Each line is a
`sitemap` status, `urls` batch, `issue`, or final `done` event. See
`src/shared/types.ts` for fields. A connection ending without `done` means the
result is incomplete. Disconnect to stop the server-side crawl.

The legacy JSON response retains a smaller cap of 10,000 URLs and 25 MiB
because it builds the whole tree in memory.
