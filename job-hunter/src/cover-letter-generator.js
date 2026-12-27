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

function generateCoverLetter(job, evaluation, profileOverride = null) {
  const profile = profileOverride || loadProfile();
  const knowledge = loadCoverLetterKnowledge();
  const lang = detectLanguage(job);
  const catKey = pickCategoryKey(evaluation);
  const shortTitle = simplifyJobTitleForBody(job.title);

  const company = job.company && job.company !== "Kleinanzeigen Inserent" && job.company !== "Unbekannter Arbeitgeber" && job.company !== "LUH / Schwarzes Brett Hannover" && job.company !== "XING Arbeitgeber" && job.company !== "StepStone Arbeitgeber"
    ? job.company
    : null;

  const focusParagraph = knowledge.categoryParagraphs?.[catKey]?.[lang]
    || knowledge.categoryParagraphs?.general_halal?.[lang]
    || (lang === "en"
      ? "I am a 5th-semester computer science student at Leibniz Universität Hannover. I work reliably, independently, and get used to new tasks quickly."
      : "Ich studiere im 5. Semester Informatik an der Leibniz Universität Hannover. Ich arbeite zuverlässig und selbstständig und finde mich schnell in neue Aufgaben ein.");

  const projectSentence = catKey !== "general_halal" ? pickBestProject(job, knowledge, lang) : null;

  const closing = knowledge.closingParagraph?.[lang]
    || (lang === "en"
      ? "My CV and current enrollment certificate are attached. I would be glad to hear from you."
      : "Meinen Lebenslauf und meine aktuelle Studienbescheinigung finden Sie im Anhang. Über eine Rückmeldung oder ein kurzes Gespräch würde ich mich sehr freuen.");

  if (lang === "en") {
    return [
      `Subject: Application – ${shortTitle}`,
      "",
      `Dear Hiring Team${company ? ` at ${company}` : ""},`,
      "",
      `I saw your open position and would like to apply.`,
      "",
      projectSentence ? `${focusParagraph} ${projectSentence}` : focusParagraph,
      "",
      closing,
      "",
      `Best regards,`,
      `${profile.fullName}`,
      `${profile.email}`
    ].join("\n");
  }

  return [
    `Betreff: Bewerbung – ${shortTitle}`,
    "",
    `Sehr geehrte Damen und Herren,`,
    "",
    `ich habe Ihre Stellenanzeige gesehen und möchte mich gerne bewerben.`,
    "",
    projectSentence ? `${focusParagraph} ${projectSentence}` : focusParagraph,
    "",
    closing,
    "",
    `Mit freundlichen Grüßen`,
    `${profile.fullName}`,
    `${profile.email}`
  ].join("\n");
}

module.exports = { generateCoverLetter, detectLanguage, loadProfile, loadCoverLetterKnowledge, CL_KNOWLEDGE_PATH };
