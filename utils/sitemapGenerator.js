import * as cheerio from "cheerio";
import puppeteer from "puppeteer";

export const generateSitemapXML = async (url) => {
  // browser를 바깥 스코프에 두고 finally에서 반드시 close → goto 실패 시에도
  // Chromium 프로세스가 남지 않도록(리소스 누수 방지) 한다.
  let browser;
  try {
    // Puppeteer로 HTML 데이터 수집
    browser = await puppeteer.launch();
    const page = await browser.newPage();
    try {
      await page.goto(url, { waitUntil: "networkidle2" });
    } catch (error) {
      console.error("URL 로드 실패:", error.message);
      throw new Error(
        "URL을 로드하는 중 문제가 발생했습니다. 유효한 URL인지 확인해주세요."
      );
    }
    const html = await page.content();

    // HTML 파싱
    const $ = cheerio.load(html);
    const baseURL = new URL(url);
    const visited = new Set();

    $("a[href]").each((_, element) => {
      let link = $(element).attr("href")?.trim();
      if (!link) return;

      if (link.startsWith("/") || !link.startsWith("http")) {
        link = new URL(link, baseURL).href;
      }

      const linkURL = new URL(link);
      if (linkURL.hostname === baseURL.hostname && !visited.has(link)) {
        visited.add(link);
      }
    });

    if (visited.size === 0) {
      throw new Error("수집할 링크가 없습니다. 페이지를 확인해주세요.");
    }

    // 사이트맵 생성
    let sitemap = `<?xml version="1.0" encoding="UTF-8"?>
      <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`;
    visited.forEach((link) => {
      sitemap += `
      <url>
        <loc>${link}</loc>
        <lastmod>${new Date().toISOString().split("T")[0]}</lastmod>
        <changefreq>daily</changefreq>
        <priority>0.8</priority>
      </url>`;
    });
    sitemap += `</urlset>`;

    return { sitemap };
  } finally {
    // 정상/예외 어느 경로든 브라우저 정리
    if (browser) await browser.close();
  }
};
