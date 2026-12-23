/**
 * AI Shadow Audit & Lifetime Self-Improvement Engine
 * Compares AI-discovered jobs against the autonomous RulesEngine,
 * diagnoses why the normal bot missed a good job (False Negative) or
 * accepted a bad/Haram job (False Positive), and safely evolves config/rules-knowledge.json.
 */

const fs = require("fs");
const path = require("path");
const { JobRulesEngine, DEFAULT_KNOWLEDGE_PATH } = require("./rules-engine.js");

const DATA_DIR = path.join(__dirname, "..", "data");
const AUDIT_GAPS_PATH = path.join(DATA_DIR, "audit-gaps.json");
const IMPROVEMENT_LOG_PATH = path.join(DATA_DIR, "improvement-log.json");

function loadJson(filePath, fallback) {
  try {
    if (fs.existsSync(filePath)) return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {}
  return fallback;
}

function saveJson(filePath, data) {
  if (!fs.existsSync(path.dirname(filePath))) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
  }
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
}

/**
 * Simulate the autonomous bot on an AI-discovered job and diagnose any gap.
 */
function auditJobAgainstAutonomousBot(job, botConfig) {
  const knowledge = JobRulesEngine.loadKnowledge(DEFAULT_KNOWLEDGE_PATH, true);
  const evaluation = JobRulesEngine.evaluateJob(job, botConfig, knowledge);

  const caughtByNormalBot = evaluation.decision === "ACCEPT";
  let diagnosis = "Autonomous bot caught this job accurately.";
  let suggestedFix = null;

  if (!caughtByNormalBot) {
    switch (evaluation.rejectCode) {
      case "NOT_COMPUTER_WORK":
        diagnosis = "Autonomous bot did not recognize this as computer/digital work.";
        suggestedFix = "Add a representative keyword from the job title/description to computerWorkCategories in config/rules-knowledge.json.";
        break;
      case "HARAM_REJECTED":
      case "HALAL_NEEDS_REVIEW":
        diagnosis = `Blocked by Halal filter (${evaluation.rejectReason}). Verify if this is a false positive keyword or genuinely Haram.`;
        suggestedFix = "If genuinely Halal, add a safe override or narrow the overly broad keyword in haramCompliance.";
        break;
      case "OUT_OF_LOCATION":
        diagnosis = `Location "${job.location}" did not match Hannover keywords or Remote keywords.`;
        suggestedFix = "Add the suburb/PLZ to hannoverLocationKeywords or remote phrasing to remoteKeywords.";
        break;
      case "SENIOR_ONLY":
        diagnosis = `Filtered by seniorExclude (${evaluation.rejectReason}).`;
        suggestedFix = "Check if the senior keyword was overly broad for student/junior roles.";
        break;
      case "LOW_SCORE":
        diagnosis = `Score ${evaluation.score} was below minScore (${botConfig?.rules?.minScore || 45}).`;
        suggestedFix = "Add relevant skills to ownerSkillBoosts or student signals to studentAndEntrySignals.positive.";
        break;
      default:
        diagnosis = `Rejected with code ${evaluation.rejectCode}: ${evaluation.rejectReason}`;
        suggestedFix = "Inspect evaluation diagnostics and adjust rules-knowledge.json.";
    }

    const gaps = loadJson(AUDIT_GAPS_PATH, []);
    gaps.push({
      timestamp: new Date().toISOString(),
      botId: botConfig?.id || "unknown",
      jobTitle: job.title,
      company: job.company,
      location: job.location,
      source: job.source || "ai-discovery",
      rejectCode: evaluation.rejectCode,
      rejectReason: evaluation.rejectReason,
      suggestedFix
    });
    saveJson(AUDIT_GAPS_PATH, gaps.slice(-300));
  }

  return {
    caughtByNormalBot,
    evaluation,
    diagnosis,
    suggestedFix
  };
}

/**
 * Safely evolve config/rules-knowledge.json and log the improvement.
 */
function applyKnowledgeImprovement({ action, category, keyword, reason, updatedBy = "ai-agent" }) {
  if (!keyword || !String(keyword).trim()) {
    throw new Error("keyword is required");
  }
  const kw = String(keyword).trim().toLowerCase();
  const knowledge = JobRulesEngine.loadKnowledge(DEFAULT_KNOWLEDGE_PATH, true);
  let targetArray = null;

  if (action === "add-computer-keyword") {
    if (!knowledge.computerWorkCategories[category]) {
      knowledge.computerWorkCategories[category] = [];
    }
    targetArray = knowledge.computerWorkCategories[category];
  } else if (action === "add-haram-keyword") {
    if (!knowledge.haramCompliance.strictRejectCategories[category]) {
      knowledge.haramCompliance.strictRejectCategories[category] = [];
    }
    targetArray = knowledge.haramCompliance.strictRejectCategories[category];
  } else if (action === "add-halal-override") {
    targetArray = knowledge.haramCompliance.halalSafeOverrides;
  } else if (action === "add-location-keyword") {
    targetArray = knowledge.hannoverLocationKeywords;
  } else if (action === "add-remote-keyword") {
    targetArray = knowledge.remoteKeywords;
  } else if (action === "add-skill-boost") {
    targetArray = knowledge.ownerSkillBoosts;
  } else if (action === "add-student-signal") {
    targetArray = knowledge.studentAndEntrySignals.positive;
  } else {
    throw new Error(`Unknown improvement action: ${action}`);
  }

  if (targetArray.includes(kw)) {
    return { changed: false, message: `Keyword "${kw}" already exists.` };
  }

  targetArray.push(kw);
  const parts = (knowledge.version || "1.0.0").split(".").map(n => parseInt(n, 10) || 0);
  parts[2] = (parts[2] || 0) + 1;
  knowledge.version = parts.join(".");
  knowledge.lastUpdated = new Date().toISOString();
  knowledge.updatedBy = updatedBy;

  saveJson(DEFAULT_KNOWLEDGE_PATH, knowledge);

  const log = loadJson(IMPROVEMENT_LOG_PATH, []);
  log.push({
    timestamp: knowledge.lastUpdated,
    version: knowledge.version,
    action,
    category: category || null,
    keyword: kw,
    reason: reason || "AI shadow audit gap resolution",
    updatedBy
  });
  saveJson(IMPROVEMENT_LOG_PATH, log.slice(-500));

  return { changed: true, version: knowledge.version, keyword: kw };
}

module.exports = {
  auditJobAgainstAutonomousBot,
  applyKnowledgeImprovement,
  AUDIT_GAPS_PATH,
  IMPROVEMENT_LOG_PATH
};
