import {
  ebirdHtml, parseSpeciesPage, speciesDescription, parseRegionList, taxonomyFor, fullTaxonomy,
  hotspotsNear, recentSpeciesNear, geocode, parseCoords, birdListPath, parseListCodes, isCaptiveOrigin,
  photoUrl, audioUrl, spectrogramUrl, speciesUrl, assetLabel, barchartPath, parseBarchart, cleanTitle,
} from "./ebird.js";

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const pick = (a) => a[Math.floor(Math.random() * a.length)];

// ---------- storage ----------
const store = {
  get: async (k, d) => ((await chrome.storage.local.get(k))[k] ?? d),
  set: (k, v) => chrome.storage.local.set({ [k]: v }),
};
const MEDIA_TTL = 30 * 24 * 3600 * 1000;
const MEDIA_VERSION = 2;   // bump when the cached media format changes

// ---------- state ----------
const settings = {
  source: "region", region: "", listText: "",
  mode: "photo", soundType: "all", photoSex: "all", photoCount: "one", clipSec: 20, listenMax: 0, listenOrder: "common", rarity: "all", wildOnly: true, recsPerSpecies: 2, sayWhen: "after", answerBy: "choose", saySci: false, nOptions: 4, distractors: "family", length: 20,
  locale: "en", showSci: true, excludedSpecies: [], excludedFamilies: [],
  place: null, placeKind: "recent", radius: 10, hotspot: "",
};
let apiKey = "";              // the user's eBird API key; stored separately from settings, only in this browser
let nearbyHotspots = [];
let pool = null;              // { label, locale, species: [{code, comName, sciName, family, familyCode, order}] }
const mediaMem = new Map();   // code -> {photos, audio}
const noMedia = { photo: new Set(), audio: new Set() };
let stats = {};               // code -> {photo:[seen,right], audio:[seen,right]}

let session = null;
let liked = [];               // saved recordings: [{asset, sp, at}], newest first
let curScreen = "setup", likedFrom = "setup";   // the Liked screen goes back to where it was opened from

// ---------- site access (Firefox asks the user to grant it) ----------
const ORIGINS = chrome.runtime.getManifest().host_permissions;
const hasAccess = () => chrome.permissions.contains({ origins: ORIGINS });

async function checkAccess() {
  const ok = await hasAccess();
  $("#permCard").hidden = ok;
  return ok;
}

async function requestAccess() {
  // Must run directly from the click, so no awaits before the request.
  const granted = await chrome.permissions.request({ origins: ORIGINS });
  await checkAccess();
  if (!granted) status("Without access to eBird the quiz can't load species. Tap \"Allow access\" to try again.", "err");
}

async function ensureAccess() {
  if (await checkAccess()) return true;
  status("First allow access to eBird (button at the top).", "err");
  $("#permCard").scrollIntoView({ behavior: "smooth" });
  return false;
}

// ---------- setup screen ----------
async function init() {
  $("#permBtn").addEventListener("click", requestAccess);
  checkAccess();

  Object.assign(settings, await store.get("settings", {}));
  stats = await store.get("stats", {});
  pool = await store.get("pool", null);
  apiKey = await store.get("ebirdApiKey", "");
  liked = await store.get("liked", []);

  $("#regionInput").value = settings.region;
  $("#listInput").value = settings.listText;
  $("#modeSel").value = settings.mode;
  $("#soundTypeSel").value = settings.soundType;
  $("#photoSexSel").value = settings.photoSex || "all";
  $("#photoCountSel").value = settings.photoCount || "one";
  $("#clipSel").value = String(settings.clipSec ?? 20);
  $("#listenMaxSel").value = String(settings.listenMax || 0);
  $("#listenOrderSel").value = settings.listenOrder || "common";
  $("#recsSel").value = String(settings.recsPerSpecies || 2);
  $("#saySel").value = settings.sayWhen || "after";
  $("#saySciChk").checked = !!settings.saySci;
  syncSoundField();
  $("#nOptSel").value = String(settings.nOptions);
  $("#answerSel").value = settings.answerBy || "choose";
  $("#distSel").value = settings.distractors;
  $("#lenSel").value = String(settings.length);
  $("#localeSel").value = settings.locale;
  $("#sciChk").checked = settings.showSci;
  setSource(settings.source);
  initPlace();
  if (pool) showPool();
  renderLiked();
  $$("[data-pick]").forEach((b) => b.addEventListener("click", pickOnEbird));
  $("#raritySel").value = settings.rarity || "all";
  $("#wildChk").checked = settings.wildOnly !== false;
  $("#wildChk").addEventListener("change", () => { settings.wildOnly = $("#wildChk").checked; store.set("settings", settings); rarityLabels(); rarity.keep = rarityKeep(settings.rarity || "all", rarity.freq); showPool(); });
  $("#raritySel").addEventListener("change", () => { settings.rarity = $("#raritySel").value; store.set("settings", settings); refreshRarity(); });
  chrome.storage.onChanged.addListener((ch, area) => { if (area === "local" && ch.pickedList?.newValue) usePickedList(); });
  usePickedList();   // a list picked while the quiz was closed

  $$(".seg-btn").forEach((b) => b.addEventListener("click", () => setSource(b.dataset.source)));
  $("#loadRegionBtn").addEventListener("click", loadRegion);
  $("#regionInput").addEventListener("keydown", (e) => { if (e.key === "Enter") loadRegion(); });
  $("#loadListBtn").addEventListener("click", loadList);
  $("#familySearch").addEventListener("input", filterFamilies);
  $("#famAll").addEventListener("click", () => setAllFamilies(true));
  $("#famNone").addEventListener("click", () => setAllFamilies(false));
  $("#startBtn").addEventListener("click", () => (settings.mode === "listen" ? startListening() : startQuiz()));
  $("#lPauseBtn").addEventListener("click", () => toggleListenPause());
  $("#lNextBtn").addEventListener("click", () => skipListen(1));
  $("#lPrevBtn").addEventListener("click", () => skipListen(-1));
  $("#lStopBtn").addEventListener("click", () => show("setup"));
  document.addEventListener("visibilitychange", () => { if (listen.on && document.visibilityState === "visible") keepAwake(true); });
  $("#quitBtn").addEventListener("click", endQuiz);
  $("#nextBtn").addEventListener("click", nextQuestion);
  $("#againBtn").addEventListener("click", () => (session?.liked ? startLikedQuiz() : startQuiz()));
  $("#missedBtn").addEventListener("click", () => {
    const codes = session.missed.map((m) => m.target.code);
    return session.liked ? startLikedQuiz(codes) : startQuiz(codes);
  });
  $("#likedListenBtn").addEventListener("click", () => startListening(true));
  $("#likedQuizBtn").addEventListener("click", () => startLikedQuiz());
  $("#likedNavBtn").addEventListener("click", () => { likedFrom = curScreen; show("liked"); });
  $("#likedBackBtn").addEventListener("click", () => show(likedFrom || "setup"));
  $("#lHeartBtn").addEventListener("click", () => { if (listen.cur) toggleLike(listen.cur.rec, listen.cur.sp); });
  $("#lName").addEventListener("click", (e) => { if (e.target.closest("#lTellBtn")) tellNow(); });
  document.addEventListener("click", (e) => {   // every other heart button
    const b = e.target.closest(".heart[data-id]");
    if (!b) return;
    e.preventDefault(); e.stopPropagation();
    const d = heartData.get(b.dataset.id);
    if (d) toggleLike(d.asset, d.sp);
  });
  $("#setupBtn").addEventListener("click", () => show("setup"));
  for (const id of ["#modeSel", "#soundTypeSel", "#photoSexSel", "#photoCountSel", "#clipSel", "#listenOrderSel", "#listenMaxSel", "#recsSel", "#saySel", "#saySciChk", "#answerSel", "#nOptSel", "#distSel", "#lenSel", "#localeSel", "#sciChk"]) {
    $(id).addEventListener("change", readSettings);
  }
  document.addEventListener("keydown", onKey);
}

function setSource(src) {
  settings.source = src;
  $$(".seg-btn").forEach((b) => b.classList.toggle("active", b.dataset.source === src));
  $("#srcRegion").hidden = src !== "region";
  $("#srcList").hidden = src !== "list";
  $("#srcPlace").hidden = src !== "place";
  $("#srcEbird").hidden = src !== "ebird";
}

function readSettings() {
  settings.mode = $("#modeSel").value;
  settings.soundType = $("#soundTypeSel").value;
  settings.photoSex = $("#photoSexSel").value;
  settings.photoCount = $("#photoCountSel").value;
  settings.clipSec = +$("#clipSel").value;
  settings.listenMax = +$("#listenMaxSel").value;
  settings.listenOrder = $("#listenOrderSel").value;
  settings.recsPerSpecies = +$("#recsSel").value;
  settings.sayWhen = $("#saySel").value;
  settings.saySci = $("#saySciChk").checked;
  syncSoundField();
  settings.nOptions = +$("#nOptSel").value;
  settings.answerBy = $("#answerSel").value;
  settings.distractors = $("#distSel").value;
  settings.length = +$("#lenSel").value;
  settings.locale = $("#localeSel").value;
  settings.showSci = $("#sciChk").checked;
  settings.region = $("#regionInput").value.trim();
  settings.listText = $("#listInput").value;
  store.set("settings", settings);
}

function status(msg, kind = "") {
  const el = $("#poolStatus");
  el.textContent = msg;
  el.className = "status " + kind;
}

function toSpecies(t) {
  return { code: t.speciesCode, comName: t.comName, sciName: t.sciName, family: t.familyComName || "Other", familyCode: t.familyCode || "", order: t.order || "", taxonOrder: t.taxonOrder || 0 };
}

async function loadRegion() {
  readSettings();
  if (!(await ensureAccess())) return;
  const { codes: lists, bad } = parseListCodes(settings.region);
  if (!lists.length || bad.length) {
    status(`That doesn't look like an eBird region, hotspot or checklist${bad.length ? ` ("${bad[0]}")` : ""}. Examples: CR, CR-SJ, US-NY-061, L1468729, S415794936, or a checklist link.`, "err");
    return;
  }
  const btn = $("#loadRegionBtn"); btn.disabled = true;
  try {
    const all = new Set(), titles = [], places = [], exotic = {};
    for (const [i, code] of lists.entries()) {
      const kind = code.startsWith("S") ? "checklist" : "bird list";
      status(`Reading the eBird ${kind} ${code}${lists.length > 1 ? ` (${i + 1} of ${lists.length})` : ""}…`);
      const { title, codes, place, exotic: ex } = parseRegionList(await ebirdHtml(birdListPath(code)));
      Object.assign(exotic, ex);
      const fq = code.startsWith("S") ? place : code;
      if (fq && !places.includes(fq)) places.push(fq);
      if (!codes.length) throw new Error(`No species found in ${code}. Check it, and that you can open ebird.org${birdListPath(code)}.`);
      codes.forEach((c) => all.add(c)); titles.push(title || code);
    }
    status(`Found ${all.size} taxa. Getting names…`);
    const label = lists.length === 1 ? titles[0] : `${lists.length} eBird lists: ${[...new Set(titles)].join(" · ")}`;
    pool = { label, locale: settings.locale, species: await speciesFromCodes([...all]), freqRegions: places, exotic };
    settings.excludedSpecies = [];
    await savePool();
    showPool();
  } catch (e) {
    console.error(e); status(e.message || String(e), "err");
  } finally { btn.disabled = false; }
}

/** Turn eBird taxon codes into species for the pool. Subspecies groups and forms count as their species. */
/** Open eBird in a normal tab; the picker bar there sends a list back (picker.js, background.js). */
async function pickOnEbird() {
  if (!(await ensureAccess())) return;
  await store.set("pickMode", { at: Date.now() });
  status("eBird is open in another tab. Waiting for you to pick a list there…");
  chrome.tabs.create({ url: "https://ebird.org/mychecklists", active: true });
}

/** Load a list sent from an eBird page. */
async function usePickedList() {
  const list = await store.get("pickedList", null);
  if (!list) return;
  await store.set("pickedList", null);
  readSettings();
  try {
    status(`Found ${list.codes.length} taxa on eBird. Getting names…`);
    pool = { label: cleanTitle(list.title) || "eBird list", locale: settings.locale,
      species: await speciesFromCodes(list.codes), freqRegions: list.place ? [list.place] : [], exotic: list.exotic || {} };
    settings.excludedSpecies = [];
    await savePool();
    showPool();
  } catch (e) { console.error(e); status(e.message || String(e), "err"); }
}

async function speciesFromCodes(codes) {
  const taxa = await taxonomyFor(codes, settings.locale);
  const species = new Map(taxa.filter((t) => t.category === "species").map((t) => [t.speciesCode, t]));
  const parents = [...new Set(taxa.filter((t) => t.category !== "species" && t.reportAs).map((t) => t.reportAs))]
    .filter((c) => !species.has(c));
  if (parents.length) {
    for (const t of await taxonomyFor(parents, settings.locale)) if (t.category === "species") species.set(t.speciesCode, t);
  }
  return [...species.values()].sort((a, b) => a.taxonOrder - b.taxonOrder).map(toSpecies);
}

// ---------- place or coordinates ----------
function initPlace() {
  const showKey = () => {
    $("#keyEdit").hidden = !!apiKey;
    $("#keySaved").hidden = !apiKey;
    $("#apiKeyInput").value = "";
  };
  showKey();
  $("#saveKeyBtn").addEventListener("click", async () => {
    const k = $("#apiKeyInput").value.trim();
    if (!/^[A-Za-z0-9-]{8,64}$/.test(k)) { status("That doesn't look like an eBird API key.", "err"); return; }
    apiKey = k; await store.set("ebirdApiKey", k); showKey();
    status("eBird API key saved.", "ok");
    if (settings.place && settings.placeKind === "hotspot") refreshHotspots();
  });
  $("#changeKeyBtn").addEventListener("click", () => { $("#keyEdit").hidden = false; $("#keySaved").hidden = true; $("#apiKeyInput").focus(); });

  $("#placeSearchBtn").addEventListener("click", searchPlace);
  $("#placeInput").addEventListener("keydown", (e) => { if (e.key === "Enter") searchPlace(); });
  $("#myLocBtn").addEventListener("click", useMyLocation);
  $("#placeKindSel").value = settings.placeKind;
  $("#radiusSel").value = String(settings.radius);
  $("#placeKindSel").addEventListener("change", () => { settings.placeKind = $("#placeKindSel").value; store.set("settings", settings); syncPlaceKind(); });
  $("#radiusSel").addEventListener("change", () => { settings.radius = +$("#radiusSel").value; store.set("settings", settings); if (settings.placeKind === "hotspot") refreshHotspots(); });
  $("#hotspotSel").addEventListener("change", () => { settings.hotspot = $("#hotspotSel").value; store.set("settings", settings); });
  $("#loadPlaceBtn").addEventListener("click", loadPlace);
  if (settings.place) { $("#placeInput").value = settings.place.name; choosePlace(settings.place, false); }
}

function syncPlaceKind() {
  const hs = settings.placeKind === "hotspot";
  $("#hotspotField").hidden = !hs;
  if (hs && settings.place && !nearbyHotspots.length) refreshHotspots();
}

async function searchPlace() {
  const text = $("#placeInput").value.trim();
  if (!text) return;
  const c = parseCoords(text);
  if (c) { choosePlace({ name: `${c.lat.toFixed(4)}, ${c.lng.toFixed(4)}`, ...c }); return; }
  if (!(await ensureAccess())) return;
  $("#placeResults").innerHTML = "";
  status("Searching for “" + text + "”…");
  try {
    const found = await geocode(text, settings.locale.split("_")[0]);
    if (!found.length) { status("No place found with that name. Try adding the country, or type coordinates.", "err"); return; }
    status(found.length === 1 ? "" : "Pick the right place:");
    if (found.length === 1) { choosePlace(found[0]); return; }
    $("#placeResults").innerHTML = found.map((p, i) => `<button data-i="${i}">${esc(p.name)}</button>`).join("");
    $$("#placeResults button").forEach((b) => b.addEventListener("click", () => choosePlace(found[+b.dataset.i])));
  } catch (e) { console.error(e); status(e.message || String(e), "err"); }
}

function useMyLocation() {
  if (!navigator.geolocation) { status("This browser can't share your location.", "err"); return; }
  status("Getting your location…");
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const lat = pos.coords.latitude, lng = pos.coords.longitude;
      $("#placeInput").value = `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
      choosePlace({ name: `My location (${lat.toFixed(4)}, ${lng.toFixed(4)})`, lat, lng });
      status("");
    },
    (err) => status("Couldn't get your location: " + err.message, "err"),
    { enableHighAccuracy: false, timeout: 15000, maximumAge: 600000 },
  );
}

function choosePlace(place, save = true) {
  settings.place = { name: place.name, lat: place.lat, lng: place.lng };
  if (save) { settings.hotspot = ""; store.set("settings", settings); }
  nearbyHotspots = [];
  $("#placeResults").innerHTML = "";
  $("#placeLabel").textContent = place.name;
  $("#placeChosen").hidden = false;
  $("#hotspotSel").innerHTML = "";
  syncPlaceKind();
}

async function refreshHotspots() {
  const sel = $("#hotspotSel");
  if (!apiKey) { sel.innerHTML = `<option value="">Add your eBird API key first</option>`; return; }
  if (!(await ensureAccess())) return;
  sel.innerHTML = `<option value="">Finding hotspots…</option>`;
  try {
    const { lat, lng } = settings.place;
    nearbyHotspots = await hotspotsNear(lat, lng, settings.radius, apiKey);
    if (!nearbyHotspots.length) { sel.innerHTML = `<option value="">No hotspots within ${settings.radius} km. Try a larger distance.</option>`; return; }
    sel.innerHTML = nearbyHotspots.map((h) =>
      `<option value="${esc(h.locId)}">${esc(h.locName)} · ${h.numSpeciesAllTime ?? "?"} species · ${h.km.toFixed(1)} km</option>`).join("");
    if (nearbyHotspots.some((h) => h.locId === settings.hotspot)) sel.value = settings.hotspot;
    settings.hotspot = sel.value;
    store.set("settings", settings);
  } catch (e) {
    console.error(e);
    sel.innerHTML = `<option value="">Couldn't load hotspots</option>`;
    status(e.message || String(e), "err");
    if (e.needsKey) $("#changeKeyBtn").click();
  }
}

async function loadPlace() {
  readSettings();
  if (!settings.place) { status("Search for a place first.", "err"); return; }
  if (!(await ensureAccess())) return;
  const btn = $("#loadPlaceBtn"); btn.disabled = true;
  try {
    let codes, label, freqRegions = [], exotic = {};
    if (settings.placeKind === "hotspot") {
      const locId = $("#hotspotSel").value;
      if (!locId) throw new Error(apiKey ? "Pick a hotspot first." : "Add your eBird API key first.");
      status("Reading the hotspot's bird list…");
      const parsed = parseRegionList(await ebirdHtml(birdListPath(locId)));
      codes = parsed.codes; exotic = parsed.exotic;
      label = parsed.title || nearbyHotspots.find((h) => h.locId === locId)?.locName || locId;
      freqRegions = [locId];
    } else {
      status(`Getting birds reported within ${settings.radius} km in the last 30 days…`);
      ({ codes, exotic } = await recentSpeciesNear(settings.place.lat, settings.place.lng, settings.radius, apiKey));
      const nm = settings.place.name;
      const short = parseCoords(nm) || /^My location/.test(nm) ? nm : nm.split(",")[0];
      label = `Within ${settings.radius} km of ${short} · last 30 days`;
      // how common: the county (or state) of the nearest hotspot
      try {
        const { lat, lng } = settings.place;
        const hs = (nearbyHotspots.length ? nearbyHotspots : await hotspotsNear(lat, lng, settings.radius, apiKey))
          .slice().sort((a, b) => (a.km ?? 1e9) - (b.km ?? 1e9));   // hotspotsNear adds the distance
        const r = hs[0] && (hs[0].subnational2Code || hs[0].subnational1Code);
        if (r) freqRegions = [r];
      } catch (e) { console.warn("No region for how common species are", e); }
    }
    if (!codes.length) throw new Error("eBird has no birds for this place and setting. Try a larger distance or another hotspot.");
    status(`Found ${codes.length} taxa. Getting names…`);
    pool = { label, locale: settings.locale, species: await speciesFromCodes(codes), freqRegions, exotic };
    settings.excludedSpecies = [];
    await savePool();
    showPool();
  } catch (e) {
    console.error(e); status(e.message || String(e), "err");
    if (e.needsKey) $("#changeKeyBtn").click();
  } finally { btn.disabled = false; }
}

async function loadList() {
  readSettings();
  if (!(await ensureAccess())) return;
  const tokens = settings.listText.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean);
  if (!tokens.length) { status("Add at least a few species.", "err"); return; }
  const btn = $("#loadListBtn"); btn.disabled = true;
  try {
    const codes = new Set(), names = [];
    for (const t of tokens) {
      const m = t.match(/\/species\/([a-z0-9]+)/i);
      if (m) codes.add(m[1].toLowerCase());
      else if (/^[a-z0-9]{4,8}$/.test(t)) codes.add(t);
      else names.push(t);
    }
    const unknown = [];
    if (names.length) {
      status("Matching names against the eBird taxonomy…");
      const all = await fullTaxonomy("en");
      const idx = new Map();
      for (const t of all) { idx.set(t.comName.toLowerCase(), t.speciesCode); idx.set(t.sciName.toLowerCase(), t.speciesCode); }
      for (const n of names) { const c = idx.get(n.toLowerCase()); if (c) codes.add(c); else unknown.push(n); }
    }
    status("Getting names…");
    const taxa = codes.size ? (await taxonomyFor([...codes], settings.locale)).filter((t) => t.category === "species") : [];  // exact codes only here
    const found = new Set(taxa.map((t) => t.speciesCode));
    for (const c of codes) if (!found.has(c)) unknown.push(c);
    if (taxa.length < 2) throw new Error("Need at least 2 recognised species." + (unknown.length ? " Not recognised: " + unknown.join(", ") : ""));
    pool = { label: "My list", locale: settings.locale, species: taxa.map(toSpecies) };
    settings.excludedSpecies = [];
    await savePool();
    showPool(unknown.length ? "Not recognised: " + unknown.join(", ") : "");
  } catch (e) {
    console.error(e); status(e.message || String(e), "err");
  } finally { btn.disabled = false; }
}

async function savePool() { await store.set("pool", pool); await store.set("settings", settings); }

function showPool(extra = "") {
  // Older versions stored excluded families; turn them into excluded species.
  if (settings.excludedFamilies?.length) {
    const fx = new Set(settings.excludedFamilies);
    settings.excludedSpecies = [...new Set([...(settings.excludedSpecies || []),
      ...pool.species.filter((s) => fx.has(s.family)).map((s) => s.code)])];
    settings.excludedFamilies = [];
    store.set("settings", settings);
  }
  const fams = new Map();
  for (const s of shownSpecies()) {
    const f = fams.get(s.family) || { order: s.taxonOrder, species: [] };
    f.species.push(s); f.order = Math.min(f.order, s.taxonOrder); fams.set(s.family, f);
  }
  const excl = new Set(settings.excludedSpecies || []);
  $("#familyList").innerHTML = [...fams.entries()]
    .sort((a, b) => a[1].order - b[1].order)
    .map(([name, f]) => `
      <div class="fam" data-name="${esc(name.toLowerCase())}">
        <div class="fam-row">
          <button class="twisty" aria-expanded="false" aria-label="Show species of ${esc(name)}">▸</button>
          <label><input type="checkbox" class="famcb"> ${esc(name)}</label>
          <span class="n"></span>
        </div>
        <div class="sp-list" hidden>${f.species.sort((a, b) => a.taxonOrder - b.taxonOrder).map((s) => `
          <label class="sp" data-name="${esc((s.comName + " " + s.sciName).toLowerCase())}"><input type="checkbox" class="spcb" value="${esc(s.code)}" ${excl.has(s.code) ? "" : "checked"}> ${esc(s.comName)} <i>${esc(s.sciName)}</i></label>`).join("")}
        </div>
      </div>`).join("");

  $$("#familyList .fam").forEach((fam) => {
    fam.querySelector(".twisty").addEventListener("click", () => {
      const open = fam.querySelector(".sp-list").hidden;
      fam.dataset.open = open ? "1" : "";
      setExpanded(fam, open);
    });
    fam.querySelector(".famcb").addEventListener("change", (e) => {
      // A family box covers the species the search is showing (all of them when there is no search).
      fam.querySelectorAll(".sp").forEach((l) => { if (!l.hidden) l.querySelector(".spcb").checked = e.target.checked; });
      onSelectionChange();
    });
  });
  $$("#familyList .spcb").forEach((cb) => cb.addEventListener("change", onSelectionChange));
  $("#familySearch").value = "";
  $("#familyBox").hidden = pool.species.length < 2;
  syncFamRows();
  updatePoolStatus(extra);
  if (rarity.pool !== pool) refreshRarity();   // a newly loaded list: find how common its species are
}

// ---------- how common: leave out rare species (eBird bar-chart frequency) ----------
const rarity = { pool: null, freq: null, keep: null };   // keep: Set of codes the filter keeps (null = all)
/** Species after "Only wild birds" (escapees and provisional introductions left out). */
const wildSpecies = () => (!pool ? [] : settings.wildOnly === false || !pool.exotic ? pool.species
  : pool.species.filter((s) => !isCaptiveOrigin(pool.exotic[s.code])));
const shownSpecies = () => (rarity.keep ? wildSpecies().filter((s) => rarity.keep.has(s.code)) : wildSpecies());

/** Which species each "How common" choice keeps. Species the bar chart doesn't list are kept. */
function rarityKeep(choice, freq) {
  if (!freq || choice === "all") return null;
  const base = wildSpecies();
  const known = base.filter((s) => freq.has(s.code));
  const unknown = base.filter((s) => !freq.has(s.code)).map((s) => s.code);
  const score = (s) => freq.get(s.code);
  let keep;
  if (choice === "norare") keep = known.filter((s) => score(s) >= 0.5);       // present much of the year, or often
  else if (choice === "common") keep = known.filter((s) => score(s) >= 2);
  else keep = known.slice().sort((a, b) => score(b) - score(a)).slice(0, +choice.slice(3));
  return new Set([...keep.map((s) => s.code), ...unknown]);
}

/** Species counts on the "How common" choices (they depend on "Only wild birds"). */
function rarityLabels() {
  const sel = $("#raritySel");
  for (const o of sel.options) o.textContent = o.textContent.replace(/ \(\d+ species\)$/, "");
  const nCaptive = pool?.exotic ? pool.species.filter((s) => isCaptiveOrigin(pool.exotic[s.code])).length : 0;
  $("#wildNote").textContent = !pool?.exotic ? "(reload this list to use it)"
    : nCaptive ? `(leave out ${nCaptive} species eBird marks as escaped from captivity)`
    : "(eBird marks no escaped species in this list)";
  if (!rarity.freq) return;
  for (const o of sel.options) if (o.value !== "all") o.textContent += ` (${rarityKeep(o.value, rarity.freq).size} species)`;
  sel.options[0].textContent += ` (${wildSpecies().length} species)`;
}

async function refreshRarity() {
  const sel = $("#raritySel"), note = $("#rarityNote");
  const forPool = pool;
  if (!forPool) return;
  if (rarity.pool !== forPool) {
    rarity.pool = forPool; rarity.freq = null; rarity.keep = null;
    rarityLabels();
    if (!forPool.freqRegions?.length) {
      sel.disabled = true; sel.value = "all";
      note.textContent = "Needs an eBird region, hotspot or checklist (eBird's bar charts say how common each species is).";
      return showPool();
    }
    sel.disabled = false;
    note.textContent = "Getting how common each species is from eBird…";
    const freq = await commonness().catch(() => null);
    if (pool !== forPool) return;   // another list was loaded meanwhile
    rarity.freq = freq;
    if (!freq) { note.textContent = "eBird's bar chart for this place didn't load, so all species are kept."; sel.disabled = true; return; }
    rarityLabels();
    note.textContent = "From eBird's bar charts: how often each species is reported, through the year.";
  }
  sel.value = settings.rarity || "all";
  rarity.keep = rarityKeep(sel.value, rarity.freq);
  showPool();
}

function setExpanded(fam, open) {
  fam.querySelector(".sp-list").hidden = !open;
  const t = fam.querySelector(".twisty");
  t.textContent = open ? "▾" : "▸";
  t.setAttribute("aria-expanded", String(open));
}

/** Update each family's box (ticked, partly ticked, or empty) and its "chosen / total" count. */
function syncFamRows() {
  $$("#familyList .fam").forEach((fam) => {
    const cbs = [...fam.querySelectorAll(".spcb")];
    const on = cbs.filter((c) => c.checked).length;
    const fcb = fam.querySelector(".famcb");
    fcb.checked = on === cbs.length;
    fcb.indeterminate = on > 0 && on < cbs.length;
    fam.querySelector(".n").textContent = on === cbs.length ? String(cbs.length) : `${on} of ${cbs.length}`;
  });
}

function activeSpecies() {
  const excl = new Set(settings.excludedSpecies || []);
  return shownSpecies().filter((s) => !excl.has(s.code));
}

function updatePoolStatus(extra = "") {
  const n = activeSpecies().length;
  const wild = wildSpecies().length, shown = shownSpecies().length;
  const out = [pool.species.length - wild && `${pool.species.length - wild} escaped`, wild - shown && `${wild - shown} rarer`].filter(Boolean);
  status(`${pool.label}: ${n} of ${shown} species selected` + (out.length ? ` (${out.join(" and ")} species left out)` : "") + "." + (extra ? " " + extra : ""), n >= 2 ? "ok" : "err");
  $("#startBtn").disabled = n < 2;
  $("#startHint").textContent = n < 2 ? "Select at least 2 species." : "";
}

function onSelectionChange() {
  // keep earlier choices for species the rarity filter is hiding right now
  const shown = new Set(shownSpecies().map((s) => s.code));
  settings.excludedSpecies = [...(settings.excludedSpecies || []).filter((c) => !shown.has(c)),
    ...$$("#familyList .spcb").filter((c) => !c.checked).map((c) => c.value)];
  store.set("settings", settings);
  syncFamRows();
  updatePoolStatus();
}

/** All / None: tick or untick every species the search is currently showing. */
function setAllFamilies(on) {
  $$("#familyList .fam").forEach((fam) => {
    if (fam.hidden) return;
    fam.querySelectorAll(".sp").forEach((l) => { if (!l.hidden) l.querySelector(".spcb").checked = on; });
  });
  onSelectionChange();
}

/** Search: a matching family shows all its species; otherwise matching species are shown inside their (opened) family. */
function filterFamilies() {
  const q = $("#familySearch").value.trim().toLowerCase();
  $$("#familyList .fam").forEach((fam) => {
    const sps = [...fam.querySelectorAll(".sp")];
    if (!q) {
      fam.hidden = false; sps.forEach((l) => (l.hidden = false));
      setExpanded(fam, fam.dataset.open === "1");
      return;
    }
    if (fam.dataset.name.includes(q)) {
      fam.hidden = false; sps.forEach((l) => (l.hidden = false));
      setExpanded(fam, fam.dataset.open === "1");
      return;
    }
    let any = false;
    sps.forEach((l) => { l.hidden = !l.dataset.name.includes(q); any ||= !l.hidden; });
    fam.hidden = !any;
    if (any) setExpanded(fam, true);
  });
}

function syncSoundField() {
  const m = $("#modeSel").value;
  $("#soundTypeField").hidden = m === "photo";
  $("#photoSexField").hidden = $("#photoCountField").hidden = m === "audio" || m === "listen";
  $$(".quiz-only").forEach((e) => { e.hidden = m === "listen"; });
  $$(".listen-only").forEach((e) => { e.hidden = m !== "listen"; });
  $$(".choice-only").forEach((e) => { e.hidden = m === "listen" || $("#answerSel").value === "type"; });
  $("#startBtn").textContent = m === "listen" ? "Start listening" : "Start quiz";
}

/** Sex shown in a photo, from eBird's label ("Male", "Female/immature", "Adult male" …). */
function photoSex(a) {
  const t = (a.titles?.en || a.title || "").toLowerCase();
  const f = /\bfemales?\b/.test(t), m = /\bmales?\b/.test(t);
  return f && m ? "both" : f ? "female" : m ? "male" : "";
}

/** Photos that fit the chosen sex. Species whose photos carry no sex label at all
 *  (usually because males and females look alike) keep all their photos. */
function photosFor(media) {
  const want = settings.photoSex || "all";
  if (want === "all") return media.photos;
  const sexed = media.photos.filter((a) => photoSex(a));
  if (!sexed.length) return media.photos;
  return sexed.filter((a) => { const s = photoSex(a); return s === want || s === "both"; });
}

/** Does a recording fit the chosen sound filter? "both" (song and calls) fits either. */
function soundMatches(a) {
  const want = settings.soundType || "all";
  if (want === "all") return true;
  return a.soundType === want || a.soundType === "both";
}

// ---------- media ----------
const mediaLoading = new Map();   // code -> pending download, so two callers share one page load
function getMedia(code) {
  if (mediaMem.has(code)) return Promise.resolve(mediaMem.get(code));
  if (!mediaLoading.has(code)) mediaLoading.set(code, loadMedia(code).finally(() => mediaLoading.delete(code)));
  return mediaLoading.get(code);
}

async function loadMedia(code) {
  const cached = await store.get("m_" + code, null);
  if (cached && cached.v === MEDIA_VERSION && Date.now() - cached.t < MEDIA_TTL) { mediaMem.set(code, cached); return cached; }
  const parsed = parseSpeciesPage(await ebirdHtml(`/species/${code}`), code);
  const rec = { v: MEDIA_VERSION, t: Date.now(), photos: parsed.photos, audio: parsed.audio, desc: parsed.desc };
  mediaMem.set(code, rec);
  store.set("m_" + code, rec);
  return rec;
}

// ---------- question generation ----------
function weightFor(code, kind) {
  const s = stats[code]?.[kind];
  if (!s || !s[0]) return 2.5;                       // never seen: show soon
  const missRate = (s[0] - s[1] + 0.5) / (s[0] + 1);
  return 0.6 + 5 * missRate;                         // missed species come back more often
}

function weightedPick(list, kind) {
  const w = list.map((s) => weightFor(s.code, kind));
  let r = Math.random() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < list.length; i++) { r -= w[i]; if (r <= 0) return list[i]; }
  return list[list.length - 1];
}

function pickDistractors(target, n) {
  const others = session.distractorPool.filter((s) => s.code !== target.code);
  if (settings.distractors === "random") return shuffle(others).slice(0, n);
  // closest relatives first: same genus (if chosen), then family, then order, then anything
  const genus = (s) => (s.sciName || "").split(" ")[0];
  const gen = settings.distractors === "genus" ? shuffle(others.filter((s) => genus(s) && genus(s) === genus(target))) : [];
  const fam = shuffle(others.filter((s) => s.family === target.family && !gen.includes(s)));
  const ord = shuffle(others.filter((s) => s.family !== target.family && s.order && s.order === target.order));
  const rest = shuffle(others.filter((s) => s.family !== target.family && s.order !== target.order));
  return [...gen, ...fam, ...ord, ...rest].slice(0, n);
}

async function makeQuestion() {
  for (let attempt = 0; attempt < 25; attempt++) {
    const kind = session.fixedAudio ? "audio" : settings.mode === "mixed" ? pick(["photo", "audio"]) : settings.mode;
    const usable = session.targets.filter((s) => !noMedia[kind].has(s.code));
    const last = session.recent[session.recent.length - 1];
    let cands = usable.filter((s) => !session.recent.includes(s.code));
    if (!cands.length) cands = usable.filter((s) => s.code !== last);   // at least never repeat the bird just asked
    if (!cands.length) cands = usable;
    if (!cands.length) {
      if (settings.mode === "mixed" && session.targets.some((s) => !noMedia.photo.has(s.code) || !noMedia.audio.has(s.code))) continue;
      const what = kind === "photo" ? ({ male: "photos of males", female: "photos of females" }[settings.photoSex] || "photos") : { song: "song recordings", call: "call recordings" }[settings.soundType] || "recordings";
      throw new Error(`None of the selected species has ${what} on its eBird page.`);
    }
    const target = weightedPick(cands, kind);
    let media;
    try { media = await getMedia(target.code); }
    catch (e) { if (e.notFound) { noMedia.photo.add(target.code); noMedia.audio.add(target.code); continue; } throw e; }
    const list = session.fixedAudio ? session.fixedAudio[target.code] || []
      : kind === "photo" ? photosFor(media) : media.audio.filter(soundMatches);
    if (!list.length) { noMedia[kind].add(target.code); continue; }
    const asset = pick(list);
    const options = shuffle([target, ...pickDistractors(target, settings.nOptions - 1)]);
    if (kind === "photo") { const img = new Image(); img.src = photoUrl(asset.id); }
    if (media.photos[0]) { const th = new Image(); th.src = photoUrl(media.photos[0].id, 320); }   // picture for the answer box
    // "All the species' photos": the drawn photo first, then the others in random order, to swipe through
    const photos = kind === "photo" && settings.photoCount === "all" && list.length > 1
      ? [asset, ...shuffle(list.filter((a) => a !== asset))] : null;
    return { target, kind, asset, options, photos };
  }
  throw new Error("Couldn't find enough media for these species. Try a larger list or a different quiz type.");
}

// ---------- quiz flow ----------
function show(screen) {
  for (const s of ["setup", "quiz", "results", "listen", "liked"]) $("#" + s).hidden = s !== screen;
  curScreen = screen;
  syncLikedNav();
  if (screen !== "listen") stopListening();
  $("#hud").hidden = screen !== "quiz";
  $("#progressWrap").hidden = screen !== "quiz";
  if (screen !== "quiz") stopAudio();
  window.scrollTo(0, 0);
}

/** Names in the chosen language (the pool keeps the language it was loaded in). */
async function ensurePoolLocale() {
  if (pool.locale === settings.locale) return;
  try {
    const taxa = await taxonomyFor(pool.species.map((s) => s.code), settings.locale);
    const byCode = new Map(taxa.map((t) => [t.speciesCode, t]));
    pool.species = pool.species.map((s) => (byCode.has(s.code) ? toSpecies(byCode.get(s.code)) : s));
    pool.locale = settings.locale;
    await savePool();
  } catch (e) { console.warn("Could not translate names", e); }
}

async function startQuiz(onlyCodes = null) {
  readSettings();
  if (!pool) return;
  if (!(await ensureAccess())) { show("setup"); return; }
  await ensurePoolLocale();
  noMedia.photo.clear(); noMedia.audio.clear();
  const act = activeSpecies();
  const targets = onlyCodes ? pool.species.filter((s) => onlyCodes.includes(s.code)) : act;
  const carried = session?.recent ? [...session.recent] : [];
  const lastMissed = session?.missed?.at(-1)?.target.code;
  if (onlyCodes && lastMissed) { carried.splice(carried.indexOf(lastMissed) >>> 0, 1); carried.push(lastMissed); }
  session = {
    targets, distractorPool: act.length >= settings.nOptions ? act : pool.species,
    // Carry over the last questions asked, so a new round (e.g. practising misses) doesn't open with the bird just seen.
    recent: carried, asked: 0, right: 0, streak: 0, missed: [], current: null, answered: false,
    total: onlyCodes ? Math.max(targets.length * 2, 5) : settings.length, upcoming: null,
  };
  show("quiz");
  updateHud();
  session.upcoming = makeQuestion();
  nextQuestion();
}

/** A sound quiz on exactly the recordings saved in Liked recordings. */
async function startLikedQuiz(onlyCodes = null) {
  readSettings();
  if (!liked.length) return;
  if (!(await ensureAccess())) { show("setup"); return; }
  await ensureLikedLocale();
  noMedia.photo.clear(); noMedia.audio.clear();
  const fixedAudio = {}, bySp = new Map();
  for (const l of liked) { (fixedAudio[l.sp.code] ||= []).push(l.asset); bySp.set(l.sp.code, l.sp); }
  const likedSp = [...bySp.values()];
  const targets = onlyCodes ? likedSp.filter((s) => onlyCodes.includes(s.code)) : likedSp;
  // wrong answers: the liked species plus the loaded list, so there are enough look-alikes
  const others = (pool?.species || []).filter((s) => !bySp.has(s.code));
  session = {
    liked: true, fixedAudio, targets, distractorPool: [...likedSp, ...others],
    recent: [], asked: 0, right: 0, streak: 0, missed: [], current: null, answered: false,
    total: onlyCodes ? Math.max(targets.length * 2, 5) : settings.length, upcoming: null,
  };
  show("quiz");
  updateHud();
  session.upcoming = makeQuestion();
  nextQuestion();
}

async function nextQuestion() {
  if (session.total && session.asked >= session.total) return endQuiz();
  stopAudio();
  $("#nextBtn").hidden = true;
  $("#reveal").hidden = true;
  $("#options").innerHTML = "";
  $("#media").innerHTML = "";
  $("#credit").textContent = "";
  $("#prompt").textContent = "";
  const slow = setTimeout(() => { $("#loading").hidden = false; $("#loadingMsg").textContent = "Loading from eBird…"; }, 250);
  let q;
  try { q = await session.upcoming; }
  catch (e) {
    clearTimeout(slow);
    $("#loading").hidden = false;
    $("#loadingMsg").innerHTML = esc(e.message || String(e)) + ' <button class="link" id="retryBtn">Retry</button>';
    $("#retryBtn").onclick = () => { session.upcoming = makeQuestion(); nextQuestion(); };
    return;
  }
  clearTimeout(slow);
  $("#loading").hidden = true;
  session.current = q;
  session.answered = false;
  session.recent.push(q.target.code);
  const keep = Math.min(6, Math.floor(session.targets.length / 2));
  while (session.recent.length > keep) session.recent.shift();
  renderQuestion(q);
  session.upcoming = makeQuestion();       // prefetch the next one while the user thinks
  session.upcoming.catch(() => {});
}

function renderQuestion(q) {
  const credit = `${q.kind === "photo" ? "Photo" : "Recording"}: ${q.asset.credit || "unknown"} · Macaulay Library`;
  $("#prompt").innerHTML = `Which bird is this? ${chipFor(q.asset)}`;
  if (q.kind === "photo" && q.photos) {
    $("#media").innerHTML = `
      <div class="carousel">
        <div class="car-track">${q.photos.map((a, i) => `<img class="photo" src="${photoUrl(a.id)}" alt="Bird to identify, photo ${i + 1}" draggable="false">`).join("")}</div>
        <button class="car-nav prev" aria-label="Previous photo">‹</button>
        <button class="car-nav next" aria-label="Next photo">›</button>
        <div class="car-count"></div>
      </div>`;
  } else if (q.kind === "photo") {
    $("#media").innerHTML = `<img class="photo" src="${photoUrl(q.asset.id)}" alt="Bird to identify">`;
  } else {
    $("#media").innerHTML = `
      <div class="audio-box">
        <audio id="aud" preload="auto" src="${audioUrl(q.asset.id)}"></audio>
        <div id="specSlot"></div>
        <div class="aud-ctl">
          <button class="ctl-btn" id="playBtn" aria-label="Pause" title="Play / pause (space)">❚❚</button>
          <button class="ctl-btn" id="restartBtn" aria-label="Play from the start" title="From the start (R)">↺</button>
          <span class="aud-time" id="audTime">0:00 / 0:00</span>
          ${heartHtml(q.asset, q.target)}
          <input type="range" id="volSlider" class="vol" min="0" max="1" step="0.05" aria-label="Volume" title="Volume">
        </div>
      </div>`;
    const aud = $("#aud");
    const pb = $("#playBtn");
    const fmt = (t) => (isFinite(t) ? `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}` : "0:00");
    const timeEl = $("#audTime");   // keep the element: events can still fire after the next question replaces it
    const showTime = () => { timeEl.textContent = `${fmt(aud.currentTime)} / ${fmt(aud.duration)}`; };
    pb.onclick = () => (aud.paused ? aud.play().catch(() => {}) : aud.pause());
    $("#restartBtn").onclick = () => { aud.currentTime = 0; aud.play().catch(() => {}); };
    aud.onplay = () => { pb.textContent = "❚❚"; pb.setAttribute("aria-label", "Pause"); };
    aud.onpause = aud.onended = () => { pb.textContent = "▶"; pb.setAttribute("aria-label", "Play"); };
    aud.ontimeupdate = aud.onloadedmetadata = aud.ondurationchange = showTime;
    const vol = $("#volSlider");
    vol.value = String(settings.volume ?? 1);
    aud.volume = +vol.value;
    vol.oninput = () => { aud.volume = +vol.value; settings.volume = aud.volume; store.set("settings", settings); };
    showSpectrogram($("#specSlot"), q.asset.id, aud);
    aud.play().catch(() => {});
  }
  $("#credit").textContent = credit;
  if (q.photos) setupCarousel(q.photos);
  if (settings.answerBy === "type") {
    $("#options").innerHTML = `
      <form class="type-answer" autocomplete="off">
        <input id="typeInput" placeholder="Type the species name…" spellcheck="false" autocapitalize="words" enterkeyhint="done">
        <button class="btn primary" type="submit">Check</button>
        <button class="btn" type="button" id="dunnoBtn">I don't know</button>
      </form>
      <small class="muted type-hint">Common${settings.showSci ? " or scientific" : ""} name. Capitals, accents and hyphens don't matter, and small typos are forgiven.</small>`;
    $(".type-answer").addEventListener("submit", (e) => { e.preventDefault(); const v = $("#typeInput").value.trim(); if (v) answerTyped(v); });
    $("#dunnoBtn").addEventListener("click", () => answer("", { typed: "" }));
    setTimeout(() => $("#typeInput")?.focus({ preventScroll: true }), 0);
    return;
  }
  $("#options").innerHTML = q.options.map((s, i) => `
    <button class="opt" data-code="${esc(s.code)}">
      <span class="num">${i + 1}</span>
      <span class="nm"><span class="com">${esc(s.comName)}</span>${settings.showSci ? `<span class="sci">${esc(s.sciName)}</span>` : ""}</span>
    </button>`).join("");
  $$(".opt").forEach((b) => b.addEventListener("click", () => answer(b.dataset.code)));
}

/** eBird's label as a chip. Subspecies groups in parentheses ("Adult (Northern)") can give the answer away, so they go. */
function chipFor(asset) {
  const lbl = asset ? assetLabel(asset, settings.locale).replace(/\s*\([^)]*\)/g, "").trim() : "";
  return lbl ? `<span class="chip">${esc(lbl)}</span>` : "";
}

let carouselGo = null;   // move the photo strip by +1 / -1 (arrow keys)
function setupCarousel(photos) {
  const track = $(".car-track"), count = $(".car-count");
  const prev = $(".car-nav.prev"), next = $(".car-nav.next");
  let cur = -1;
  const update = () => {
    const i = Math.max(0, Math.min(photos.length - 1, Math.round(track.scrollLeft / (track.clientWidth || 1))));
    if (i === cur) return;
    cur = i;
    count.textContent = `${i + 1} / ${photos.length}`;
    prev.disabled = i === 0; next.disabled = i === photos.length - 1;
    $("#prompt").innerHTML = `Which bird is this? ${chipFor(photos[i])}`;
    $("#credit").textContent = `Photo: ${photos[i].credit || "unknown"} · Macaulay Library`;
  };
  carouselGo = (d) => track.scrollTo({ left: (cur + d) * track.clientWidth, behavior: "smooth" });
  track.addEventListener("scroll", () => requestAnimationFrame(update), { passive: true });
  prev.onclick = () => carouselGo(-1);
  next.onclick = () => carouselGo(1);
  update();
}

// ---------- typed answers ----------
/** For comparing names: lower case, no accents, hyphens and punctuation as spaces. */
const normName = (s) => (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .replace(/[-‐–'’`.,()/]/g, " ").replace(/\s+/g, " ").trim();

function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 3) return 99;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/** Names a species can be answered with: its common name (and scientific name if those are shown). */
const answerNames = (s) => [s.comName, settings.showSci && s.sciName].filter(Boolean).map(normName);

/** Check a typed name. Exact (ignoring capitals, accents, hyphens) is right; a small typo is right too,
 *  unless the text is as close to another species in the list. */
function answerTyped(text) {
  const q = session.current;
  const t = normName(text);
  const others = (pool?.species || []).filter((s) => s.code !== q.target.code);
  if (answerNames(q.target).includes(t)) return answer(q.target.code, { typed: text });
  const exactOther = others.find((s) => answerNames(s).includes(t));
  if (exactOther) return answer(exactOther.code, { typed: text });
  const best = Math.min(...answerNames(q.target).map((n) => editDistance(t, n)));
  const allowed = t.length < 5 ? 0 : t.length < 10 ? 1 : 2;
  const rivalClose = best <= allowed && others.some((s) => answerNames(s).some((n) => editDistance(t, n) <= best));
  if (best <= allowed && !rivalClose) return answer(q.target.code, { typed: text, close: true });
  // wrong: if it's a misspelling of another species in the list, say which one
  let meant = null, md = allowed + 1;
  for (const s of others) for (const n of answerNames(s)) { const d = editDistance(t, n); if (d < md) { md = d; meant = s; } }
  answer(meant ? meant.code : "", { typed: text });
}

function answer(code, typedInfo = null) {
  const q = session.current;
  if (!q || session.answered) return;
  session.answered = true;
  session.asked++;
  const ok = code === q.target.code;
  if (ok) { session.right++; session.streak++; } else { session.streak = 0; session.missed.push({ ...q, chosen: code, typed: typedInfo?.typed }); }
  const ti = $("#typeInput");
  if (ti) { ti.disabled = true; $$(".type-answer button").forEach((b) => (b.disabled = true)); ti.classList.add(ok ? "correct" : "wrong"); }

  const s = (stats[q.target.code] ||= {});
  const k = (s[q.kind] ||= [0, 0]);
  k[0]++; if (ok) k[1]++;
  store.set("stats", stats);

  $$(".opt").forEach((b) => {
    b.disabled = true;
    if (b.dataset.code === q.target.code) b.classList.add("correct");
    else if (b.dataset.code === code) b.classList.add("wrong");
    else b.classList.add("dim");
  });
  const chosen = q.options.find((o) => o.code === code) || (code && pool?.species.find((s) => s.code === code));
  const t = q.target;
  const typed = typedInfo?.typed;
  const verdict = ok ? (typedInfo?.close ? `Correct! (you wrote “${esc(typed)}”)` : "Correct!")
    : typedInfo ? (typed ? `Not quite. You wrote “${esc(typed)}”${chosen ? `, that's ${esc(chosen.comName)}` : ""}.` : "Here's what it was:")
    : `Not quite. That was not ${esc(chosen?.comName || "it")}.`;
  const rv = $("#reveal");
  rv.className = "reveal" + (ok ? "" : " bad");
  // A small picture of the right species: its first eBird photo (usually an adult), linked to the species page.
  const thumb = mediaMem.get(t.code)?.photos?.[0];
  const thumbHtml = thumb
    ? `<a class="reveal-thumb" href="${speciesUrl(t.code)}" target="_blank" rel="noopener"
         title="${esc([assetLabel(thumb, settings.locale), thumb.credit && "Photo: " + thumb.credit].filter(Boolean).join(" · "))}">
         <img src="${photoUrl(thumb.id, 320)}" alt="${esc(t.comName)}"></a>`
    : "";
  rv.innerHTML = `${thumbHtml}<div class="reveal-text">
    <div class="verdict">${verdict}</div>
    <div><strong>${esc(t.comName)}</strong> <i>${esc(t.sciName)}</i>${assetLabel(q.asset, settings.locale) ? ` · ${esc(assetLabel(q.asset, settings.locale))}` : ""}</div>
    <div class="muted">${esc([q.asset.credit, q.asset.where, q.asset.date].filter(Boolean).join(" · "))}</div>
    <div class="links">
      <a href="${speciesUrl(t.code)}" target="_blank" rel="noopener">eBird species page ↗</a>
      ${q.asset.mlUrl ? `<a href="${esc(q.asset.mlUrl)}" target="_blank" rel="noopener">${esc(q.asset.ml || "Macaulay Library")} ↗</a>` : ""}
    </div>
    <details class="more-info">
      <summary>More info</summary>
      <p class="more-body">${descHtml(mediaMem.get(t.code)?.desc)}</p>
      <small class="muted">Identification text from <a href="${speciesUrl(t.code)}" target="_blank" rel="noopener">eBird</a></small>
    </details></div>`;
  // always starts closed; opens only when tapped
  const det = rv.querySelector(".more-info");
  det.addEventListener("toggle", () => {
    if (det.open) fillDescription(t.code, det.querySelector(".more-body"));
  });
  rv.hidden = false;
  $("#nextBtn").hidden = false;
  $("#nextBtn").textContent = session.total && session.asked >= session.total ? "See results ›" : "Next ›";
  $("#nextBtn").focus();
  updateHud();
}

const descHtml = (d) => (d === undefined ? "Loading…" : d ? esc(d) : "eBird has no description for this species.");

/** Species saved before descriptions were kept don't have one yet: read it from the species page once. */
async function fillDescription(code, el) {
  const m = mediaMem.get(code) || await getMedia(code).catch(() => null);
  if (m && m.desc !== undefined) { el.innerHTML = descHtml(m.desc); return; }
  try {
    const desc = speciesDescription(await ebirdHtml(`/species/${code}`));
    if (m) { m.desc = desc; store.set("m_" + code, m); }
    if (el.isConnected) el.innerHTML = descHtml(desc);
  } catch (e) { if (el.isConnected) el.textContent = "Couldn't load the description from eBird."; }
}

function updateHud() {
  $("#hudScore").textContent = `${session.right} / ${session.asked}` + (session.total ? ` of ${session.total}` : "");
  $("#hudStreak").textContent = "🔥 " + session.streak;
  $("#progressBar").style.width = session.total ? `${(100 * session.asked) / session.total}%` : "0";
}

/**
 * Show the recording's spectrogram at full height in a strip that scrolls sideways
 * (eBird's images are ~250 px per second, so squeezing them to fit makes them unreadable).
 * A line follows playback and keeps itself in view; clicking the strip jumps to that point.
 */
function showSpectrogram(btn, assetId, aud) {
  const wrap = document.createElement("div");
  wrap.className = "spec-wrap";
  wrap.innerHTML = `<div class="spec-inner"><img class="spec" src="${spectrogramUrl(assetId)}" alt="Spectrogram" draggable="false"><div class="playhead"></div></div>`;
  btn.replaceWith(wrap);
  const inner = wrap.querySelector(".spec-inner");
  const head = wrap.querySelector(".playhead");
  let userScrolledAt = 0;

  // Browsers update currentTime only a few times a second; in between, move on by the clock so the
  // line and the strip glide instead of stepping.
  let shown = 0, lastCt = -1, lastAt = 0;
  const place = () => {
    if (!aud.duration || !isFinite(aud.duration)) return;
    const now = performance.now(), ct = aud.currentTime;
    if (ct !== lastCt) { lastCt = ct; lastAt = now; }
    if (aud.paused || Math.abs(ct - shown) > 0.4) shown = ct;   // paused or jumped: show the real time
    else shown = Math.max(shown, Math.min(aud.duration, ct + ((now - lastAt) / 1000) * aud.playbackRate));
    const x = (shown / aud.duration) * inner.offsetWidth;
    head.style.transform = `translateX(${x}px)`;
    // Follow the playhead smoothly, keeping it a third of the way across, unless the user scrolled by hand in the last 2 seconds.
    if (!aud.paused && Date.now() - userScrolledAt > 2000) wrap.scrollLeft = x - 0.33 * wrap.clientWidth;
  };
  const tick = () => { if (!wrap.isConnected) return; place(); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);

  wrap.addEventListener("wheel", () => { userScrolledAt = Date.now(); }, { passive: true });
  wrap.addEventListener("touchstart", () => { userScrolledAt = Date.now(); }, { passive: true });
  // Mouse wheel scrolls sideways, which is the only direction this strip moves.
  wrap.addEventListener("wheel", (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { wrap.scrollLeft += e.deltaY; e.preventDefault(); }
  }, { passive: false });
  inner.addEventListener("click", (e) => {
    if (!aud.duration || !isFinite(aud.duration)) return;
    const r = inner.getBoundingClientRect();
    aud.currentTime = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * aud.duration;
    if (aud.paused) aud.play().catch(() => {});
    userScrolledAt = 0;
  });
}

function stopAudio() { const a = $("#aud"); if (a) { a.pause(); a.removeAttribute("src"); a.load(); } }

async function endQuiz() {
  stopAudio();
  show("results");
  const pct = session.asked ? Math.round((100 * session.right) / session.asked) : 0;
  $("#bigScore").textContent = `${session.right} / ${session.asked}`;
  $("#resultMsg").textContent = session.asked === 0 ? "No questions answered."
    : pct === 100 ? "Perfect score!" : pct >= 80 ? `${pct}%. Great work.` : pct >= 50 ? `${pct}%. Getting there.` : `${pct}%. Keep practicing; species you miss come up more often.`;
  $("#missedBtn").hidden = !session.missed.length;
  $("#missedWrap").hidden = !session.missed.length;
  const seen = new Set();
  const cards = [];
  for (const m of session.missed) {
    if (seen.has(m.target.code)) continue;
    seen.add(m.target.code);
    const media = mediaMem.get(m.target.code);
    const thumb = m.kind === "photo" ? m.asset.id : media?.photos?.[0]?.id;
    const chosen = m.options.find((o) => o.code === m.chosen) || (m.chosen && pool?.species.find((s) => s.code === m.chosen))
      || (m.typed !== undefined ? { comName: m.typed ? `“${m.typed}”` : "I don't know" } : null);
    // the recording that was missed (if any miss of this species was by sound), to listen to again
    const heard = session.missed.find((x) => x.target.code === m.target.code && x.kind === "audio")?.asset;
    cards.push(`
      <div class="missed">
        <a class="missed-link" href="${speciesUrl(m.target.code)}" target="_blank" rel="noopener">
          ${thumb ? `<img src="${photoUrl(thumb, 480)}" alt="">` : `<img alt="">`}
          <div class="txt"><strong>${esc(m.target.comName)}</strong><br><i>${esc(m.target.sciName)}</i>
          <div class="tag">${m.kind === "audio" ? "🔊 " : "📷 "}You said: ${esc(chosen?.comName || "?")}</div></div>
        </a>
        ${heard ? `<div class="mini-aud-wrap">${heartHtml(heard, m.target)}${chipFor(heard)}<audio class="mini-aud" controls preload="none" src="${audioUrl(heard.id)}"></audio></div>` : ""}
        <details class="more-info missed-info" data-code="${esc(m.target.code)}">
          <summary>More info</summary>
          <p class="more-body">${descHtml(media?.desc)}</p>
        </details>
      </div>`);
  }
  $("#missedList").innerHTML = cards.join("");
  // descriptions load when a card's "More info" is opened
  $$("#missedList .missed-info").forEach((d) => d.addEventListener("toggle", () => {
    if (d.open) fillDescription(d.dataset.code, d.querySelector(".more-body"));
  }));
}

function onKey(e) {
  if (e.target.matches("input, textarea, select")) return;
  if (!$("#listen").hidden) {
    if (e.key === " ") { e.preventDefault(); toggleListenPause(); }
    else if (e.key === "ArrowRight") skipListen(1);
    else if (e.key === "ArrowLeft") skipListen(-1);
    else if (e.key === "Escape") show("setup");
    else if (e.key.toLowerCase() === "l") $("#lHeartBtn").click();
    else if (e.key === "Enter") { e.preventDefault(); tellNow(); }
    return;
  }
  if ($("#quiz").hidden) return;
  if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && session.current?.photos && carouselGo) {
    e.preventDefault(); carouselGo(e.key === "ArrowRight" ? 1 : -1); return;
  }
  if (/^[1-6]$/.test(e.key) && !session.answered) {
    const b = $$(".opt")[+e.key - 1]; if (b) b.click();
  } else if ((e.key === "Enter" || e.key === " ") && session.answered && !$("#nextBtn").hidden) {
    e.preventDefault(); $("#nextBtn").click();
  } else if (e.key === " " && $("#aud")) {
    e.preventDefault();
    const a = $("#aud"); if (a.paused) a.play().catch(() => {}); else a.pause();
  } else if (e.key.toLowerCase() === "r") {
    const a = $("#aud"); if (a) { a.currentTime = 0; a.play().catch(() => {}); }
  }
}

// ---------- listen mode: no quiz, plays each species and says its name ----------
// Voices to try for each name language, best first.
const SPEECH_LANGS = {
  en: ["en-US", "en-GB", "en"], es_CR: ["es-CR", "es-MX", "es-US", "es-419", "es"], es: ["es-ES", "es"],
  es_MX: ["es-MX", "es-US", "es-419", "es"], pt_BR: ["pt-BR", "pt"], fr: ["fr-FR", "fr"], de: ["de-DE", "de"],
};
const listen = { on: false, order: [], idx: 0, token: 0, clipSeq: 0, paused: false, phase: "", skipped: 0, wake: null, shownRec: null };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startListening(fromLiked = false) {
  readSettings();
  if (fromLiked ? !liked.length : !pool) return;
  silentLoop(true);   // started right on the tap, while the browser allows sound to start
  if (!(await ensureAccess())) { silentLoop(false); show("setup"); return; }
  let order;
  if (fromLiked) {
    await ensureLikedLocale();
    const bySp = new Map();   // one stop per species, playing all of its liked recordings
    for (const l of liked) {
      if (!bySp.has(l.sp.code)) bySp.set(l.sp.code, { ...l.sp, fixedRecs: [] });
      bySp.get(l.sp.code).fixedRecs.push(l.asset);
    }
    order = shuffle([...bySp.values()]);
  } else {
    await ensurePoolLocale();
    order = shuffle(activeSpecies());
  }
  if (!order.length) return;
  show("listen");
  listen.note = "";
  const common = settings.listenOrder === "common";
  if (common) {
    $("#lPrompt").textContent = ""; $("#lCount").textContent = ""; $("#lSpecBox").innerHTML = ""; $("#lCredit").textContent = "";
    $("#lName").innerHTML = `<div class="reveal-text muted">Sorting by how common each species is on eBird…</div>`;
    // eBird's bar charts can be slow; don't hold up the listening for more than 20 s (it keeps loading and is saved for next time)
    const freq = await Promise.race([commonness(), sleep(20000).then(() => "slow")]);
    if (freq === "slow") listen.note = "eBird is slow to say how common each species is, so this time the order is random. It should be ready next time.";
    else if (freq) order.sort((a, b) => (freq.get(b.code) || 0) - (freq.get(a.code) || 0));   // stable: ties keep the random order
    else listen.note = "This list has no eBird region to tell how common each species is, so the order is random.";
  }
  const max = settings.listenMax || 0;   // 0 = all, round after round
  Object.assign(listen, { on: true, ranked: order, offset: 0, order: max ? order.slice(0, max) : order, idx: 0, paused: false,
    skipped: 0, shownRec: null, cur: null, limited: !!max, fromLiked, common: common && !listen.note });
  if (!window.speechSynthesis) listen.note = (listen.note ? listen.note + " " : "") + "This browser can't speak, so names are only shown on screen.";
  $("#lStatus").textContent = listen.note;
  window.speechSynthesis?.getVoices();   // starts loading the voice list
  setPauseUi();
  keepAwake(true);
  setupMediaSession();
  playListenItem(0);
}

function stopListening() {
  if (!listen.on) return;
  listen.on = false; listen.token++;
  window.speechSynthesis?.cancel();
  const a = $("#lAud"); a.pause(); a.removeAttribute("src"); a.load();
  keepAwake(false);
  silentLoop(false);
  if (navigator.mediaSession) { navigator.mediaSession.metadata = null; navigator.mediaSession.playbackState = "none"; }
}

function skipListen(d) {
  if (!listen.on) return;
  listen.paused = false; setPauseUi();
  playListenItem(listen.idx + d);
}

function toggleListenPause(force) {
  if (!listen.on) return;
  listen.paused = force ?? !listen.paused;
  const a = $("#lAud");
  if (listen.paused) { a.pause(); window.speechSynthesis?.cancel(); }   // a name cut off is said again on resume
  else if (listen.phase === "audio") a.play().catch(() => {});
  setPauseUi();
}

function setPauseUi() {
  const b = $("#lPauseBtn");
  b.textContent = listen.paused ? "▶" : "❚❚";
  if (listen.on) silentLoop(!listen.paused);   // paused: let the phone show it as paused
  b.setAttribute("aria-label", listen.paused ? "Play" : "Pause");
  if (navigator.mediaSession) navigator.mediaSession.playbackState = listen.paused ? "paused" : "playing";
}

async function playListenItem(i) {
  const my = ++listen.token;
  const alive = () => listen.on && my === listen.token;
  window.speechSynthesis?.cancel();
  listen.clipSeq++; listen.endClip = null;   // the clip being skipped lets go of the player now
  $("#lAud").pause();
  if (i >= listen.order.length) {
    if (listen.limited) return finishListen();
    if (!listen.common) listen.order = shuffle(listen.order);   // next round: new order, or the same ranking
    i = 0;
  }
  $("#lStatus").textContent = [listen.note, listen.flash].filter(Boolean).join(" ");
  listen.flash = "";
  if (i < 0) i = 0;
  listen.idx = i;
  const sp = listen.order[i];
  renderListen(sp, null, false);
  let media = null;
  let loadErr = "";
  try { media = await getMedia(sp.code); } catch (e) { if (!e.notFound) { console.warn(e); loadErr = e.message || String(e); } }
  if (!alive()) return;
  // get the next bird ready while this one plays
  const nxt = listen.order[i + 1];
  if (nxt) getMedia(nxt.code).catch(() => {});
  const recs = sp.fixedRecs ? shuffle(sp.fixedRecs)
    : media ? shuffle(media.audio.filter(soundMatches)).slice(0, settings.recsPerSpecies || 1) : [];
  if (!recs.length) {
    if (++listen.skipped >= listen.order.length) { $("#lStatus").textContent = "None of these species has recordings that fit the sound filter."; return; }
    listen.flash = loadErr ? `Couldn't load ${sp.comName} from eBird (${loadErr}), so it was skipped.`
      : media ? `${sp.comName} has no recordings that fit the sound filter, so it was skipped.` : "";
    return playListenItem(i + 1);
  }
  listen.skipped = 0;
  const thumb = media?.photos[0]?.id;
  if (thumb) { const im = new Image(); im.src = photoUrl(thumb, 320); }
  // say the name before the recordings ("before"), after each one ("after"), or both
  const early = settings.sayWhen === "both" || settings.sayWhen === "before";
  const late = settings.sayWhen !== "before";
  if (early) { renderListen(sp, recs[0], true, thumb, 0, recs.length); await sayName(sp, alive); await hold(600, alive); }
  for (const [j, rec] of recs.entries()) {
    if (!alive()) return;
    renderListen(sp, rec, early, thumb, j, recs.length);
    listen.told = false;
    await playClip(rec, alive);
    if (!alive()) return;
    if (!listen.told) await hold(500, alive);
    renderListen(sp, rec, true, thumb, j, recs.length);
    if (late) await sayName(sp, alive);
    await hold(late ? 1300 : 800, alive);
  }
  if (alive()) playListenItem(i + 1);
}

/** How common each species is (eBird bar chart frequency) in the loaded list's region(s); null if there is none.
 *  Kept for 30 days per region. */
async function commonness() {
  const regions = pool?.freqRegions || [];
  if (!regions.length) return null;
  const total = new Map();
  for (const r of regions) {
    const key = "fq_" + r;
    let c = await store.get(key, null);
    if (!c || Date.now() - c.at > MEDIA_TTL) {
      try { c = { at: Date.now(), v: parseBarchart(await ebirdHtml(barchartPath(r))) }; }
      catch (e) { console.warn("Bar chart not available for", r, e); continue; }
      if (Object.keys(c.v).length) await store.set(key, c);
    }
    for (const [k, s] of Object.entries(c.v)) total.set(k, (total.get(k) || 0) + s);
  }
  return total.size ? total : null;
}

/** End of a set with a chosen number of species: offer the same species again, or a new set. */
function finishListen() {
  listen.phase = ""; listen.cur = null; syncHearts();
  $("#lAud").pause();
  if (navigator.mediaSession) navigator.mediaSession.playbackState = "paused";
  const n = listen.order.length;
  const max = settings.listenMax || n;
  const more = listen.common && listen.offset + n < listen.ranked.length;
  $("#lPrompt").textContent = "Done";
  $("#lName").innerHTML = `<div class="reveal-text">You heard ${n} species${listen.common ? ` (the ${listen.offset ? `${listen.offset + 1}–${listen.offset + n}` : n} most common)` : ""}.</div>`;
  $("#lStatus").innerHTML = `<button class="btn primary" id="lAgainBtn">Play these again</button>
    ${listen.common ? (more ? `<button class="btn" id="lNewBtn">Next ${Math.min(max, listen.ranked.length - listen.offset - n)} most common</button>` : "")
      : `<button class="btn" id="lNewBtn">New set</button>`}`;
  const restart = () => { listen.skipped = 0; listen.paused = false; setPauseUi(); playListenItem(0); };
  $("#lAgainBtn").onclick = () => { if (!listen.common) listen.order = shuffle(listen.order); restart(); };
  const nb = $("#lNewBtn");
  if (nb) nb.onclick = () => {
    if (!listen.common) return startListening(listen.fromLiked);
    listen.offset += n;
    listen.order = listen.ranked.slice(listen.offset, listen.offset + max);
    restart();
  };
}

function renderListen(sp, rec, revealed, thumb, j = 0, total = 1) {
  listen.cur = rec ? { sp, rec } : null;
  syncHearts();
  $("#lPrompt").innerHTML = `${revealed ? "" : "Which bird is this?"} ${chipFor(rec)}`;
  $("#lCount").textContent = `Bird ${listen.idx + 1} of ${listen.order.length}${total > 1 ? ` · recording ${j + 1} of ${total}` : ""}`;
  if (!rec) { $("#lSpecBox").innerHTML = `<div class="loading"><div class="spinner"></div><span>Loading from eBird…</span></div>`; listen.shownRec = null; }
  else if (listen.shownRec !== rec.id) {
    listen.shownRec = rec.id;
    $("#lSpecBox").innerHTML = `<div id="lSpecSlot"></div>`;
    showSpectrogram($("#lSpecSlot"), rec.id, $("#lAud"));
  }
  $("#lCredit").innerHTML = rec ? `Recording: ${esc(rec.credit || "unknown")} · <a href="${esc(rec.mlUrl)}" target="_blank" rel="noopener">${esc(rec.ml || "Macaulay Library")}</a>` : "";
  $("#lName").innerHTML = revealed
    ? `${thumb ? `<a class="reveal-thumb" href="${speciesUrl(sp.code)}" target="_blank" rel="noopener"><img src="${photoUrl(thumb, 320)}" alt=""></a>` : ""}
       <div class="reveal-text"><strong class="l-name">${esc(sp.comName)}</strong><br><i>${esc(sp.sciName)}</i></div>`
    : rec ? `<button class="btn tell-btn" id="lTellBtn" title="Stop the sound and tell me (Enter)">🔈 Tell me now<small>otherwise the name comes after the sound</small></button>`
    : `<div class="reveal-text muted">Loading…</div>`;
  if (navigator.mediaSession && window.MediaMetadata) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: revealed ? sp.comName : "Which bird is this?",
      artist: revealed ? sp.sciName : (rec ? assetLabel(rec, settings.locale) : ""),
      album: "Bird ID Quiz",
      artwork: revealed && thumb ? [{ src: photoUrl(thumb, 320), sizes: "320x240", type: "image/jpeg" }] : [],
    });
  }
}

/** Play one recording, up to the chosen length (fading out at the end). Resolves when done or skipped. */
function playClip(rec, alive) {
  listen.phase = "audio";
  const a = $("#lAud");
  const base = settings.volume ?? 1;
  const limit = +settings.clipSec || 0;
  const mine = ++listen.clipSeq;   // a skipped clip must not touch the player once the next one has started
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return; done = true;
      clearInterval(t);
      if (listen.clipSeq === mine) { a.onended = a.onerror = null; a.pause(); a.volume = base; listen.endClip = null; }
      resolve();
    };
    const t = setInterval(() => {
      if (!alive()) return finish();
      if (!limit) return;
      const left = limit - a.currentTime;
      if (left <= 0) finish();
      else if (left < 1) a.volume = base * left;   // fade out over the last second
    }, 100);
    a.onended = finish;
    a.onerror = finish;   // a recording that won't load is skipped
    listen.endClip = () => { listen.told = true; finish(); };   // "Tell me now"
    a.src = audioUrl(rec.id);
    a.volume = base;
    if (!listen.paused) a.play().catch(() => {});
  });
}

/** "Tell me now": stop the recording and go straight to the name. */
function tellNow() {
  if (!listen.on || !listen.endClip) return;
  if (listen.paused) { listen.paused = false; setPauseUi(); }
  listen.endClip();
}

/** Wait, not counting time spent paused. Goes by the clock: with the screen locked, timers can fire late. */
async function hold(ms, alive) {
  listen.phase = "wait";
  let last = Date.now();
  while (ms > 0 && alive()) {
    await sleep(100);
    const now = Date.now();
    if (!listen.paused) ms -= now - last;
    last = now;
  }
}

/** A silent sound that loops for as long as Listen and learn is on. With it, the phone treats the page as playing
 *  music, so it keeps going with the screen locked or in another app (the gaps for names don't stop it). */
let silentAud = null;
function silentLoop(on) {
  if (on && !silentAud) {
    const n = 8000, buf = new ArrayBuffer(44 + n), v = new DataView(buf);   // 1 s of silence, 8 kHz, 8-bit mono WAV
    const str = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    str(0, "RIFF"); v.setUint32(4, 36 + n, true); str(8, "WAVEfmt "); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 8000, true); v.setUint32(28, 8000, true);
    v.setUint16(32, 1, true); v.setUint16(34, 8, true); str(36, "data"); v.setUint32(40, n, true);
    for (let i = 0; i < n; i++) v.setUint8(44 + i, 128);
    silentAud = new Audio(URL.createObjectURL(new Blob([buf], { type: "audio/wav" })));
    silentAud.loop = true;
  }
  if (!silentAud) return;
  if (on) silentAud.play().catch(() => {}); else silentAud.pause();
}

async function sayName(sp, alive) {
  const text = settings.saySci && sp.sciName ? `${sp.comName}. ${sp.sciName}` : sp.comName;
  for (let tries = 0; tries < 6 && alive(); tries++) {
    listen.phase = "speak";
    while (listen.paused && alive()) await sleep(150);
    if (!alive()) return;
    const r = await speakOnce(text);
    if (!(r === "interrupted" && listen.paused)) return;   // said (or can't speak); if paused mid-name, say it again
  }
}

function speakOnce(text) {
  const ss = window.speechSynthesis;
  if (!ss) return Promise.resolve("none");
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(text);
    const langs = SPEECH_LANGS[settings.locale] || ["en-US"];
    u.lang = langs[0];
    const voices = ss.getVoices();
    const norm = (l) => l.replace("_", "-").toLowerCase();
    for (const l of langs) {
      const v = voices.find((x) => norm(x.lang) === l.toLowerCase()) || (l.length === 2 && voices.find((x) => norm(x.lang).startsWith(l + "-")));
      if (v) { u.voice = v; u.lang = v.lang; break; }
    }
    u.rate = 0.95;
    u.volume = 0.75;   // a quarter softer: at full volume the name can be louder than the recordings
    let done = false;
    const end = (r) => { if (!done) { done = true; clearTimeout(t); resolve(r); } };
    u.onend = () => end("done");
    u.onerror = (e) => end(e.error === "interrupted" || e.error === "canceled" ? "interrupted" : "error");
    const t = setTimeout(() => end("timeout"), 3000 + text.length * 150);   // some engines never report the end
    ss.cancel();
    ss.speak(u);
  });
}

/** Keep the screen on while listening (in the car the page has to keep running). */
async function keepAwake(on) {
  try {
    if (on && navigator.wakeLock && !listen.wake) {
      listen.wake = await navigator.wakeLock.request("screen");
      listen.wake.addEventListener("release", () => { listen.wake = null; });
    } else if (!on && listen.wake) { const w = listen.wake; listen.wake = null; await w.release(); }
  } catch (e) { console.warn("Screen wake lock not available", e); }
}

/** Car, headphone and lock-screen buttons. */
function setupMediaSession() {
  const ms = navigator.mediaSession;
  if (!ms) return;
  const on = (action, fn) => { try { ms.setActionHandler(action, fn); } catch {} };
  on("play", () => toggleListenPause(false));
  on("pause", () => toggleListenPause(true));
  on("nexttrack", () => skipListen(1));
  on("previoustrack", () => skipListen(-1));
  on("stop", () => show("setup"));
}

// ---------- liked recordings (a playlist saved in the browser) ----------
const heartData = new Map();   // asset id -> {asset, sp}, for the heart buttons on screen
const isLiked = (id) => liked.some((l) => l.asset.id === id);
const spOf = (s) => ({ code: s.code, comName: s.comName, sciName: s.sciName, family: s.family, familyCode: s.familyCode, order: s.order, taxonOrder: s.taxonOrder });

function heartHtml(asset, sp) {
  if (!asset?.id) return "";
  heartData.set(String(asset.id), { asset, sp });
  const on = isLiked(asset.id);
  return `<button class="heart${on ? " on" : ""}" data-id="${esc(asset.id)}" aria-pressed="${on}" aria-label="${on ? "Remove from" : "Save to"} Liked recordings" title="${on ? "Remove from" : "Save to"} Liked recordings">${on ? "♥" : "♡"}</button>`;
}

async function toggleLike(asset, sp) {
  if (isLiked(asset.id)) liked = liked.filter((l) => l.asset.id !== asset.id);
  else liked.unshift({ asset, sp: spOf(sp), locale: settings.locale, at: Date.now() });
  await store.set("liked", liked);
  syncHearts();
  renderLiked();
}

/** Update every heart on screen after a change. */
function syncHearts() {
  for (const b of $$(".heart[data-id]")) {
    const on = isLiked(b.dataset.id) || isLiked(+b.dataset.id);
    b.classList.toggle("on", on); b.textContent = on ? "♥" : "♡"; b.setAttribute("aria-pressed", on);
    b.setAttribute("aria-label", `${on ? "Remove from" : "Save to"} Liked recordings`); b.title = b.getAttribute("aria-label");
  }
  const lb = $("#lHeartBtn");
  if (lb) {
    const on = !!listen.cur && isLiked(listen.cur.rec.id);
    lb.textContent = on ? "♥" : "♡"; lb.classList.toggle("on", on); lb.disabled = !listen.cur;
    lb.setAttribute("aria-label", on ? "Remove from Liked recordings" : "Like this recording");
  }
}

/** The header link to Liked recordings: only on the setup and results screens, once something is liked. */
function syncLikedNav() {
  const b = $("#likedNavBtn");
  b.hidden = !liked.length || !["setup", "results"].includes(curScreen);
  b.textContent = `♥ Liked (${liked.length})`;
}

function renderLiked() {
  syncLikedNav();
  $("#likedEmpty").hidden = !!liked.length;
  $("#likedListenBtn").disabled = $("#likedQuizBtn").disabled = !liked.length;
  const nSp = new Set(liked.map((l) => l.sp.code)).size;
  $("#likedCount").textContent = liked.length ? `${liked.length} recording${liked.length > 1 ? "s" : ""} · ${nSp} species` : "";
  $("#likedList").innerHTML = liked.map((l) => `
    <div class="liked-item">
      <div class="liked-head">
        ${heartHtml(l.asset, l.sp)}
        <div class="liked-name"><strong>${esc(l.sp.comName)}</strong> <i>${esc(l.sp.sciName)}</i> ${chipFor(l.asset)}</div>
      </div>
      <audio class="mini-aud" controls preload="none" src="${audioUrl(l.asset.id)}"></audio>
      <div class="liked-credit">${esc(l.asset.credit || "")} · <a href="${esc(l.asset.mlUrl)}" target="_blank" rel="noopener">${esc(l.asset.ml || "Macaulay Library")}</a></div>
    </div>`).join("");
}

/** Liked names in the chosen language (each was saved in the language in use then). */
async function ensureLikedLocale() {
  const stale = liked.filter((l) => l.locale !== settings.locale);
  if (!stale.length) return;
  try {
    const taxa = await taxonomyFor([...new Set(stale.map((l) => l.sp.code))], settings.locale);
    const by = new Map(taxa.map((t) => [t.speciesCode, toSpecies(t)]));
    for (const l of stale) if (by.has(l.sp.code)) { l.sp = spOf(by.get(l.sp.code)); l.locale = settings.locale; }
    await store.set("liked", liked);
    renderLiked();
  } catch (e) { console.warn("Could not translate liked names", e); }
}

init();
