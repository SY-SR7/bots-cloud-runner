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
    return {
      fullName: "Ammar Al Jneidi",
      city: "Hannover",
      email: "amjn.inf@gmail.com",
      study: { degree: "B.Sc. Informatik", semester: 5, university: "Leibniz Universität Hannover" }
    };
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

function generateCoverLetter(job, evaluation, profileOverride = null) {
  const profile = profileOverride || loadProfile();
  const knowledge = loadCoverLetterKnowledge();
  const lang = detectLanguage(job);
  const catKey = pickCategoryKey(evaluation);

  const company = job.company && job.company !== "Kleinanzeigen Inserent" && job.company !== "Unbekannter Arbeitgeber" && job.company !== "LUH / Schwarzes Brett Hannover" && job.company !== "XING Arbeitgeber" && job.company !== "StepStone Arbeitgeber"
    ? job.company
    : null;

  const focusParagraph = knowledge.categoryParagraphs?.[catKey]?.[lang]
    || knowledge.categoryParagraphs?.general_halal?.[lang]
    || (lang === "en"
      ? "As a 5th-semester B.Sc. Computer Science student at Leibniz Universität Hannover, I work reliably, independently, and adapt quickly to new tasks."
      : "Als Informatikstudent im 5. Fachsemester an der Leibniz Universität Hannover arbeite ich sehr zuverlässig, strukturiert und lerne mich schnell in neue Aufgaben ein.");

  const projectSentence = catKey !== "general_halal" ? pickBestProject(job, knowledge, lang) : null;

  const closing = knowledge.closingParagraph?.[lang]
    || (lang === "en"
      ? "I speak German at C1 level and can start at short notice. My CV and enrollment certificate are attached."
      : "Ich spreche Deutsch auf C1-Niveau (telc Hochschule), bin flexibel und kann kurzfristig starten. Meinen Lebenslauf sowie meine aktuelle Studienbescheinigung füge ich bei.");

  if (lang === "en") {
    return [
      `Subject: Application for ${job.title} – ${profile.fullName}`,
      "",
      `Dear Hiring Team${company ? ` at ${company}` : ""},`,
      "",
      `I am writing to apply for the "${job.title}" position.`,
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
    `Betreff: Bewerbung als ${job.title} – ${profile.fullName}`,
    "",
    `Sehr geehrte Damen und Herren${company ? ` bei ${company}` : ""},`,
    "",
    `mit großem Interesse habe ich Ihre Stellenausschreibung als „${job.title}“ gesehen und bewerbe mich hiermit um diese Position.`,
    "",
    projectSentence ? `${focusParagraph} ${projectSentence}` : focusParagraph,
    "",
    closing,
    "",
    `Über eine Rückmeldung oder ein kurzes Kennenlernen freue ich mich sehr.`,
    "",
    `Mit freundlichen Grüßen`,
    `${profile.fullName}`,
    `${profile.email}`
  ].join("\n");
}

module.exports = { generateCoverLetter, detectLanguage, loadProfile, loadCoverLetterKnowledge, CL_KNOWLEDGE_PATH };
