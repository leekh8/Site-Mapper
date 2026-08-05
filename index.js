import express from "express";
import bodyParser from "body-parser";
import { generateSitemapXML } from "./utils/sitemapGenerator.js";
import { assertPublicUrl } from "./utils/ssrfGuard.js";
import path from "path";
import session from "express-session";
import dotenv from "dotenv";
import nodemailer from "nodemailer";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(
  session({
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: true,
  })
);

app.use(bodyParser.urlencoded({ extended: true }));
app.use(express.static(path.resolve("public")));
app.set("view engine", "ejs");
app.set("views", path.join(path.resolve(), "views"));

const urlPattern = new RegExp(
  "^(https?:\\/\\/)?" +
    "((([a-z\\d]([a-z\\d-]*[a-z\\d])*)\\.)+[a-z]{2,}|" +
    "((\\d{1,3}\\.){3}\\d{1,3}))" +
    "(\\:\\d+)?(\\/[-a-z\\d%_.~+]*)*" +
    "(\\?[;&a-z\\d%_.~+=-]*)?" +
    "(\\#[-a-z\\d_]*)?$",
  "i"
);

// 메인 페이지
app.get("/", (req, res) => {
  const error = req.query.error;
  if (req.query.reset) {
    req.session.sitemap = null;
  }
  const sitemapGenerated = req.session.sitemap || null;
  res.render("index", { error, sitemapGenerated });
});

// SSE 크롤링 엔드포인트 — 실시간 진행률 스트리밍
app.get("/crawl", async (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  const send = (event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  let url = (req.query.url || "").trim();
  const depth = Math.min(Math.max(parseInt(req.query.depth) || 2, 1), 3);

  if (!url || !urlPattern.test(url)) {
    send("error", { message: "올바른 URL을 입력해주세요." });
    return res.end();
  }
  if (!url.startsWith("http://") && !url.startsWith("https://")) {
    url = `https://${url}`;
  }

  try {
    await assertPublicUrl(url);
  } catch (e) {
    send("error", { message: e.message });
    return res.end();
  }

  try {
    const { sitemap, count } = await generateSitemapXML(url, {
      maxDepth: depth,
      onProgress: ({ found, current }) => {
        send("progress", { found, current });
      },
    });

    // 세션에 저장 (다운로드 버튼용 fallback)
    req.session.sitemap = sitemap;

    send("done", { sitemap, count });
  } catch (e) {
    send("error", { message: e.message || "사이트맵 생성 중 오류가 발생했습니다." });
  }

  res.end();
});

// 사이트맵 다운로드
app.get("/download", (req, res) => {
  const sitemap = req.session.sitemap;
  if (!sitemap) {
    return res.redirect("/?error=다운로드할 사이트맵이 없습니다.");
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
    error: req.query.error || null,
    success: req.query.success || null,
  });
});

// 피드백 전송
app.post("/submit-feedback", async (req, res) => {
  const { email, message } = req.body;
  const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!email || !emailPattern.test(email) || !message || message.trim().length < 10) {
    return res.redirect("/contact?error=올바른 이메일과 메시지를 입력해주세요.");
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
    res.redirect("/contact?success=피드백이 성공적으로 전송되었습니다!");
  } catch (error) {
    console.error(error);
    res.redirect("/contact?error=피드백 전송 중 문제가 발생했습니다.");
  }
});

// FAQ
app.get("/faq", (req, res) => res.render("faq"));

// 404
app.use((req, res) => res.status(404).render("404"));

app.listen(PORT, () => {
  console.log(`Server is running on http://localhost:${PORT}`);
});
