import puppeteer from "puppeteer";
import { startEgressProxy } from "./egressProxy.js";
import { UserFacingError } from "./ssrfGuard.js";
import { buildSitemapXml, normalizeSameSiteLink } from "./sitemapXml.js";

// 크롤 한 번의 상한. 공개 서버에서 요청 하나가 자원을 다 쓰지 못하게 한다.
export const CRAWL_LIMITS = {
  maxPages: 50, // 실제로 여는 페이지 수
  maxUrls: 500, // sitemap 에 넣는 URL 수
  timeBudgetMs: 90000, // 크롤 전체 시간
  pageTimeoutMs: 15000, // 페이지 하나 로드 시간
};

// 링크 수집에 필요 없는 자원은 받지 않는다(대역폭, 메모리 절약).
const SKIPPED_RESOURCE_TYPES = new Set(["image", "media", "font"]);

// 페이지 HTML 상한(문자 수). 이보다 크면 링크를 뽑지 않는다(메모리 보호).
const MAX_HTML_CHARS = 5_000_000;
const MAX_ANCHORS_PER_PAGE = 5_000; // 한 페이지에서 읽는 링크 수 상한

const portOf = (u) => Number(u.port || (u.protocol === "https:" ? 443 : 80));

// BFS 깊이 크롤링.
// onProgress({ found, current }) 콜백으로 실시간 진행 상황 알림.
// signal 이 abort 되면(클라이언트 연결 끊김) 바로 멈춘다.
export const generateSitemapXML = async (
  startUrl,
  { maxDepth = 2, onProgress = null, signal = null, limits = {} } = {}
) => {
  const lim = { ...CRAWL_LIMITS, ...limits };
  const deadline = Date.now() + lim.timeBudgetMs;
  const start = new URL(startUrl);
  let siteHostname = start.hostname;

  const proxy = await startEgressProxy({ allowedPorts: [80, 443, portOf(start)] });
  let browser;
  let stopped = false; // 시간 초과나 취소로 브라우저를 강제로 닫았는가
  const stop = () => {
    stopped = true;
    if (browser) browser.close().catch(() => {});
  };
  // goto 밖(DOM 직렬화, 페이지 닫기 등)에서 멈춰도 상한 안에 끝나게 브라우저째 닫는다.
  const hardStop = setTimeout(stop, lim.timeBudgetMs + lim.pageTimeoutMs);
  signal?.addEventListener("abort", stop, { once: true });

  try {
    browser = await puppeteer.launch({
      args: [
        // Render 같은 컨테이너는 user namespace 가 없어 Chrome 샌드박스가 안 뜬다.
        // 대신 모든 네트워크를 아래 프록시로 보내 내부망 접근을 막는다.
        "--no-sandbox",
        "--disable-setuid-sandbox",
        `--proxy-server=http://127.0.0.1:${proxy.port}`,
        "--proxy-bypass-list=<-loopback>", // localhost 도 프록시를 거치게 한다
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
      ],
    });
    if (stopped || signal?.aborted) throw new UserFacingError("요청이 취소되었습니다.");

    const startKey = start.origin + start.pathname;
    const visited = new Set(); // sitemap 에 들어갈 URL
    const seen = new Set([startKey]); // 큐에 넣은 적 있는 URL(중복 적재 방지)
    // 첫 페이지는 쿼리까지 붙은 원래 주소로 연다(쿼리에 따라 내용이 바뀌는 사이트).
    const queue = [{ url: startKey, open: start.href, depth: 0 }];
    let pagesLoaded = 0;
    let truncated = false;

    while (queue.length > 0) {
      if (signal?.aborted) throw new UserFacingError("요청이 취소되었습니다.");
      const { url: currentUrl, open, depth } = queue.shift();
      if (visited.has(currentUrl)) continue;
      visited.add(currentUrl);

      onProgress?.({ found: visited.size, current: currentUrl });

      if (depth >= maxDepth) continue;
      const remaining = deadline - Date.now();
      if (stopped || pagesLoaded >= lim.maxPages || remaining <= 0) {
        truncated = true;
        continue; // 더 열지 않고, 이미 찾은 URL 만 sitemap 에 넣는다
      }
      pagesLoaded += 1;

      let page;
      try {
        page = await browser.newPage();
        await page.setRequestInterception(true);
        page.on("request", (req) => {
          const scheme = req.url().split(":", 1)[0].toLowerCase();
          if (!["http", "https", "data", "blob"].includes(scheme)) return req.abort();
          if (SKIPPED_RESOURCE_TYPES.has(req.resourceType())) return req.abort();
          return req.continue();
        });

        // 문서 응답은 domcontentloaded 로 확실히 받고, JS 가 링크를 그릴 시간은 따로 준다.
        // networkidle2 로만 기다리면 요청이 끊이지 않는 사이트에서 시간 초과로 페이지를 통째로 잃는다.
        const pageTimeout = Math.min(lim.pageTimeoutMs, Math.max(remaining, 1000));
        const response = await page.goto(open || currentUrl, {
          waitUntil: "domcontentloaded",
          timeout: pageTimeout,
        });
        if (!response) throw new Error("no response");
        await page
          .waitForNetworkIdle({ idleTime: 500, timeout: Math.min(5000, pageTimeout) })
          .catch(() => {}); // 조용해지지 않아도 지금까지 그려진 DOM 으로 진행

        // 리다이렉트된 뒤의 실제 주소를 상대 링크의 기준으로 쓴다.
        // 오류 페이지(chrome-error://, 프록시 403 포함)나 4xx/5xx 는 sitemap 에서 뺀다.
        const finalUrl = new URL(page.url());
        if (!/^https?:$/.test(finalUrl.protocol) || response.status() >= 400) {
          throw new Error(`HTTP ${response.status()}`);
        }
        if (depth === 0 && finalUrl.hostname !== siteHostname) {
          // example.com -> www.example.com 처럼 시작 주소가 옮겨 간 경우만 따라간다.
          // sitemap 에는 옮겨 간 주소를 넣는다(한 sitemap 안에 호스트가 섞이지 않게).
          siteHostname = finalUrl.hostname;
          const finalKey = finalUrl.origin + finalUrl.pathname;
          visited.delete(currentUrl);
          visited.add(finalKey);
          seen.add(finalKey);
        }
        if (finalUrl.hostname !== siteHostname) {
          throw new Error("redirected off-site"); // 다른 사이트로 빠진 페이지
        }

        const html = await page.content();
        if (html.length > MAX_HTML_CHARS) throw new Error("page too large");
        // 링크는 Chrome 이 이미 만든 DOM 에서 읽는다. 전에는 HTML 을 cheerio 로 한 번 더
        // 파싱했는데, 그 하위 패키지(domutils, parse5, css-what)에 깊게 중첩된 문서로
        // 멈추게 하는 취약점이 남아 있었고 cheerio 최신판도 고친 판을 받지 못한다.
        // 페이지가 값을 꾸며 낼 수는 있지만 아래 같은 사이트 검사와 프록시를 그대로 거친다.
        const hrefs = await page.$$eval("a[href]", (anchors, max) =>
          anchors.slice(0, max).map((a) => String(a.getAttribute("href") ?? "")),
          MAX_ANCHORS_PER_PAGE,
        );
        for (const href of Array.isArray(hrefs) ? hrefs : []) {
          if (typeof href !== "string") continue;
          const normalized = normalizeSameSiteLink(href, finalUrl.href, siteHostname);
          if (!normalized || seen.has(normalized)) continue;
          if (seen.size >= lim.maxUrls) {
            truncated = true;
            break;
          }
          seen.add(normalized);
          queue.push({ url: normalized, depth: depth + 1 });
        }
      } catch (e) {
        if (signal?.aborted) throw new UserFacingError("요청이 취소되었습니다.");
        if (depth === 0) {
          throw new UserFacingError("시작 페이지를 불러오지 못했습니다. 주소를 확인해주세요.");
        }
        // 열지 못한 페이지(오류, 시간 초과, 다른 사이트로 이동)는 sitemap 에 넣지 않는다.
        visited.delete(currentUrl);
        console.warn(`페이지 로드 스킵: ${currentUrl} (${e.message})`);
      } finally {
        if (page) await page.close().catch(() => {});
      }
    }

    return { sitemap: buildSitemapXml(visited), count: visited.size, truncated };
  } finally {
    clearTimeout(hardStop);
    signal?.removeEventListener("abort", stop);
    if (browser) await browser.close().catch(() => {});
    await proxy.close();
  }
};
