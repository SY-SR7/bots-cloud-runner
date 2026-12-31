/**
 * Real Job Sources Fetcher for bots/job-hunter (100% Pure Node.js — Zero Browser / Paid API Needed)
 * Supports 14 live sources:
 * 1.  luh-studip          — Leibniz Universität Hannover Stud.IP Schwarzes Brett (Shibboleth SSO)
 * 2.  jobicco             — LUH jobicco student job board (jobicco.uni-hannover.de)
 * 3.  luh-uni             — Leibniz Universität Hannover public Jobbörse (uni-hannover.de)
 * 4.  arbeitsagentur      — Bundesagentur für Arbeit official Jobsuche API (v6)
 * 5.  kleinanzeigen-jobs  — Kleinanzeigen Jobs Hannover (Astro SSR JSON-LD parser)
 * 6.  stepstone           — StepStone.de (Werkstudent / Minijob / Teilzeit Hannover + Remote)
 * 7.  xing-jobs           — XING Jobs (Hannover + Remote)
 * 8.  jobmensa            — Jobmensa student job board (studentenjobs/werkstudent Hannover + detail JSON-LD datePosted)
 * 9.  linkedin-guest      — LinkedIn Public Guest Job Search (sorted newest first)
 * 10. arbeitnow           — Arbeitnow Public Job Board API (Germany Tech / Office / Remote)
 * 11. remotive            — Remotive Public Remote Jobs API (filtered to Europe/Worldwide/Germany)
 * 12. stellenanzeigen-de  — Stellenanzeigen.de (Hannover + Werkstudent/Minijob + detail JSON-LD datePosted)
 * 13. stellenticket-luh   — Official LUH Stellenticket Atom Feed (stellenticket.uni-hannover.de/stellenangebote.atom)
 * 14. meinpraktikum-de    — MeinPraktikum.de (Hannover & Werkstudent Hannover SSR __NEXT_DATA__)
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

function decodeEntities(str) {
  return String(str || "")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ");
}

function cleanHtml(html) {
  if (!html) return "";
  return decodeEntities(
    String(html)
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]*>/g, " ")
  ).replace(/\s+/g, " ").trim();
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
 * Source 1: Bundesagentur für Arbeit (Official Jobsuche API v6)
 */
async function fetchArbeitsagentur({ queries = ["Werkstudent", "Minijob", "Teilzeit", "IT", "Büro"], city = "Hannover", radiusKm = 25, maxAgeDays = 1.5 } = {}) {
  const results = [];
  const seen = new Set();

  for (const q of queries) {
    try {
      const params = new URLSearchParams({
        was: q,
        wo: city,
        umkreis: String(radiusKm),
        size: "100",
        page: "1",
        veroeffentlichtseit: String(Math.min(100, Math.max(2, Math.ceil(maxAgeDays))))
      });
      const url = `https://rest.arbeitsagentur.de/jobboerse/jobsuche-service/pc/v6/jobs?${params.toString()}`;
      const res = await fetchWithTimeout(url, {
        headers: getHeaders({
          "X-API-Key": "jobboerse-jobsuche",
          "Accept": "application/json"
        })
      });
      if (!res.ok) continue;
      const data = await res.json();
      const jobs = Array.isArray(data.ergebnisliste)
        ? data.ergebnisliste
        : (Array.isArray(data.stellenangebote) ? data.stellenangebote : []);

      for (const item of jobs) {
        const ref = item.referenznummer || item.refnr || item.hashId || `${item.stellenangebotsTitel || item.titel}-${item.firma || item.arbeitgeber}`;
        if (!ref || seen.has(ref)) continue;
        seen.add(ref);

        const locObj = item.stellenlokationen?.[0]?.adresse || item.arbeitsort || {};
        const ort = locObj.ort || city;
        const plz = locObj.plz || "";
        const title = item.stellenangebotsTitel || item.titel || item.hauptberuf || item.beruf || "Unbekannte Stelle";
        const company = item.firma || item.arbeitgeber || "Unbekannter Arbeitgeber";

        const contractTags = [];
        if (item.istGeringfuegigeBeschaeftigung) contractTags.push("Minijob", "Geringfügig");
        if (item.arbeitszeitTeilzeitVormittag || item.arbeitszeitTeilzeitNachmittag || item.arbeitszeitTeilzeitAbend || item.arbeitszeitTeilzeitFlexibel) {
          contractTags.push("Teilzeit");
        }
        if (item.arbeitszeitVollzeit && contractTags.length === 0) {
          contractTags.push("Vollzeit");
        }
        const isRemote = Boolean(item.homeofficemoeglich) || /remote|homeoffice|home office/i.test(`${title} ${item.hauptberuf || ""}`);
        if (item.homeofficemoeglich) contractTags.push("Homeoffice möglich");

        const jobUrl = item.externeURL || item.externeUrl || (item.referenznummer || item.refnr
          ? `https://www.arbeitsagentur.de/jobsuche/jobdetail/${encodeURIComponent(item.referenznummer || item.refnr)}`
          : "https://www.arbeitsagentur.de/jobsuche/");

        const postedRaw = item.datumErsteVeroeffentlichung || item.veroeffentlichungszeitraum?.von || item.aktuelleVeroeffentlichungsdatum || item.aenderungsdatum;
        const postedAt = postedRaw ? new Date(postedRaw).toISOString() : new Date().toISOString();

        results.push({
          id: makeStableId("arbeitsagentur", ref),
          source: "arbeitsagentur",
          sourceLabel: "Arbeitsagentur",
          title,
          company,
          location: `${plz} ${ort}`.trim(),
          remote: isRemote,
          url: jobUrl,
          postedAt,
          description: [item.hauptberuf || item.beruf, locObj.region, ...contractTags].filter(Boolean).join(" | "),
          tags: [item.hauptberuf || item.beruf, ...contractTags].filter(Boolean)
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

    for (const item of list.slice(0, 100)) {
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
 * Source 3: Leibniz Universität Hannover (LUH) Public Jobbörse
 */
async function fetchLuhUni() {
  const results = [];
  const pageUrl = "https://www.uni-hannover.de/de/universitaet/stellenangebote-arbeit-an-der-uni/jobboerse";
  const seen = new Set();

  try {
    const res = await fetchWithTimeout(pageUrl, { headers: getHeaders() });
    if (!res.ok) return results;
    const html = await res.text();
    const linkRegex = /<a[^>]+href="([^"]*\/jobs\/id\/\d+[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = linkRegex.exec(html)) !== null) {
      let href = decodeEntities(m[1]);
      const title = cleanHtml(m[2]);
      if (!title || title.length < 10) continue;
      if (href.startsWith("/")) href = `https://www.uni-hannover.de${href}`;
      if (seen.has(href)) continue;
      seen.add(href);

      const isHiwi = /hilfskraft|hilfskräfte|hiwi|studentisch|tutor/i.test(title);
      const isPartTime = isHiwi || /teilzeit|geringfügig|minijob|aushilfe/i.test(title);
      results.push({
        id: makeStableId("luh-uni", href),
        source: "luh-uni",
        sourceLabel: "LUH Uni Hannover",
        title,
        company: "Leibniz Universität Hannover",
        location: "30167 Hannover",
        remote: /remote|homeoffice|home office/i.test(title),
        url: href,
        postedAt: new Date().toISOString(),
        description: `Leibniz Universität Hannover Stellenangebot: ${title}${isPartTime ? " | Studentische Hilfskraft / Teilzeit" : ""}`,
        tags: ["Universität", "Hannover", ...(isHiwi ? ["Studentische Hilfskraft", "HiWi"] : [])]
      });
    }
  } catch (err) {
    console.error(`[Source:luh-uni] Failed:`, err.message);
  }
  return results;
}

/**
 * Source 4: Kleinanzeigen Jobs (Hannover — Astro SSR JSON-LD parser)
 */
async function fetchKleinanzeigenJobs() {
  const results = [];
  const urls = [
    "https://www.kleinanzeigen.de/s-jobs/hannover/c102l3155",
    "https://www.kleinanzeigen.de/s-jobs/hannover/werkstudent/k0c102l3155",
    "https://www.kleinanzeigen.de/s-jobs/hannover/minijob/k0c102l3155",
    "https://www.kleinanzeigen.de/s-jobs/hannover/teilzeit/k0c102l3155"
  ];
  const seen = new Set();

  for (const pageUrl of urls) {
    try {
      const res = await fetchWithTimeout(pageUrl, { headers: getHeaders() });
      if (!res.ok) continue;
      const html = await res.text();

      // Match new Astro <article ... data-adid="..." data-href="/s-anzeige/..."> blocks
      const artRegex = /<article[^>]*data-adid="(\d+)"[^>]*data-href="(\/s-anzeige\/[^"]+)"[^>]*>([\s\S]*?)<\/article>/gi;
      let am;
      while ((am = artRegex.exec(html)) !== null) {
        const adId = am[1];
        const relHref = decodeEntities(am[2]);
        const inner = am[3];
        if (seen.has(adId)) continue;
        seen.add(adId);

        let title = "";
        let description = "";
        const ldMatch = inner.match(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/i);
        if (ldMatch) {
          try {
            const ld = JSON.parse(ldMatch[1]);
            title = String(ld.title || ld.name || "").trim();
            description = String(ld.description || "").trim();
          } catch {}
        }

        if (!title) {
          const hMatch = inner.match(/<(?:h2|h3|a)[^>]*>([\s\S]*?)<\/(?:h2|h3|a)>/i);
          if (hMatch) title = cleanHtml(hMatch[1]);
        }
        if (!title || title.length < 4) continue;

        const textAll = cleanHtml(inner);
        const plzMatch = textAll.match(/\b(\d{5})\s+[A-Za-zÄÖÜäöüß-]+/);
        const location = plzMatch ? plzMatch[0] : "Hannover";

        // Parse REAL Berlin posting date (Heute, HH:MM | Gestern, HH:MM | DD.MM.YYYY).
        // Promoted Top-Anzeigen without any date get a stale timestamp so old bumped ads never re-fire!
        const dateToken = (textAll.match(/(?:Heute|Gestern),\s*(\d{2}):(\d{2})|\b(\d{2})\.(\d{2})\.(\d{4})\b/i) || [])[0] || "";
        let postedAt = "2000-01-01T00:00:00.000Z";
        if (/^Heute/i.test(dateToken)) {
          const hm = dateToken.match(/(\d{2}):(\d{2})/);
          const d = new Date();
          if (hm) d.setHours(parseInt(hm[1], 10), parseInt(hm[2], 10), 0, 0);
          postedAt = d.toISOString();
        } else if (/^Gestern/i.test(dateToken)) {
          const hm = dateToken.match(/(\d{2}):(\d{2})/);
          const d = new Date(Date.now() - 24 * 60 * 60 * 1000);
          if (hm) d.setHours(parseInt(hm[1], 10), parseInt(hm[2], 10), 0, 0);
          postedAt = d.toISOString();
        } else if (/^\d{2}\.\d{2}\.\d{4}$/.test(dateToken)) {
          const [dd, mm, yyyy] = dateToken.split(".");
          postedAt = `${yyyy}-${mm}-${dd}T12:00:00.000Z`;
        }

        results.push({
          id: makeStableId("kleinanzeigen-jobs", adId),
          source: "kleinanzeigen-jobs",
          sourceLabel: "Kleinanzeigen Jobs",
          title,
          company: "Kleinanzeigen Inserent",
          location,
          remote: /remote|homeoffice|home office/i.test(`${title} ${description} ${textAll}`),
          url: `https://www.kleinanzeigen.de${relHref}`,
          postedAt,
          description: description || textAll.slice(0, 450),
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
 * Source 5: StepStone.de (Hannover + Remote Student/Part-time)
 */
async function fetchStepstone({ urls } = {}) {
  const targetUrls = urls || [
    "https://www.stepstone.de/jobs/werkstudent/in-hannover?sort=2&age=1",
    "https://www.stepstone.de/jobs/minijob/in-hannover?sort=2&age=1",
    "https://www.stepstone.de/jobs/teilzeit/in-hannover?sort=2&age=1",
    "https://www.stepstone.de/jobs/werkstudent-homeoffice?sort=2&age=1"
  ];
  const results = [];
  const seen = new Set();

  for (const pageUrl of targetUrls) {
    try {
      const res = await fetchWithTimeout(pageUrl, { headers: getHeaders() });
      if (!res.ok) continue;
      const html = await res.text();
      const artRegex = /<article[^>]*id="job-item-(\d+)"[^>]*>([\s\S]*?)<\/article>/gi;
      let m;
      while ((m = artRegex.exec(html)) !== null) {
        const jobId = m[1];
        const inner = m[2];
        if (seen.has(jobId)) continue;
        seen.add(jobId);

        const urlMatch = inner.match(/href="(https:\/\/www\.stepstone\.de\/stellenangebote--[^"]+)"/i);
        const jobUrl = urlMatch ? decodeEntities(urlMatch[1]) : `https://www.stepstone.de/stellenangebote-${jobId}.html`;

        const stripped = cleanHtml(inner);
        const slugTitleMatch = jobUrl.match(/stellenangebote--([^_]+)--\d+/i);
        let title = "";
        const h2Match = inner.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
        if (h2Match) title = cleanHtml(h2Match[1]);
        if (!title && slugTitleMatch) title = slugTitleMatch[1].replace(/-/g, " ").trim();
        if (!title || title.length < 5) continue;

        let company = "StepStone Arbeitgeber";
        const cmpMatch = inner.match(/data-at="job-item-company-name"[^>]*>([\s\S]*?)<\/(?:a|span|div)>/i);
        if (cmpMatch) {
          const cleanedCmp = cleanHtml(cmpMatch[1]);
          if (cleanedCmp && !cleanedCmp.includes("{") && cleanedCmp.length < 80) company = cleanedCmp;
        }

        let location = pageUrl.includes("homeoffice") ? "Deutschland (Standort prüfen)" : "Hannover";
        const locMatch = inner.match(/data-at="job-item-location"[^>]*>([\s\S]*?)<\/(?:a|span|div)>/i);
        if (locMatch) {
          const cleanedLoc = cleanHtml(locMatch[1]);
          if (cleanedLoc && !cleanedLoc.includes("{") && cleanedLoc.length < 80) location = cleanedLoc;
        }

        const timeMatch = inner.match(/datetime="([^"]+)"/i);
        const postedAt = timeMatch ? new Date(timeMatch[1]).toISOString() : new Date().toISOString();
        const isRemote = /100\s*%\s*remote|full[\s-]*remote|komplett\s*remote|komplett\s*im\s*homeoffice|ausschließlich\s*remote|ortsunabhängig/i.test(`${title} ${stripped}`);
        const needsDetailVerify = pageUrl.includes("homeoffice") || company === "StepStone Arbeitgeber" || location.includes("Standort prüfen");

        results.push({
          id: makeStableId("stepstone", jobId),
          source: "stepstone",
          sourceLabel: "StepStone",
          title,
          company,
          location,
          remote: isRemote,
          needsDetailVerify,
          url: jobUrl,
          postedAt,
          description: stripped.slice(0, 600),
          tags: ["StepStone", ...(isRemote ? ["Remote"] : []), ...(!pageUrl.includes("homeoffice") ? ["Hannover"] : [])]
        });
      }
    } catch (err) {
      console.error(`[Source:stepstone] Failed ${pageUrl}:`, err.message);
    }
  }
  return results;
}

/**
 * Verify & enrich a StepStone candidate from its real detail-page JSON-LD.
 * Extracts real company name, city, datePosted, and genuine 100% remote/TELECOMMUTE status
 * (so hybrid Berlin/Sindelfingen/Düsseldorf jobs are NOT falsely labeled "Remote"!).
 */
async function enrichStepstoneJob(job) {
  if (!job || job.source !== "stepstone" || !job.url) return job;
  try {
    const res = await fetchWithTimeout(job.url, { headers: getHeaders() }, 10000);
    if (!res.ok) return job;
    const html = await res.text();

    const datePosted = (html.match(/"datePosted"\s*:\s*"([^"]+)"/i) || [])[1];
    const cmp = (html.match(/"hiringOrganization"\s*:\s*\{[^}]*"name"\s*:\s*"([^"]+)"/i) || [])[1];
    const city = (html.match(/"addressLocality"\s*:\s*"([^"]+)"/i) || [])[1];
    const isTelecommute = /"jobLocationType"\s*:\s*"TELECOMMUTE"/i.test(html);
    const fullRemoteText = /(?:100\s*%\s*remote|100\s*%\s*home[\s-]*office|full[\s-]*remote|komplett\s*remote|komplett\s*im\s*home[\s-]*office|ausschließlich\s*remote|ortsunabhängiges?\s*arbeiten|deutschlandweit\s*(?:remote|im\s*home[\s-]*office))/i.test(cleanHtml(html));

    return {
      ...job,
      company: cmp ? decodeEntities(cmp) : job.company,
      location: city ? decodeEntities(city) : job.location,
      postedAt: datePosted ? new Date(datePosted).toISOString() : job.postedAt,
      remote: isTelecommute || fullRemoteText,
      remoteVerifiedFalse: !(isTelecommute || fullRemoteText),
      tags: (job.tags || []).filter(t => t !== "Remote").concat(isTelecommute || fullRemoteText ? ["100% Remote"] : []),
      needsDetailVerify: false
    };
  } catch (err) {
    console.error("[Enrich:stepstone] Failed:", err.message);
    return job;
  }
}

/**
 * Source 6: XING Jobs (Hannover + Remote)
 */
async function fetchXingJobs({ queries = ["Werkstudent", "Minijob", "Teilzeit", "Werkstudent Remote"] } = {}) {
  const results = [];
  const seen = new Set();

  for (const q of queries) {
    try {
      const isRemoteQuery = /remote/i.test(q);
      const params = new URLSearchParams({
        keywords: q,
        ...(isRemoteQuery ? {} : { location: "Hannover" }),
        sort: "date"
      });
      const url = `https://www.xing.com/jobs/search?${params.toString()}`;
      const res = await fetchWithTimeout(url, { headers: getHeaders() });
      if (!res.ok) continue;
      const html = await res.text();

      const cards = html.split(/data-testid="job-search-result"/i).slice(1);
      for (const card of cards.slice(0, 30)) {
        const hrefMatch = card.match(/href="(\/jobs\/[^"]+)"/i);
        if (!hrefMatch) continue;
        const jobUrl = `https://www.xing.com${decodeEntities(hrefMatch[1])}`;
        if (seen.has(jobUrl)) continue;
        seen.add(jobUrl);

        const ariaMatch = card.match(/aria-label="([^"]+)"/i);
        let title = ariaMatch ? decodeEntities(ariaMatch[1]).replace(/\.?\s*Klicke zum Öffnen.*$/i, "").trim() : "";

        // Strip tags cleanly with separators so we can extract the real company name (not "XING Arbeitgeber")
        const rawSegments = decodeEntities(
          card.slice(0, 7000)
            .replace(/<style[\s\S]*?<\/style>/gi, " ")
            .replace(/<script[\s\S]*?<\/script>/gi, " ")
            .replace(/<[^>]*>/g, "|")
        )
          .split("|")
          .map(s => s.replace(/\s+/g, " ").trim())
          .filter(s => s && !s.startsWith("aria-label=") && !s.includes("Klicke zum Öffnen") && !/^job merken$/i.test(s) && !/^für studenten$/i.test(s) && !/^\+\s*\d+\s*weitere$/i.test(s) && !/^neu$/i.test(s));

        if (!title) title = rawSegments[0] || "";
        if (!title || title.length < 5) continue;

        let company = "XING Arbeitgeber";
        const titleIdx = rawSegments.findIndex(s => s.toLowerCase() === title.toLowerCase() || s.includes(title.slice(0, 20)));
        if (titleIdx >= 0 && rawSegments[titleIdx + 1] && rawSegments[titleIdx + 1].length > 1 && rawSegments[titleIdx + 1].length < 80) {
          const candidate = rawSegments[titleIdx + 1];
          if (!/^(hannover|remote|deutschland|berlin|münchen|hamburg|vor \d+|heute|gestern)/i.test(candidate)) {
            company = candidate;
          }
        }

        const text = rawSegments.join(" · ");
        const timeMatch = card.match(/dateTime="([^"]+)"/i) || card.match(/datetime="([^"]+)"/i);
        const postedAt = timeMatch ? new Date(timeMatch[1]).toISOString() : new Date().toISOString();
        const isRemote = isRemoteQuery || /remote|homeoffice|home office|100%\s*remote/i.test(`${title} ${text}`);
        const location = isRemote && !/hannover/i.test(text) ? "Remote (Deutschland)" : "Hannover";

        results.push({
          id: makeStableId("xing-jobs", jobUrl),
          source: "xing-jobs",
          sourceLabel: "XING Jobs",
          title,
          company,
          location,
          remote: isRemote,
          url: jobUrl,
          postedAt,
          description: text.slice(0, 400),
          tags: ["XING"]
        });
      }
    } catch (err) {
      console.error(`[Source:xing-jobs] Query "${q}" failed:`, err.message);
    }
  }
  return results;
}

/**
 * Source 7: Jobmensa (Student Jobs — working Hannover routes + real detail JSON-LD datePosted)
 */
async function fetchJobmensa() {
  const candidates = [];
  const urls = [
    "https://www.jobmensa.de/studentenjobs/hannover",
    "https://www.jobmensa.de/werkstudent/hannover"
  ];
  const seen = new Set();

  for (const pageUrl of urls) {
    try {
      const res = await fetchWithTimeout(pageUrl, { headers: getHeaders() });
      if (!res.ok) continue;
      // Skip soft-redirect "job-not-found" pages
      if (res.url && res.url.includes("job-not-found")) continue;
      const html = await res.text();
      const slugRegex = /\/jobs\/(?:ex|in)\/([a-z0-9-]+-[a-z0-9]{6,})/gi;
      let m;
      while ((m = slugRegex.exec(html)) !== null) {
        const rel = m[0];
        const slug = m[1];
        if (seen.has(rel)) continue;
        // Jobmensa returns fallback nationwide jobs too; keep only Hannover or Remote/Homeoffice slugs
        const isRelevant = /hannover|remote|homeoffice|home-office|langenhagen|garbsen|laatzen|isernhagen|seelze|lehrte/i.test(slug);
        if (!isRelevant) continue;
        seen.add(rel);

        const isRemote = /remote|homeoffice|home-office/i.test(slug);
        const prettyTitle = slug
          .replace(/-[a-z0-9]{6,}$/, "")
          .replace(/-m-w-d/gi, " (m/w/d)")
          .replace(/-/g, " ")
          .replace(/\s+/g, " ")
          .trim();

        candidates.push({
          id: makeStableId("jobmensa", rel),
          source: "jobmensa",
          sourceLabel: "Jobmensa",
          title: prettyTitle.charAt(0).toUpperCase() + prettyTitle.slice(1),
          company: "Jobmensa Arbeitgeber",
          location: /hannover/i.test(slug) ? "Hannover" : (isRemote ? "Remote (Deutschland)" : "Region Hannover"),
          remote: isRemote,
          url: `https://www.jobmensa.de${rel}`,
          postedAt: "2000-01-01T00:00:00.000Z", // replaced below via real detail JSON-LD datePosted
          description: "",
          tags: ["Jobmensa", ...(isRemote ? ["Remote"] : ["Hannover"])]
        });
      }
    } catch (err) {
      console.error(`[Source:jobmensa] Failed ${pageUrl}:`, err.message);
    }
  }

  // Enrich up to 12 Hannover/Remote items with real JSON-LD title, company, description & datePosted
  const enriched = [];
  await Promise.allSettled(candidates.slice(0, 12).map(async (job) => {
    try {
      const r = await fetchWithTimeout(job.url, { headers: getHeaders({ Accept: "text/html" }) }, 8000);
      if (!r.ok) return;
      const html = await r.text();
      const ldMatch = html.match(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi) || [];
      for (const block of ldMatch) {
        if (!/JobPosting/i.test(block)) continue;
        const rawJson = block.replace(/^<script[^>]*>/i, "").replace(/<\/script>$/i, "").trim();
        try {
          const ld = JSON.parse(rawJson);
          if (ld.datePosted) {
            const parsed = new Date(ld.datePosted);
            if (!Number.isNaN(parsed.getTime())) job.postedAt = parsed.toISOString();
          }
          if (ld.title) job.title = cleanHtml(ld.title);
          if (ld.hiringOrganization?.name) job.company = cleanHtml(ld.hiringOrganization.name);
          if (ld.description) job.description = cleanHtml(ld.description).slice(0, 800);
          if (ld.jobLocationType === "TELECOMMUTE") job.remote = true;
          const city = ld.jobLocation?.address?.addressLocality || ld.jobLocation?.[0]?.address?.addressLocality;
          const plz = ld.jobLocation?.address?.postalCode || ld.jobLocation?.[0]?.address?.postalCode;
          if (city) job.location = `${plz || ""} ${cleanHtml(city)}`.trim();
        } catch {}
      }
      if (!job.description) job.description = `${job.title} (${job.location})`;
      if (job.postedAt !== "2000-01-01T00:00:00.000Z") enriched.push(job);
    } catch {}
  }));

  return enriched;
}

/**
 * Source 8: LinkedIn Public Guest Job Search (No login required, sorted newest first)
 */
async function fetchLinkedInGuest({ queries = ["Werkstudent Informatik", "IT Support Werkstudent", "Backoffice Remote"], location = "Hannover, Lower Saxony, Germany", maxAgeDays = 1.5 } = {}) {
  const results = [];
  const seen = new Set();
  const tprSeconds = Math.max(86400, Math.min(1209600, Math.ceil((maxAgeDays || 1.5) * 86400)));

  let rateLimited = false;
  for (let qi = 0; qi < queries.length && !rateLimited; qi++) {
    const q = queries[qi];
    if (qi > 0) await new Promise(r => setTimeout(r, 450));
    // LinkedIn guest API returns 10 cards per page; paginate 0, 10, 20 with polite spacing to avoid HTTP 429 & never skip #11–#25
    for (const startOffset of [0, 10, 20]) {
      try {
        if (startOffset > 0) await new Promise(r => setTimeout(r, 650));
        const params = new URLSearchParams({
          keywords: q,
          location,
          f_TPR: `r${tprSeconds}`,
          sortBy: "DD",
          start: String(startOffset)
        });
        const url = `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?${params.toString()}`;
        const res = await fetchWithTimeout(url, { headers: getHeaders() });
        if (res.status === 429) {
          rateLimited = true; // stop hammering LinkedIn immediately for the rest of this scan
          break;
        }
        if (!res.ok) continue;
        const html = await res.text();
        const cards = html.split(/<li>/i).slice(1);
        if (cards.length === 0) break;

        for (const card of cards.slice(0, 25)) {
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
            description: `${title} bei ${company} (${loc})`,
            tags: ["LinkedIn"]
          });
        }
      } catch (err) {
        console.error(`[Source:linkedin-guest] Query "${q}" (start=${startOffset}) failed:`, err.message);
      }
    }
  }
  return results;
}

/**
 * Source 9: Remotive Public Remote Jobs API (Worldwide / Europe / Germany remote)
 */
async function fetchRemotive() {
  const results = [];
  try {
    const res = await fetchWithTimeout("https://remotive.com/api/remote-jobs?limit=40", {
      headers: getHeaders({ Accept: "application/json" })
    });
    if (!res.ok) return results;
    const data = await res.json();
    const jobs = Array.isArray(data.jobs) ? data.jobs : [];
    for (const item of jobs) {
      const geo = String(item.candidate_required_location || "").toLowerCase();
      if (geo && !/(worldwide|europe|germany|emea|anywhere|deutschland)/i.test(geo)) continue;
      results.push({
        id: makeStableId("remotive", item.id || item.url),
        source: "remotive",
        sourceLabel: "Remotive (Remote)",
        title: item.title || "Remote Job",
        company: item.company_name || "Remote Company",
        location: item.candidate_required_location || "Remote (Europe/Worldwide)",
        remote: true,
        url: item.url || "",
        postedAt: item.publication_date || new Date().toISOString(),
        description: cleanHtml(item.description || "").slice(0, 1000) + ` | Type: ${item.job_type || ""}`,
        tags: [item.category, item.job_type, ...(item.tags || []).slice(0, 5)].filter(Boolean)
      });
    }
  } catch (err) {
    console.error("[Source:remotive] Failed:", err.message);
  }
  return results;
}

/**
 * Source 10: jobicco Uni Hannover (Official LUH Kurzzeit- & Aushilfsjobs Portal)
 */
async function fetchJobicco() {
  const results = [];
  const urls = [
    "https://jobicco.uni-hannover.de/?page=1&limit=20",
    "https://jobicco.uni-hannover.de/?page=2&limit=20"
  ];
  const seen = new Set();

  for (const pageUrl of urls) {
    try {
      const res = await fetchWithTimeout(pageUrl, { headers: getHeaders() });
      if (!res.ok) continue;
      const html = await res.text();
      const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
      let rm;
      while ((rm = rowRegex.exec(html)) !== null) {
        const rowHtml = rm[1];
        const linkMatch = rowHtml.match(/<a[^>]+href="(\/jobs\/[a-z0-9-]+)(?:\?[^"]*)?"[^>]*>([\s\S]*?)<\/a>/i);
        if (!linkMatch) continue;
        const relHref = decodeEntities(linkMatch[1]);
        const jobUrl = `https://jobicco.uni-hannover.de${relHref}`;
        if (seen.has(jobUrl)) continue;
        seen.add(jobUrl);

        const title = cleanHtml(linkMatch[2]);
        if (!title || title.length < 4) continue;

        const rowText = cleanHtml(rowHtml);
        const dateMatch = rowText.match(/(\d{2})\.(\d{2})\.(\d{4})/);
        const postedAt = dateMatch
          ? `${dateMatch[3]}-${dateMatch[2]}-${dateMatch[1]}T12:00:00.000Z`
          : new Date().toISOString();

        // Company appears right after the </a> tag before "Veröffentlicht am"
        const afterAnchor = rowHtml.slice(rowHtml.indexOf("</a>") + 4);
        const companyRaw = cleanHtml(afterAnchor.split(/Veröffentlicht am|<div/i)[0] || "");
        const company = companyRaw && companyRaw.length > 1 && companyRaw.length < 90
          ? companyRaw
          : "jobicco LUH Arbeitgeber";

        const isRemote = /remote|homeoffice|home office/i.test(`${title} ${company} ${rowText}`);

        results.push({
          id: makeStableId("jobicco", relHref),
          source: "jobicco",
          sourceLabel: "jobicco Uni Hannover",
          title,
          company,
          location: "30167 Hannover",
          remote: isRemote,
          url: jobUrl,
          postedAt,
          description: `jobicco Uni Hannover (Kurzzeit- / Aushilfsjob für Studierende): ${title} bei ${company}`,
          tags: ["LUH", "jobicco", "Studentenjob", "Aushilfe", "Hannover"]
        });
      }
    } catch (err) {
      console.error(`[Source:jobicco] Failed ${pageUrl}:`, err.message);
    }
  }
  return results;
}

/**
 * Source 12: Stellenanzeigen.de (Clean SSR HTML + detail-page JSON-LD datePosted)
 */
async function fetchStellenanzeigen() {
  const urls = [
    "https://www.stellenanzeigen.de/stellenangebote/hannover/",
    "https://www.stellenanzeigen.de/suche/?fulltext=Werkstudent",
    "https://www.stellenanzeigen.de/suche/?fulltext=Minijob"
  ];
  const candidates = [];
  const seenUrls = new Set();

  for (const url of urls) {
    try {
      const res = await fetchWithTimeout(url, { headers: getHeaders({ Accept: "text/html" }) }, 12000);
      if (!res.ok) continue;
      const html = await res.text();
      const blocks = html.split(/class="jat-position-title-link"/).slice(1);
      for (const blk of blocks) {
        const hrefM = blk.match(/href="(\/job\/[^"]+)"/);
        const titleM = blk.match(/^[^>]*>([^<]{3,160})<\/a>/);
        if (!hrefM || !titleM) continue;
        const jobUrl = `https://www.stellenanzeigen.de${hrefM[1]}`;
        if (seenUrls.has(jobUrl)) continue;
        seenUrls.add(jobUrl);

        const title = cleanHtml(titleM[1]);
        const compM = blk.match(/data-testid="company-name-text"[^>]*>([^<]{2,120})</);
        const locM = blk.match(/class="jat-locations-text"[^>]*>([^<]{2,120})</);
        const empMatches = [...blk.slice(0, 2200).matchAll(/class="jat-employment-type-item"[\s\S]{0,180}?<span>([^<]{2,40})<\/span>/g)]
          .map(m => cleanHtml(m[1]));

        const company = compM ? cleanHtml(compM[1]) : "Unbekannter Arbeitgeber";
        const location = locM ? cleanHtml(locM[1]) : "";
        const empStr = empMatches.join(", ");
        const combined = `${title} ${location} ${empStr}`.toLowerCase();
        const isHannoverOrRemote = /hannover|langenhagen|isernhagen|garbsen|laatzen|seelze|lehrte|remote|homeoffice|home-office|\b30\d{3}\b/.test(combined);
        const isStudentOrPartTime = /werkstudent|minijob|teilzeit|aushilfe|hiwi|studentische|nebenjob/.test(combined);
        if (!isHannoverOrRemote && !isStudentOrPartTime) continue;

        const isRemote = /remote|homeoffice|home-office/.test(combined);
        candidates.push({
          id: makeStableId("stellenanzeigen-de", jobUrl),
          source: "stellenanzeigen-de",
          title,
          company,
          location: location || (isRemote ? "Remote (Deutschland)" : "Deutschland"),
          remote: isRemote,
          url: jobUrl,
          postedAt: "2000-01-01T00:00:00.000Z", // replaced below via real detail JSON-LD
          description: [title, company, empStr].filter(Boolean).join(" — "),
          tags: empMatches
        });
      }
    } catch (err) {
      console.error(`[Source:stellenanzeigen-de] Failed ${url}:`, err.message);
    }
  }

  // Enrich up to 12 matching Hannover/Remote candidates, prioritizing student/part-time tags first
  const priority = candidates
    .filter(j => /hannover|langenhagen|isernhagen|garbsen|laatzen|remote|homeoffice|\b30\d{3}\b/i.test(`${j.location} ${j.title}`))
    .sort((a, b) => {
      const score = (x) => (/werkstudent|minijob|teilzeit|aushilfe|hiwi|studentische|nebenjob/i.test(`${x.title} ${x.tags.join(" ")}`) ? 2 : 0) + (x.remote ? 1 : 0);
      return score(b) - score(a);
    })
    .slice(0, 12);
  const enriched = [];
  await Promise.allSettled(priority.map(async (job) => {
    try {
      const r = await fetchWithTimeout(job.url, { headers: getHeaders({ Accept: "text/html" }) }, 8000);
      if (!r.ok) return;
      const dt = await r.text();
      const dateM = dt.match(/datePosted["']?\s*:\s*["']([^"']+)/i);
      if (dateM) {
        const parsed = new Date(dateM[1]);
        if (!Number.isNaN(parsed.getTime())) job.postedAt = parsed.toISOString();
      }
      if (/TELECOMMUTE|100\s*%\s*remote|vollständig remote|100\s*%\s*homeoffice/i.test(dt)) {
        job.remote = true;
      }
      enriched.push(job);
    } catch {}
  }));

  return enriched;
}

/**
 * Source 13: Stellenticket Leibniz Universität Hannover (Official Atom Feed)
 * Pure XML, zero auth/Cloudflare, real <published> timestamps, real <author><name> company names.
 */
async function fetchStellenticketLuh() {
  const results = [];
  const feedUrl = "https://stellenticket.uni-hannover.de/stellenangebote.atom";
  const seen = new Set();

  try {
    const res = await fetchWithTimeout(feedUrl, {
      headers: getHeaders({ Accept: "application/atom+xml, application/xml, text/xml" })
    }, 15000);
    if (!res.ok) return results;
    const xml = await res.text();
    const entries = xml.split(/<entry>/i).slice(1);

    for (const entry of entries) {
      const linkM = entry.match(/<link[^>]+href="([^"]+)"/i);
      const titleM = entry.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const pubM = entry.match(/<published[^>]*>([\s\S]*?)<\/published>/i) || entry.match(/<updated[^>]*>([\s\S]*?)<\/updated>/i);
      const authorM = entry.match(/<author>[\s\S]*?<name[^>]*>([\s\S]*?)<\/name>[\s\S]*?<\/author>/i);
      const sumM = entry.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i);

      if (!linkM || !titleM || !pubM) continue;
      const jobUrl = decodeEntities(linkM[1]).trim();
      if (!jobUrl || seen.has(jobUrl)) continue;
      seen.add(jobUrl);

      const parsedDate = new Date(pubM[1].trim());
      if (Number.isNaN(parsedDate.getTime())) continue;

      const title = cleanHtml(titleM[1]);
      if (!title || title.length < 4) continue;
      const company = authorM ? cleanHtml(authorM[1]) : "Stellenticket LUH Arbeitgeber";
      const summary = sumM ? cleanHtml(decodeEntities(sumM[1])).slice(0, 900) : "";
      const isRemote = /100\s*%\s*remote|homeoffice|home office|remote|ortsunabhängig/i.test(`${title} ${summary}`);
      const isHiwi = /hilfskraft|hilfskräfte|hiwi|studentisch|tutor/i.test(title);
      const isWerkstudent = /werkstudent/i.test(title);

      results.push({
        id: makeStableId("stellenticket-luh", jobUrl),
        source: "stellenticket-luh",
        sourceLabel: "Stellenticket LUH",
        title,
        company,
        location: "Hannover",
        remote: isRemote,
        url: jobUrl,
        postedAt: parsedDate.toISOString(),
        description: summary || title,
        tags: [
          "Stellenticket",
          "LUH",
          ...(isHiwi ? ["HiWi", "Studentische Hilfskraft"] : []),
          ...(isWerkstudent ? ["Werkstudent"] : [])
        ]
      });
    }
  } catch (err) {
    console.error("[Source:stellenticket-luh] Failed:", err.message);
  }
  return results;
}

/**
 * Source 14: MeinPraktikum.de (Hannover & Werkstudent Hannover SSR __NEXT_DATA__)
 * Pure JSON embedded in SSR HTML, zero auth/Cloudflare, real createdAt ISO dates.
 */
async function fetchMeinPraktikum() {
  const urls = [
    "https://www.meinpraktikum.de/stadt/hannover",
    "https://www.meinpraktikum.de/werkstudent-hannover"
  ];
  const results = [];
  const seen = new Set();

  for (const pageUrl of urls) {
    try {
      const res = await fetchWithTimeout(pageUrl, { headers: getHeaders({ Accept: "text/html" }) }, 12000);
      if (!res.ok) continue;
      const html = await res.text();
      const ndMatch = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
      if (!ndMatch) continue;
      const json = JSON.parse(ndMatch[1]);
      const items = json?.props?.pageProps?.result?.initialResults?.results;
      if (!Array.isArray(items)) continue;

      for (const item of items) {
        if (!item || !item.title || !item.createdAt) continue;
        const parsedDate = new Date(item.createdAt);
        if (Number.isNaN(parsedDate.getTime())) continue;

        const vacs = Array.isArray(item.vacancies) ? item.vacancies : [];
        const hanVac = vacs.find(v => /hannover|langenhagen|garbsen|laatzen|isernhagen|seelze|lehrte/i.test(v?.city || "")) || vacs[0];
        if (!hanVac || !hanVac.slug) continue;

        const jobUrl = `https://www.meinpraktikum.de/stellen/${hanVac.slug}`;
        if (seen.has(jobUrl)) continue;
        seen.add(jobUrl);

        const city = hanVac.city || (Array.isArray(item.vacancies_city) ? item.vacancies_city[0] : "Hannover");
        const company = cleanHtml(item.companyDisplayName || item.companyName || "MeinPraktikum Arbeitgeber");
        const descClean = cleanHtml(String(item.description || "").replace(/^[#*>\-\s]+/gm, " ")).slice(0, 900);
        const typeTags = (Array.isArray(item.internship_type) ? item.internship_type : [])
          .filter(t => typeof t === "string" && t.length > 1 && t.length < 40);
        const isRemote = /100\s*%\s*remote|full[\s-]*remote|komplett\s*im\s*home[\s-]*office|homeoffice|home office/i.test(`${item.title} ${descClean}`);

        results.push({
          id: makeStableId("meinpraktikum-de", jobUrl),
          source: "meinpraktikum-de",
          sourceLabel: "MeinPraktikum.de",
          title: cleanHtml(item.title),
          company,
          location: city || "Hannover",
          remote: isRemote,
          url: jobUrl,
          postedAt: parsedDate.toISOString(),
          description: descClean || cleanHtml(item.title),
          tags: ["MeinPraktikum", ...typeTags]
        });
      }
    } catch (err) {
      console.error(`[Source:meinpraktikum-de] Failed ${pageUrl}:`, err.message);
    }
  }
  return results;
}

/**
 * Source 15: MTU Maintenance Hannover Career Board (direct HTML + real JSON-LD datePosted)
 * Catches long-running Werkstudent/Praktikum roles in Langenhagen even after XING/LinkedIn drop them.
 * Checks top newest job IDs for real HTTP 200 (skips dead 404 listings) and real datePosted.
 */
async function fetchMtuHannover({ maxDetails = 12 } = {}) {
  const results = [];
  const seen = new Set();
  const listUrl = "https://www.mtu.de/de/karriere/jobboerse/";

  try {
    const res = await fetchWithTimeout(listUrl, { headers: getHeaders({ Accept: "text/html" }) }, 15000);
    if (!res.ok) return results;
    const html = await res.text();

    const candidates = [];
    const re = /<div class="jobs-list__item"([^>]*)>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(html)) !== null) {
      const attrs = m[1];
      const body = m[2];
      const getAttr = (name) => (attrs.match(new RegExp(`${name}="([^"]*)"`, "i")) || [])[1] || "";
      const rawId = getAttr("data-job-id");
      const numId = parseInt((rawId.match(/^(\d+)/) || [])[1] || "0", 10);
      const title = decodeEntities(getAttr("data-title")).trim();
      const category = decodeEntities(getAttr("data-category")).trim();
      const loc = decodeEntities(getAttr("data-location")).trim();
      const tg = decodeEntities(getAttr("data-target-group")).trim();
      const href = decodeEntities((body.match(/href="([^"]+)"/i) || [])[1] || "");

      if (!href || !numId || seen.has(numId)) continue;
      if (!/hannover/i.test(loc)) continue;
      if (!/student|intern/i.test(`${tg} ${title}`)) continue;
      seen.add(numId);
      candidates.push({ numId, title, category, href });
    }

    candidates.sort((a, b) => b.numId - a.numId);

    for (const c of candidates.slice(0, maxDetails)) {
      try {
        const dRes = await fetchWithTimeout(c.href, { headers: getHeaders({ Accept: "text/html" }) }, 10000);
        if (!dRes.ok) continue; // skip dead 404 entries still lingering on index
        const dHtml = await dRes.text();

        const dpMatch = dHtml.match(/"datePosted"\s*:\s*"([^"]+)"/i);
        if (!dpMatch) continue;
        const parsedDate = new Date(dpMatch[1]);
        if (Number.isNaN(parsedDate.getTime())) continue;

        const mainHtml = (dHtml.match(/<main[\s\S]*?<\/main>/i) || [""])[0];
        const desc = cleanHtml(mainHtml).slice(0, 1200);
        const sapMatch = dHtml.match(/career_job_req_id=(\d+)/);
        const applyUrl = sapMatch
          ? `https://career55.sapsf.eu/career?company=mtuaeroeng&career_job_req_id=${sapMatch[1]}&career_ns=job_application&lang=de_DE`
          : c.href;

        results.push({
          id: makeStableId("mtu-hannover", String(c.numId)),
          source: "mtu-hannover",
          sourceLabel: "MTU Maintenance Hannover",
          title: c.title,
          company: "MTU Maintenance Hannover GmbH",
          location: "Hannover-Langenhagen",
          remote: /100\s*%\s*remote|full[\s-]*remote|ausschließlich\s*remote/i.test(desc),
          url: c.href,
          applyUrl,
          postedAt: parsedDate.toISOString(),
          description: desc || `${c.title} (${c.category})`,
          tags: ["MTU", "Hannover-Langenhagen", ...(c.category ? [c.category] : [])]
        });
        await new Promise(r => setTimeout(r, 120));
      } catch {}
    }
  } catch (err) {
    console.error("[Source:mtu-hannover] Failed:", err.message);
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
    } else if (s === "stepstone") {
      tasks.push(fetchStepstone(options.stepstone || {}));
    } else if (s === "xing-jobs") {
      tasks.push(fetchXingJobs(options.xing || {}));
    } else if (s === "jobmensa") {
      tasks.push(fetchJobmensa());
    } else if (s === "linkedin-guest") {
      tasks.push(fetchLinkedInGuest(options.linkedin || {}));
    } else if (s === "remotive") {
      tasks.push(fetchRemotive());
    } else if (s === "jobicco") {
      tasks.push(fetchJobicco());
    } else if (s === "stellenanzeigen-de") {
      tasks.push(fetchStellenanzeigen());
    } else if (s === "stellenticket-luh") {
      tasks.push(fetchStellenticketLuh());
    } else if (s === "meinpraktikum-de") {
      tasks.push(fetchMeinPraktikum());
    } else if (s === "mtu-hannover") {
      tasks.push(fetchMtuHannover(options.mtu || {}));
    }
  }

  const settled = await Promise.allSettled(tasks);
  const all = [];
  const seenKeys = new Set();
  const sourceCounts = {};

  for (let i = 0; i < settled.length; i++) {
    const srcName = uniqueSources[i];
    const r = settled[i];
    const list = r.status === "fulfilled" && Array.isArray(r.value) ? r.value : [];
    sourceCounts[srcName] = list.length;
    for (const job of list) {
      const dedupKey = job.url || job.id;
      if (seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);
      all.push(job);
    }
  }

  all.sourceCounts = sourceCounts;
  return all;
}

module.exports = {
  fetchJobsForSources,
  fetchArbeitsagentur,
  fetchArbeitnow,
  fetchLuhUni,
  fetchKleinanzeigenJobs,
  fetchStepstone,
  enrichStepstoneJob,
  fetchXingJobs,
  fetchJobmensa,
  fetchLinkedInGuest,
  fetchRemotive,
  fetchJobicco,
  fetchStellenanzeigen,
  fetchStellenticketLuh,
  fetchMeinPraktikum,
  fetchMtuHannover,
  makeStableId
};
