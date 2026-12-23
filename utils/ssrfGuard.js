import dns from "dns/promises";
import net from "net";

// SSRF 방지용 차단 대역 판정.
// 크롤러가 서버 내부망, loopback, 클라우드 메타데이터(169.254.169.254) 등으로
// 요청을 보내지 못하도록, 대상 호스트가 가리키는 IP가 사설/내부/특수 대역이면 막는다.
// 외부 의존성 없이 Node 표준 모듈(dns, net)만 사용한다.

// 사용자에게 그대로 보여 줘도 되는 오류. 그 밖의 오류는 일반 문구로 바꿔 내보낸다.
export class UserFacingError extends Error {}

const isBlockedIPv4 = (ip) => {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true; // 형식 불명은 보수적으로 차단
  }
  const [a, b, c] = p;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 사설
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local(메타데이터)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 사설
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 사설
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF 예약
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 문서용
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 벤치마크
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 문서용
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 문서용
  if (a >= 224) return true; // 224.0.0.0/4 멀티캐스트, 240.0.0.0/4 예약, 브로드캐스트
  return false;
};

// IPv6 문자열을 16비트 값 8개로 펼친다. 실패하면 null.
const expandIPv6 = (ip) => {
  let v = ip.toLowerCase().split("%")[0]; // zone id 제거
  // 끝에 점 표기 IPv4가 붙은 형태(::ffff:1.2.3.4)는 hex 두 칸으로 바꾼다.
  const v4tail = v.match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (v4tail) {
    const q = v4tail[1].split(".").map(Number);
    if (q.some((n) => n > 255)) return null;
    const hi = ((q[0] << 8) | q[1]).toString(16);
    const lo = ((q[2] << 8) | q[3]).toString(16);
    v = v.slice(0, -v4tail[1].length) + `${hi}:${lo}`;
  }
  const halves = v.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0) return null;
  const parts = [...head, ...Array(fill).fill("0"), ...tail];
  if (parts.length !== 8) return null;
  const nums = parts.map((h) => (/^[0-9a-f]{1,4}$/.test(h) ? parseInt(h, 16) : NaN));
  return nums.some(Number.isNaN) ? null : nums;
};

const v4FromHextets = (hi, lo) =>
  `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;

const isBlockedIPv6 = (ip) => {
  const h = expandIPv6(ip);
  if (!h) return true; // 형식 불명은 차단
  const allZero = (from, to) => h.slice(from, to).every((x) => x === 0);

  if (allZero(0, 8)) return true; // :: unspecified
  if (allZero(0, 7) && h[7] === 1) return true; // ::1 loopback
  if ((h[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((h[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local(폐기)
  if ((h[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((h[0] & 0xff00) === 0xff00) return true; // ff00::/8 멀티캐스트
  if (h[0] === 0x2001 && h[1] === 0x0db8) return true; // 2001:db8::/32 문서용

  // IPv4를 품은 형식은 안의 IPv4로 다시 판정한다(매핑 우회 차단).
  // ::ffff:a.b.c.d (IPv4-mapped), ::a.b.c.d (IPv4-compatible)
  if (allZero(0, 5) && (h[5] === 0xffff || h[5] === 0)) {
    return isBlockedIPv4(v4FromHextets(h[6], h[7]));
  }
  // 64:ff9b::/96 NAT64
  if (h[0] === 0x64 && h[1] === 0xff9b && allZero(2, 6)) {
    return isBlockedIPv4(v4FromHextets(h[6], h[7]));
  }
  // 2002::/16 6to4 는 두, 세 번째 칸에 IPv4를 담는다
  if (h[0] === 0x2002) {
    return isBlockedIPv4(v4FromHextets(h[1], h[2]));
  }
  return false;
};

export const isBlockedAddress = (ip) => {
  const family = net.isIP(ip);
  if (family === 4) return isBlockedIPv4(ip);
  if (family === 6) return isBlockedIPv6(ip);
  return true; // 파싱 불가 주소는 차단
};

// 호스트 이름(또는 IP 리터럴)을 해석해 모든 주소가 공인 대역인지 확인하고,
// 실제로 연결할 주소 하나를 돌려준다. 하나라도 내부 대역이면 throw 한다.
// 돌려준 주소로 바로 연결해야 DNS rebinding(검사 뒤 다른 IP로 바뀌는 것)을 막는다.
export const resolvePublicAddress = async (hostname, lookup = dns.lookup) => {
  const host = String(hostname).replace(/^\[|\]$/g, ""); // IPv6 리터럴 대괄호 제거

  if (host === "localhost" || host.endsWith(".localhost")) {
    throw new UserFacingError("내부 주소(localhost)는 크롤링할 수 없습니다.");
  }

  if (net.isIP(host)) {
    if (isBlockedAddress(host)) {
      throw new UserFacingError("내부/사설 IP는 크롤링할 수 없습니다.");
    }
    return { address: host, family: net.isIP(host) };
  }

  let addresses;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new UserFacingError("도메인을 확인할 수 없습니다.");
  }
  if (!addresses || !addresses.length) {
    throw new UserFacingError("도메인을 확인할 수 없습니다.");
  }
  for (const { address } of addresses) {
    if (isBlockedAddress(address)) {
      throw new UserFacingError("내부/사설 주소로 연결되는 도메인은 크롤링할 수 없습니다.");
    }
  }
  // 서버에 IPv6 경로가 없는 경우가 많아(Render 등) 검사를 통과한 주소 중 IPv4 를 먼저 쓴다.
  return addresses.find((x) => x.family === 4) || addresses[0];
};

// 대상 URL이 공인(외부) 호스트를 가리키는지 검증한다.
// 내부/사설/loopback이면 사용자 친화 메시지와 함께 throw 한다.
export const assertPublicUrl = async (rawUrl, lookup) => {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new UserFacingError("올바른 URL 형식이 아닙니다.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new UserFacingError("http/https 주소만 허용됩니다.");
  }
  if (parsed.username || parsed.password) {
    throw new UserFacingError("계정 정보가 들어간 URL은 사용할 수 없습니다.");
  }

  await resolvePublicAddress(parsed.hostname, lookup);
};
