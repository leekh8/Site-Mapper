import express from "express";
import bodyParser from "body-parser";
import crypto from "crypto";
import { generateSitemapXML } from "./utils/sitemapGenerator.js";
import { assertPublicUrl, UserFacingError } from "./utils/ssrfGuard.js";
import { createRateLimiter, createConcurrencyGate, normalizeInputUrl, positiveInt } from "./utils/limits.js";
import path from "path";
import session from "express-session";
import dotenv from "dotenv";
import nodemailer from "nodemailer";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;
const isProd = process.env.NODE_ENV === "production";

// Render 등 프록시 뒤에서 req.ip 가 실제 클라이언트 IP 가 되게 한다(요청 제한용).
// 프록시 없이 직접 노출하면 0 으로 둔다(아니면 X-Forwarded-For 로 IP 를 속일 수 있다).
const trustHops = Number.parseInt(process.env.TRUST_PROXY_HOPS ?? "1", 10);
app.set("trust proxy", Number.isInteger(trustHops) && trustHops >= 0 ? trustHops : 1);
app.disable("x-powered-by");

// 보안 헤더. 화면에 인라인 스크립트가 있어 script-src 는 걸지 않고,
// 프레임 삽입, base 태그 변조, 다른 곳으로 폼 전송만 막는다.
app.use((req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Content-Security-Policy": "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
  });
  next();
});

let sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret) {
  sessionSecret = crypto.randomBytes(32).toString("hex");
  console.warn("SESSION_SECRET 가 없어 임시 값을 씁니다. 재시작하면 세션이 사라집니다.");
}

app.use(
  session({
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false, // 사이트맵을 만든 사용자에게만 세션을 만든다
    cookie: { httpOnly: true, sameSite: "lax", secure: isProd, maxAge: 60 * 60 * 1000 },
  })
);

app.use(bodyParser.urlencoded({ extended: false, limit: "20kb" }));
app.use(express.static(path.resolve("public")));
app.set("view engine", "ejs");
app.set("views", path.join(path.resolve(), "views"));

// 화면에 띄우는 문구는 고정 목록에서만 고른다(쿼리 문자열로 임의 문구를 띄우지 못하게).
const MESSAGES = {
  "no-sitemap": "다운로드할 사이트맵이 없습니다.",
  invalid: "올바른 이메일과 메시지(10자 이상 5000자 이하)를 입력해주세요.",
  "send-failed": "피드백 전송 중 문제가 발생했습니다.",
  "too-many": "요청이 너무 많습니다. 잠시 뒤 다시 시도해주세요.",
  sent: "피드백이 성공적으로 전송되었습니다!",
};
const pickMessage = (code) => (Object.hasOwn(MESSAGES, code) ? MESSAGES[code] : null);

const crawlLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  max: positiveInt(process.env.CRAWL_RATE_LIMIT, 10),
});
const feedbackLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 5 });
const crawlGate = createConcurrencyGate(positiveInt(process.env.MAX_CONCURRENT_CRAWLS, 2));

// 메인 페이지
app.get("/", (req, res) => {
  if (req.query.reset && req.session) {
    req.session.sitemap = null;
  }
  const error = pickMessage(req.query.error);
  const sitemapGenerated = req.session?.sitemap || null;
  res.render("index", { error, sitemapGenerated });
});

// SSE 크롤링 엔드포인트. 실시간 진행률을 스트리밍한다.
app.get("/crawl", async (req, res) => {
  const url = normalizeInputUrl(req.query.url);
  const depthRaw = typeof req.query.depth === "string" ? req.query.depth : "";
  const depth = Math.min(Math.max(parseInt(depthRaw, 10) || 2, 1), 3);

  // 세션 쿠키는 헤더와 함께 나간다. 헤더를 먼저 보내는 SSE 라서,
  // 결과를 저장할 세션을 헤더 전에 만들어 둔다(saveUninitialized: false 대응).
  if (url) req.session.lastCrawlAt = Date.now();

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  let closed = false;
  const abort = new AbortController();
  res.on("close", () => {
    closed = true;
    abort.abort();
  });

  const send = (event, data) => {
    if (!closed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  if (!url) {
    send("error", { message: "올바른 URL을 입력해주세요." });
    return res.end();
  }

  const rate = crawlLimiter.take(req.ip);
  if (!rate.ok) {
    send("error", { message: `${MESSAGES["too-many"]} (${rate.retryAfterSec}초 뒤)` });
    return res.end();
  }

  if (!crawlGate.tryEnter()) {
    send("error", { message: "다른 크롤이 진행 중입니다. 잠시 뒤 다시 시도해주세요." });
    return res.end();
  }

  try {
    await assertPublicUrl(url);
    const { sitemap, count, truncated } = await generateSitemapXML(url, {
      maxDepth: depth,
      signal: abort.signal,
      onProgress: ({ found, current }) => send("progress", { found, current }),
    });

    if (!closed) {
      // 세션에 저장 (다운로드 버튼용 fallback)
      req.session.sitemap = sitemap;
      req.session.save((err) => {
        if (err) console.error("session save failed:", err.message);
        send("done", { sitemap, count, truncated });
        res.end();
      });
      return;
    }
  } catch (e) {
    if (!(e instanceof UserFacingError)) console.error("crawl failed:", e);
    // 내부 오류 문구(경로, 스택)는 내보내지 않는다.
    const message =
      e instanceof UserFacingError ? e.message : "사이트맵 생성 중 오류가 발생했습니다.";
    send("error", { message });
  } finally {
    crawlGate.leave();
  }
  res.end();
});

// 사이트맵 다운로드
app.get("/download", (req, res) => {
  const sitemap = req.session?.sitemap;
  if (!sitemap) {
    return res.redirect("/?error=no-sitemap");
  }
  res.set("Content-Type", "application/xml; charset=utf-8");
  res.set("Content-Disposition", 'attachment; filename="sitemap.xml"');
  res.send(sitemap);
});

// 가이드
app.get("/guide", (req, res) => res.render("guide"));

// 연락처
app.get("/contact", (req, res) => {
  res.render("contact", {
    error: pickMessage(req.query.error),
    success: req.query.success === "sent" ? MESSAGES.sent : null,
  });
});

// 피드백 전송
app.post("/submit-feedback", async (req, res) => {
  const email = typeof req.body.email === "string" ? req.body.email.trim() : "";
  const message = typeof req.body.message === "string" ? req.body.message : "";
  // 도메인 부분에 점이 하나 이상 있어야 한다(user@localhost 거절). 공백, 줄바꿈은 받지 않는다.
  const emailPattern = /^[^\s@]{1,64}@[^\s@.]+(\.[^\s@.]+)+$/;
  const trimmedLength = message.trim().length;
  if (email.length > 254 || !emailPattern.test(email) || trimmedLength < 10 || message.length > 5000) {
    return res.redirect("/contact?error=invalid");
  }
  if (!feedbackLimiter.take(req.ip).ok) {
    return res.redirect("/contact?error=too-many");
  }

  try {
    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: process.env.EMAIL_ADDRESS,
        pass: process.env.EMAIL_PASSWORD,
      },
    });
    await transporter.sendMail({
      from: process.env.EMAIL_ADDRESS,
      replyTo: email,
      to: process.env.CONTACT_EMAIL,
      subject: `Site Mapper 피드백 from ${email}`,
      text: message,
    });
    res.redirect("/contact?success=sent");
  } catch (error) {
    console.error("feedback mail failed:", error.message);
    res.redirect("/contact?error=send-failed");
  }
});

// FAQ
app.get("/faq", (req, res) => res.render("faq"));

// 404
app.use((req, res) => res.status(404).render("404"));

// 오류 처리. 기본 처리기는 NODE_ENV 가 production 이 아니면 스택을 응답에 싣는다.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status >= 500) console.error("unhandled error:", err);
  if (res.headersSent) return res.end();
  res.status(status).type("text/plain").send(status === 413 ? "요청이 너무 큽니다." : "요청을 처리하지 못했습니다.");
});

app.listen(PORT, () => {
  console.log(`Server is running on http://localhost:${PORT}`);
});
