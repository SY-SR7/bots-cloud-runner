/**
 * Loads the private config files from the private state store, so they are never kept in this public repository.
 */
const fs = require("fs");
const path = require("path");

const FILES = ["owner-profile.json", "cover-letter-knowledge.json"];

async function main() {
  const { GIST_ID, GIST_TOKEN } = process.env;
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(`https://api.github.com/gists/${GIST_ID}`, {
        headers: { Authorization: `Bearer ${GIST_TOKEN}`, Accept: "application/vnd.github+json", "User-Agent": "job-hunter" }
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const store = await res.json();
      for (const name of FILES) {
        const file = store.files?.[name];
        if (!file || file.truncated) throw new Error(`${name} is missing`);
        fs.writeFileSync(path.join(__dirname, "config", name), file.content);
      }
      return;
    } catch (err) {
      if (attempt >= 5) {
        console.error("Private config could not be loaded:", err.message);
        process.exit(1);
      }
      await new Promise((resolve) => setTimeout(resolve, attempt * 3000));
    }
  }
}

main();
