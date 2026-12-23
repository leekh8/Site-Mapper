import { test } from "node:test";
import assert from "node:assert/strict";
import { createRateLimiter, createConcurrencyGate, normalizeInputUrl, positiveInt } from "../utils/limits.js";

test("창 안에서 max 회를 넘으면 막고, 창이 지나면 풀린다", () => {
  let t = 0;
  const rl = createRateLimiter({ windowMs: 1000, max: 2, now: () => t });
  assert.equal(rl.take("a").ok, true);
  assert.equal(rl.take("a").ok, true);
  const third = rl.take("a");
  assert.equal(third.ok, false);
  assert.equal(third.retryAfterSec, 1);
  assert.equal(rl.take("b").ok, true); // 다른 IP 는 따로 센다
  t = 1000;
  assert.equal(rl.take("a").ok, true);
});

test("동시 실행 상한", () => {
  const g = createConcurrencyGate(1);
  assert.equal(g.tryEnter(), true);
  assert.equal(g.tryEnter(), false);
  g.leave();
  assert.equal(g.tryEnter(), true);
});

test("입력 URL 정리", () => {
  assert.equal(normalizeInputUrl("example.com"), "https://example.com/");
  assert.equal(normalizeInputUrl(" http://example.com/a?b=1 "), "http://example.com/a?b=1");
  assert.equal(normalizeInputUrl("javascript:alert(1)"), null);
  assert.equal(normalizeInputUrl("ftp://example.com"), null);
  assert.equal(normalizeInputUrl("intranet"), null);
  assert.equal(normalizeInputUrl(""), null);
  assert.equal(normalizeInputUrl({ a: "1" }), null); // ?url[a]=1
  assert.equal(normalizeInputUrl(["example.com"]), null); // ?url=a&url=b
  assert.equal(normalizeInputUrl("a".repeat(3000) + ".com"), null);
});

test("예전 정규식을 멈추게 하던 입력도 바로 끝난다(ReDoS 회귀)", () => {
  const start = Date.now();
  normalizeInputUrl("a".repeat(5000) + "!");
  normalizeInputUrl("a".repeat(30) + "!");
  assert.ok(Date.now() - start < 200);
});

test("환경변수 숫자는 잘못되면 기본값", () => {
  assert.equal(positiveInt("5", 2), 5);
  assert.equal(positiveInt("abc", 2), 2);
  assert.equal(positiveInt("0", 2), 2);
  assert.equal(positiveInt(undefined, 2), 2);
});
