/**
 * Leibniz Universität Hannover Stud.IP — Schwarzes Brett (Job Board) Authenticated Scraper
 * Pure Node.js (zero Playwright/Python needed — works locally AND 24/7 on GitHub Actions!)
 * Uses Shibboleth SSO with credentials strictly from environment variables:
 *   STUDIP_USERNAME, STUDIP_PASSWORD (never hardcoded or logged).
 */

const crypto = require("crypto");

const DEFAULT_BOARD_URL = "https://studip.uni-hannover.de/plugins.php/schwarzesbrettplugin/category/view/1b94d8963d1beab68bf8ec7f547d2452";

class SimpleCookieJar {
  constructor() {
    this.cookies = new Map();
  }
  storeFromResponse(res, urlStr) {
    const host = new URL(urlStr).hostname;
    const setCookies = typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : (res.headers.get("set-cookie") ? [res.headers.get("set-cookie")] : []);
    for (const raw of setCookies) {
      const pair = raw.split(";")[0];
      const eq = pair.indexOf("=");
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const val = pair.slice(eq + 1).trim();
      this.cookies.set(`${host}:${name}`, { host, name, val });
    }
  }
  getHeader(urlStr) {
    const host = new URL(urlStr).hostname;
    const parts = [];
    for (const c of this.cookies.values()) {
      if (host === c.host || host.endsWith(`.${c.host}`)) {
        parts.push(`${c.name}=${c.val}`);
      }
    }
    return parts.join("; ");
  }
}

async function fetchFollow(url, jar, options = {}, maxRedirects = 12) {
  let currentUrl = url;
  let method = options.method || "GET";
  let body = options.body;
  let extraHeaders = options.headers || {};

  for (let i = 0; i < maxRedirects; i++) {
    const cookieHeader = jar.getHeader(currentUrl);
    const headers = {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "de-DE,de;q=0.9,en;q=0.8",
      ...extraHeaders,
      ...(cookieHeader ? { Cookie: cookieHeader } : {})
    };
    const res = await fetch(currentUrl, { method, headers, body, redirect: "manual" });
    jar.storeFromResponse(res, currentUrl);

    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get("location");
      if (!loc) return { res, url: currentUrl, text: await res.text() };
      currentUrl = new URL(loc, currentUrl).toString();
      if (res.status === 301 || res.status === 302 || res.status === 303) {
        method = "GET";
        body = undefined;
        extraHeaders = {};
      }
      continue;
    }
    const text = await res.text();
    return { res, url: currentUrl, text };
  }
  throw new Error("Too many redirects during Stud.IP SSO login");
}

function decodeHtmlEntities(str) {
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
  return decodeHtmlEntities(
    String(html || "")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]*>/g, " ")
  ).replace(/\s+/g, " ").trim();
}

function extractForm(html, baseUrl) {
  const formMatch = html.match(/<form[^>]*action="([^"]*)"[^>]*>([\s\S]*?)<\/form>/i);
  if (!formMatch) return null;
  const action = new URL(decodeHtmlEntities(formMatch[1]), baseUrl).toString();
  const inner = formMatch[2];
  const fields = {};
  const inputRegex = /<input[^>]+>/gi;
  let m;
  while ((m = inputRegex.exec(inner)) !== null) {
    const tag = m[0];
    const nameMatch = tag.match(/name="([^"]+)"/i);
    if (!nameMatch) continue;
    const valMatch = tag.match(/value="([^"]*)"/i);
    const typeMatch = tag.match(/type="([^"]+)"/i);
    const type = (typeMatch ? typeMatch[1] : "text").toLowerCase();
    if (type === "submit" || type === "button" || type === "checkbox") continue;
    fields[nameMatch[1]] = valMatch ? decodeHtmlEntities(valMatch[1]) : "";
  }
  return { action, fields };
}

async function loginStudip(username, password) {
  const jar = new SimpleCookieJar();
  const target = "https://studip.uni-hannover.de/dispatch.php/login?sso=shib";
  const loginUrl = `https://studip.uni-hannover.de/Shibboleth.sso/Login?target=${encodeURIComponent(target)}&entityID=${encodeURIComponent("https://sso.idm.uni-hannover.de/idp/shibboleth")}`;

  // Step 1: Start Shibboleth SSO -> may hit localStorage check form (e1s1) before login form (e1s2)
  let step = await fetchFollow(loginUrl, jar);

  for (let pre = 0; pre < 3; pre++) {
    if (step.text.includes("j_username") || step.text.includes('id="username"')) break;
    const preForm = extractForm(step.text, step.url);
    if (!preForm) break;
    const preParams = new URLSearchParams({
      ...preForm.fields,
      shib_idp_ls_supported: "false",
      _eventId_proceed: ""
    });
    step = await fetchFollow(preForm.action, jar, {
      method: "POST",
      body: preParams.toString(),
      headers: { "Content-Type": "application/x-www-form-urlencoded" }
    });
  }

  const loginForm = extractForm(step.text, step.url);
  if (!loginForm) {
    throw new Error(`Could not find Shibboleth login form at ${step.url}`);
  }

  // Step 2: Submit credentials to LUH IdP
  const params = new URLSearchParams({
    ...loginForm.fields,
    j_username: username,
    j_password: password,
    _eventId_proceed: ""
  });
  step = await fetchFollow(loginForm.action, jar, {
    method: "POST",
    body: params.toString(),
    headers: { "Content-Type": "application/x-www-form-urlencoded" }
  });

  // Step 3: Handle SAML auto-submit / consent forms back to Stud.IP SP
  for (let hop = 0; hop < 4; hop++) {
    if (step.url.includes("studip.uni-hannover.de") && !step.url.includes("Shibboleth.sso")) break;
    const samlForm = extractForm(step.text, step.url);
    if (!samlForm) break;
    const samlParams = new URLSearchParams(samlForm.fields);
    if (step.text.includes("_eventId_proceed") && !samlParams.has("_eventId_proceed")) {
      samlParams.set("_eventId_proceed", "");
    }
    step = await fetchFollow(samlForm.action, jar, {
      method: "POST",
      body: samlParams.toString(),
      headers: { "Content-Type": "application/x-www-form-urlencoded" }
    });
  }

  if (step.url.includes("sso.idm.uni-hannover.de") && !step.url.includes("studip.uni-hannover.de")) {
    throw new Error(`Stud.IP Shibboleth login did not complete (stuck at ${step.url})`);
  }

  if (process.env.STUDIP_DEBUG === "1") {
    console.log("LOGIN_FINAL_URL=" + step.url, "COOKIES=" + [...jar.cookies.keys()].join(","));
  }
  return jar;
}

function parseGermanDateToIso(dateStr) {
  const m = String(dateStr || "").match(/(\d{1,2})\.(\d{1,2})\.(\d{2,4})/);
  if (!m) return new Date().toISOString();
  const day = m[1].padStart(2, "0");
  const month = m[2].padStart(2, "0");
  const year = m[3].length === 2 ? `20${m[3]}` : m[3];
  return `${year}-${month}-${day}T12:00:00.000Z`;
}

function makeStableId(raw) {
  return `studip_sb_${crypto.createHash("sha1").update(String(raw)).digest("hex").slice(0, 14)}`;
}

let cachedSessionJar = null;
let cachedSessionAt = 0;
const SESSION_TTL_MS = 20 * 60 * 1000; // Reuse SSO cookies for 20m so 60s scanning only logs in ~once/shift

/**
 * Fetch live jobs from LUH Stud.IP Schwarzes Brett category.
 */
async function fetchStudipSchwarzesBrett({ boardUrl = DEFAULT_BOARD_URL } = {}) {
  const username = (process.env.STUDIP_USERNAME || "").trim();
  const password = (process.env.STUDIP_PASSWORD || "").trim();
  if (!username || !password) {
    return [];
  }

  const results = [];
  try {
    let jar = cachedSessionJar;
    if (!jar || (Date.now() - cachedSessionAt) > SESSION_TTL_MS) {
      jar = await loginStudip(username, password);
      cachedSessionJar = jar;
      cachedSessionAt = Date.now();
    }
    let page = await fetchFollow(boardUrl, jar);
    // If cached session expired early (redirected to login), refresh once
    if (page.url.includes("login") || page.url.includes("sso.idm.uni-hannover.de")) {
      jar = await loginStudip(username, password);
      cachedSessionJar = jar;
      cachedSessionAt = Date.now();
      page = await fetchFollow(boardUrl, jar);
    }
    const html = page.text || "";

    // Parse Schwarzes Brett article rows (<tr ...> with link to article/view/<id>)
    const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    const seen = new Set();
    let rm;

    while ((rm = rowRegex.exec(html)) !== null) {
      const rowHtml = rm[1];
      const linkMatch = rowHtml.match(/<a[^>]+href="([^"]*schwarzesbrettplugin\/article\/view\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
      if (!linkMatch) continue;

      const href = new URL(decodeHtmlEntities(linkMatch[1]), boardUrl).toString();
      if (seen.has(href)) continue;
      seen.add(href);

      const title = cleanHtml(linkMatch[2]);
      if (!title || title.length < 4) continue;

      const rowText = cleanHtml(rowHtml);
      const dateMatch = rowText.match(/(\d{1,2}\.\d{1,2}\.\d{2,4})/);
      const postedAt = dateMatch ? parseGermanDateToIso(dateMatch[1]) : new Date().toISOString();

      results.push({
        id: makeStableId(href),
        source: "luh-studip",
        sourceLabel: "LUH Stud.IP Schwarzes Brett",
        title,
        company: "LUH / Schwarzes Brett Hannover",
        location: "30167 Hannover",
        remote: /remote|homeoffice|home office/i.test(rowText),
        url: href,
        postedAt,
        description: `Stud.IP Schwarzes Brett (LUH): ${rowText} | Studentische Hilfskraft / Werkstudent / Teilzeit`,
        tags: ["LUH", "Stud.IP", "Schwarzes Brett", "Werkstudent", "Hannover"]
      });
    }

    // Fallback: if rendered via JSON/links without <tr>
    if (results.length === 0) {
      const linkRegex = /<a[^>]+href="([^"]*schwarzesbrettplugin\/article\/view\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
      let lm;
      while ((lm = linkRegex.exec(html)) !== null) {
        const href = new URL(decodeHtmlEntities(lm[1]), boardUrl).toString();
        if (seen.has(href)) continue;
        seen.add(href);
        const title = cleanHtml(lm[2]);
        if (!title || title.length < 4) continue;
        results.push({
          id: makeStableId(href),
          source: "luh-studip",
          sourceLabel: "LUH Stud.IP Schwarzes Brett",
          title,
          company: "LUH / Schwarzes Brett Hannover",
          location: "30167 Hannover",
          remote: /remote|homeoffice|home office/i.test(title),
          url: href,
          postedAt: new Date().toISOString(),
          description: `Stud.IP Schwarzes Brett (LUH): ${title} | Studentische Hilfskraft / Werkstudent / Teilzeit`,
          tags: ["LUH", "Stud.IP", "Schwarzes Brett", "Werkstudent", "Hannover"]
        });
      }
    }
  } catch (err) {
    console.error("[Source:luh-studip] Failed:", err.message);
  }
  return results;
}

module.exports = { fetchStudipSchwarzesBrett, loginStudip, fetchFollow, DEFAULT_BOARD_URL };

if (require.main === module) {
  (async () => {
    const jobs = await fetchStudipSchwarzesBrett();
    console.log("STUDIP_JOBS_COUNT=" + jobs.length);
    for (const j of jobs.slice(0, 10)) {
      console.log("  JOB:", j.postedAt.slice(0, 10), "|", j.title, "|", j.url);
    }
    if (jobs.length === 0) {
      const jar = await loginStudip(process.env.STUDIP_USERNAME, process.env.STUDIP_PASSWORD);
      const page = await fetchFollow(DEFAULT_BOARD_URL, jar);
      console.log("DEBUG_URL=" + page.url);
      console.log("DEBUG_STATUS=" + page.res.status);
      console.log("DEBUG_LEN=" + page.text.length);
      const title = (page.text.match(/<title>([\s\S]*?)<\/title>/i) || [])[1];
      console.log("DEBUG_TITLE=" + title);
      const links = page.text.match(/href="[^"]*schwarzesbrett[^"]*"/gi) || [];
      console.log("DEBUG_SB_LINKS=" + links.length);
      for (const l of links.slice(0, 8)) console.log("  LINK:", l);
    }
  })().catch(e => {
    console.error("PROBE_ERR:", e.message);
    process.exit(1);
  });
}
