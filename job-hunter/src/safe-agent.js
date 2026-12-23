/**
 * Asks the Antigravity CLI a question about UNTRUSTED text (job adverts) without giving it any tool.
 * Job adverts can contain instructions aimed at the model, so it must not be able to run commands,
 * read or write files or open links. The answer is plain JSON that the calling script validates.
 *
 * Note: leaving out --dangerously-skip-permissions is NOT enough in --print mode; the deny list is what blocks.
 */
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const AGY_EXE = path.join(os.homedir(), "AppData", "Local", "agy", "bin", "agy.exe");
const SETTINGS = JSON.stringify({
  permissions: { deny: ["command(*)", "write_file(*)", "read_file(*)", "read_url(*)", "mcp(*)"], allow: [] },
  toolPermission: "strict"
});
const MAX_PROMPT = 28000; // Windows limits the whole command line to about 32k characters.

function askAgentForJson(prompt, timeout = 200000) {
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "safe-agent-"));
  try {
    const out = execFileSync(
      AGY_EXE,
      [
        "--print", prompt.slice(0, MAX_PROMPT),
        "--sandbox",
        "--settings", SETTINGS,
        "--disable-slash-commands",
        "--effort", "low",
        "--print-timeout", "3m0s"
      ],
      { cwd: emptyDir, encoding: "utf8", windowsHide: true, timeout, maxBuffer: 4 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }
    );
    const start = out.indexOf("{");
    const end = out.lastIndexOf("}");
    if (start < 0 || end <= start) throw new Error("The agent did not answer with JSON");
    return JSON.parse(out.slice(start, end + 1));
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
}

/** What the prompts tell the model about improving the texts the normal bot writes with. */
const EDITS_HELP =
  'To improve the normal bot, you may add up to 4 "edits": {"kind":"keyword","project":"<project id>","keyword":""} or {"kind":"paragraph","category":"<category key>","lang":"de|en","text":"<whole new paragraph>"} or {"kind":"closing","lang":"de|en","text":""}. Never invent skills; no links, addresses or phone numbers. An empty list is fine.';

// Links, addresses, phone numbers and markup never belong in a letter text written by a model.
const UNSAFE_TEXT = /https?:|www\.|@|\+?\d[\d ()\/-]{7,}|[<>]/i;

/** Applies the model's edits to the texts the normal bot uses; anything unexpected is ignored. */
function applyEdits(knowledge, edits) {
  let changes = 0;
  for (const edit of (Array.isArray(edits) ? edits : []).slice(0, 4)) {
    if (edit?.kind === "keyword") {
      const project = (knowledge.projects || []).find((p) => p.id === edit.project);
      const keyword = String(edit.keyword || "").trim().toLowerCase();
      if (!project || !/^[\p{L}\p{N} .+#\/-]{3,40}$/u.test(keyword) || project.keywords.includes(keyword)) continue;
      project.keywords.push(keyword);
      changes++;
    } else if (edit?.kind === "paragraph" || edit?.kind === "closing") {
      const group = edit.kind === "closing" ? knowledge.closingParagraph
        : Object.hasOwn(knowledge.categoryParagraphs || {}, String(edit.category)) ? knowledge.categoryParagraphs[edit.category] : null;
      const text = String(edit.text || "").replace(/\s+/g, " ").trim();
      if (!group || !["de", "en"].includes(edit.lang) || typeof group[edit.lang] !== "string") continue;
      if (text.length < 40 || text.length > 700 || UNSAFE_TEXT.test(text) || text === group[edit.lang]) continue;
      group[edit.lang] = text;
      changes++;
    }
  }
  return changes;
}

/** Saves the model's lesson and text edits to cover-letter-knowledge.json and bumps its patch version. */
function addCoverLetterTip(file, tip, edits) {
  const text = (v) => String(v || "").replace(/\s+/g, " ").slice(0, 300);
  const knowledge = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  let changes = applyEdits(knowledge, edits);
  if (tip && typeof tip === "object" && text(tip.ruleApplied)) {
    knowledge.learnedTips = [
      ...(knowledge.learnedTips || []),
      {
        date: new Date().toISOString().slice(0, 10),
        jobTitle: text(tip.jobTitle),
        difference: text(tip.difference),
        why: text(tip.why),
        ruleApplied: text(tip.ruleApplied)
      }
    ].slice(-50);
    changes++;
  }
  if (!changes) return false;
  const [major, minor, patch] = String(knowledge.version || "1.0.0").split(".").map(Number);
  knowledge.version = `${major}.${minor}.${(patch || 0) + 1}`;
  fs.writeFileSync(file, JSON.stringify(knowledge, null, 2), "utf8");
  return true;
}

module.exports = { askAgentForJson, addCoverLetterTip, EDITS_HELP };
