/**
 * 24/7 Autonomous Cloud Job Hunter (GitHub Actions + Gist Persistence)
 * Runs perpetually in daisy-chained 25-minute shifts even when the owner's laptop is OFF.
 * - Reads bot tokens & config exclusively from encrypted GitHub Secret: JOB_BOT_CONFIG_JSON
 * - Persists isolated per-bot state, raw scan snapshot, and Telegram feedback in GitHub Gist
 * - Polls Telegram interactive buttons (Cover Letter, Save, Flag Haram, Flag Bad) throughout each shift
 * - Automatically triggers the next shift before exiting (zero manual intervention)
 */

const fs = require("fs");
const path = require("path");

const { JobRulesEngine } = require("./src/rules-engine.js");
const { fetchJobsForSources } = require("./src/sources.js");
const { generateCoverLetter } = require("./src/cover-letter-generator.js");
const { writeAiLetter, LETTERS } = require("./src/cloud-ai.js");
const { addCoverLetterTip } = require("./src/safe-agent.js");
const { save, readFile } = require("./restore-private.js");
const { TelegramJobClient, escapeHtml } = require("./src/telegram-client.js");

const GITHUB_TOKEN = (process.env.GIST_TOKEN || process.env.GITHUB_TOKEN || "").trim();
const GITHUB_GIST_ID = (process.env.GIST_ID || process.env.GITHUB_GIST_ID || "").trim();
const GITHUB_REPOSITORY = (process.env.GITHUB_REPOSITORY || "SY-SR7/bots-cloud-runner").trim();
const SHIFT_MINUTES = Math.max(5, parseInt(process.env.JOB_SHIFT_MINUTES || "24", 10) || 24);
const WORKFLOW_FILE = process.env.JOB_WORKFLOW_FILE || "job-hunter.yml";

const GIST_STATE_FILE = "job-hunter-state.json";
const GIST_SNAPSHOT_FILE = "job-hunter-snapshot.json";
const GIST_FEEDBACK_FILE = "job-hunter-feedback.json";
const GIST_CL_QUEUE_FILE = "job-hunter-cl-requests.json";

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function loadConfigFromEnv() {
  const raw = (process.env.JOB_BOT_CONFIG_JSON || "").trim();
  if (!raw) {
    throw new Error("Missing encrypted secret JOB_BOT_CONFIG_JSON");
  }
  return JSON.parse(raw);
}

async function loadCloudGistData() {
  if (!GITHUB_TOKEN || !GITHUB_GIST_ID) {
    return { state: { bots: {} }, feedback: [] };
  }
  try {
    const res = await fetch(`https://api.github.com/gists/${GITHUB_GIST_ID}`, {
      headers: {
        Authorization: `Bearer ${GITHUB_TOKEN}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "job-hunter-cloud"
      }
    });
    if (!res.ok) return { state: { bots: {} }, feedback: [] };
    const gist = await res.json();
    const stateFile = gist.files?.[GIST_STATE_FILE];
    const feedbackFile = gist.files?.[GIST_FEEDBACK_FILE];
    const stateRaw = stateFile && (await readFile(stateFile));
    const feedbackRaw = feedbackFile && (await readFile(feedbackFile));
    return {
      state: stateRaw ? JSON.parse(stateRaw) : { bots: {} },
      feedback: feedbackRaw ? JSON.parse(feedbackRaw) : []
    };
  } catch (err) {
    console.error("[Gist] Load failed:", err.message);
    return { state: { bots: {} }, feedback: [] };
  }
}

async function saveCloudGistData({ state, snapshot, feedback }) {
  if (!GITHUB_TOKEN || !GITHUB_GIST_ID) return;
  const files = {};
  if (state) files[GIST_STATE_FILE] = { content: JSON.stringify(state, null, 2) };
  if (snapshot) files[GIST_SNAPSHOT_FILE] = { content: JSON.stringify(snapshot, null, 2) };
  if (feedback) files[GIST_FEEDBACK_FILE] = { content: JSON.stringify(feedback.slice(-300), null, 2) };

  try {
    const res = await fetch(`https://api.github.com/gists/${GITHUB_GIST_ID}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${GITHUB_TOKEN}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "User-Agent": "job-hunter-cloud"
      },
      body: JSON.stringify({ files })
    });
    if (!res.ok) {
      console.error("[Gist] Save failed HTTP", res.status);
    }
  } catch (err) {
    console.error("[Gist] Save error:", err.message);
  }
}

async function enqueueCoverLetterRequest(entry) {
  if (!GITHUB_TOKEN || !GITHUB_GIST_ID) return;
  try {
    const res = await fetch(`https://api.github.com/gists/${GITHUB_GIST_ID}`, {
      headers: {
        Authorization: `Bearer ${GITHUB_TOKEN}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "job-hunter-cloud"
      }
    });
    let queue = [];
    if (res.ok) {
      const gist = await res.json();
      const file = gist.files?.[GIST_CL_QUEUE_FILE];
      const raw = file && (await readFile(file));
      if (raw) {
        try { queue = JSON.parse(raw); } catch {}
      }
    }
    if (!Array.isArray(queue)) queue = [];
    queue.push(entry);
    await fetch(`https://api.github.com/gists/${GITHUB_GIST_ID}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${GITHUB_TOKEN}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "User-Agent": "job-hunter-cloud"
      },
      body: JSON.stringify({
        files: {
          [GIST_CL_QUEUE_FILE]: { content: JSON.stringify(queue.slice(-40), null, 2) }
        }
      })
    });
  } catch (err) {
    console.error("[Gist:CLQueue] Enqueue failed:", err.message);
  }
}

// Writes the AI letter right here; false means the laptop queue should handle it instead.
async function sendCloudAiLetter(client, chatId, job, draft) {
  if (!process.env.GEMINI_API_KEY) return false;
  try {
    const result = await writeAiLetter(job, draft);
    const note = result.learnedNote ? `\n\n🧠 <b>تطوير البوت العادي:</b> ${escapeHtml(result.learnedNote)}` : "";
    await client.sendMessage(`✨ <b>رسالة التقديم المخصّصة بالذكاء الاصطناعي:</b>\n\n<pre>${escapeHtml(result.coverLetter)}</pre>${note}`, { chatId });
    if (addCoverLetterTip(LETTERS, result.learnedNote ? result.tip : null, result.edits)) await save("cover-letter-knowledge.json", LETTERS);
    return true;
  } catch (err) {
    console.error("[AI] Cloud letter failed:", err.message);
    return false;
  }
}

async function triggerNextShift() {
  if (!GITHUB_TOKEN || !GITHUB_REPOSITORY) return;
  try {
    const url = `https://api.github.com/repos/${GITHUB_REPOSITORY}/actions/workflows/${WORKFLOW_FILE}/dispatches`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${GITHUB_TOKEN}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "User-Agent": "job-hunter-cloud"
      },
      body: JSON.stringify({ ref: "main" })
    });
    console.log(`[DaisyChain] Triggered next shift (${WORKFLOW_FILE}) -> HTTP ${res.status}`);
  } catch (err) {
    console.error("[DaisyChain] Trigger error:", err.message);
  }
}

function getQueriesForBot(bot) {
  if (bot.mode === "computer-field") {
    return {
      arbeitsagentur: {
        queries: ["Werkstudent Informatik", "IT Support", "Bürohilfe", "Datenerfassung", "E-Commerce", "Webentwickler", "Social Media"],
        city: bot.rules?.targetCity || "Hannover",
        radiusKm: bot.rules?.radiusKm || 35,
        maxAgeDays: bot.rules?.maxAgeDays || 10
      },
      linkedin: {
        queries: ["Werkstudent Informatik", "IT Support Werkstudent", "Backoffice Remote", "Web Developer Working Student"],
        location: `${bot.rules?.targetCity || "Hannover"}, Lower Saxony, Germany`
      }
    };
  }
  return {
    arbeitsagentur: {
      queries: ["Minijob", "Werkstudent", "Aushilfe", "Teilzeit", "Nachhilfe", "Büro", "Lager"],
      city: bot.rules?.targetCity || "Hannover",
      radiusKm: bot.rules?.radiusKm || 25,
      maxAgeDays: bot.rules?.maxAgeDays || 7
    },
    linkedin: {
      queries: ["Minijob", "Werkstudent", "Aushilfe", "Teilzeit"],
      location: `${bot.rules?.targetCity || "Hannover"}, Lower Saxony, Germany`
    }
  };
}

function ensureBotState(cloudState, botId) {
  if (!cloudState.bots) cloudState.bots = {};
  if (!cloudState.bots[botId]) {
    cloudState.bots[botId] = {
      sentJobIds: [],
      sentFingerprints: [],
      jobCache: {},
      savedJobs: [],
      lastScanAt: null,
      stats: { scans: 0, totalFetched: 0, totalAccepted: 0, totalSent: 0 }
    };
  }
  if (!Array.isArray(cloudState.bots[botId].sentFingerprints)) {
    cloudState.bots[botId].sentFingerprints = [];
  }
  return cloudState.bots[botId];
}

function makeJobFingerprint(job) {
  const norm = s => String(s || "").toLowerCase().replace(/[^a-zäöüß0-9]+/g, " ").trim().slice(0, 80);
  return `${norm(job.title)}|${norm(job.company)}`;
}

async function runSingleBotScan(bot, client, botState) {
  const knowledge = JobRulesEngine.loadKnowledge(undefined, true);
  const queryOpts = getQueriesForBot(bot);

  console.log(`[CloudScan:${bot.id}] Fetching from ${(bot.sources || []).join(", ")}...`);
  const jobs = await fetchJobsForSources(bot.sources || [], queryOpts);
  const sentSet = new Set(botState.sentJobIds || []);
  const sentFpSet = new Set(botState.sentFingerprints || []);

  const accepted = [];
  const rejected = [];

  for (const job of jobs) {
    const evaluation = JobRulesEngine.evaluateJob(job, bot, knowledge);
    if (evaluation.decision === "ACCEPT") {
      accepted.push({ job, evaluation });
    } else {
      rejected.push({
        id: job.id,
        source: job.source,
        title: job.title,
        company: job.company,
        location: job.location,
        url: job.url,
        rejectCode: evaluation.rejectCode,
        rejectReason: evaluation.rejectReason,
        halalStatus: evaluation.halal?.status || null
      });
    }
  }

  accepted.sort((a, b) => {
    // Prioritize brand-new jobs (< 24h) first so newly posted jobs are sent immediately!
    const ageA = a.evaluation.freshness?.ageDays ?? 99;
    const ageB = b.evaluation.freshness?.ageDays ?? 99;
    const freshA = ageA <= 1 ? 1 : 0;
    const freshB = ageB <= 1 ? 1 : 0;
    if (freshA !== freshB) return freshB - freshA;
    if (b.evaluation.score !== a.evaluation.score) return b.evaluation.score - a.evaluation.score;
    return ageA - ageB;
  });
  const newAccepted = accepted.filter(item => !sentSet.has(item.job.id) && !sentFpSet.has(makeJobFingerprint(item.job)));
  const maxAlerts = bot.maxAlertsPerScan || 6;
  let sentCount = 0;

  for (const item of newAccepted.slice(0, maxAlerts)) {
    const shortId = item.job.id.slice(0, 32);
    const fp = makeJobFingerprint(item.job);
    if (sentFpSet.has(fp)) continue;
    botState.jobCache[shortId] = { job: item.job, evaluation: item.evaluation };

    if (client.isConfigured()) {
      const res = await client.sendJobAlert(item.job, item.evaluation, bot);
      if (res && res.ok) {
        sentCount++;
        botState.sentJobIds.push(item.job.id);
        botState.sentFingerprints.push(fp);
        sentSet.add(item.job.id);
        sentFpSet.add(fp);
      } else {
        console.error(`[Telegram:${bot.id}] Send failed:`, res?.description || res?.error || "unknown");
      }
      await sleep(2500);
    }
  }

  if (botState.sentJobIds.length > 4000) {
    botState.sentJobIds = botState.sentJobIds.slice(-4000);
  }
  if (botState.sentFingerprints.length > 4000) {
    botState.sentFingerprints = botState.sentFingerprints.slice(-4000);
  }
  const cacheKeys = Object.keys(botState.jobCache || {});
  if (cacheKeys.length > 120) {
    for (const k of cacheKeys.slice(0, cacheKeys.length - 120)) {
      delete botState.jobCache[k];
    }
  }

  botState.lastScanAt = new Date().toISOString();
  botState.stats.scans += 1;
  botState.stats.totalFetched += jobs.length;
  botState.stats.totalAccepted += accepted.length;
  botState.stats.totalSent += sentCount;

  console.log(`[CloudScan:${bot.id}] Fetched=${jobs.length} | Accepted=${accepted.length} | New=${newAccepted.length} | Sent=${sentCount}`);

  return {
    botId: bot.id,
    mode: bot.mode,
    fetchedCount: jobs.length,
    acceptedCount: accepted.length,
    rejectedCount: rejected.length,
    sentCount,
    topAccepted: accepted.slice(0, 15).map(({ job, evaluation }) => ({
      id: job.id,
      source: job.source,
      title: job.title,
      company: job.company,
      location: job.location,
      url: job.url,
      description: String(job.description || "").slice(0, 500),
      tags: (job.tags || []).slice(0, 8),
      score: evaluation.score,
      halal: evaluation.halal?.status,
      computerCategories: evaluation.computer?.categories || [],
      matchedSkills: evaluation.matchedSkills || [],
      normalCoverLetterDraft: generateCoverLetter(job, evaluation)
    })),
    sampleRejected: rejected.slice(0, 35)
  };
}

async function pollBotTelegram(bot, client, botState, feedbackList) {
  const updates = await client.getUpdates(1);
  if (!updates.length) return false;
  let dirty = false;

  for (const update of updates) {
    if (update.callback_query) {
      const cq = update.callback_query;
      const [action, shortId] = (cq.data || "").split(":");
      const cached = botState.jobCache?.[shortId];

      if (action === "cl" && cached) {
        const letter = generateCoverLetter(cached.job, cached.evaluation);
        const chatId = cq.message?.chat?.id || client.chatId;
        await client.answerCallbackQuery(cq.id, "تم إرسال المسودة السريعة وجاري صياغة نسخة الذكاء الاصطناعي ✨");
        await client.sendMessage(
          `🤖 <b>نسخة البوت السريعة:</b>\n\n<pre>${escapeHtml(letter)}</pre>\n\n⚡ <i>تم إرسال الطلب إلى الذكاء الاصطناعي لكتابة نسخة مخصّصة لك ومقارنتها لتطوير البوت (${process.env.GEMINI_API_KEY ? "تصل خلال ثوانٍ" : "تصل خلال ثوانٍ طالما اللابتوب مفتوح"})...</i>`,
          { chatId }
        );
        if (!(await sendCloudAiLetter(client, String(chatId), cached.job, letter))) await enqueueCoverLetterRequest({
          requestId: `cl_${Date.now()}_${shortId.slice(0, 8)}`,
          botId: bot.id,
          chatId: String(chatId),
          job: cached.job,
          evaluation: cached.evaluation,
          normalDraft: letter,
          status: "pending",
          requestedAt: new Date().toISOString()
        });
      } else if (action === "save" && cached) {
        if (!botState.savedJobs.some(s => s.id === cached.job.id)) {
          botState.savedJobs.push({ id: cached.job.id, title: cached.job.title, company: cached.job.company, url: cached.job.url, savedAt: new Date().toISOString() });
          dirty = true;
        }
        await client.answerCallbackQuery(cq.id, "تم الحفظ في المفضلة ⭐");
      } else if (action === "haram" && cached) {
        feedbackList.push({ botId: bot.id, feedbackType: "FALSE_POSITIVE_HARAM", job: cached.job, evaluation: cached.evaluation, timestamp: new Date().toISOString() });
        dirty = true;
        await client.answerCallbackQuery(cq.id, "تم تسجيل الرفض الشرعي ❌ سيتعلم البوت منه");
      } else if (action === "bad" && cached) {
        feedbackList.push({ botId: bot.id, feedbackType: "FALSE_POSITIVE_IRRELEVANT", job: cached.job, evaluation: cached.evaluation, timestamp: new Date().toISOString() });
        dirty = true;
        await client.answerCallbackQuery(cq.id, "تم تسجيل الملاحظة 👎 لتحسين الفلاتر");
      } else {
        await client.answerCallbackQuery(cq.id, "تمت المعالجة");
      }
      continue;
    }

    const msg = update.message;
    if (!msg || !msg.text) continue;
    const chatId = String(msg.chat.id);
    if (client.chatId && chatId !== client.chatId) continue;

    const cmd = msg.text.trim().toLowerCase();
    if (cmd === "/start" || cmd === "/status") {
      await client.sendMessage(
        `☁️ <b>${escapeHtml(bot.name)}</b>\n` +
        `• الوضع: سحابي 24/7 (يعمل حتى واللابتوب مغلق) ✅\n` +
        `• آخر فحص: ${escapeHtml(botState.lastScanAt || "الآن")}\n` +
        `• إجمالي الفحوصات: ${botState.stats.scans}\n` +
        `• وظائف مرسلة: ${botState.stats.totalSent}\n` +
        `• محفوظة: ${botState.savedJobs.length}\n\n` +
        `الأوامر: /scan (فحص فوري) · /saved (المحفوظات) · /status`,
        { chatId }
      );
    } else if (cmd === "/saved") {
      if (!botState.savedJobs.length) {
        await client.sendMessage("لا توجد وظائف محفوظة بعد.", { chatId });
      } else {
        const lines = botState.savedJobs.slice(-10).map((s, i) => `${i + 1}. <a href="${escapeHtml(s.url)}">${escapeHtml(s.title)}</a> — ${escapeHtml(s.company)}`);
        await client.sendMessage(`⭐ <b>آخر الوظائف المحفوظة:</b>\n\n${lines.join("\n")}`, { chatId });
      }
    } else if (cmd === "/scan") {
      await client.sendMessage("🔍 جاري تشغيل فحص فوري سحابي الآن...", { chatId });
      const summary = await runSingleBotScan(bot, client, botState);
      dirty = true;
      await client.sendMessage(`✅ انتهى الفحص: جلب ${summary.fetchedCount}، قُبلت ${summary.acceptedCount}، أُرسلت ${summary.sentCount} جديدة.`, { chatId });
    }
  }
  return dirty;
}

async function main() {
  const startTime = Date.now();
  const shiftMs = SHIFT_MINUTES * 60 * 1000;
  const registry = loadConfigFromEnv();
  const enabledBots = (registry.bots || []).filter(b => b.enabled !== false);
  if (!enabledBots.length) {
    console.log("[Cloud] No enabled bots in JOB_BOT_CONFIG_JSON.");
    return;
  }

  const { state: cloudState, feedback } = await loadCloudGistData();
  const clients = new Map();
  for (const bot of enabledBots) {
    clients.set(bot.id, new TelegramJobClient(bot.telegramBotToken, bot.telegramChatId));
  }

  const runFullScanCycle = async () => {
    const snapshot = { generatedAt: new Date().toISOString(), cloud: true, bots: [] };
    for (const bot of enabledBots) {
      const botState = ensureBotState(cloudState, bot.id);
      const summary = await runSingleBotScan(bot, clients.get(bot.id), botState);
      snapshot.bots.push(summary);
    }
    await saveCloudGistData({ state: cloudState, snapshot, feedback });
    return snapshot;
  };

  // Run initial scan immediately at shift start, then fast re-scan every 5 minutes!
  let lastSnapshot = await runFullScanCycle();
  let lastScanTime = Date.now();
  const FAST_SCAN_INTERVAL_MS = 5 * 60 * 1000; // Catch brand-new postings within 1-5 minutes

  console.log(`[Cloud] Shift active for ${SHIFT_MINUTES}m. Fast-scanning every 5m + polling Telegram...`);
  while (Date.now() - startTime < shiftMs) {
    let anyDirty = false;
    for (const bot of enabledBots) {
      const botState = ensureBotState(cloudState, bot.id);
      const dirty = await pollBotTelegram(bot, clients.get(bot.id), botState, feedback);
      if (dirty) anyDirty = true;
    }
    if (anyDirty) {
      await saveCloudGistData({ state: cloudState, feedback });
    }
    if (Date.now() - lastScanTime >= FAST_SCAN_INTERVAL_MS && (shiftMs - (Date.now() - startTime)) > 90000) {
      lastSnapshot = await runFullScanCycle();
      lastScanTime = Date.now();
    }
    await sleep(4000);
  }

  await saveCloudGistData({ state: cloudState, snapshot: lastSnapshot, feedback });
  await triggerNextShift();
  console.log("[Cloud] Shift completed cleanly.");
}

main().catch(async err => {
  console.error("[Cloud Fatal]", err);
  await triggerNextShift();
  process.exit(1);
});
