// 요청 제한. 외부 패키지 없이 메모리에만 둔다(인스턴스 하나 전제).

// IP 별 고정 창 카운터. windowMs 동안 max 회까지 허용한다.
export const createRateLimiter = ({ windowMs, max, now = () => Date.now() }) => {
  const hits = new Map(); // key -> { count, resetAt }
  let lastSweep = 0;

  // 만료 항목 정리. 요청마다 전체를 돌지 않게 windowMs 에 한 번만 돈다.
  const sweep = (t) => {
    if (t - lastSweep < windowMs) return;
    lastSweep = t;
    for (const [k, v] of hits) if (v.resetAt <= t) hits.delete(k);
  };

  return {
    // 허용이면 { ok: true }, 초과면 { ok: false, retryAfterSec }
    take(key) {
      const t = now();
      if (hits.size > 10000) sweep(t); // 메모리가 끝없이 늘지 않게
      // 정리 뒤에도 너무 많으면(짧은 시간에 IP 가 대량으로 바뀌는 공격) 새 키는 거절한다.
      if (hits.size > 50000 && !hits.has(key)) return { ok: false, retryAfterSec: Math.ceil(windowMs / 1000) };
      let e = hits.get(key);
      if (!e || e.resetAt <= t) {
        e = { count: 0, resetAt: t + windowMs };
        hits.set(key, e);
      }
      if (e.count >= max) {
        return { ok: false, retryAfterSec: Math.ceil((e.resetAt - t) / 1000) };
      }
      e.count += 1;
      return { ok: true };
    },
  };
};

// 동시에 도는 작업 수 상한. 크롤마다 Chrome 을 하나씩 띄우므로 서버 메모리를 지킨다.
export const createConcurrencyGate = (max) => {
  let running = 0;
  return {
    tryEnter() {
      if (running >= max) return false;
      running += 1;
      return true;
    },
    leave() {
      running = Math.max(0, running - 1);
    },
    get running() {
      return running;
    },
  };
};

// 환경변수 숫자. 숫자가 아니거나 1 미만이면 기본값(NaN 이면 상한이 사라지는 것을 막는다).
export const positiveInt = (value, fallback) => {
  const n = Number.parseInt(value, 10);
  return Number.isInteger(n) && n >= 1 ? n : fallback;
};

const MAX_URL_LENGTH = 2048;

// 사용자가 넣은 주소를 http(s) 절대 URL 로 정리한다. 안 되면 null.
// 예전 정규식은 중첩 수량자 때문에 30자짜리 입력 하나로 이벤트 루프가 수 초 멈췄다(ReDoS).
export const normalizeInputUrl = (raw) => {
  if (typeof raw !== "string") return null; // ?url[a]=1 같은 객체, 배열은 받지 않는다
  let s = raw.trim();
  if (!s || s.length > MAX_URL_LENGTH) return null;
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(s)) s = `https://${s}`;
  let u;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  // 점 없는 호스트(intranet 같은 단일 레이블)는 받지 않는다. IPv6 리터럴은 예외.
  if (!u.hostname.includes(".") && !u.hostname.startsWith("[")) return null;
  return u.href;
};
