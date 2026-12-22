/**
 * Telegram Bot Client for bots/job-hunter
 * Supports rich HTML job alerts, inline action buttons (Open, Cover Letter, Save, Dismiss,
 * Flag Haram, Flag Irrelevant), and command handling (/start, /status, /scan, /saved).
 * Owner feedback flags are persisted to data/user-feedback.json for the AI Self-Improvement Loop.
 */

function escapeHtml(text) {
  if (!text) return "";
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

class TelegramJobClient {
  constructor(botToken, chatId) {
    this.token = (botToken || "").trim();
    this.chatId = String(chatId || "").trim();
    this.baseUrl = this.token ? `https://api.telegram.org/bot${this.token}` : "";
    this.offset = 0;
  }

  isConfigured() {
    return Boolean(
      this.token &&
      this.chatId &&
      !this.token.startsWith("REPLACE_WITH") &&
      !this.chatId.startsWith("REPLACE_WITH")
    );
  }

  async apiCall(method, payload = {}) {
    if (!this.isConfigured()) return { ok: false, skipped: true };
    try {
      const res = await fetch(`${this.baseUrl}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      return await res.json();
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  async sendMessage(text, options = {}) {
    return this.apiCall("sendMessage", {
      chat_id: options.chatId || this.chatId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      ...(options.replyMarkup ? { reply_markup: options.replyMarkup } : {})
    });
  }

  async answerCallbackQuery(callbackQueryId, text = "") {
    return this.apiCall("answerCallbackQuery", {
      callback_query_id: callbackQueryId,
      text,
      show_alert: false
    });
  }

  async getUpdates(timeoutSeconds = 1) {
    if (!this.isConfigured()) return [];
    const res = await this.apiCall("getUpdates", {
      offset: this.offset,
      timeout: timeoutSeconds,
      allowed_updates: ["message", "callback_query"]
    });
    if (!res.ok || !Array.isArray(res.result)) return [];
    for (const u of res.result) {
      if (u.update_id >= this.offset) this.offset = u.update_id + 1;
    }
    return res.result;
  }

  formatJobAlert(job, evaluation, botConfig) {
    const modeIcon = botConfig.mode === "computer-field" ? "💻" : "🕌";
    const halalBadge = evaluation.halal?.status === "HALAL_CLEAN" ? "✅ حلال صافية" : "⚠️ تحقق سريع";
    const locLabel = evaluation.location?.modeLabel || job.location || "Hannover";
    const skillsLine = evaluation.matchedSkills?.length
      ? `\n🎯 <b>مهارات متطابقة:</b> ${escapeHtml(evaluation.matchedSkills.slice(0, 5).join(" · "))}`
      : "";
    const compLine = evaluation.computer?.categories?.length
      ? `\n🧩 <b>التصنيف:</b> ${escapeHtml(evaluation.computer.categories.join(", "))}`
      : "";

    return [
      `${modeIcon} <b>${escapeHtml(job.title)}</b>`,
      `🏢 <b>الجهة:</b> ${escapeHtml(job.company || "غير محدد")}`,
      `📍 <b>الموقع:</b> ${escapeHtml(locLabel)}`,
      `📊 <b>الملاءمة:</b> <b>${evaluation.score}/100</b>  |  ${halalBadge}`,
      `🌐 <b>المصدر:</b> ${escapeHtml(job.sourceLabel || job.source)}${compLine}${skillsLine}`,
      job.description ? `\n📝 ${escapeHtml(job.description.slice(0, 260))}${job.description.length > 260 ? "..." : ""}` : ""
    ].filter(Boolean).join("\n");
  }

  buildJobKeyboard(job) {
    const shortId = job.id.slice(0, 32);
    const rows = [];
    if (job.url && job.url.startsWith("http")) {
      rows.push([{ text: "🔗 فتح الوظيفة والتقديم", url: job.url }]);
    }
    rows.push([
      { text: "✉️ رسالة التقديم", callback_data: `cl:${shortId}` },
      { text: "⭐ حفظ", callback_data: `save:${shortId}` }
    ]);
    rows.push([
      { text: "❌ غير حلال (علّم البوت)", callback_data: `haram:${shortId}` },
      { text: "👎 غير مناسبة", callback_data: `bad:${shortId}` }
    ]);
    return { inline_keyboard: rows };
  }

  async sendJobAlert(job, evaluation, botConfig) {
    const html = this.formatJobAlert(job, evaluation, botConfig);
    const replyMarkup = this.buildJobKeyboard(job);
    return this.sendMessage(html, { replyMarkup });
  }
}

module.exports = { TelegramJobClient, escapeHtml };
