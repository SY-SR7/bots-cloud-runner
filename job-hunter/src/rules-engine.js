/**
 * Job Hunter Rules Engine (Autonomous Mode + AI-Auditable Diagnostics)
 * Backed by externalized config/rules-knowledge.json so AI Shadow Audit
 * can safely evolve rules over time without touching engine code.
 */

const fs = require("fs");
const path = require("path");

const DEFAULT_KNOWLEDGE_PATH = path.join(__dirname, "..", "config", "rules-knowledge.json");

function normalizeText(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function keywordMatches(text, keyword) {
  const kw = normalizeText(keyword);
  if (!kw) return false;
  // Short keywords (<= 3 chars) require word boundaries to avoid false hits (e.g., "ki ", "ai ", "dj ")
  if (kw.length <= 3 || keyword.endsWith(" ")) {
    const re = new RegExp(`(?:^|[^a-zäöüß0-9])${escapeRegex(kw)}(?:$|[^a-zäöüß0-9])`, "i");
    return re.test(text);
  }
  return text.includes(kw);
}

class JobRulesEngine {
  static knowledgeCache = null;
  static knowledgeMtime = 0;

  static loadKnowledge(customPath = DEFAULT_KNOWLEDGE_PATH, forceReload = false) {
    try {
      const stat = fs.statSync(customPath);
      if (!forceReload && this.knowledgeCache && stat.mtimeMs === this.knowledgeMtime) {
        return this.knowledgeCache;
      }
      const parsed = JSON.parse(fs.readFileSync(customPath, "utf8"));
      this.knowledgeCache = parsed;
      this.knowledgeMtime = stat.mtimeMs;
      return parsed;
    } catch (err) {
      throw new Error(`Failed to load rules-knowledge.json from ${customPath}: ${err.message}`);
    }
  }

  /**
   * Strict Islamic Halal compliance check.
   * Returns: { status: 'HALAL_CLEAN' | 'NEEDS_REVIEW' | 'HARAM_REJECTED', category, matchedKeywords }
   */
  static checkHalalCompliance(job, knowledge) {
    const combined = normalizeText(`${job.title} ${job.company} ${job.description} ${(job.tags || []).join(" ")}`);
    const hc = knowledge.haramCompliance || {};
    const strictCats = hc.strictRejectCategories || {};

    for (const [category, keywords] of Object.entries(strictCats)) {
      const hits = [];
      for (const kw of keywords) {
        if (keywordMatches(combined, kw)) {
          hits.push(kw.trim());
        }
      }
      if (hits.length > 0) {
        return {
          status: "HARAM_REJECTED",
          category,
          matchedKeywords: hits,
          reason: `Haram category "${category}" matched: ${hits.slice(0, 3).join(", ")}`
        };
      }
    }

    // Check if explicitly safe institution/context overrides review keywords
    // Never override if a review keyword appears directly in the company name or job title
    const titleCompany = normalizeText(`${job.title} ${job.company}`);
    const safeOverrides = hc.halalSafeOverrides || [];
    const hasSafeOverride = safeOverrides.some(kw => keywordMatches(titleCompany, kw));

    const reviewHits = [];
    for (const kw of hc.needsReviewKeywords || []) {
      if (keywordMatches(combined, kw)) {
        reviewHits.push(kw.trim());
      }
    }

    const reviewInTitleOrCompany = reviewHits.some(kw => keywordMatches(titleCompany, kw));
    if (reviewHits.length > 0 && (!hasSafeOverride || reviewInTitleOrCompany)) {
      return {
        status: "NEEDS_REVIEW",
        category: "ambiguous_sector",
        matchedKeywords: reviewHits,
        reason: `Needs quick Halal verification (matched: ${reviewHits.slice(0, 3).join(", ")})`
      };
    }

    return {
      status: "HALAL_CLEAN",
      category: null,
      matchedKeywords: [],
      reason: "Clean of Haram indicators"
    };
  }

  /**
   * Detect if a job is computer-based (programming OR non-programming computer work).
   */
  static classifyComputerWork(job, knowledge) {
    const titleNorm = normalizeText(job.title);
    const fullNorm = normalizeText(`${job.title} ${job.description} ${(job.tags || []).join(" ")}`);
    const categories = knowledge.computerWorkCategories || {};

    const matchedCategories = [];
    const matchedKeywords = [];
    let titleMatchCount = 0;

    for (const [cat, keywords] of Object.entries(categories)) {
      const catHits = [];
      for (const kw of keywords) {
        if (keywordMatches(titleNorm, kw)) {
          catHits.push(kw.trim());
          titleMatchCount++;
        } else if (keywordMatches(fullNorm, kw)) {
          catHits.push(kw.trim());
        }
      }
      if (catHits.length > 0) {
        matchedCategories.push(cat);
        matchedKeywords.push(...catHits.slice(0, 4));
      }
    }

    const isComputerWork = matchedCategories.length > 0;
    const confidence = titleMatchCount > 0 ? "HIGH" : matchedKeywords.length >= 2 ? "MEDIUM" : isComputerWork ? "LOW" : "NONE";

    return {
      isComputerWork,
      confidence,
      categories: matchedCategories,
      matchedKeywords: [...new Set(matchedKeywords)].slice(0, 10)
    };
  }

  /**
   * Validate location (Hannover perimeter) or Remote Germany eligibility.
   */
  static checkLocationAndRemote(job, knowledge, botRules = {}) {
    const locOnlyNorm = normalizeText(job.location);
    const fullNorm = normalizeText(`${job.location} ${job.title} ${job.description} ${(job.tags || []).join(" ")}`);
    const remoteKws = knowledge.remoteKeywords || [];
    const hannoverKws = knowledge.hannoverLocationKeywords || [];

    const titleAndCmpNorm = normalizeText(`${job.title} ${job.company}`);
    const otherRegionCities = ["braunschweig", "göttingen", "goettingen", "wolfsburg", "celle", "peine", "hameln", "goslar", "salzgitter"];
    const titleMentionsOtherCity = otherRegionCities.some(c => keywordMatches(titleAndCmpNorm, c));
    const titleMentionsHannover = hannoverKws.some(kw => keywordMatches(titleAndCmpNorm, kw)) || titleAndCmpNorm.includes("hannover");
    const isBroadMetroRegion = locOnlyNorm.includes("metropolregion") && !titleMentionsHannover;

    const hannoverPlz = /\b30[0-9]{3}\b/.test(locOnlyNorm) || /\b31(?:2[0-9]{2}|3[0-9]{2}|5[0-9]{2}|6[0-9]{2}|8[0-9]{2})\b/.test(locOnlyNorm);
    const isInHannover = !(isBroadMetroRegion && titleMentionsOtherCity) && (
      hannoverPlz ||
      hannoverKws.some(kw => keywordMatches(locOnlyNorm, kw)) ||
      locOnlyNorm.includes("hannover")
    );

    const hasRemoteSignal = !job.remoteVerifiedFalse && (Boolean(job.remote) || remoteKws.some(kw => keywordMatches(fullNorm, kw)));
    const hasOnlineInterviewSignal = !job.remoteVerifiedFalse && /(online[\s-]*interview|video[\s-]*interview|videocall|bewerbungsgespräch\s*online|per\s*video|vorstellungsgespräch\s*online)/i.test(fullNorm);
    const hasMandatoryOnsiteElsewhere = !isInHannover && /(präsenzpflicht|vor ort in (?!hannover)|anwesenheitspflicht|keine remote|kein homeoffice|100%\s*vor\s*ort)/i.test(fullNorm);
    const isRemote = hasRemoteSignal && !hasMandatoryOnsiteElsewhere;

    if (isInHannover) {
      return { qualified: true, isRemote, isInHannover: true, modeLabel: isRemote ? "Hannover / Remote" : "Hannover" };
    }

    if ((isRemote || hasOnlineInterviewSignal) && botRules.allowRemoteGermany !== false) {
      const label = isRemote ? "Remote / أونلاين (خارج هانوفر)" : "مقابلة أونلاين (تحقق من الحضور)";
      return { qualified: true, isRemote, isInHannover: false, modeLabel: label };
    }

    return {
      qualified: false,
      isRemote: false,
      isInHannover: false,
      modeLabel: job.location || "Unbekannt",
      rejectReason: `Location "${job.location || "unknown"}" is outside Hannover and not Remote/Online`
    };
  }

  /**
   * Check freshness against maxAgeDays.
   */
  static checkFreshness(job, maxAgeDays = 10) {
    if (!job.postedAt) return { fresh: true, ageDays: null };
    const ts = Date.parse(job.postedAt);
    if (Number.isNaN(ts)) return { fresh: true, ageDays: null };
    const ageDays = Math.max(0, (Date.now() - ts) / (1000 * 60 * 60 * 24));
    return {
      fresh: ageDays <= maxAgeDays,
      ageDays: Math.round(ageDays * 10) / 10
    };
  }

  /**
   * Main evaluation entry point for a single job against a specific bot config.
   * Always returns rich diagnostics for AI Shadow Audit.
   */
  static evaluateJob(job, botConfig, knowledgeOverride = null) {
    const knowledge = knowledgeOverride || this.loadKnowledge();
    const rules = (botConfig && botConfig.rules) || {};
    const combined = normalizeText(`${job.title} ${job.company} ${job.description} ${(job.tags || []).join(" ")}`);
    const titleNorm = normalizeText(job.title);

    const diagnostics = {
      botId: botConfig?.id || "unknown",
      mode: botConfig?.mode || "halal-general",
      decision: "REJECT",
      score: 0,
      rejectCode: null,
      rejectReason: null,
      reasons: [],
      halal: null,
      computer: null,
      location: null,
      freshness: null,
      matchedSkills: [],
      studentSignals: []
    };

    // 1. Freshness check
    const freshness = this.checkFreshness(job, rules.maxAgeDays || 10);
    diagnostics.freshness = freshness;
    if (!freshness.fresh) {
      diagnostics.rejectCode = "STALE_JOB";
      diagnostics.rejectReason = `Job is ${freshness.ageDays} days old (limit: ${rules.maxAgeDays || 10}d)`;
      return diagnostics;
    }

    // 2. Mandatory Halal compliance check (applies to ALL bots)
    const halal = this.checkHalalCompliance(job, knowledge);
    diagnostics.halal = halal;
    if (halal.status === "HARAM_REJECTED") {
      diagnostics.rejectCode = "HARAM_REJECTED";
      diagnostics.rejectReason = halal.reason;
      return diagnostics;
    }
    if (halal.status === "NEEDS_REVIEW" && !rules.allowNeedsReviewHalal) {
      diagnostics.rejectCode = "HALAL_NEEDS_REVIEW";
      diagnostics.rejectReason = halal.reason;
      return diagnostics;
    }

    // 3. Location / Remote check
    const loc = this.checkLocationAndRemote(job, knowledge, rules);
    diagnostics.location = loc;
    if (!loc.qualified) {
      diagnostics.rejectCode = "OUT_OF_LOCATION";
      diagnostics.rejectReason = loc.rejectReason;
      return diagnostics;
    }

    // 4. Hard exclusions (Ausbildung-only, LKW, Pflegefachkraft, Weiterbildung traps, job-seeker ads)
    const titleAndCompanyNorm = normalizeText(`${job.title} ${job.company}`);
    const descLeadNorm = normalizeText(String(job.description || "").slice(0, 220));
    const isJobSeekerAd = /\bsucht\s+(?:einen?\s+|eine\s+)?(?:nebenjob|minijob|mini-job|job|arbeit|stelle|teilzeit|aushilfe|werkstudentenstelle|beschäftigung)\b/i.test(titleNorm) ||
      /\bich suche\s+(?:eine|einen|ein|nebenbei|langfristig|ab sofort)?\s*(?:stelle|anstellung|tätigkeit|arbeit|beschäftigung|job|minijob|nebenjob|teilzeit|werkstudentenstelle)\b/i.test(descLeadNorm) ||
      /\b(?:ich bin auf der suche nach|auf der suche nach einem? (?:minijob|nebenjob|job|stelle))\b/i.test(descLeadNorm) ||
      /\b(?:gesucht|suche)\b/i.test(titleNorm) && /\bich suche\b/i.test(descLeadNorm);
    if (isJobSeekerAd) {
      diagnostics.rejectCode = "HARD_EXCLUDED_ROLE";
      diagnostics.rejectReason = "Job-seeker advertisement (Stellengesuch), not a vacancy";
      return diagnostics;
    }
    if (/\bausbildung\b/i.test(titleNorm) && !/(werkstudent|minijob|hiwi|studentische)/i.test(titleNorm)) {
      diagnostics.rejectCode = "HARD_EXCLUDED_ROLE";
      diagnostics.rejectReason = "Ausbildung role excluded from student/part-time search";
      return diagnostics;
    }
    for (const ex of knowledge.generalHardExclusions || []) {
      if (keywordMatches(titleAndCompanyNorm, ex)) {
        diagnostics.rejectCode = "HARD_EXCLUDED_ROLE";
        diagnostics.rejectReason = `Excluded role/provider: "${ex}"`;
        return diagnostics;
      }
    }

    // 5. Senior / high-experience exclusion
    const seniorHits = (knowledge.studentAndEntrySignals?.seniorExclude || []).filter(kw => keywordMatches(titleNorm, kw) || (kw.includes("jahre") && keywordMatches(combined, kw)));
    if (rules.excludeSeniorOnly !== false && seniorHits.length > 0) {
      diagnostics.rejectCode = "SENIOR_ONLY";
      diagnostics.rejectReason = `Requires senior/unrelated qualification: ${seniorHits.slice(0, 2).join(", ")}`;
      return diagnostics;
    }

    // 5b. Strict Teilzeit / Minijob / Werkstudent / HiWi / Aushilfe enforcement
    const partTimeAllowed = /(teilzeit|minijob|mini-job|werkstudent|werkstudierend|aushilfe|nebenjob|hiwi|hilfskraft|studentische|working\s*student|part-time|part\s*time|geringfügig|538|556|praktik|studentenjob|student\*?in|20\s*std|15\s*std|10\s*std|10\s*[-–]\s*20\s*stunden|15\s*[-–]\s*20\s*stunden)/i;
    const vollzeitOnly = /(vollzeit|full-time|full\s*time|40\s*stunden|38,5\s*stunden|38\.5\s*stunden|39\s*stunden|festanstellung)/i;
    const fullTimeSalary = /(?:\b(?:3[5-9]|[4-9]\d|1\d\d)\s*(?:\.\s*000|,\s*000|000|k)\b|\b(?:3[5-9]|[4-9]\d|1\d\d)\s*[-–]\s*(?:[4-9]\d|1\d\d)\s*(?:k|(?:\.|,)?000)\b|jahresgehalt|bruttojahresgehalt|jahresbrutto)/i;
    const hasPartTimeSignal = partTimeAllowed.test(combined);

    if (rules.excludeVollzeitOnly !== false && vollzeitOnly.test(combined) && !hasPartTimeSignal) {
      diagnostics.rejectCode = "VOLLZEIT_ONLY";
      diagnostics.rejectReason = "Full-time (Vollzeit) only without Teilzeit/Minijob/Werkstudent option";
      return diagnostics;
    }

    if (rules.excludeVollzeitOnly !== false && fullTimeSalary.test(combined) && !hasPartTimeSignal) {
      diagnostics.rejectCode = "VOLLZEIT_SALARY_IMPLIED";
      diagnostics.rejectReason = "Full-time annual salary (e.g. 40k-80k+/year) detected without Teilzeit/Werkstudent option";
      return diagnostics;
    }

    if (rules.requirePartTimeOrStudent !== false && !hasPartTimeSignal) {
      diagnostics.rejectCode = "NO_PARTTIME_SIGNAL";
      diagnostics.rejectReason = "Missing explicit Teilzeit / Minijob / Werkstudent / HiWi / Aushilfe contract type";
      return diagnostics;
    }

    // 6. Computer-work classification
    const computer = this.classifyComputerWork(job, knowledge);
    // Prevent physical jobs (e.g. "Reinigungskraft für Büro", "Kundenservice und Lager", "Anhängerservice")
    // from leaking into job-computer-field unless title explicitly signals real IT/software/design/digital work
    const physicalNonComputerTitle = /(reinigungskraft|putzhilfe|gebäudereinigung|hausmeister|fahrzeugpfleger|anhängerservice|lagerhelfer|lagermitarbeiter|kommissionier|staplerfahrer|kurierfahrer|auslieferungsfahrer|zusteller|umzugshelfer|küchenhilfe|küchenhelfer|gärtner|und\s*lager|im\s*lager|im\s*verkauf|warenverräumung|operationstechnisch|anästhesietechnisch|medizinische[rn]?\s*fachangestellt|zahnmedizinische[rn]?\s*fachangestellt|tiermedizinische[rn]?\s*fachangestellt|pharmazeutisch[\s-]*technisch|krankenpfleg|altenpfleg|notfallsanitäter|rettungssanitäter|physiotherap|ergotherap|hebamme|pflegehelfer|pflegeassistent|\bota\b|\bata\b|\bmfa\b|\bzfa\b)/i;
    const realTechTitle = /\b(?:software|entwickler|developer|informatik|it\b|web|frontend|backend|full[\s-]*stack|data\b|daten|ki\b|ai\b|design|grafik|video|social\s*media|seo\b|e-commerce|onlineshop|sap\b|devops|qa\b|helpdesk|support\s*specialist|backoffice|sachbearbeiter)/i;
    if (physicalNonComputerTitle.test(titleNorm) && !realTechTitle.test(titleNorm)) {
      computer.isComputerWork = false;
      computer.confidence = "NONE";
      computer.categories = [];
    }
    diagnostics.computer = computer;
    if (rules.requireComputerWork && !computer.isComputerWork) {
      diagnostics.rejectCode = "NOT_COMPUTER_WORK";
      diagnostics.rejectReason = "No computer/IT/office/digital work keywords matched (or physical non-IT role)";
      return diagnostics;
    }

    // 7. Compute Match Score (0 - 100)
    let score = 40;
    if (halal.status === "HALAL_CLEAN") {
      score += 10;
      diagnostics.reasons.push("Halal Clean ✅");
    } else {
      diagnostics.reasons.push("Halal Review ⚠️");
    }

    if (loc.isInHannover) {
      score += 12;
      diagnostics.reasons.push("Hannover 📍");
    } else if (loc.isRemote) {
      score += 10;
      diagnostics.reasons.push("Remote 💻");
    }

    const studentHits = (knowledge.studentAndEntrySignals?.positive || []).filter(kw => keywordMatches(combined, kw));
    diagnostics.studentSignals = studentHits.slice(0, 5);
    if (studentHits.length > 0) {
      score += Math.min(18, studentHits.length * 6);
      diagnostics.reasons.push(`Student/Entry-friendly (${studentHits.slice(0, 2).join(", ")})`);
    }

    if (computer.isComputerWork) {
      score += computer.confidence === "HIGH" ? 15 : computer.confidence === "MEDIUM" ? 10 : 5;
      diagnostics.reasons.push(`Computer: ${computer.categories.slice(0, 2).join(", ")}`);
    }

    const skillHits = (knowledge.ownerSkillBoosts || []).filter(kw => keywordMatches(combined, kw));
    diagnostics.matchedSkills = skillHits.slice(0, 8);
    if (skillHits.length > 0) {
      score += Math.min(15, skillHits.length * 4);
      diagnostics.reasons.push(`Skills: ${skillHits.slice(0, 3).join(", ")}`);
    }

    // Slight boost for university jobs
    if (job.source === "luh-uni" || job.source === "stellenticket-luh") {
      score += 8;
      diagnostics.reasons.push("LUH University Portal 🎓");
    }

    score = Math.min(100, Math.max(0, score));
    diagnostics.score = score;

    const minScore = typeof rules.minScore === "number" ? rules.minScore : 45;
    if (score < minScore) {
      diagnostics.rejectCode = "LOW_SCORE";
      diagnostics.rejectReason = `Score ${score} below threshold ${minScore}`;
      return diagnostics;
    }

    diagnostics.decision = "ACCEPT";
    return diagnostics;
  }
}

module.exports = { JobRulesEngine, DEFAULT_KNOWLEDGE_PATH, normalizeText };
