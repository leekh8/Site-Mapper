import { test } from "node:test";
import assert from "node:assert/strict";
import http from "http";
import net from "net";
import { startEgressProxy } from "../utils/egressProxy.js";
import { resolvePublicAddress } from "../utils/ssrfGuard.js";

// 프록시에 CONNECT 를 보내고 상태 줄을 읽는다.
const connectStatus = (proxyPort, target) =>
  new Promise((resolve, reject) => {
    const s = net.connect(proxyPort, "127.0.0.1", () => {
      s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
    });
    s.once("data", (buf) => {
      resolve(buf.toString().split("\r\n")[0]);
      s.destroy();
    });
    s.on("error", reject);
  });

// 프록시를 거쳐 평문 HTTP GET 을 보낸다.
const proxiedGet = (proxyPort, url) =>
  new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port: proxyPort, method: "GET", path: url, headers: { host: new URL(url).host } },
      (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode, body }));
      }
    );
    req.on("error", reject);
    req.end();
  });

test("기본 검사로는 loopback, 메타데이터 주소로 CONNECT 할 수 없다", async () => {
  const proxy = await startEgressProxy();
  try {
    assert.match(await connectStatus(proxy.port, "127.0.0.1:443"), /403/);
    assert.match(await connectStatus(proxy.port, "169.254.169.254:80"), /403/);
    assert.match(await connectStatus(proxy.port, "[::1]:443"), /403/);
    assert.match(await connectStatus(proxy.port, "localhost:443"), /403/);
    assert.equal(proxy.blocked(), 4);
  } finally {
    await proxy.close();
  }
});

test("허용 포트가 아니면 막는다", async () => {
  const proxy = await startEgressProxy({ resolve: async () => ({ address: "127.0.0.1", family: 4 }) });
  try {
    assert.match(await connectStatus(proxy.port, "example.com:22"), /403/);
  } finally {
    await proxy.close();
  }
});

test("평문 HTTP 도 내부 주소면 403", async () => {
  const proxy = await startEgressProxy({ resolve: resolvePublicAddress });
  try {
    const r = await proxiedGet(proxy.port, "http://127.0.0.1/");
    assert.equal(r.status, 403);
  } finally {
    await proxy.close();
  }
});

test("검사를 통과한 주소로만 연결한다(재해석하지 않는다)", async () => {
  // 로컬 서버를 '공인 IP' 로 가정하는 resolve 를 끼워, 프록시가 그 주소로 붙는지 본다.
  const origin = http.createServer((req, res) => res.end(`ok ${req.headers.host}`));
  await new Promise((r) => origin.listen(0, "127.0.0.1", r));
  const port = origin.address().port;
  let asked = null;
  const proxy = await startEgressProxy({
    allowedPorts: [port],
    resolve: async (host) => {
      asked = host;
      return { address: "127.0.0.1", family: 4 };
    },
  });
  try {
    const r = await proxiedGet(proxy.port, `http://site.invalid:${port}/`);
    assert.equal(r.status, 200);
    assert.equal(r.body, `ok site.invalid:${port}`);
    assert.equal(asked, "site.invalid");
    assert.match(await connectStatus(proxy.port, `site.invalid:${port}`), /200/);
  } finally {
    await proxy.close();
    await new Promise((r) => origin.close(r));
  }
});
