/**
 * 24/7 Autonomous Cloud Job Hunter (GitHub Actions + Ironclad Gist Ledger)
 * - Reads bot tokens & config exclusively from encrypted GitHub Secret: JOB_BOT_CONFIG_JSON
 * - Stores permanent deduplication IDs & fingerprints in a tiny dedicated file: job-hunter-ledger.json
 * - HARD FAIL-SAFE: Never wipes memory on transient Gist errors (retries 3x + follows raw_url if truncated;
 *   if load still fails, aborts shift WITHOUT touching Gist!)
 * - Real-time 60-second scanning across ALL 11 live job sources (matching MacBook bot speed!)
 * - Polls Telegram interactive buttons (Cover Letter, Save, Flag Haram, Flag Bad) continuously
 * - Automatically triggers the next shift before exiting (zero manual intervention)
 */

const { JobRulesEngine } = require("./src/rules-engine.js");
const { fetchJobsForSources, enrichStepstoneJob } = require("./src/sources.js");
const { generateCoverLetter } = require("./src/cover-letter-generator.js");
const { TelegramJobClient, escapeHtml } = require("./src/telegram-client.js");

const GITHUB_TOKEN = (process.env.GIST_TOKEN || process.env.GITHUB_TOKEN || "").trim();
const GITHUB_GIST_ID = (process.env.GIST_ID || process.env.GITHUB_GIST_ID || "").trim();
const GITHUB_REPOSITORY = (process.env.GITHUB_REPOSITORY || "SY-SR7/bots-cloud-runner").trim();
const SHIFT_MINUTES = Math.max(5, parseInt(process.env.JOB_SHIFT_MINUTES || "24", 10) || 24);
const WORKFLOW_FILE = process.env.JOB_WORKFLOW_FILE || "job-hunter.yml";

const GIST_LEDGER_FILE = "job-hunter-ledger.json";
const GIST_STATE_FILE = "job-hunter-state.json";
const GIST_SNAPSHOT_FILE = "job-hunter-snapshot.json";
const GIST_FEEDBACK_FILE = "job-hunter-feedback.json";
const GIST_CL_QUEUE_FILE = "job-hunter-cl-requests.json";
const MAX_LEDGER_SIZE = 4000;
const MAX_CACHE_SIZE = 40;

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

async function readGistFileContent(fileObj, headers) {
  if (!fileObj) return null;
  if (fileObj.truncated && fileObj.raw_url) {
    const r = await fetch(fileObj.raw_url, { headers });
    if (!r.ok) throw new Error(`raw_url fetch failed HTTP ${r.status}`);
    return await r.text();
  }
  return fileObj.content || null;
}

/**
 * Ironclad Gist loader: retries 3x, handles truncated files via raw_url,
 * and NEVER returns empty state on failure (throws instead so Gist is never wiped!).
 */
async function loadCloudGistData() {
  if (!GITHUB_TOKEN || !GITHUB_GIST_ID) {
    throw new Error("Missing GIST_TOKEN or GIST_ID — refusing to run without persistent ledger");
  }

  const headers = {
    Authorization: `Bearer ${GITHUB_TOKEN}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "job-hunter-cloud"
  };

  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(`https://api.github.com/gists/${GITHUB_GIST_ID}`, { headers });
      if (!res.ok) throw new Error(`Gist GET HTTP ${res.status}`);
      const gist = await res.json();
      const files = gist.files || {};

      const ledgerRaw = await readGistFileContent(files[GIST_LEDGER_FILE], headers);
      const stateRaw = await readGistFileContent(files[GIST_STATE_FILE], headers);
      const feedbackRaw = await readGistFileContent(files[GIST_FEEDBACK_FILE], headers);

      const ledger = ledgerRaw ? JSON.parse(ledgerRaw) : { bots: {} };
      const state = stateRaw ? JSON.parse(stateRaw) : { bots: {} };
      const feedback = feedbackRaw ? JSON.parse(feedbackRaw) : [];

      // Merge any historical sentJobIds / sentFingerprints from legacy state file into ledger (union, never shrink)
      if (!ledger.bots) ledger.bots = {};
      for (const [botId, stBot] of Object.entries(state.bots || {})) {
        if (!ledger.bots[botId]) ledger.bots[botId] = { sentJobIds: [], sentFingerprints: [] };
        const idSet = new Set([...(ledger.bots[botId].sentJobIds || []), ...(stBot.sentJobIds || [])]);
        const fpSet = new Set([...(ledger.bots[botId].sentFingerprints || []), ...(stBot.sentFingerprints || [])]);
        ledger.bots[botId].sentJobIds = [...idSet].slice(-MAX_LEDGER_SIZE);
        ledger.bots[botId].sentFingerprints = [...fpSet].slice(-MAX_LEDGER_SIZE);
      }

      // Keep slim state without duplicating giant ID arrays
      for (const stBot of Object.values(state.bots || {})) {
        delete stBot.sentJobIds;
        delete stBot.sentFingerprints;
      }

      return { ledger, state, feedback };
    } catch (err) {
      lastErr = err;
      console.error(`[Gist] Load attempt ${attempt}/3 failed:`, err.message);
      await sleep(2000 * attempt);
    }
  }
  throw new Error(`Aborting shift to protect ledger integrity: ${lastErr?.message || "unknown error"}`);
}

async function saveCloudGistData({ ledger, state, snapshot, feedback }) {
  if (!GITHUB_TOKEN || !GITHUB_GIST_ID) return;
  const files = {};
  if (ledger) files[GIST_LEDGER_FILE] = { content: JSON.stringify(ledger) }; // Minified! ~110 KB max
  if (state) files[GIST_STATE_FILE] = { content: JSON.stringify(state) };    // Minified & slim!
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
    const headers = {
      Authorization: `Bearer ${GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "job-hunter-cloud"
    };
    const res = await fetch(`https://api.github.com/gists/${GITHUB_GIST_ID}`, { headers });
    let queue = [];
    if (res.ok) {
      const gist = await res.json();
      const raw = await readGistFileContent(gist.files?.[GIST_CL_QUEUE_FILE], headers);
      if (raw) {
        try { queue = JSON.parse(raw); } catch {}
      }
    }
    if (!Array.isArray(queue)) queue = [];
    queue.push(entry);
    await fetch(`https://api.github.com/gists/${GITHUB_GIST_ID}`, {
      method: "PATCH",
      headers: { ...headers, "Content-Type": "application/json" },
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
        maxAgeDays: bot.rules?.maxAgeDays || 1.5
      },
      linkedin: {
        queries: ["Werkstudent Informatik", "IT Support Werkstudent", "Backoffice Remote", "Web Developer Working Student"],
        location: `${bot.rules?.targetCity || "Hannover"}, Lower Saxony, Germany`,
        maxAgeDays: bot.rules?.maxAgeDays || 1.5
      }
    };
  }
  return {
    arbeitsagentur: {
      queries: ["Minijob", "Werkstudent", "Aushilfe", "Teilzeit", "Nachhilfe", "Büro", "Lager"],
      city: bot.rules?.targetCity || "Hannover",
      radiusKm: bot.rules?.radiusKm || 25,
      maxAgeDays: bot.rules?.maxAgeDays || 1.5
    },
    linkedin: {
      queries: ["Minijob", "Werkstudent", "Aushilfe", "Teilzeit"],
      location: `${bot.rules?.targetCity || "Hannover"}, Lower Saxony, Germany`,
      maxAgeDays: bot.rules?.maxAgeDays || 1.5
    }
  };
}

function ensureBotLedger(ledger, botId) {
  if (!ledger.bots) ledger.bots = {};
  if (!ledger.bots[botId]) ledger.bots[botId] = { sentJobIds: [], sentFingerprints: [] };
  if (!Array.isArray(ledger.bots[botId].sentJobIds)) ledger.bots[botId].sentJobIds = [];
  if (!Array.isArray(ledger.bots[botId].sentFingerprints)) ledger.bots[botId].sentFingerprints = [];
  return ledger.bots[botId];
}

function ensureBotState(cloudState, botId) {
  if (!cloudState.bots) cloudState.bots = {};
  if (!cloudState.bots[botId]) {
    cloudState.bots[botId] = {
      jobCache: {},
      savedJobs: [],
      lastScanAt: null,
      stats: { scans: 0, totalFetched: 0, totalAccepted: 0, totalSent: 0 }
    };
  }
  if (!cloudState.bots[botId].jobCache) cloudState.bots[botId].jobCache = {};
  if (!Array.isArray(cloudState.bots[botId].savedJobs)) cloudState.bots[botId].savedJobs = [];
  if (!cloudState.bots[botId].stats) cloudState.bots[botId].stats = { scans: 0, totalFetched: 0, totalAccepted: 0, totalSent: 0 };
  return cloudState.bots[botId];
}

function makeJobFingerprint(job) {
  const norm = s => String(s || "").toLowerCase().replace(/[^a-zäöüß0-9]+/g, " ").trim().slice(0, 80);
  return `${norm(job.title)}|${norm(job.company)}`;
}

function slimCacheEntry(job, evaluation) {
  return {
    job: {
      id: job.id,
      source: job.source,
      sourceLabel: job.sourceLabel,
      title: job.title,
      company: job.company,
      location: job.location,
      remote: Boolean(job.remote),
      url: job.url,
      postedAt: job.postedAt,
      description: String(job.description || "").slice(0, 220),
      tags: (job.tags || []).slice(0, 5)
    },
    evaluation: {
      score: evaluation.score,
      halal: { status: evaluation.halal?.status || "HALAL_CLEAN" },
      computer: { categories: (evaluation.computer?.categories || []).slice(0, 3) },
      location: { modeLabel: evaluation.location?.modeLabel || job.location },
      matchedSkills: (evaluation.matchedSkills || []).slice(0, 5)
    }
  };
}

async function runSingleBotScan(bot, client, botLedger, botState) {
  const knowledge = JobRulesEngine.loadKnowledge(undefined, true);
  const queryOpts = getQueriesForBot(bot);

  console.log(`[CloudScan:${bot.id}] Fetching from ${(bot.sources || []).join(", ")}...`);
  const jobs = await fetchJobsForSources(bot.sources || [], queryOpts);
  const sentSet = new Set(botLedger.sentJobIds);
  const sentFpSet = new Set(botLedger.sentFingerprints);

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
    const ageA = a.evaluation.freshness?.ageDays ?? 99;
    const ageB = b.evaluation.freshness?.ageDays ?? 99;
    const freshA = ageA <= 1 ? 1 : 0;
    const freshB = ageB <= 1 ? 1 : 0;
    if (freshA !== freshB) return freshB - freshA;
    if (b.evaluation.score !== a.evaluation.score) return b.evaluation.score - a.evaluation.score;
    return ageA - ageB;
  });

  const newAccepted = accepted.filter(item => !sentSet.has(item.job.id) && !sentFpSet.has(makeJobFingerprint(item.job)));
  const maxAlerts = Math.min(4, bot.maxAlertsPerScan || 4); // Gentle anti-flood cap
  let sentCount = 0;

  for (const item of newAccepted.slice(0, maxAlerts * 2)) {
    if (sentCount >= maxAlerts) break;
    const shortId = item.job.id.slice(0, 32);
    let finalJob = item.job;
    let finalEval = item.evaluation;

    // StepStone detail-page verification (like ADR-004): extract real company, city, datePosted & genuine TELECOMMUTE
    if (finalJob.source === "stepstone" && finalJob.needsDetailVerify) {
      finalJob = await enrichStepstoneJob(finalJob);
      finalEval = JobRulesEngine.evaluateJob(finalJob, bot, knowledge);
      if (finalEval.decision !== "ACCEPT") {
        console.log(`[Verify:stepstone] Rejected after detail check (${finalEval.rejectCode}): ${finalJob.title} @ ${finalJob.company} (${finalJob.location})`);
        botLedger.sentJobIds.push(finalJob.id);
        botLedger.sentFingerprints.push(makeJobFingerprint(finalJob));
        sentSet.add(finalJob.id);
        sentFpSet.add(makeJobFingerprint(finalJob));
        continue;
      }
    }

    const fp = makeJobFingerprint(finalJob);
    if (sentFpSet.has(fp)) continue;

    if (client.isConfigured()) {
      const res = await client.sendJobAlert(finalJob, finalEval, bot);
      if (res && res.ok) {
        sentCount++;
        botState.jobCache[shortId] = slimCacheEntry(finalJob, finalEval);
        botLedger.sentJobIds.push(finalJob.id);
        botLedger.sentFingerprints.push(fp);
        sentSet.add(finalJob.id);
        sentFpSet.add(fp);
      } else {
        console.error(`[Telegram:${bot.id}] Send failed:`, res?.description || res?.error || "unknown");
      }
      await sleep(1800);
    }
  }

  if (botLedger.sentJobIds.length > MAX_LEDGER_SIZE) {
    botLedger.sentJobIds = botLedger.sentJobIds.slice(-MAX_LEDGER_SIZE);
  }
  if (botLedger.sentFingerprints.length > MAX_LEDGER_SIZE) {
    botLedger.sentFingerprints = botLedger.sentFingerprints.slice(-MAX_LEDGER_SIZE);
  }
  const cacheKeys = Object.keys(botState.jobCache);
  if (cacheKeys.length > MAX_CACHE_SIZE) {
    for (const k of cacheKeys.slice(0, cacheKeys.length - MAX_CACHE_SIZE)) {
      delete botState.jobCache[k];
    }
  }

  botState.lastScanAt = new Date().toISOString();
  botState.stats.scans += 1;
  botState.stats.totalFetched += jobs.length;
  botState.stats.totalAccepted += accepted.length;
  botState.stats.totalSent += sentCount;

  console.log(`[CloudScan:${bot.id}] Fetched=${jobs.length} | Accepted=${accepted.length} | New=${newAccepted.length} | Sent=${sentCount} | Ledger=${botLedger.sentJobIds.length}`);

  return {
    botId: bot.id,
    mode: bot.mode,
    fetchedCount: jobs.length,
    sourceCounts: jobs.sourceCounts || {},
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

async function pollBotTelegram(bot, client, botLedger, botState, feedbackList) {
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
          `🤖 <b>نسخة البوت السريعة:</b>\n\n<pre>${escapeHtml(letter)}</pre>\n\n⚡ <i>تم إرسال الطلب إلى الذكاء الاصطناعي لكتابة نسخة مخصّصة لك ومقارنتها لتطوير البوت (تصل خلال ثوانٍ طالما اللابتوب مفتوح)...</i>`,
          { chatId }
        );
        await enqueueCoverLetterRequest({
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
        `• الوضع: سحابي 24/7 (فحص كل دقيقة + ذاكرة دائمة محمية) ✅\n` +
        `• آخر فحص: ${escapeHtml(botState.lastScanAt || "الآن")}\n` +
        `• سجل منع التكرار: ${botLedger.sentJobIds.length} وظيفة\n` +
        `• إجمالي المرسل: ${botState.stats.totalSent}\n` +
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
      const summary = await runSingleBotScan(bot, client, botLedger, botState);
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

  // HARD FAIL-SAFE: Throws & exits immediately if ledger cannot be loaded (never wipes Gist!)
  const { ledger, state: cloudState, feedback } = await loadCloudGistData();
  const clients = new Map();
  for (const bot of enabledBots) {
    clients.set(bot.id, new TelegramJobClient(bot.telegramBotToken, bot.telegramChatId));
  }

  let lastGistSaveTime = 0;
  const SNAPSHOT_SYNC_INTERVAL_MS = 5 * 60 * 1000;

  const runFullScanCycle = async (forceSave = false) => {
    const snapshot = { generatedAt: new Date().toISOString(), cloud: true, bots: [] };
    let anyNewSent = false;
    for (const bot of enabledBots) {
      const botLedger = ensureBotLedger(ledger, bot.id);
      const botState = ensureBotState(cloudState, bot.id);
      const summary = await runSingleBotScan(bot, clients.get(bot.id), botLedger, botState);
      if (summary.sentCount > 0) anyNewSent = true;
      snapshot.bots.push(summary);
    }
    if (forceSave || anyNewSent || (Date.now() - lastGistSaveTime) >= SNAPSHOT_SYNC_INTERVAL_MS) {
      await saveCloudGistData({ ledger, state: cloudState, snapshot, feedback });
      lastGistSaveTime = Date.now();
    }
    return snapshot;
  };

  let lastSnapshot = await runFullScanCycle(true);
  let lastScanTime = Date.now();
  const FAST_SCAN_INTERVAL_MS = 60 * 1000;

  console.log(`[Cloud] Shift active for ${SHIFT_MINUTES}m. Real-time 60s scanning + ironclad ledger + Telegram polling...`);
  while (Date.now() - startTime < shiftMs) {
    let anyDirty = false;
    for (const bot of enabledBots) {
      const botLedger = ensureBotLedger(ledger, bot.id);
      const botState = ensureBotState(cloudState, bot.id);
      const dirty = await pollBotTelegram(bot, clients.get(bot.id), botLedger, botState, feedback);
      if (dirty) anyDirty = true;
    }
    if (anyDirty) {
      await saveCloudGistData({ ledger, state: cloudState, feedback });
      lastGistSaveTime = Date.now();
    }
    if (Date.now() - lastScanTime >= FAST_SCAN_INTERVAL_MS && (shiftMs - (Date.now() - startTime)) > 45000) {
      lastSnapshot = await runFullScanCycle(false);
      lastScanTime = Date.now();
    }
    await sleep(4000);
  }

  await saveCloudGistData({ ledger, state: cloudState, snapshot: lastSnapshot, feedback });
  await triggerNextShift();
  console.log("[Cloud] Shift completed cleanly.");
}

main().catch(async err => {
  console.error("[Cloud Fatal]", err.message);
  await triggerNextShift();
  process.exit(1);
});
