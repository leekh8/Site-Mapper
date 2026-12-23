import { test } from "node:test";
import assert from "node:assert/strict";
import { isBlockedAddress, assertPublicUrl, resolvePublicAddress } from "../utils/ssrfGuard.js";

test("내부, 특수 IPv4 대역은 막는다", () => {
  for (const ip of [
    "0.0.0.0", "10.1.2.3", "127.0.0.1", "169.254.169.254", "172.16.0.1", "172.31.255.255",
    "192.168.0.1", "100.64.0.1", "192.0.0.8", "198.18.0.1", "224.0.0.1", "255.255.255.255",
  ]) {
    assert.equal(isBlockedAddress(ip), true, ip);
  }
});

test("공인 IPv4 는 통과", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "93.184.216.34"]) {
    assert.equal(isBlockedAddress(ip), false, ip);
  }
});

test("IPv6 loopback, link-local, ULA, IPv4 내장 형식을 막는다", () => {
  for (const ip of [
    "::1", "::", "fe80::1", "fd00::1", "fc00::1", "ff02::1",
    "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:a9fe:a9fe", "::127.0.0.1",
    "64:ff9b::a9fe:a9fe", "2002:7f00:1::1", "0:0:0:0:0:0:0:1",
  ]) {
    assert.equal(isBlockedAddress(ip), true, ip);
  }
});

test("공인 IPv6 는 통과", () => {
  for (const ip of ["2606:4700:4700::1111", "2001:4860:4860::8888", "::ffff:8.8.8.8"]) {
    assert.equal(isBlockedAddress(ip), false, ip);
  }
});

test("URL 형식, 스킴, 계정 정보를 검사한다", async () => {
  await assert.rejects(assertPublicUrl("file:///etc/passwd"));
  await assert.rejects(assertPublicUrl("ftp://example.com/"));
  await assert.rejects(assertPublicUrl("http://user:pw@example.com/"));
  await assert.rejects(assertPublicUrl("http://localhost:3000/"));
  await assert.rejects(assertPublicUrl("http://127.0.0.1/"));
  await assert.rejects(assertPublicUrl("http://[::1]/"));
  // WHATWG URL 은 10진수, 16진수 IPv4 를 점 표기로 바꾼다. 바뀐 뒤 판정되는지 본다.
  await assert.rejects(assertPublicUrl("http://2130706433/"));
  await assert.rejects(assertPublicUrl("http://0x7f.1/"));
});

test("도메인이 내부 IP 를 하나라도 가리키면 막는다", async () => {
  const fakeLookup = async () => [
    { address: "93.184.216.34", family: 4 },
    { address: "10.0.0.5", family: 4 },
  ];
  await assert.rejects(resolvePublicAddress("rebind.example", fakeLookup));
  const ok = await resolvePublicAddress("ok.example", async () => [{ address: "8.8.8.8", family: 4 }]);
  assert.equal(ok.address, "8.8.8.8");
});
