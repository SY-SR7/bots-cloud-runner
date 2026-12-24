/**
 * Loads the private config files (and, for the review job, the latest scan data) from the private
 * state store, so none of it is ever kept in the public repository.
 */
const fs = require("fs");
const path = require("path");

const FILES = [
  ["owner-profile.json", "config/owner-profile.json", true],
  ["cover-letter-knowledge.json", "config/cover-letter-knowledge.json", true],
  ["job-hunter-snapshot.json", "data/raw-scan-snapshot.json", false],
  ["job-hunter-feedback.json", "data/user-feedback.json", false]
];

async function store(method, body) {
  const res = await fetch(`https://api.github.com/gists/${process.env.GIST_ID}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.GIST_TOKEN}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "job-hunter"
    },
    body: body ? JSON.stringify(body) : undefined
  });
  if (!res.ok) throw new Error(`State store HTTP ${res.status}`);
  return res.json();
}

/**
 * Full text of one stored file. Once the store grows past about 1 MB the API cuts
 * later files short (`truncated`), and the whole text has to come from `raw_url`.
 */
async function readFile(file) {
  if (!file.truncated) return file.content;
  const res = await fetch(file.raw_url, { headers: { "User-Agent": "job-hunter" } });
  if (!res.ok) throw new Error(`State store HTTP ${res.status}`);
  return res.text();
}

async function restore() {
  for (let attempt = 1; ; attempt++) {
    try {
      const { files = {} } = await store("GET");
      for (const [name, target, required] of FILES) {
        const file = files[name];
        if (!file) {
          if (required) throw new Error(`${name} is missing`);
          continue;
        }
        const out = path.join(__dirname, target);
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, await readFile(file));
      }
      return;
    } catch (err) {
      if (attempt >= 5) throw err;
      await new Promise((resolve) => setTimeout(resolve, attempt * 3000));
    }
  }
}

/** Writes one private file back to the store. */
async function save(name, file) {
  await store("PATCH", { files: { [name]: { content: fs.readFileSync(file, "utf8") } } });
}

module.exports = { restore, save, readFile };

if (require.main === module) {
  restore().catch((err) => {
    console.error("Private config could not be loaded:", err.message);
    process.exit(1);
  });
}
