/**
 * Real Job Sources Fetcher for bots/job-hunter
 * Zero paid API keys required. Supports:
 * 1. Bundesagentur für Arbeit (Official Jobbörse API)
 * 2. Arbeitnow Public Job Board API
 * 3. Leibniz Universität Hannover (LUH) Stellenangebote
 * 4. Kleinanzeigen Jobs (Hannover)
 * 5. LinkedIn Public Guest Job Search
 */

const crypto = require("crypto");
const { fetchStudipSchwarzesBrett } = require("./studip-source.js");

const USER_AGENTS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0"
];

function getHeaders(extra = {}) {
  return {
    "User-Agent": USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)],
    "Accept-Language": "de-DE,de;q=0.9,en-US;q=0.8,en;q=0.7",
    ...extra
  };
}

function cleanHtml(html) {
  if (!html) return "";
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function makeStableId(source, rawIdOrUrl) {
  const hash = crypto.createHash("sha1").update(`${source}:${rawIdOrUrl}`).digest("hex").slice(0, 14);
  return `${source}_${hash}`;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Source 1: Bundesagentur für Arbeit (Official Jobbörse API)
 */
async function fetchArbeitsagentur({ queries = ["Werkstudent", "Minijob", "IT", "Büro"], city = "Hannover", radiusKm = 25, maxAgeDays = 7 } = {}) {
  const results = [];
  const seen = new Set();

  for (const q of queries) {
    try {
      const params = new URLSearchParams({
        was: q,
        wo: city,
        umkreis: String(radiusKm),
        size: "25",
        page: "1",
        veroeffentlichtseit: String(Math.min(100, Math.max(1, maxAgeDays)))
      });
      const url = `https://rest.arbeitsagentur.de/jobboerse/jobsuche-service/pc/v4/jobs?${params.toString()}`;
      const res = await fetchWithTimeout(url, {
        headers: getHeaders({
          "X-API-Key": "jobboerse-jobsuche",
          "Accept": "application/json"
        })
      });
      if (!res.ok) continue;
      const data = await res.json();
      const jobs = Array.isArray(data.stellenangebote) ? data.stellenangebote : [];

      for (const item of jobs) {
        const ref = item.refnr || item.hashId || `${item.titel}-${item.arbeitgeber}`;
        if (seen.has(ref)) continue;
        seen.add(ref);

        const ort = item.arbeitsort?.ort || city;
        const plz = item.arbeitsort?.plz || "";
        const jobUrl = item.externeUrl || (item.refnr ? `https://www.arbeitsagentur.de/jobsuche/jobdetail/${encodeURIComponent(item.refnr)}` : "https://www.arbeitsagentur.de/jobsuche/");

        results.push({
          id: makeStableId("arbeitsagentur", ref),
          source: "arbeitsagentur",
          sourceLabel: "Arbeitsagentur",
          title: item.titel || item.beruf || "Unbekannte Stelle",
          company: item.arbeitgeber || "Unbekannter Arbeitgeber",
          location: `${plz} ${ort}`.trim(),
          remote: /remote|homeoffice|home office/i.test(`${item.titel || ""} ${item.beruf || ""}`),
          url: jobUrl,
          postedAt: item.aktuelleVeroeffentlichungsdatum || item.modifikationsTimestamp || new Date().toISOString(),
          description: [item.beruf, item.arbeitsort?.region, `Query: ${q}`].filter(Boolean).join(" | "),
          tags: [q, item.beruf].filter(Boolean)
        });
      }
    } catch (err) {
      console.error(`[Source:arbeitsagentur] Query "${q}" failed:`, err.message);
    }
  }

  return results;
}

/**
 * Source 2: Arbeitnow Public Job Board API (Germany Tech / Office / Remote)
 */
async function fetchArbeitnow() {
  const results = [];
  try {
    const res = await fetchWithTimeout("https://www.arbeitnow.com/api/job-board-api", {
      headers: getHeaders({ Accept: "application/json" })
    });
    if (!res.ok) return results;
    const json = await res.json();
    const list = Array.isArray(json.data) ? json.data : [];

    for (const item of list.slice(0, 60)) {
      const postedAt = item.created_at ? new Date(item.created_at * 1000).toISOString() : new Date().toISOString();
      results.push({
        id: makeStableId("arbeitnow", item.slug || item.url),
        source: "arbeitnow",
        sourceLabel: "Arbeitnow",
        title: item.title || "Untitled",
        company: item.company_name || "Unknown",
        location: item.location || (item.remote ? "Remote (Germany)" : "Germany"),
        remote: Boolean(item.remote),
        url: item.url || "",
        postedAt,
        description: cleanHtml(item.description || "").slice(0, 1200),
        tags: [...(item.tags || []), ...(item.job_types || [])]
      });
    }
  } catch (err) {
    console.error("[Source:arbeitnow] Failed:", err.message);
  }
  return results;
}

/**
 * Source 3: Leibniz Universität Hannover (LUH) Stellenangebote / HiWi Portal
 */
async function fetchLuhUni() {
  const results = [];
  const urls = [
    "https://www.uni-hannover.de/de/universitaet/stellenangebote-arbeit-an-der-uni/jobboerse",
    "https://www.uni-hannover.de/de/universitaet/stellenangebote-arbeit-an-der-uni/studentische-hilfskraefte"
  ];
  const seen = new Set();

  for (const pageUrl of urls) {
    try {
      const res = await fetchWithTimeout(pageUrl, { headers: getHeaders() });
      if (!res.ok) continue;
      const html = await res.text();
      const linkRegex = /<a[^>]+href="([^"]*(?:jobboerse\/job|stellenangebot\/\d|hiwi\/\d|tx_luhjobs|jobid=)[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;
      const navNoise = /^(zurücksetzen|stellenangebote|zur internen webseite|wir bilden aus|das bieten wir|flexible arbeitsmodelle|mehr erfahren|zur übersicht|datenschutz|impressum|stellenangebote & arbeit)/i;
      let m;
      while ((m = linkRegex.exec(html)) !== null) {
        let href = m[1];
        const title = cleanHtml(m[2]);
        if (!title || title.length < 18 || navNoise.test(title) || /informationsseite zu den|internen webseite/i.test(title)) continue;
        if (href.startsWith("/")) href = `https://www.uni-hannover.de${href}`;
        if (!href.startsWith("http") || href === pageUrl || seen.has(href)) continue;
        seen.add(href);

        results.push({
          id: makeStableId("luh-uni", href),
          source: "luh-uni",
          sourceLabel: "LUH Uni Hannover",
          title,
          company: "Leibniz Universität Hannover",
          location: "30167 Hannover",
          remote: /remote|homeoffice/i.test(title),
          url: href,
          postedAt: new Date().toISOString(),
          description: `Leibniz Universität Hannover Stellenangebot: ${title}`,
          tags: ["Universität", "Studentische Hilfskraft", "Hannover"]
        });
      }
    } catch (err) {
      console.error(`[Source:luh-uni] Failed ${pageUrl}:`, err.message);
    }
  }
  return results;
}

/**
 * Source 4: Kleinanzeigen Jobs (Hannover)
 */
async function fetchKleinanzeigenJobs() {
  const results = [];
  const urls = [
    "https://www.kleinanzeigen.de/s-jobs/hannover/c102l3155",
    "https://www.kleinanzeigen.de/s-jobs/hannover/werkstudent/k0c102l3155",
    "https://www.kleinanzeigen.de/s-jobs/hannover/minijob/k0c102l3155"
  ];
  const seen = new Set();

  for (const pageUrl of urls) {
    try {
      const res = await fetchWithTimeout(pageUrl, { headers: getHeaders() });
      if (!res.ok) continue;
      const html = await res.text();
      const blocks = html.split(/<article[^>]*class="[^"]*aditem[^"]*"/i).slice(1);

      for (const block of blocks.slice(0, 25)) {
        const idMatch = block.match(/data-adid="(\d+)"/i);
        const hrefMatch = block.match(/href="(\/s-anzeige\/[^"]+)"/i);
        const titleMatch = block.match(/<a[^>]*class="[^"]*ellipsis[^"]*"[^>]*>([\s\S]*?)<\/a>/i);
        const descMatch = block.match(/<p[^>]*class="[^"]*aditem-main--middle--description[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
        const locMatch = block.match(/<div[^>]*class="[^"]*aditem-main--top--left[^"]*"[^>]*>([\s\S]*?)<\/div>/i);

        if (!hrefMatch || !titleMatch) continue;
        const adId = idMatch ? idMatch[1] : hrefMatch[1];
        if (seen.has(adId)) continue;
        seen.add(adId);

        const title = cleanHtml(titleMatch[1]);
        const description = cleanHtml(descMatch ? descMatch[1] : "");
        const location = cleanHtml(locMatch ? locMatch[1] : "Hannover");

        results.push({
          id: makeStableId("kleinanzeigen-jobs", adId),
          source: "kleinanzeigen-jobs",
          sourceLabel: "Kleinanzeigen Jobs",
          title,
          company: "Kleinanzeigen Inserent",
          location: location || "Hannover",
          remote: /remote|homeoffice|home office/i.test(`${title} ${description}`),
          url: `https://www.kleinanzeigen.de${hrefMatch[1]}`,
          postedAt: new Date().toISOString(),
          description,
          tags: ["Kleinanzeigen", "Hannover"]
        });
      }
    } catch (err) {
      console.error(`[Source:kleinanzeigen-jobs] Failed ${pageUrl}:`, err.message);
    }
  }
  return results;
}

/**
 * Source 5: LinkedIn Public Guest Job Search (No login required)
 */
async function fetchLinkedInGuest({ queries = ["Werkstudent Informatik", "IT Support Werkstudent", "Backoffice Remote"], location = "Hannover, Lower Saxony, Germany", maxAgeDays = 14 } = {}) {
  const results = [];
  const seen = new Set();
  const tprSeconds = Math.max(86400, Math.min(1209600, (maxAgeDays || 14) * 86400));

  for (const q of queries) {
    try {
      const params = new URLSearchParams({
        keywords: q,
        location,
        f_TPR: `r${tprSeconds}`, // Strict last 14 days
        sortBy: "DD",            // Most Recent first (catch brand-new jobs immediately!)
        start: "0"
      });
      const url = `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?${params.toString()}`;
      const res = await fetchWithTimeout(url, { headers: getHeaders() });
      if (!res.ok) continue;
      const html = await res.text();
      const cards = html.split(/<li>/i).slice(1);

      for (const card of cards.slice(0, 15)) {
        const linkMatch = card.match(/href="(https:\/\/[^"]*linkedin\.com\/jobs\/view\/[^"?]+)/i);
        const titleMatch = card.match(/<h3[^>]*class="[^"]*base-search-card__title[^"]*"[^>]*>([\s\S]*?)<\/h3>/i);
        const companyMatch = card.match(/<h4[^>]*class="[^"]*base-search-card__subtitle[^"]*"[^>]*>([\s\S]*?)<\/h4>/i);
        const locMatch = card.match(/<span[^>]*class="[^"]*job-search-card__location[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
        const dateMatch = card.match(/datetime="([^"]+)"/i);

        if (!linkMatch || !titleMatch) continue;
        const jobUrl = linkMatch[1];
        if (seen.has(jobUrl)) continue;
        seen.add(jobUrl);

        const title = cleanHtml(titleMatch[1]);
        const company = cleanHtml(companyMatch ? companyMatch[1] : "LinkedIn Employer");
        const loc = cleanHtml(locMatch ? locMatch[1] : location);

        results.push({
          id: makeStableId("linkedin-guest", jobUrl),
          source: "linkedin-guest",
          sourceLabel: "LinkedIn",
          title,
          company,
          location: loc,
          remote: /remote|homeoffice|deutschland/i.test(`${title} ${loc}`),
          url: jobUrl,
          postedAt: dateMatch ? dateMatch[1] : new Date().toISOString(),
          description: `LinkedIn Suche: ${q} | ${title} bei ${company} (${loc})`,
          tags: ["LinkedIn", q]
        });
      }
    } catch (err) {
      console.error(`[Source:linkedin-guest] Query "${q}" failed:`, err.message);
    }
  }
  return results;
}

/**
 * Fetch all requested sources in parallel and deduplicate by URL/ID.
 */
async function fetchJobsForSources(sourceNames, options = {}) {
  const tasks = [];
  const uniqueSources = [...new Set(sourceNames || [])];

  for (const s of uniqueSources) {
    if (s === "arbeitsagentur") {
      tasks.push(fetchArbeitsagentur(options.arbeitsagentur || {}));
    } else if (s === "arbeitnow") {
      tasks.push(fetchArbeitnow());
    } else if (s === "luh-uni") {
      tasks.push(fetchLuhUni());
    } else if (s === "luh-studip") {
      tasks.push(fetchStudipSchwarzesBrett());
    } else if (s === "kleinanzeigen-jobs") {
      tasks.push(fetchKleinanzeigenJobs());
    } else if (s === "linkedin-guest") {
      tasks.push(fetchLinkedInGuest(options.linkedin || {}));
    }
  }

  const settled = await Promise.allSettled(tasks);
  const all = [];
  const seenKeys = new Set();

  for (const r of settled) {
    if (r.status !== "fulfilled" || !Array.isArray(r.value)) continue;
    for (const job of r.value) {
      const dedupKey = job.url || job.id;
      if (seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);
      all.push(job);
    }
  }

  return all;
}

module.exports = {
  fetchJobsForSources,
  fetchArbeitsagentur,
  fetchArbeitnow,
  fetchLuhUni,
  fetchKleinanzeigenJobs,
  fetchLinkedInGuest,
  makeStableId
};
