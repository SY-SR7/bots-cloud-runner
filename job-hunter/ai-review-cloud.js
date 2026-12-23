/**
 * The two-hourly review on the cloud runner: load the private files, review, save the lessons back.
 * The rule keywords are committed by the workflow; the cover-letter texts stay in the private store.
 */
const fs = require("fs");
const { restore, save } = require("./restore-private.js");
const { LETTERS } = require("./src/cloud-ai.js");
const { main } = require("./ai-audit-safe.js");

async function run() {
  await restore();
  const before = fs.readFileSync(LETTERS, "utf8");
  await main();
  if (fs.readFileSync(LETTERS, "utf8") !== before) await save("cover-letter-knowledge.json", LETTERS);
}

run().catch((err) => {
  console.error("Cloud review failed:", err.message);
  process.exit(1);
});
