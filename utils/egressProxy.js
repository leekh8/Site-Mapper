import http from "http";
import net from "net";
import { resolvePublicAddress } from "./ssrfGuard.js";

// 헤드리스 Chrome 의 모든 HTTP/HTTPS/WebSocket 연결을 이 프록시로 보낸다.
// 프록시가 직접 DNS 를 해석하고, 공인 대역으로 확인된 바로 그 IP 로 연결한다.
// 그래서 다음 경로가 모두 막힌다.
//   - 리다이렉트, iframe, fetch, 이미지 등으로 내부 주소에 접근
//   - DNS rebinding(검사 때는 공인 IP, Chrome 이 연결할 때는 내부 IP)
// 외부 의존성 없이 Node 표준 모듈만 쓴다.

const DEFAULT_ALLOWED_PORTS = new Set([80, 443]);
const IDLE_TIMEOUT_MS = 20000;

const parsePort = (value, fallback) => {
  const n = Number(value || fallback);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : null;
};

// CONNECT 대상("host:port", "[v6]:port")을 나눈다.
const splitHostPort = (target) => {
  const m = /^\[([^\]]+)\]:(\d+)$/.exec(target) || /^([^:]+):(\d+)$/.exec(target);
  if (!m) return null;
  const port = parsePort(m[2]);
  return port ? { host: m[1], port } : null;
};

/**
 * @param {object} [opts]
 * @param {Iterable<number>} [opts.allowedPorts] 연결을 허용할 포트(기본 80, 443)
 * @param {Function} [opts.resolve] (host) => Promise<{address, family}>. 테스트에서 바꿔 끼운다.
 * @returns {Promise<{port:number, close:() => Promise<void>, blocked:() => number}>}
 */
export const startEgressProxy = async ({
  allowedPorts = DEFAULT_ALLOWED_PORTS,
  resolve = resolvePublicAddress,
} = {}) => {
  const ports = new Set(allowedPorts);
  const sockets = new Set();
  let blockedCount = 0;
  let closing = false;

  const check = async (host, port) => {
    if (closing) throw new Error("proxy closing");
    if (!ports.has(port)) throw new Error("port not allowed");
    const resolved = await resolve(host);
    // DNS 를 기다리는 사이 크롤이 끝났으면 새 연결을 만들지 않는다.
    if (closing) throw new Error("proxy closing");
    return resolved;
  };

  const server = http.createServer(async (req, res) => {
    // 평문 HTTP: 프록시 요청은 절대 URL 로 온다.
    let target;
    try {
      target = new URL(req.url);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (target.protocol !== "http:") {
      res.writeHead(400).end();
      return;
    }
    const port = parsePort(target.port, 80);
    let resolved;
    try {
      resolved = await check(target.hostname, port);
    } catch {
      blockedCount += 1;
      res.writeHead(403).end();
      return;
    }
    const headers = { ...req.headers };
    delete headers["proxy-connection"];
    delete headers["proxy-authorization"];
    const upstream = http.request(
      {
        host: target.hostname,
        port,
        method: req.method,
        path: target.pathname + target.search,
        headers,
        // 검사를 통과한 주소로만 연결한다(재해석 금지).
        // Node 20 이상은 autoSelectFamily 때문에 { all: true } 로 부르기도 한다.
        lookup: (_h, opts, cb) =>
          opts && opts.all
            ? cb(null, [{ address: resolved.address, family: resolved.family }])
            : cb(null, resolved.address, resolved.family),
        timeout: IDLE_TIMEOUT_MS,
      },
      (up) => {
        res.writeHead(up.statusCode || 502, up.headers);
        up.pipe(res);
      }
    );
    // 프록시를 닫을 때 같이 끊도록 upstream 소켓도 추적한다.
    upstream.on("socket", (s) => {
      sockets.add(s);
      s.on("close", () => sockets.delete(s));
    });
    upstream.on("timeout", () => upstream.destroy());
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    // Chrome 쪽이 먼저 끊으면 upstream 도 끊는다.
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  });

  server.on("connect", async (req, clientSocket, head) => {
    sockets.add(clientSocket);
    clientSocket.on("close", () => sockets.delete(clientSocket));
    clientSocket.on("error", () => clientSocket.destroy());

    const target = splitHostPort(req.url || "");
    let resolved;
    try {
      if (!target) throw new Error("bad target");
      resolved = await check(target.host, target.port);
    } catch {
      blockedCount += 1;
      clientSocket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }

    const upstream = net.connect({ host: resolved.address, port: target.port });
    sockets.add(upstream);
    upstream.on("close", () => sockets.delete(upstream));
    upstream.setTimeout(IDLE_TIMEOUT_MS, () => upstream.destroy());
    clientSocket.setTimeout(IDLE_TIMEOUT_MS, () => clientSocket.destroy());
    upstream.on("connect", () => {
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head && head.length) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on("error", () => {
      if (clientSocket.writable) clientSocket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    });
    clientSocket.on("close", () => upstream.destroy());
  });

  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });

  await new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", ok);
  });

  return {
    port: server.address().port,
    blocked: () => blockedCount,
    close: () =>
      new Promise((ok) => {
        closing = true;
        for (const s of sockets) s.destroy();
        server.close(() => ok());
      }),
  };
};
