// sitemap XML 조립. 크롤러(Puppeteer)와 떼어 두어 브라우저 없이 테스트한다.

const XML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };

// sitemap 프로토콜은 <loc> 안의 &, <, >, ", ' 를 엔티티로 바꾸라고 요구한다.
// 안 바꾸면 ?a=1&b=2 같은 URL 하나로 XML 전체가 깨진다.
export const escapeXml = (s) => String(s).replace(/[&<>"']/g, (ch) => XML_ESCAPES[ch]);

// 경로 깊이에 따라 changefreq / priority 결정
export const getUrlMeta = (url) => {
  const depth = new URL(url).pathname
    .replace(/\/$/, "")
    .split("/")
    .filter(Boolean).length;
  if (depth === 0) return { changefreq: "daily", priority: "1.0" };
  if (depth === 1) return { changefreq: "weekly", priority: "0.8" };
  if (depth === 2) return { changefreq: "monthly", priority: "0.6" };
  return { changefreq: "yearly", priority: "0.4" };
};

export const buildSitemapXml = (urls, today = new Date().toISOString().split("T")[0]) => {
  let xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`;
  for (const link of urls) {
    const { changefreq, priority } = getUrlMeta(link);
    xml +=
      `\n  <url>` +
      `\n    <loc>${escapeXml(link)}</loc>` +
      `\n    <lastmod>${today}</lastmod>` +
      `\n    <changefreq>${changefreq}</changefreq>` +
      `\n    <priority>${priority}</priority>` +
      `\n  </url>`;
  }
  return xml + `\n</urlset>`;
};

// 페이지가 아닌 파일. 열면 다운로드로 빠져 페이지 시간 상한(15초)만 쓰고 끝나므로 넣지 않는다.
const NON_PAGE_EXT = /\.(xml|rss|atom|json|txt|pdf|zip|gz|tar|rar|7z|exe|dmg|apk|jpe?g|png|gif|svg|webp|avif|ico|bmp|mp[34]|webm|mov|avi|wav|ogg|css|js|mjs|map|woff2?|ttf|eot)$/i;

// sitemap 프로토콜의 URL 길이 상한
const MAX_LINK_LENGTH = 2048;

// 같은 사이트 링크만 남기고 쿼리, 해시를 뗀다. 같은 사이트가 아니면 null.
// pageUrl 은 링크가 들어 있던 페이지의 실제 URL(상대 경로 기준점)이다.
export const normalizeSameSiteLink = (href, pageUrl, siteHostname) => {
  if (!href || href.length > MAX_LINK_LENGTH) return null;
  let u;
  try {
    u = new URL(href.trim(), pageUrl);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.hostname !== siteHostname) return null;
  if (u.username || u.password) return null;
  if (NON_PAGE_EXT.test(u.pathname)) return null;
  const out = u.origin + u.pathname;
  return out.length > MAX_LINK_LENGTH ? null : out;
};
