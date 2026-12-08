// Runs on ebird.org pages. While the user is picking a list for the quiz ("Pick a list on eBird"),
// it shows a bar at the top of any eBird page that lists species (checklists, life and year lists,
// hotspot and region bird lists). Tapping it sends that list to the quiz.
(() => {
  if (window.__birdQuizPicker) return;
  window.__birdQuizPicker = true;

  const PICK_TTL = 2 * 3600 * 1000;   // picking mode ends by itself after 2 hours
  let host = null, shadow = null, timer = null;

  /** Species codes linked from the page's list (the same rules the quiz uses for bird lists). */
  function speciesOnPage() {
    let links = [...document.querySelectorAll(".Obs-species a[href*='/species/'], a.Species[href*='/species/']")];
    if (!links.length) links = [...document.querySelectorAll("main a[href*='/species/'], #content a[href*='/species/']")];
    if (!links.length) links = [...document.querySelectorAll("a[href*='/species/']")];
    const codes = new Set();
    for (const a of links) {
      if (host && host.contains(a)) continue;
      const m = (a.getAttribute("href") || "").match(/\/species\/([a-z0-9]+)/i);
      if (m) codes.add(m[1]);
    }
    return [...codes];
  }

  /** eBird's marks for introduced species (escapee, provisional, naturalized), by species code. */
  function exoticOnPage() {
    const out = {};
    for (const a of document.querySelectorAll("a[href*='/species/']")) {
      const code = ((a.getAttribute("href") || "").match(/\/species\/([a-z0-9]+)/i) || [])[1];
      const box = a.closest(".Obs, li, section, tr");
      const icon = box && box.querySelector("[class*='Icon--exotic']");
      const kind = icon && ((icon.getAttribute("class") || "").match(/Icon--exotic(Escapee|Provisional|Naturalized)/) || [])[1];
      if (code && kind) out[code] = kind.toLowerCase();
    }
    return out;
  }

  /** Where "how common" can come from for this page: a hotspot or region code. */
  function placeOfPage() {
    const u = new URL(location.href);
    let m = u.pathname.match(/^\/(?:hotspot|region)\/(L\d+|[A-Z]{2}(?:-[A-Z0-9]{1,4}){0,2})(?:\/|$)/i);
    if (m) return m[1].toUpperCase();
    const r = u.searchParams.get("r");
    if (r && /^(L\d+|[A-Z]{2}(-[A-Z0-9]{1,4}){0,2})$/i.test(r)) return r.toUpperCase();
    if (/^\/checklist\/S\d+/.test(u.pathname)) {
      const hs = document.querySelector("a[href^='/hotspot/L']")?.getAttribute("href").match(/L\d+/)?.[0];
      if (hs) return hs;
      const regs = [...document.querySelectorAll("a[href^='/region/']")]
        .map((a) => (a.getAttribute("href").match(/^\/region\/([A-Z]{2}(?:-[A-Z0-9]{1,4}){0,2})$/) || [])[1]).filter(Boolean);
      return regs.sort((a, b) => b.length - a.length)[0] || "";
    }
    return "";
  }

  function render() {
    const codes = /^\/species\//.test(location.pathname) ? [] : speciesOnPage();
    const n = codes.length;
    const useBtn = shadow.getElementById("use");
    const msg = shadow.getElementById("msg");
    if (n >= 2) {
      useBtn.hidden = false;
      useBtn.textContent = `➕ Use this list in Bird ID Quiz (${n} taxa)`;
      msg.textContent = "";
    } else {
      useBtn.hidden = true;
      msg.innerHTML = 'Bird ID Quiz: open one of <a href="https://ebird.org/mychecklists">your checklists</a>, your ' +
        '<a href="https://ebird.org/lifelist">life list</a>, or any hotspot or region bird list, then tap “Use this list”.';
    }
  }

  function show() {
    if (host) return;
    host = document.createElement("div");
    host.style.cssText = "position:fixed;top:0;left:0;right:0;z-index:2147483647;";
    shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>
        .bar { display:flex; align-items:center; gap:10px; flex-wrap:wrap; padding:8px 12px; background:#2B1C35; color:#DEF5E5;
               font:15px/1.35 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif; box-shadow:0 2px 10px rgba(0,0,0,.35); }
        .msg { flex:1; min-width:200px; }
        .msg a { color:#96DDB5; }
        button { border:0; border-radius:999px; padding:8px 14px; font:600 15px system-ui,sans-serif; cursor:pointer; }
        #use { background:#49C1AD; color:#0B0405; }
        #use[hidden] { display:none; }
        #stop { background:transparent; color:#DEF5E5; border:1px solid rgba(222,245,229,.4); margin-left:auto; }
        .done { background:#96DDB5; color:#0B0405; }
      </style>
      <div class="bar">
        <button id="use" hidden></button>
        <span class="msg" id="msg"></span>
        <button id="stop" title="Stop picking a list">✕</button>
      </div>`;
    document.documentElement.appendChild(host);
    shadow.getElementById("stop").onclick = stop;
    shadow.getElementById("use").onclick = () => {
      const codes = speciesOnPage();
      if (codes.length < 2) return;
      const btn = shadow.getElementById("use");
      btn.disabled = true; btn.classList.add("done"); btn.textContent = "✓ Sent to Bird ID Quiz";
      chrome.runtime.sendMessage({
        type: "pickedList",
        list: { url: location.href, title: document.title, codes, place: placeOfPage(), exotic: exoticOnPage(), at: Date.now() },
      });
    };
    render();
    // push the page down so the bar doesn't cover eBird's own header
    const pad = () => { if (host) document.documentElement.style.paddingTop = shadow.querySelector(".bar").offsetHeight + "px"; };
    pad();
    timer = setInterval(() => { render(); pad(); }, 1500);   // pages such as the life list can fill in after loading
  }

  function hide() {
    if (!host) return;
    clearInterval(timer); host.remove(); host = shadow = null;
    document.documentElement.style.paddingTop = "";
  }

  function stop() {
    chrome.storage.local.set({ pickMode: null });
    hide();
  }

  async function check() {
    const { pickMode } = await chrome.storage.local.get("pickMode");
    const active = pickMode && Date.now() - pickMode.at < PICK_TTL;
    if (!active) return hide();
    // never in the background tab the quiz uses to read eBird pages
    const ok = await chrome.runtime.sendMessage({ type: "pickerShouldShow" }).catch(() => false);
    if (ok) show(); else hide();
  }

  chrome.storage.onChanged.addListener((ch, area) => { if (area === "local" && "pickMode" in ch) check(); });
  check();
})();
