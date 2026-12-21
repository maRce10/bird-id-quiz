// Data layer: reads eBird pages through the user's own browser session.
// ebird.org sits behind a bot check (Anubis), so we first try a direct fetch and,
// if that is challenged, fall back to running the fetch inside an ebird.org tab
// (which carries the user's cookies), and finally to loading the page in that tab.

const EBIRD = "https://ebird.org";
const CDN = "https://cdn.download.ams.birds.cornell.edu/api";
const TAXO = "https://api.ebird.org/v2/ref/taxonomy/ebird";

const isChallenge = (html) =>
  /anubis_challenge|Making sure you(&#39;|')re not a bot/i.test(html.slice(0, 20000));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let ownTabId = null;   // a background tab this extension opened; only this one is ever navigated

async function ownTab() {
  if (ownTabId != null) {
    try { await chrome.tabs.get(ownTabId); return ownTabId; } catch (_) { ownTabId = null; }
  }
  const t = await chrome.tabs.create({ url: EBIRD + "/home", active: false });
  ownTabId = t.id;
  chrome.storage.local.set({ helperTabId: t.id });   // the list picker stays out of this tab
  await waitForTabReady(t.id);
  return t.id;
}

/** Any loaded ebird.org tab works for running a same-origin fetch (it is never navigated). */
async function anyEbirdTab() {
  const tabs = await chrome.tabs.query({ url: EBIRD + "/*" });
  const t = tabs.find((x) => x.status === "complete" && x.title && !/not a bot/i.test(x.title));
  return t ? t.id : ownTab();
}

/** Wait until the tab has finished loading an ebird.org page (optionally a given path) past the bot check. */
async function waitForTabReady(tabId, path = "", timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const t = await chrome.tabs.get(tabId);
    const onEbird = (t.url || "").startsWith(EBIRD) && (!path || new URL(t.url).pathname.endsWith(path.split("?")[0].split("/").slice(-2).join("/")));
    if (onEbird && t.status === "complete" && t.title && !/not a bot/i.test(t.title)) {
      await sleep(300);   // let the bot check's final redirect settle
      const again = await chrome.tabs.get(tabId);
      if (again.status === "complete" && again.url === t.url) return again;
    }
    await sleep(500);
  }
  throw new Error("eBird did not finish loading. Open ebird.org in a tab, wait for it to load, then try again.");
}

async function fetchInTab(tabId, url) {
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",   // run as the page itself, so the request carries the page's eBird cookies (matters in Firefox)
    func: async (u) => {
      try { const r = await fetch(u, { credentials: "include" }); return { ok: r.ok, status: r.status, text: await r.text() }; }
      catch (e) { return { ok: false, status: 0, text: "", error: String(e) }; }
    },
    args: [url],
  });
  return res.result;
}

async function loadPageInTab(tabId, url) {
  await chrome.tabs.update(tabId, { url });
  await sleep(300);
  await waitForTabReady(tabId, new URL(url).pathname);
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => document.documentElement.outerHTML,
  });
  return res.result;
}

/** Get the HTML of an ebird.org page using the user's session. */
export async function ebirdHtml(path) {
  const url = path.startsWith("http") ? path : EBIRD + path;
  // 1. Direct (works when the browser sends the eBird cookies to the extension).
  try {
    const r = await fetch(url, { credentials: "include" });
    if (r.ok) { const t = await r.text(); if (!isChallenge(t)) return t; }
    if (r.status === 404) throw Object.assign(new Error("Not found: " + url), { notFound: true });
  } catch (e) { if (e.notFound) throw e; }
  // 2. Fetch from inside an ebird.org tab.
  try {
    const r2 = await fetchInTab(await anyEbirdTab(), url);
    if (r2.status === 404) throw Object.assign(new Error("Not found: " + url), { notFound: true });
    if (r2.ok && !isChallenge(r2.text)) return r2.text;
  } catch (e) { if (e.notFound) throw e; console.warn("In-tab fetch failed, loading the page instead:", e); }
  // 3. Navigate the helper tab (lets the bot check run), then read the DOM.
  const html = await loadPageInTab(await ownTab(), url);
  if (isChallenge(html)) throw new Error("eBird's bot check did not clear. Open ebird.org in a normal tab, then retry.");
  return html;
}

// ---------- parsing ----------

/** Extract a JSON object literal assigned as `var <name> = {...}` in page scripts. */
function extractJsonVar(html, name) {
  const m = html.indexOf("var " + name + " =");
  if (m < 0) return null;
  let i = html.indexOf("=", m) + 1;
  while (/\s/.test(html[i])) i++;
  if (html[i] !== "{" && html[i] !== "[") return null;
  const open = html[i], close = open === "{" ? "}" : "]";
  let depth = 0, inStr = false, esc = false;
  for (let j = i; j < html.length; j++) {
    const c = html[j];
    if (inStr) {
      if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") {
      depth--;
      if (depth === 0) {
        try { return JSON.parse(html.slice(i, j + 1)); } catch (_) { return null; }
      }
    }
  }
  return null;
}

const LABEL_LOCALES = ["en", "es", "pt_BR", "fr", "de"];

/** Classify a recording as song, call, both, or other (drumming, wing sounds…) from its eBird label and tags. */
function soundType(g) {
  const a = g.asset || {};
  const en = (g.titlesMap?.en?.localeText || (g.titleLocale === "en" ? g.title : "") || "").toLowerCase();
  const tags = [...(a.assetTagCodes || []), ...(a.subjects || []).flatMap((s) => s.subjectTagCodes || [])]
    .map((t) => String(t).toLowerCase());
  const song = /\bsongs?\b|singing|\bduets?\b/.test(en) || (!en && tags.includes("song"));
  const call = /\bcalls?\b|calling/.test(en) || (!en && tags.includes("call"));
  return song && call ? "both" : song ? "song" : call ? "call" : "other";
}

function simplifyAsset(g, kind) {
  const a = g.asset || {};
  const titles = {};
  for (const l of LABEL_LOCALES) if (g.titlesMap?.[l]?.localeText) titles[l] = g.titlesMap[l].localeText;
  return {
    id: a.assetId,
    kind,
    soundType: kind === "audio" ? soundType(g) : undefined,
    titles,
    title: g.title || "",
    credit: a.userDisplayName || "",
    ml: a.citationName || (a.parentAssetId ? "ML " + a.parentAssetId : ""),
    mlUrl: a.citationUrl || (a.assetId ? `https://macaulaylibrary.org/asset/${a.assetId}` : ""),
    where: [a.locName || a.locality, a.subnational1Name, a.countryName].filter(Boolean).join(", "),
    date: a.obsDtDisplay || "",
  };
}

/** Parse a species page into its curated photos and recordings. */
export function parseSpeciesPage(html, code) {
  const photos = extractJsonVar(html, "photoAssetsJson");
  const audio = extractJsonVar(html, "audioAssetsJson");
  const com = (html.match(/var comName = '([^']*)'/) || [])[1] || "";
  const toList = (j, kind) =>
    ((j && j.galleryAssets) || [])
      .filter((g) => g.asset && g.asset.assetId)
      .sort((x, y) => (x.displayOrder || 0) - (y.displayOrder || 0))
      .map((g) => simplifyAsset(g, kind));
  return { code, comName: com, photos: toList(photos, "photo"), audio: toList(audio, "audio"), desc: speciesDescription(html) };
}

/** The identification text on an eBird species page ("Drab, uniformly brown thrush…"), as plain text. */
export function speciesDescription(html) {
  let raw = "";
  const i = html.indexOf('class="Species-identification-text"');
  if (i >= 0) { const m = html.slice(i, i + 8000).match(/<p[^>]*>([\s\S]*?)<\/p>/); if (m) raw = m[1]; }
  if (!raw) raw = (html.match(/<meta name="description" content="([^"]*)"/) || [])[1] || "";
  // text only (DOMParser runs no scripts); shown later with escaping
  return new DOMParser().parseFromString(`<p>${raw}</p>`, "text/html").body.textContent.replace(/\s+/g, " ").trim();
}

/** Parse a region bird list page into species codes. */
/** A readable name from an eBird page title.
 *  "eBird Checklist - 7 Dec 2026 - Curi-Cancha - 22 species" -> "Curi-Cancha, 7 Dec 2026". */
export function cleanTitle(t) {
  let title = (t || "").replace(/\s*-\s*eBird( Hotspot)?\s*$/, "").replace(/^Bird List\s*-\s*/, "");
  const cl = title.match(/^eBird Checklist\s*-\s*(.+?)\s*-\s*(.+?)(?:\s*-\s*\d+ species)?$/);
  if (cl) title = `${cl[2]}, ${cl[1]}`;
  return title.replace(/\s*[|·-]\s*eBird\s*$/i, "").trim();
}

export function parseRegionList(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  let links = [...doc.querySelectorAll(".Obs-species a[href*='/species/'], a.Species[href*='/species/']")];
  if (!links.length) links = [...doc.querySelectorAll("a[href*='/species/']")];
  const codes = new Set();
  for (const a of links) {
    const m = (a.getAttribute("href") || "").match(/\/species\/([a-z0-9]+)/i);
    if (m) codes.add(m[1]);
  }
  const exotic = exoticStatus(links);
  const title = cleanTitle(doc.title);
  const cl = /^eBird Checklist/.test(doc.title || "");
  // A checklist's place, for how common its species are there: its hotspot, else its most specific region.
  let place = "";
  if (cl) {
    place = doc.querySelector("a[href^='/hotspot/L']")?.getAttribute("href").match(/L\d+/)?.[0] || "";
    if (!place) {
      const regs = [...doc.querySelectorAll("a[href^='/region/']")].map((a) => (a.getAttribute("href").match(/^\/region\/([A-Z]{2}(?:-[A-Z0-9]{1,4}){0,2})$/) || [])[1]).filter(Boolean);
      place = regs.sort((a, b) => b.length - a.length)[0] || "";
    }
  }
  return { title, codes: [...codes], place, exotic };
}

/** eBird marks introduced species in its lists with an icon: escapee (escaped from captivity),
 *  provisional (introduced, not yet established) or naturalized (established in the wild).
 *  Returns {speciesCode: "escapee" | "provisional" | "naturalized"} for the marked ones. */
export function exoticStatus(links) {
  const out = {};
  for (const a of links) {
    const code = ((a.getAttribute("href") || "").match(/\/species\/([a-z0-9]+)/i) || [])[1];
    const box = a.closest(".Obs, li, section, tr");
    const icon = box && box.querySelector("[class*='Icon--exotic']");
    const kind = icon && ((icon.getAttribute("class") || "").match(/Icon--exotic(Escapee|Provisional|Naturalized)/) || [])[1];
    if (code && kind) out[code] = kind.toLowerCase();
  }
  return out;
}

/** Species that count for "only wild birds" filtering: escapees and provisional introductions are left out. */
export const isCaptiveOrigin = (status) => status === "escapee" || status === "provisional";

/** eBird's year-round bar chart for a region or hotspot. */
export const barchartPath = (code) => `/barchart?r=${code}&bmo=1&emo=12&byr=1900&eyr=${new Date().getFullYear()}&spp=`;

/** How common each species is, from a bar chart page: the mean weekly frequency class (0 = absent … 9),
 *  over the 48 weeks of the year. Returns {speciesCode: score}. */
export function parseBarchart(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const out = {};
  for (const tr of doc.querySelectorAll("tr.rC")) {
    const a = tr.querySelector("a[data-species-code]");
    if (!a) continue;
    let sum = 0;
    for (const d of tr.querySelectorAll("div[class]")) { const m = d.className.match(/^b(\d+)$/); if (m) sum += +m[1]; }
    const c = a.getAttribute("data-species-code");
    out[c] = Math.max(out[c] || 0, sum / 48);
  }
  return out;
}

/** The bar chart's 48 weekly frequency classes for each species, as a string of digits ("0012…"). */
export function parseBarchartWeeks(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const out = {};
  for (const tr of doc.querySelectorAll("tr.rC")) {
    const a = tr.querySelector("a[data-species-code]");
    if (!a) continue;
    const w = [];
    // weeks with no records are marked "sp" instead of b0…b9
    for (const d of tr.querySelectorAll("td > div[class]")) { const m = d.className.match(/^(?:b(\d+)|sp)$/); if (m) w.push(m[1] || "0"); }
    if (w.length === 48) out[a.getAttribute("data-species-code")] = w.join("");
  }
  return out;
}

/** "resident" or "migrant" from 48 weekly bar-chart classes: a species that is absent, or under 30% of its best
 *  week, for 6 weeks or more in a row (counting round the year) is a migrant or seasonal visitor. Species too
 *  rare to tell (never above class 1) give null. */
export function seasonality(weeks) {
  const w = [...weeks].map(Number);
  const peak = Math.max(...w);
  if (peak < 2) return null;
  const low = w.map((v) => v < 0.3 * peak);
  if (low.every(Boolean)) return null;
  let run = 0, best = 0;
  for (let i = 0; i < 96; i++) { run = low[i % 48] ? run + 1 : 0; best = Math.max(best, run); }
  return best >= 6 ? "migrant" : "resident";
}

/** eBird's label for a photo or recording ("Male", "Song", …) in the chosen language, falling back to English. */
export function assetLabel(asset, locale = "en") {
  const t = asset.titles || {};
  return t[locale] || t[locale.split("_")[0]] || t.en || asset.title || "";
}

export const photoUrl = (id, size = 1200) => `${CDN}/v2/asset/${id}/${size}`;
export const audioUrl = (id) => `${CDN}/v1/asset/${id}/audio`;
export const spectrogramUrl = (id) => `${CDN}/v1/asset/${id}/spectrogram_small`;
export const speciesUrl = (code) => `${EBIRD}/species/${code}`;

// ---------- taxonomy (public, no key needed) ----------

export async function taxonomyFor(codes, locale = "en") {
  const get = async (chunk, loc) => {
    const r = await fetch(`${TAXO}?fmt=json&locale=${encodeURIComponent(loc)}&species=${chunk.join(",")}`);
    if (!r.ok) throw new Error("Could not load eBird taxonomy (" + r.status + ")");
    return r.json();
  };
  const out = [];
  for (let i = 0; i < codes.length; i += 150) {
    const chunk = codes.slice(i, i + 150);
    const taxa = await get(chunk, locale);
    // A Latin American country's list only names that country's birds; the others come back in English.
    // For those, use the Spanish (Spain) name instead.
    if (/^es_/.test(locale)) {
      const [en, es] = await Promise.all([get(chunk, "en"), get(chunk, "es")]);
      const enName = new Map(en.map((t) => [t.speciesCode, t.comName]));
      const esName = new Map(es.map((t) => [t.speciesCode, t.comName]));
      for (const t of taxa) if (t.comName === enName.get(t.speciesCode) && esName.has(t.speciesCode)) t.comName = esName.get(t.speciesCode);
    }
    out.push(...taxa);
  }
  return out;
}

export async function fullTaxonomy(locale = "en") {
  const r = await fetch(`${TAXO}?fmt=json&cat=species&locale=${encodeURIComponent(locale)}`);
  if (!r.ok) throw new Error("Could not load eBird taxonomy (" + r.status + ")");
  return r.json();
}

// ---------- Macaulay Library search (recordings from a region) ----------

const ML_SEARCH = "https://search.macaulaylibrary.org/api/v2/search";

let mlClearing = null;   // one bot check at a time, shared by every search waiting on it

/** Open a Macaulay search in the helper tab so its bot check can run; resolves once the results page is there. */
async function clearMlCheck(url, timeoutMs = 30000) {
  const tabId = await ownTab();
  await chrome.tabs.update(tabId, { url });
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    await sleep(500);
    const t = await chrome.tabs.get(tabId);
    if ((t.url || "").startsWith(ML_SEARCH) && t.status === "complete" && !/not a bot/i.test(t.title || "")) {
      const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: () => document.body?.innerText || "" });
      if (/^\s*\[/.test(res.result)) return tabId;
    }
  }
  throw new Error("Macaulay Library's bot check did not clear.");
}

/** Recordings of a species from one eBird region (country, state/province or county), best rated first.
 *  The search sits behind the same bot check as eBird: if it answers with the check, the helper tab opens
 *  a search once so the check can run, then the search is asked again (directly, or from inside that tab). */
export async function regionRecordings(code, region, count = 50) {
  const url = `${ML_SEARCH}?taxonCode=${encodeURIComponent(code)}&mediaType=audio&regionCode=${encodeURIComponent(region)}&sort=rating_rank_desc&count=${count}`;
  const parse = (t) => { try { const j = JSON.parse(t); return Array.isArray(j) ? j : null; } catch (_) { return null; } };
  const direct = async () => { try { const r = await fetch(url, { credentials: "include" }); return parse(await r.text()); } catch (_) { return null; } };
  let list = await direct();
  if (!list) {
    if (!mlClearing) mlClearing = clearMlCheck(url).finally(() => { mlClearing = null; });
    const tabId = await mlClearing;
    list = await direct();
    if (!list) {   // the browser did not send the cleared check's cookie: ask from the search page itself
      const r = await fetchInTab(tabId, url).catch(() => null);
      list = r && parse(r.text);
    }
  }
  if (!list) throw new Error("Macaulay Library search did not answer.");
  return list.filter((x) => x && x.assetId && !x.restricted && x.mediaType === "audio").map((x) => {
    const tags = (x.tags || []).map((t) => String(t).toLowerCase());
    const song = tags.includes("song"), call = tags.includes("call");
    const loc = x.location || {};
    return {
      id: x.assetId, kind: "audio",
      soundType: song && call ? "both" : song ? "song" : call ? "call" : "other",
      titles: {}, title: song && call ? "Song and call" : song ? "Song" : call ? "Call" : "",
      credit: x.userDisplayName || "", ml: "ML" + x.assetId, mlUrl: `https://macaulaylibrary.org/asset/${x.assetId}`,
      where: [loc.name, loc.subnational1Name, loc.countryName].filter(Boolean).join(", "),
      date: x.obsDtDisplay || "", lat: loc.latitude, lng: loc.longitude, rating: x.rating || 0,
    };
  });
}

/** An eBird region code and the larger ones it sits in: US-NY-061 → US-NY-061, US-NY, US. */
export function regionLadder(code) {
  const parts = String(code).split("-");
  return parts.map((_, i) => parts.slice(0, parts.length - i).join("-"));
}

// ---------- places (eBird API, needs the user's free key) ----------

const API = "https://api.ebird.org/v2";

/** Call the eBird API with the user's key. */
export async function ebirdApi(path, key, params = {}) {
  if (!key) throw Object.assign(new Error("Add your eBird API key first."), { needsKey: true });
  const q = new URLSearchParams(params).toString();
  const r = await fetch(`${API}${path}${q ? "?" + q : ""}`, { headers: { "X-eBirdApiToken": key } });
  if (r.status === 401 || r.status === 403) throw Object.assign(new Error("eBird did not accept the API key. Check that it was pasted completely."), { needsKey: true });
  if (!r.ok) throw new Error(`eBird API error (${r.status})`);
  return r.json();
}

/** Hotspots within distKm (max 50) of a point, with distance and all-time species count. */
export async function hotspotsNear(lat, lng, distKm, key) {
  const list = await ebirdApi("/ref/hotspot/geo", key, { lat, lng, dist: distKm, fmt: "json" });
  return list
    .map((h) => ({ ...h, km: distanceKm(lat, lng, h.lat, h.lng) }))
    .filter((h) => h.km <= distKm + 0.5)
    .sort((a, b) => (b.numSpeciesAllTime || 0) - (a.numSpeciesAllTime || 0));
}

/** Species codes reported within distKm (max 50) of a point in the last `days` days (max 30). */
export async function recentSpeciesNear(lat, lng, distKm, key, days = 30) {
  const obs = await ebirdApi("/data/obs/geo/recent", key, { lat, lng, dist: distKm, back: days, maxResults: 10000 });
  // the API marks introduced species: X = escapee, P = provisional, N = naturalized
  const exotic = {};
  for (const o of obs) {
    const k = { X: "escapee", P: "provisional", N: "naturalized" }[o.exoticCategory];
    if (k) exotic[o.speciesCode] = k;
  }
  return { codes: [...new Set(obs.map((o) => o.speciesCode))], exotic };
}

/** Place-name search (OpenStreetMap Nominatim, no key). */
export async function geocode(query, lang = "en") {
  const q = new URLSearchParams({ q: query, format: "jsonv2", limit: "8", "accept-language": lang });
  const r = await fetch(`https://nominatim.openstreetmap.org/search?${q}`);
  if (!r.ok) throw new Error(`Place search failed (${r.status})`);
  return (await r.json()).map((p) => ({ name: p.display_name, lat: +p.lat, lng: +p.lon }));
}

/** "10.30, -84.81" (or with spaces / a semicolon) -> {lat, lng}, else null. */
export function parseCoords(text) {
  const m = String(text).trim().match(/^(-?\d{1,2}(?:\.\d+)?)\s*[,; ]\s*(-?\d{1,3}(?:\.\d+)?)$/);
  if (!m) return null;
  const lat = +m[1], lng = +m[2];
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

export function distanceKm(lat1, lng1, lat2, lng2) {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** eBird path of the bird list for a region code (CR, CR-SJ…) or hotspot id (L123…). */
export const birdListPath = (code) =>
  /^S\d+$/.test(code) ? `/checklist/${code}` : /^L\d+$/.test(code) ? `/hotspot/${code}/bird-list` : `/region/${code}/bird-list`;

/** Split what the user typed into eBird region codes, hotspot ids (L…) and checklist ids (S…).
 *  Accepts eBird links too, and several entries separated by spaces or commas. */
export function parseListCodes(text) {
  const out = [], bad = [];
  for (const tok of String(text).split(/[\s,;]+/).filter(Boolean)) {
    const m = tok.match(/\/checklist\/(S\d+)/i) || tok.match(/\/(?:hotspot|region)\/(L\d+|[A-Z]{2}(?:-[A-Z0-9]{1,4}){0,2})(?:[/?#]|$)/i);
    const c = (m ? m[1] : tok).toUpperCase();
    if (/^(S\d+|L\d+|[A-Z]{2}(-[A-Z0-9]{1,4}(-[A-Z0-9]{1,4})?)?)$/.test(c)) { if (!out.includes(c)) out.push(c); }
    else bad.push(tok);
  }
  return { codes: out, bad };
}
