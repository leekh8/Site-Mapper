import { test } from "node:test";
import assert from "node:assert/strict";
import { escapeXml, buildSitemapXml, normalizeSameSiteLink } from "../utils/sitemapXml.js";

test("XML 특수문자를 엔티티로 바꾼다", () => {
  assert.equal(escapeXml(`a&b<c>"d'`), "a&amp;b&lt;c&gt;&quot;d&apos;");
});

test("sitemap 의 loc 는 escape 된다", () => {
  const xml = buildSitemapXml(["https://example.com/a&b"], "2026-01-01");
  assert.match(xml, /<loc>https:\/\/example\.com\/a&amp;b<\/loc>/);
  assert.match(xml, /<lastmod>2026-01-01<\/lastmod>/);
  assert.doesNotMatch(xml, /a&b/);
});

test("상대 링크는 링크가 있던 페이지 기준으로 푼다", () => {
  // 예전 코드는 시작 URL 기준으로 풀어서 /blog/post 가 /post 로 잘못 들어갔다.
  assert.equal(
    normalizeSameSiteLink("post-1", "https://example.com/blog/", "example.com"),
    "https://example.com/blog/post-1"
  );
});

test("다른 호스트, 비 http 스킴, 계정 정보 링크는 버린다", () => {
  const page = "https://example.com/";
  assert.equal(normalizeSameSiteLink("https://other.com/x", page, "example.com"), null);
  assert.equal(normalizeSameSiteLink("mailto:a@example.com", page, "example.com"), null);
  assert.equal(normalizeSameSiteLink("javascript:alert(1)", page, "example.com"), null);
  assert.equal(normalizeSameSiteLink("https://u:p@example.com/x", page, "example.com"), null);
});

test("쿼리와 해시를 뗀다", () => {
  assert.equal(
    normalizeSameSiteLink("/a?x=1#top", "https://example.com/", "example.com"),
    "https://example.com/a"
  );
});

test("페이지가 아닌 파일 링크는 버린다", () => {
  const page = "https://example.com/";
  assert.equal(normalizeSameSiteLink("/rss.xml", page, "example.com"), null);
  assert.equal(normalizeSameSiteLink("/a/b.PDF", page, "example.com"), null);
  assert.equal(normalizeSameSiteLink("/img/x.png?v=1", page, "example.com"), null);
  assert.equal(normalizeSameSiteLink("/post.html", page, "example.com"), "https://example.com/post.html");
});
