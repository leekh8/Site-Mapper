import dns from "dns/promises";
import net from "net";

// SSRF 방지용 차단 대역 판정.
// 크롤러가 서버 내부망·loopback·클라우드 메타데이터(169.254.169.254) 등으로
// 요청을 보내지 못하도록, 대상 호스트가 가리키는 IP가 사설/내부 대역이면 막는다.
// 외부 의존성 없이 Node 표준 모듈(dns, net)만 사용한다.

const isBlockedIPv4 = (ip) => {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true; // 형식 불명은 보수적으로 차단
  }
  const [a, b] = p;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 사설
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local(메타데이터 169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 사설
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 사설
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  return false;
};

const isBlockedIPv6 = (ip) => {
  const v = ip.toLowerCase().split("%")[0]; // zone id 제거
  if (v === "::1" || v === "::") return true; // loopback / unspecified
  if (v.startsWith("fe80")) return true; // fe80::/10 link-local
  if (v.startsWith("fc") || v.startsWith("fd")) return true; // fc00::/7 ULA
  // IPv4-mapped(::ffff:x.x.x.x). URL이 ::ffff:7f00:1처럼 hex로 압축하기도 하므로
  // 점 표기와 hex 표기 둘 다 내장 IPv4로 환원해 검사한다(매핑 우회 차단).
  if (v.startsWith("::ffff:")) {
    const rest = v.slice(7);
    if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(rest)) {
      return isBlockedIPv4(rest);
    }
    const hx = rest.split(":");
    if (hx.length === 2) {
      const hi = parseInt(hx[0], 16);
      const lo = parseInt(hx[1], 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        const v4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
        return isBlockedIPv4(v4);
      }
    }
  }
  return false;
};

const isBlockedAddress = (ip) => {
  const family = net.isIP(ip);
  if (family === 4) return isBlockedIPv4(ip);
  if (family === 6) return isBlockedIPv6(ip);
  return true; // 파싱 불가 주소는 차단
};

// 대상 URL이 공인(외부) 호스트를 가리키는지 검증한다.
// 내부/사설/loopback이면 사용자 친화 메시지와 함께 throw 한다.
// 도메인은 실제 DNS 결과(모든 A/AAAA)를 검사해 DNS rebinding 류 우회도 차단한다.
export const assertPublicUrl = async (rawUrl) => {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("올바른 URL 형식이 아닙니다.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("http/https 주소만 허용됩니다.");
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, ""); // IPv6 리터럴 대괄호 제거

  if (host === "localhost" || host.endsWith(".localhost")) {
    throw new Error("내부 주소(localhost)는 크롤링할 수 없습니다.");
  }

  // 호스트가 곧 IP 리터럴인 경우 즉시 검사
  if (net.isIP(host)) {
    if (isBlockedAddress(host)) {
      throw new Error("내부/사설 IP는 크롤링할 수 없습니다.");
    }
    return;
  }

  // 도메인 → 실제 해석되는 모든 주소를 검사
  let addresses;
  try {
    addresses = await dns.lookup(host, { all: true });
  } catch {
    throw new Error("도메인을 확인할 수 없습니다.");
  }
  if (!addresses.length) {
    throw new Error("도메인을 확인할 수 없습니다.");
  }
  for (const { address } of addresses) {
    if (isBlockedAddress(address)) {
      throw new Error("내부/사설 주소로 연결되는 도메인은 크롤링할 수 없습니다.");
    }
  }
};
