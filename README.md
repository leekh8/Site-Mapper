# Site Mapper — Web Sitemap Generator

> Paste a website URL and get a ready-to-use `sitemap.xml` back — crawl, preview, copy, and download from the browser.

## Why

Generating a `sitemap.xml` by hand is tedious and error-prone, and many online generators are noisy or gated. Site Mapper is a small self-hostable tool that takes a single URL, discovers the same-host links on that page, and renders a standards-compliant sitemap you can copy or download immediately. It is a personal utility project (GitHub: `leekh8/Site-Mapper`).

> Note: this is implemented as a **web application** (Express + EJS, used through a browser), not a command-line tool. The crawl is currently single-page (it collects links found on the entered page), not a full recursive site crawl.

## Status

⚫ Dormant — last activity 2024-11-24 (`style: Modify link style`). 52 commits of history; functional but not under active development.

## Stack

- **Runtime:** Node.js (ES modules, `"type": "module"`)
- **Server / views:** Express 4, EJS templates, express-session, body-parser
- **Crawling / parsing:** Puppeteer (headless Chromium page load), Cheerio (HTML parsing), axios / node-fetch
- **Email feedback:** Nodemailer (Gmail transport)
- **Config:** dotenv

## Usage

```bash
# 1. Install dependencies (also downloads a Chromium build for Puppeteer)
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

Routes: `GET /` (form + result), `POST /generate` (build sitemap), `GET /download` (download XML), `GET /guide`, `GET /contact` + `POST /submit-feedback`, `GET /faq`, and a custom 404 page.

## Structure

```
Site-Mapper/
├── index.js                  # Express app: routes, session, generate/download, feedback
├── utils/
│   └── sitemapGenerator.js   # Puppeteer + Cheerio crawl → sitemap XML string
├── views/                    # EJS templates
│   ├── index.ejs             # main page: URL form, preview, copy/download
│   ├── guide.ejs · faq.ejs · contact.ejs · 404.ejs
│   └── partials/header.ejs
├── public/                   # static assets (styles.css, favicon, site-verification files, sample sitemap.xml)
├── package.json
└── .gitignore
```

## Roadmap

- [ ] Recursive multi-page crawling (follow discovered links to map the whole site, not just the entry page)
- [ ] Add automated tests (the `test` script is currently a placeholder)
- [ ] Make `lastmod` / `changefreq` / `priority` configurable instead of hard-coded (`changefreq=daily`, `priority=0.8`)
- [ ] Add crawl limits / politeness controls (max URLs, depth, robots.txt respect) and clearer error handling for unreachable sites
