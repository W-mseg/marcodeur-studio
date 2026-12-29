import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

function findSystemBrowser() {
  const candidates = [
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

async function detectChallengeOrLogin(page) {
  try {
    const url = page.url().toLowerCase();
    if (
      url.includes("/login") ||
      url.includes("/sign-in") ||
      url.includes("/signin") ||
      url.includes("accounts.google.com")
    ) {
      return "login";
    }
    const text = (await page.evaluate(() => document.body?.innerText?.slice(0, 1200) || "")).toLowerCase();
    if (
      text.includes("verify you are human") ||
      text.includes("vérifiez que vous êtes humain") ||
      text.includes("just a moment") ||
      text.includes("captcha") ||
      text.includes("turnstile")
    ) {
      return "captcha";
    }
  } catch {
    // ignore transient evaluation errors
  }
  return null;
}

async function waitForUserIfBlocked(page, maxWaitSec = 90) {
  const first = await detectChallengeOrLogin(page);
  if (!first) return;
  console.log(`WAITING_USER=${first}`);
  const deadline = Date.now() + maxWaitSec * 1000;
  while (Date.now() < deadline) {
    await page.waitForTimeout(2000);
    const still = await detectChallengeOrLogin(page);
    if (!still) {
      console.log("USER_READY=true");
      await page.waitForTimeout(1200);
      return;
    }
  }
  throw new Error(
    first === "captcha"
      ? "Vérification humaine / CAPTCHA non complétée à temps."
      : "Connexion requise sur ce site (clique d'abord sur 'Connecter mes comptes')."
  );
}

async function smoothScroll(page, durationMs) {
  const steps = Math.max(12, Math.floor(durationMs / 250));
  const totalHeight = await page.evaluate(() =>
    Math.max(400, Math.min(2400, document.body.scrollHeight - window.innerHeight))
  );
  for (let i = 1; i <= steps; i++) {
    const targetY = Math.round((totalHeight * i) / steps);
    await page.evaluate((y) => window.scrollTo({ top: y, behavior: "smooth" }), targetY);
    await page.waitForTimeout(Math.round(durationMs / steps));
  }
}

async function smoothCanvasOrbit(page, durationMs) {
  const canvas = page.locator("canvas").first();
  if ((await canvas.count()) === 0) {
    await page.waitForTimeout(durationMs);
    return;
  }
  const box = await canvas.boundingBox();
  if (!box || box.width < 50 || box.height < 50) {
    await page.waitForTimeout(durationMs);
    return;
  }
  const startX = box.x + box.width * 0.35;
  const endX = box.x + box.width * 0.7;
  const cy = box.y + box.height * 0.5;
  await page.mouse.move(startX, cy);
  await page.mouse.down();
  const steps = Math.max(15, Math.floor(durationMs / 80));
  for (let i = 1; i <= steps; i++) {
    const x = startX + ((endX - startX) * i) / steps;
    await page.mouse.move(x, cy);
    await page.waitForTimeout(Math.round(durationMs / steps));
  }
  await page.mouse.up();
}

async function typePromptIfPresent(page, promptText) {
  if (!promptText || !promptText.trim()) return false;
  const selectors = [
    "textarea:visible",
    'input[type="text"]:visible',
    '[contenteditable="true"]:visible',
  ];
  for (const sel of selectors) {
    const loc = page.locator(sel).first();
    if ((await loc.count()) > 0) {
      await loc.click({ timeout: 4000 }).catch(() => {});
      await loc.fill("").catch(() => {});
      await loc.type(promptText.trim(), { delay: 42 }).catch(() => {});
      return true;
    }
  }
  return false;
}

async function maybeClickGenerate(page) {
  const btn = page
    .locator("button:visible")
    .filter({ hasText: /generate|générer|create|créer/i })
    .first();
  if ((await btn.count()) > 0) {
    await btn.click({ timeout: 4000 }).catch(() => {});
    return true;
  }
  return false;
}

async function main() {
  const jobFile = process.argv[2];
  if (!jobFile || !fs.existsSync(jobFile)) {
    throw new Error("Fichier job JSON manquant.");
  }
  const job = JSON.parse(fs.readFileSync(jobFile, "utf-8"));
  const executablePath = findSystemBrowser();
  const profileDir = job.profileDir;
  fs.mkdirSync(profileDir, { recursive: true });

  if (job.mode === "login") {
    const context = await chromium.launchPersistentContext(profileDir, {
      executablePath,
      headless: false,
      viewport: { width: 1280, height: 800 },
      args: ["--disable-blink-features=AutomationControlled"],
    });
    const page1 = context.pages()[0] || (await context.newPage());
    await page1.goto("https://studio.tripo3d.ai/", { waitUntil: "domcontentloaded" }).catch(() => {});
    const page2 = await context.newPage();
    await page2
      .goto("https://elevenlabs.io/app/speech-synthesis/text-to-speech", {
        waitUntil: "domcontentloaded",
      })
      .catch(() => {});
    console.log("LOGIN_BROWSER_OPEN=true");
    await new Promise((resolve) => {
      context.on("close", resolve);
    });
    console.log("LOGIN_BROWSER_CLOSED=true");
    return;
  }

  // Record mode
  const tempDir = job.tempDir;
  fs.mkdirSync(tempDir, { recursive: true });

  const context = await chromium.launchPersistentContext(profileDir, {
    executablePath,
    headless: false,
    viewport: { width: 1920, height: 1080 },
    recordVideo: {
      dir: tempDir,
      size: { width: 1920, height: 1080 },
    },
    args: ["--disable-blink-features=AutomationControlled", "--start-maximized"],
  });

  const page = context.pages()[0] || (await context.newPage());
  const shot = job.shot || {};
  const durationMs = Math.max(3000, Math.min(45000, (Number(shot.duration_sec) || 7) * 1000));
  const videoRef = page.video();

  try {
    const targetUrl = shot.url || "https://studio.tripo3d.ai/";
    await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(2200);
    await waitForUserIfBlocked(page, 90);

    if (shot.target_type === "tripo") {
      await typePromptIfPresent(page, shot.prompt_to_type || "");
      await page.waitForTimeout(600);
      if (job.autoClickGenerate) {
        const clicked = await maybeClickGenerate(page);
        if (clicked) {
          console.log("GENERATE_CLICKED=true");
          await page.waitForTimeout(3500);
        }
      }
      await smoothCanvasOrbit(page, durationMs);
    } else if (shot.target_type === "elevenlabs") {
      await typePromptIfPresent(page, shot.prompt_to_type || "");
      await page.waitForTimeout(600);
      if (job.autoClickGenerate) {
        const clicked = await maybeClickGenerate(page);
        if (clicked) console.log("GENERATE_CLICKED=true");
      }
      await page.waitForTimeout(durationMs);
    } else {
      await smoothScroll(page, durationMs);
    }
  } finally {
    await page.close().catch(() => {});
    await context.close().catch(() => {});
  }

  let videoPath = "";
  if (videoRef) {
    videoPath = await videoRef.path().catch(() => "");
  }
  if (!videoPath || !fs.existsSync(videoPath)) {
    const files = fs
      .readdirSync(tempDir)
      .filter((f) => f.endsWith(".webm"))
      .map((f) => path.join(tempDir, f));
    videoPath = files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] || "";
  }
  if (!videoPath || !fs.existsSync(videoPath)) {
    throw new Error("Aucune vidéo .webm enregistrée.");
  }
  console.log(`RESULT_VIDEO=${videoPath}`);
}

main().catch((err) => {
  console.error(`WORKER_ERROR=${err?.message || String(err)}`);
  process.exit(1);
});
