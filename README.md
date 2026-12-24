# Site Mapper — Web Sitemap Generator

> Paste a website URL and get a ready-to-use `sitemap.xml` back — crawl, preview, copy, and download from the browser.

## Why

Generating a `sitemap.xml` by hand is tedious and error-prone, and many online generators are noisy or gated. Site Mapper is a small self-hostable tool that takes a single URL, discovers the same-host links on that page, and renders a standards-compliant sitemap you can copy or download immediately. It is a personal utility project (GitHub: `leekh8/Site-Mapper`).

> Note: this is implemented as a **web application** (Express + EJS, used through a browser), not a command-line tool. The crawl is a breadth-first walk of same-host links up to depth 1 to 3, with hard caps (see Security).

## Status

🟢 Maintained. 2026-12: SSRF egress proxy, crawl limits, rate limits, tests and CI.

## Stack

- **Runtime:** Node.js (ES modules, `"type": "module"`)
- **Server / views:** Express 4, EJS templates, express-session, body-parser
- **Crawling / parsing:** Puppeteer (headless Chromium page load; links are read from the rendered DOM)
- **Email feedback:** Nodemailer (Gmail transport)
- **Config:** dotenv

## Usage

```bash
# 1. Install dependencies (also downloads a Chromium build for Puppeteer
#    into ./.cache/puppeteer, see .puppeteerrc.cjs)
npm install

# 2. Create a .env file (see variables below)

# 3. Start the server
npm start          # runs: node index.js
```

Then open `http://localhost:3000`, enter a website URL (e.g. `https://example.com`), and click **사이트맵 생성 (Generate)**. The generated XML appears in a preview box where you can **copy** it to the clipboard or **download** it as `sitemap.xml`.

Environment variables (`.env`):

| Variable | Purpose |
|---|---|
| `PORT` | Server port (default `3000`) |
| `SESSION_SECRET` | express-session secret |
| `EMAIL_ADDRESS` | Gmail account for the feedback form (Nodemailer) |
| `EMAIL_PASSWORD` | Gmail app password for the feedback form |

Optional variables (defaults in parentheses): `NODE_ENV` (`production` adds `Secure` to the session cookie), `TRUST_PROXY_HOPS` (`1`, proxies in front of the app, used for per-IP limits; set `0` when the app is exposed directly, otherwise clients can spoof `X-Forwarded-For`), `CRAWL_RATE_LIMIT` (`10` crawls per IP per 10 minutes), `MAX_CONCURRENT_CRAWLS` (`2` Chrome instances at once). See `.env.example`.

Routes: `GET /` (form + result), `GET /crawl?url=&depth=` (Server-Sent Events: progress, then the sitemap), `GET /download` (download XML), `GET /guide`, `GET /contact` + `POST /submit-feedback`, `GET /faq`, and a custom 404 page.

```bash
npm test           # node --test, built-in modules only (no browser needed)
```

Deploying on Render: repository `leekh8/Site-Mapper`, branch `main`, root directory empty, build `npm install`, start `npm start`. `.puppeteerrc.cjs` keeps the Chrome download inside the project; with Puppeteer's default `~/.cache/puppeteer` the build succeeds but every crawl fails with "Could not find Chrome", because Render does not keep that directory for the running service. The `postinstall` script runs `puppeteer browsers install chrome` on every install, because Render restores `node_modules` from its build cache and Puppeteer's own download step does not run again on a cached build.

## Security

The server fetches user-supplied URLs with headless Chrome, so the main risk is SSRF (making the server reach its own network or the cloud metadata endpoint).

- **Egress proxy (`utils/egressProxy.js`)**: every Chrome connection (page, redirect, iframe, fetch, WebSocket) goes through a local proxy (`--proxy-server`, `--proxy-bypass-list=<-loopback>`). The proxy resolves DNS itself, rejects private, loopback, link-local, CGNAT, multicast, documentation and IPv4-embedded IPv6 ranges, and connects to the exact address it checked. This closes redirect-to-internal and DNS rebinding paths. Only ports 80, 443 and the start URL's port are allowed. WebRTC UDP is disabled.
- **Input check (`utils/ssrfGuard.js`)**: http/https only, no credentials in the URL, all resolved A/AAAA records must be public. URL parsing uses `new URL()`; the previous regex had nested quantifiers and a 30-character input blocked the event loop for about 9 seconds (ReDoS).
- **Limits**: 50 pages loaded, 500 URLs, 90 seconds per crawl (the browser is closed if it overruns), 15 seconds per page, 5 MB of HTML per page, 2048-character URLs, crawl stops when the browser tab closes, per-IP rate limits on `/crawl` and the feedback form, at most 2 concurrent crawls, 20 KB form bodies. Images, media and fonts are not downloaded.
- **Output**: `<loc>` values are XML-escaped. Pages that fail, return 4xx/5xx or redirect to another host are left out, and file links (`.xml`, `.pdf`, images and so on) are skipped. Error messages shown to users come from a fixed list, internal errors are logged only.
- **Headers**: `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, and a CSP limited to `frame-ancestors`, `base-uri`, `form-action`, `object-src` (the pages still use inline scripts).
- **Known limit**: Chrome runs with `--no-sandbox` because container hosts such as Render usually lack the user namespaces the sandbox needs. Network egress is contained by the proxy, but a Chrome renderer exploit would not be.

## Structure

```
Site-Mapper/
├── index.js                  # Express app: routes, session, generate/download, feedback
├── utils/
│   ├── sitemapGenerator.js   # Puppeteer BFS crawl with limits
│   ├── sitemapXml.js         # XML building, escaping, same-site link normalization
│   ├── egressProxy.js        # local proxy that pins every Chrome connection to a checked public IP
│   ├── ssrfGuard.js          # private/reserved address checks
│   └── limits.js             # rate limiter, concurrency gate, input URL normalization
├── test/                     # node:test unit tests (no browser)
├── views/                    # EJS templates
│   ├── index.ejs             # main page: URL form, preview, copy/download
│   ├── guide.ejs · faq.ejs · contact.ejs · 404.ejs
│   └── partials/header.ejs
├── public/                   # static assets (styles.css, favicon, site-verification files, sample sitemap.xml)
├── package.json
└── .gitignore
```

## Roadmap

- [x] Recursive multi-page crawling (BFS up to depth 3)
- [x] Automated tests (`node --test`, GitHub Actions)
- [ ] Make `lastmod` / `changefreq` / `priority` configurable instead of hard-coded (`changefreq=daily`, `priority=0.8`)
- [x] Crawl limits (pages, URLs, time, depth)
- [ ] robots.txt respect
