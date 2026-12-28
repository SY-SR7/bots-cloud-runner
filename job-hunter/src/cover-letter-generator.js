/**
 * Tailored Cover Letter & Application Message Generator (German / English)
 * Backed by externalized config/cover-letter-knowledge.json + config/owner-profile.json
 * so the AI Self-Improvement Loop can continuously upgrade the normal bot's writing quality.
 */

const fs = require("fs");
const path = require("path");

const PROFILE_PATH = path.join(__dirname, "..", "config", "owner-profile.json");
const CL_KNOWLEDGE_PATH = path.join(__dirname, "..", "config", "cover-letter-knowledge.json");

function loadProfile() {
  try {
    return JSON.parse(fs.readFileSync(PROFILE_PATH, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return { fullName: "", city: "", email: "", study: {} };
  }
}

function loadCoverLetterKnowledge(customPath = CL_KNOWLEDGE_PATH) {
  try {
    return JSON.parse(fs.readFileSync(customPath, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return { projects: [], categoryParagraphs: {}, closingParagraph: {} };
  }
}

function detectLanguage(job) {
  const text = `${job.title} ${job.description}`.toLowerCase();
  const enMarkers = ["we are looking for", "requirements", "responsibilities", "working student", "software engineer", "remote germany", "fluent in english"];
  const deMarkers = ["wir suchen", "deine aufgaben", "ihre aufgaben", "werkstudent", "minijob", "teilzeit", "aushilfe", "bewerbung", "m/w/d", "kenntnisse"];
  const enScore = enMarkers.filter(m => text.includes(m)).length;
  const deScore = deMarkers.filter(m => text.includes(m)).length;
  return enScore > deScore && deScore === 0 ? "en" : "de";
}

function pickBestProject(job, knowledge, lang) {
  const combined = `${job.title || ""} ${job.description || ""} ${(job.tags || []).join(" ")}`.toLowerCase();
  let best = null;
  let bestHits = 0;
  for (const proj of knowledge.projects || []) {
    const hits = (proj.keywords || []).filter(kw => combined.includes(kw.toLowerCase())).length;
    if (hits > bestHits) {
      bestHits = hits;
      best = proj;
    }
  }
  return best && bestHits > 0 ? best[lang] || best.de : null;
}

function pickCategoryKey(evaluation) {
  const cats = evaluation?.computer?.categories || [];
  const priority = [
    "software_web_dev",
    "design_media_content",
    "it_support_admin",
    "ecommerce_digital_marketing",
    "data_ai_academic",
    "remote_customer_chat_support",
    "office_backoffice_admin"
  ];
  for (const p of priority) {
    if (cats.includes(p)) return p;
  }
  return "general_halal";
}

function simplifyJobTitleForBody(title) {
  return String(title || "")
    .replace(/\s*\([^)]*\)/g, "")
    .replace(/\s*\/?\.\.\.\s*$/g, "")
    .replace(/\s*[-–|]\s*(?:ab sofort|remote|homeoffice|teilzeit|minijob|100\s*%|20\s*std|30\s*std).*$/i, "")
    .replace(/\s*[-–|]\s*$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractGreeting(job, lang) {
  const source = `${job.contact || ""}\n${job.description || ""}`;
  if (lang === "en") {
    const mEn = source.match(/\b(Ms\.?|Mrs\.?|Mr\.?)\s+([A-Z][a-zA-Z-]{2,25})\b/);
    if (mEn) {
      const honor = mEn[1].endsWith(".") ? mEn[1] : `${mEn[1]}.`;
      return `Dear ${honor} ${mEn[2]},`;
    }
    return "Dear Hiring Team,";
  }

  const patterns = [
    /(?:Ansprechpartner(?:in)?|Kontakt|Auskünfte|Rückfragen|Bewerbung[^\n]{0,30}an)[^\n.]{0,60}\b(Frau|Herr)\s+([A-ZÄÖÜ][a-zäöüß-]{2,25})\b/,
    /\b(Frau|Herr)\s+([A-ZÄÖÜ][a-zäöüß-]{2,25})(?=\s*(?:,|(?:gerne?\s+)?zur Verfügung|steht Ihnen|hilft|freut sich|beantwortet|\(|E-Mail))/
  ];
  for (const rx of patterns) {
    const m = source.match(rx);
    if (m) {
      const sal = m[1] === "Frau" ? "Sehr geehrte Frau" : "Sehr geehrter Herr";
      return `${sal} ${m[2]},`;
    }
  }
  return "Sehr geehrte Damen und Herren,";
}

function buildHannoverLine(job, evaluation, lang) {
  const loc = `${job.location || ""}`.toLowerCase();
  const isRemoteOnly = Boolean(job.remote) && !loc.includes("hannover") && !/\b30\d{3}\b/.test(loc);
  const inHannover = loc.includes("hannover") || /\b30\d{3}\b/.test(loc) || loc.includes("langenhagen") || evaluation?.location?.inHannover;
  if (!inHannover || isRemoteOnly) return null;
  return lang === "en"
    ? "Since I live right in Hannover, I can easily come to the office."
    : "Da ich direkt in Hannover wohne, kann ich problemlos vor Ort vorbeikommen.";
}

function generateCoverLetter(job, evaluation, profileOverride = null, options = {}) {
  const profile = profileOverride || loadProfile();
  const knowledge = loadCoverLetterKnowledge();
  const lang = detectLanguage(job);
  const catKey = pickCategoryKey(evaluation);
  const shortTitle = simplifyJobTitleForBody(job.title);
  const greeting = extractGreeting(job, lang);
  const portfolioUrl = profile.portfolio || (knowledge.stylePreferences?.includeEmailAndPortfolio ? "https://amjn.dev" : "");
  const hannoverLine = buildHannoverLine(job, evaluation, lang);
  const followUp = Boolean(options.followUpAfterPortal);

  const focusParagraph = knowledge.categoryParagraphs?.[catKey]?.[lang]
    || knowledge.categoryParagraphs?.general_halal?.[lang]
    || (lang === "en"
      ? "I am a 5th-semester computer science student at Leibniz Universität Hannover. I work reliably, independently, and get used to new tasks quickly."
      : "Ich studiere im 5. Semester Informatik an der Leibniz Universität Hannover. Ich arbeite zuverlässig und selbstständig und finde mich schnell in neue Aufgaben ein.");

  const projectSentence = catKey !== "general_halal" ? pickBestProject(job, knowledge, lang) : null;
  const bodyCore = [focusParagraph, projectSentence, hannoverLine].filter(Boolean).join(" ");

  const closing = followUp
    ? (lang === "en"
      ? "You already received my CV and enrollment certificate via your portal; I also attached them here in case needed. I would be glad to hear from you."
      : "Meinen Lebenslauf und meine Studienbescheinigung haben Sie bereits über das Portal erhalten; bei Bedarf finden Sie beide Unterlagen auch nochmals im Anhang. Über eine Rückmeldung oder ein kurzes Gespräch würde ich mich sehr freuen.")
    : (knowledge.closingParagraph?.[lang]
      || (lang === "en"
        ? "My CV and current enrollment certificate are attached. I would be glad to hear from you."
        : "Meinen Lebenslauf und meine aktuelle Studienbescheinigung finden Sie im Anhang. Über eine Rückmeldung oder ein kurzes Gespräch würde ich mich sehr freuen."));

  const signature = [profile.fullName, profile.email, portfolioUrl].filter(Boolean);

  if (lang === "en") {
    const subject = followUp
      ? `Subject: Brief follow-up to my application – ${shortTitle}`
      : `Subject: Application – ${shortTitle}`;
    const opening = followUp
      ? `I just applied through your online portal. Since there was no field for a short note, I wanted to briefly share my background and a link to my projects.`
      : `I saw your open position and would like to apply.`;
    return [subject, "", greeting, "", opening, "", bodyCore, "", closing, "", `Best regards,`, ...signature].join("\n");
  }

  const subject = followUp
    ? `Betreff: Kurze Ergänzung zu meiner Bewerbung – ${shortTitle}`
    : `Betreff: Bewerbung – ${shortTitle}`;
  const opening = followUp
    ? `ich habe mich soeben über Ihr Online-Portal beworben. Da es dort kein Textfeld für ein kurzes Anschreiben gab, möchte ich Ihnen hiermit noch kurz meinen Hintergrund und einen Link zu meinen Projekten schicken.`
    : `ich habe Ihre Stellenanzeige gesehen und möchte mich gerne bewerben.`;
  return [subject, "", greeting, "", opening, "", bodyCore, "", closing, "", `Mit freundlichen Grüßen`, ...signature].join("\n");
}

module.exports = { generateCoverLetter, detectLanguage, loadProfile, loadCoverLetterKnowledge, CL_KNOWLEDGE_PATH };
