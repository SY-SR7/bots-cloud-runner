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

/** Appends one short lesson to cover-letter-knowledge.json and bumps its patch version. Text only. */
function addCoverLetterTip(file, tip) {
  if (!tip || typeof tip !== "object") return false;
  const text = (v) => String(v || "").replace(/\s+/g, " ").slice(0, 300);
  if (!text(tip.ruleApplied)) return false;
  const knowledge = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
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
  const [major, minor, patch] = String(knowledge.version || "1.0.0").split(".").map(Number);
  knowledge.version = `${major}.${minor}.${(patch || 0) + 1}`;
  fs.writeFileSync(file, JSON.stringify(knowledge, null, 2), "utf8");
  return true;
}

module.exports = { askAgentForJson, addCoverLetterTip };
