import * as cheerio from "cheerio";
import puppeteer from "puppeteer";

// 경로 깊이에 따라 changefreq / priority 결정
const getUrlMeta = (url, baseURL) => {
  const depth = new URL(url).pathname
    .replace(/\/$/, "")
    .split("/")
    .filter(Boolean).length;
  if (depth === 0) return { changefreq: "daily", priority: "1.0" };
  if (depth === 1) return { changefreq: "weekly", priority: "0.8" };
  if (depth === 2) return { changefreq: "monthly", priority: "0.6" };
  return { changefreq: "yearly", priority: "0.4" };
};

// BFS 깊이 크롤링.
// onProgress({ found, current }) 콜백으로 실시간 진행 상황 알림.
export const generateSitemapXML = async (
  startUrl,
  { maxDepth = 2, onProgress = null } = {}
) => {
  let browser;
  try {
    browser = await puppeteer.launch({
      args: ["--no-sandbox", "--disable-setuid-sandbox"],
    });

    const baseURL = new URL(startUrl);
    const visited = new Set();
    const queue = [{ url: startUrl, depth: 0 }];

    while (queue.length > 0) {
      const { url: currentUrl, depth } = queue.shift();
      if (visited.has(currentUrl)) continue;
      visited.add(currentUrl);

      onProgress?.({ found: visited.size, current: currentUrl });

      if (depth >= maxDepth) continue;

      const page = await browser.newPage();
      try {
        await page.goto(currentUrl, {
          waitUntil: "networkidle2",
          timeout: 15000,
        });
        const html = await page.content();
        const $ = cheerio.load(html);

        $("a[href]").each((_, el) => {
          let link = $(el).attr("href")?.trim();
          if (!link) return;
          try {
            if (!link.startsWith("http")) {
              link = new URL(link, baseURL).href;
            }
            const linkURL = new URL(link);
            // 쿼리/해시 제거 후 정규화
            const normalized = linkURL.origin + linkURL.pathname;
            if (
              linkURL.hostname === baseURL.hostname &&
              !visited.has(normalized)
            ) {
              queue.push({ url: normalized, depth: depth + 1 });
            }
          } catch {
            // 파싱 불가 링크 무시
          }
        });
      } catch (e) {
        console.warn(`페이지 로드 스킵: ${currentUrl} — ${e.message}`);
      } finally {
        await page.close();
      }
    }

    if (visited.size === 0)
      throw new Error("수집할 링크가 없습니다. 페이지를 확인해주세요.");

    const today = new Date().toISOString().split("T")[0];
    let sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`;
    for (const link of visited) {
      const { changefreq, priority } = getUrlMeta(link, baseURL);
      sitemap +=
        `\n  <url>` +
        `\n    <loc>${link}</loc>` +
        `\n    <lastmod>${today}</lastmod>` +
        `\n    <changefreq>${changefreq}</changefreq>` +
        `\n    <priority>${priority}</priority>` +
        `\n  </url>`;
    }
    sitemap += `\n</urlset>`;

    return { sitemap, count: visited.size };
  } finally {
    if (browser) await browser.close();
  }
};
