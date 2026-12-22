/**
 * Tailored Cover Letter & Application Message Generator (German / English)
 * Uses owner-profile.json (derived from Ammar Al Jneidi's CV & Portfolio).
 */

const fs = require("fs");
const path = require("path");

const PROFILE_PATH = path.join(__dirname, "..", "config", "owner-profile.json");

function loadProfile() {
  try {
    return JSON.parse(fs.readFileSync(PROFILE_PATH, "utf8"));
  } catch {
    return {
      fullName: "Ammar Al Jneidi",
      city: "Hannover",
      email: "amjn.inf@gmail.com",
      study: { degree: "B.Sc. Informatik", semester: 5, university: "Leibniz Universität Hannover" }
    };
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

function generateCoverLetter(job, evaluation, profileOverride = null) {
  const profile = profileOverride || loadProfile();
  const lang = detectLanguage(job);
  const cats = evaluation?.computer?.categories || [];
  const company = job.company && job.company !== "Kleinanzeigen Inserent" && job.company !== "Unbekannter Arbeitgeber"
    ? job.company
    : "Ihr Team";

  if (lang === "en") {
    const focus = cats.includes("software_web_dev")
      ? "full-stack web and software development (TypeScript, React/Next.js, Node.js/NestJS, PostgreSQL, Java, Python)"
      : cats.includes("design_media_content")
        ? "UI/UX, graphic design, social media content, and Adobe Creative Cloud / Canva"
        : "IT tools, digital workflows, automation (n8n), and fast onboarding into new software systems";

    return [
      `Subject: Application for ${job.title} – ${profile.fullName}`,
      "",
      `Dear Hiring Team at ${company},`,
      "",
      `I am writing to apply for the "${job.title}" position. I am currently a 5th-semester B.Sc. Computer Science student at Leibniz Universität Hannover with hands-on experience in ${focus}.`,
      "",
      `I work reliably, independently, and adapt quickly to new software systems and team workflows. My CV and enrollment certificate are attached, and I would be glad to share my portfolio upon request.`,
      "",
      `Best regards,`,
      `${profile.fullName}`,
      `${profile.email}`
    ].join("\n");
  }

  let focusParagraph = "Durch mein Informatikstudium (5. Fachsemester, B.Sc.) an der Leibniz Universität Hannover arbeite ich sehr zuverlässig, strukturiert und lerne mich schnell und selbstständig in neue Aufgaben und Abläufe ein.";

  if (cats.includes("software_web_dev")) {
    focusParagraph = "Als Informatikstudent im 5. Fachsemester an der Leibniz Universität Hannover bringe ich praktische Erfahrung in der Full-Stack-Entwicklung (TypeScript, React/Next.js, Node.js/NestJS, Java, Python, PostgreSQL, Git) sowie in modernen KI-Werkzeugen mit.";
  } else if (cats.includes("design_media_content")) {
    focusParagraph = "Als Informatikstudent im 5. Fachsemester verbinde ich technisches Verständnis mit sicherer Praxis in Grafikdesign, UI/UX, Foto-/Videobearbeitung (Adobe Photoshop, Premiere, After Effects, Illustrator, Canva) und Social-Media-Content.";
  } else if (cats.includes("office_backoffice_admin") || cats.includes("ecommerce_digital_marketing") || cats.includes("it_support_admin")) {
    focusParagraph = "Als Informatikstudent im 5. Fachsemester an der Leibniz Universität Hannover bin ich sehr routiniert im Umgang mit Computern, Web- und Verwaltungssystemen, Datenpflege, Workflow-Automatisierung (n8n) sowie IT-Support und arbeite mich schnell in neue Tools ein.";
  }

  return [
    `Betreff: Bewerbung als ${job.title} – ${profile.fullName}`,
    "",
    `Sehr geehrte Damen und Herren${company !== "Ihr Team" ? ` bei ${company}` : ""},`,
    "",
    `mit großem Interesse habe ich Ihre Stellenausschreibung als „${job.title}“ gesehen und bewerbe mich hiermit um diese Position.`,
    "",
    focusParagraph,
    "",
    `Ich spreche Deutsch auf C1-Niveau (telc Hochschule), bin flexibel, teamfähig und kann kurzfristig starten. Meinen Lebenslauf sowie meine aktuelle Studienbescheinigung füge ich dieser Bewerbung bei.`,
    "",
    `Über eine Rückmeldung oder ein kurzes Kennenlernen freue ich mich sehr.`,
    "",
    `Mit freundlichen Grüßen`,
    `${profile.fullName}`,
    `${profile.email}`
  ].join("\n");
}

module.exports = { generateCoverLetter, detectLanguage, loadProfile };
