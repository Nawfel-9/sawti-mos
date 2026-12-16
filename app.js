// Darija voice listening test: blind MOS, one clip at a time, ratings sent to a Google Apps Script web app.
"use strict";

const CONFIG = window.SAWTI_MOS || { endpoint: "", version: "v1" };
const STORE = `sawti-mos-${CONFIG.version}`;
const LANG_STORE = "sawti-mos-lang";

const $ = (id) => document.getElementById(id);
const audio = new Audio();
audio.preload = "auto";
let clips = [];
let state = null;
let current = { plays: 0, firstPlay: null, heardToEnd: false, failed: false };
const ROW = 16; // clips per row of stars; a listener may stop after any full row
let lang = "ary";

// ---------- storage (survives a reload, so a listener can resume) ----------
function load(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
function store(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode: works, just no resume */ }
}
const save = () => store(STORE, state);

// ---------- language ----------
function t(key, vars = {}) {
  const text = STRINGS[lang][key] ?? STRINGS.en[key];
  return typeof text === "string" ? text.replace(/\{(\w+)\}/g, (_, v) => vars[v]) : text;
}

function fillSelect(select, items) {
  const value = select.value;
  select.innerHTML = `<option value="">${t("choose")}</option>` + items
    .map(([saved, ar, fr]) => {
      const label = lang === "ary" ? ar || saved : lang === "fr" ? fr || saved : saved;
      return `<option value="${saved}">${label}</option>`;
    })
    .join("");
  select.value = value;
}

function buildScale(container) {
  const name = container.dataset.name;
  const checked = choice(name);
  container.innerHTML = t(container.dataset.words)
    .map((w, i) => `<label><input type="radio" name="${name}" value="${i + 1}"${checked === i + 1 ? " checked" : ""}><span class="num">${i + 1}</span><span class="word">${w}</span></label>`)
    .join("");
}

function setLanguage(code) {
  lang = STRINGS[code] ? code : "ary";
  store(LANG_STORE, lang);
  document.documentElement.lang = LANGS[lang].html;
  document.documentElement.dir = LANGS[lang].dir;
  document.title = t("title");
  for (const el of document.querySelectorAll("[data-i18n]")) el.textContent = t(el.dataset.i18n);
  $("lead").textContent = t("lead");
  $("length").textContent = t("length", { n: clips.length || 48, row: ROW });
  fillSelect(document.querySelector('select[name="region"]'), REGIONS);
  fillSelect(document.querySelector('select[name="age_range"]'), AGES);
  for (const scale of document.querySelectorAll(".options")) buildScale(scale);
  for (const b of $("lang").children) b.setAttribute("aria-pressed", String(b.dataset.lang === lang));
  drawStars();
  if (state) refreshRateTexts();
}

function buildSwitcher() {
  $("lang").innerHTML = Object.entries(LANGS)
    .map(([code, l]) => `<button type="button" data-lang="${code}" lang="${l.html}">${l.name}</button>`)
    .join("");
  $("lang").addEventListener("click", (e) => {
    const code = e.target.closest("button")?.dataset.lang;
    if (code) setLanguage(code);
  });
}

// ---------- stars: one per clip, the eight-pointed star of zellige ----------
function starPath(radius, x = 0, y = 0) {
  const inner = radius * Math.cos(Math.PI / 4) / Math.cos(Math.PI / 8);
  const points = Array.from({ length: 16 }, (_, i) => {
    const r = i % 2 ? inner : radius;
    const a = (i * Math.PI) / 8;
    return `${(x + r * Math.cos(a)).toFixed(3)} ${(y + r * Math.sin(a)).toFixed(3)}`;
  });
  return `M${points.join("L")}Z`;
}
function drawStars() {
  const n = clips.length || 48;
  const done = state ? state.index : 0;
  const rtl = LANGS[lang].dir === "rtl";
  const el = $("stars");
  el.setAttribute("viewBox", `0 0 ${ROW} ${Math.ceil(n / ROW)}`);
  el.setAttribute("aria-valuemax", n);
  el.setAttribute("aria-valuenow", done);
  el.setAttribute("aria-label", t("progress", { i: done, n }));
  el.innerHTML = Array.from({ length: n }, (_, i) => {
    const column = i % ROW;
    const line = Math.floor(i / ROW);
    const x = (rtl ? ROW - 1 - column : column) + 0.5;
    // the colour only follows the place in the pattern, never the rating
    // before the test: the full pattern, as a picture of what is to be filled
    const look = !state || i < done ? `done-${(column + line) % 3}` : !state.finished && i === done ? "now" : "";
    return `<path class="${look}" d="${starPath(0.49, x, line + 0.5)}"/>`;
  }).join("");
}

// ---------- order: random per listener, never the same sentence twice in a row ----------
function shuffled(list) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function listenOrder(manifest) {
  for (let tries = 0; tries < 5000; tries++) {
    const order = shuffled(manifest);
    if (order.every((c, i) => i === 0 || c.group !== order[i - 1].group)) return order.map((c) => c.id);
  }
  return shuffled(manifest).map((c) => c.id); // practically unreachable with 8 groups of 4
}

function newId() {
  return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

// ---------- sending ----------
async function send(row) {
  if (!CONFIG.endpoint) { console.info("test mode, not saved:", row); return true; }
  try {
    // text/plain keeps it a "simple" request: no CORS preflight, which Apps Script cannot answer
    const res = await fetch(CONFIG.endpoint, { method: "POST", body: JSON.stringify(row) });
    const reply = await res.json();
    return reply.ok === true;
  } catch {
    return false;
  }
}
let flushing = false;
let sendFailed = false;
async function flush() {
  if (flushing) return;
  flushing = true;
  sendFailed = false;
  while (state.queue.length) {
    if (!(await send(state.queue[0]))) { sendFailed = true; break; }
    state.queue.shift();
    save();
  }
  flushing = false;
  showSaveState();
}
function showSaveState() {
  const el = $("save-state");
  const pending = state.queue.length;
  const failed = pending && sendFailed;
  // a queued answer is normal while it is being sent; only a failed send is worth a warning
  el.textContent = failed ? t("notSent", { n: pending }) : pending ? t("saving") : t("saved");
  el.className = `save-state ${failed ? "bad" : "ok"}`;
  $("done-state").textContent = failed ? t("failed", { n: pending }) : pending ? t("stillSaving") : t("allSaved");
  $("retry").hidden = !failed;
  $("restart").hidden = pending > 0; // the next person's answers must not replace unsent ones
  $("pause-lead").textContent = pending ? t("pausePending") : t("pauseLead");
}
function row(event, extra = {}) {
  return {
    session_id: state.session,
    event,
    ...state.profile,
    client_time: new Date().toISOString(),
    version: CONFIG.version,
    ...extra,
  };
}

// ---------- screens ----------
function show(name) {
  for (const s of ["welcome", "rate", "pause", "done"]) $(`screen-${s}`).hidden = s !== name;
  window.scrollTo({ top: 0 });
}

function refreshRateTexts() {
  $("progress-label").textContent = t("progress", { i: Math.min(state.index + 1, state.order.length), n: state.order.length });
  $("pause-title").textContent = t("pauseTitle", { i: state.index, n: state.order.length });
  $("play").setAttribute("aria-label", audio.paused ? t("play") : t("pause"));
  $("stop").hidden = state.index < ROW;
  $("resume").hidden = state.index >= state.order.length;
  showHint();
  showSaveState();
}
function showHint() {
  const key = current.failed ? "loadError" : current.heardToEnd ? "hintRate" : audio.paused ? "hintPlay" : "hintPlaying";
  $("play-hint").textContent = t(key);
}

function showClip() {
  current = { plays: 0, firstPlay: null, heardToEnd: false, failed: false };
  audio.src = clipUrl(state.index);
  showPlayed(0);
  for (const input of document.querySelectorAll(".scale input")) input.checked = false;
  $("q-natural").disabled = true;
  $("q-clear").disabled = true;
  $("next").disabled = true;
  setPlaying(false);
  drawStars();
  refreshRateTexts();
  if (state.index + 1 < state.order.length) fetch(clipUrl(state.index + 1)).catch(() => {}); // ready for the next one
}
const clipUrl = (i) => `clips/${state.order[i]}.wav?v=${CONFIG.version}`; // a new test set never plays a cached old clip

function showPlayed(share) {
  $("play-ring").style.strokeDasharray = `${share * 100} 100`;
}

function startClip() {
  if (audio.ended || audio.currentTime === 0) {
    audio.currentTime = 0;
    current.plays += 1;
    current.firstPlay ??= Date.now();
  }
  audio.play().catch((e) => {
    // a browser that refuses to start by itself: the listener presses play, as for the first clip
    if (e.name === "NotAllowedError") { current.plays = 0; current.firstPlay = null; }
  });
}

function setPlaying(on) {
  $("icon-play").toggleAttribute("hidden", on);
  $("icon-pause").toggleAttribute("hidden", !on);
  $("play").setAttribute("aria-label", on ? t("pause") : t("play"));
}

function choice(name) {
  const checked = document.querySelector(`input[name="${name}"]:checked`);
  return checked ? Number(checked.value) : null;
}

function next() {
  const naturalness = choice("naturalness");
  const intelligibility = choice("intelligibility");
  if (!current.heardToEnd || !naturalness || !intelligibility) return;
  audio.pause();
  state.queue.push(row("rating", {
    clip: state.order[state.index],
    position: state.index + 1,
    naturalness,
    intelligibility,
    plays: current.plays,
    seconds: Math.round((Date.now() - current.firstPlay) / 100) / 10,
  }));
  state.index += 1;
  if (state.index >= state.order.length) { finish(); return; }
  save();
  showClip();
  if (state.index % ROW === 0) show("pause");
  else startClip();
  flush();
}

// All clips rated, or the listener stops after a full row. The order is random, so a shorter test
// still rates every system; "finish" says how many clips were rated.
function finish() {
  audio.pause();
  state.queue.push(row("finish", { position: state.index }));
  state.finished = true;
  save();
  drawStars();
  refreshRateTexts();
  show("done");
  flush();
}

function goOn() {
  state.finished = false;
  save();
  show("rate");
  showClip();
  startClip();
}

// ---------- events ----------
function markMissing(form) {
  for (const el of form.querySelectorAll("fieldset, .field, .consent")) {
    el.classList.toggle("missing", Boolean(el.querySelector(":invalid")));
  }
  return form.querySelector("input:invalid, select:invalid");
}
$("profile").addEventListener("change", (e) => {
  if ($("profile-error").hidden) return;
  $("profile-error").hidden = !markMissing(e.currentTarget);
});
$("profile").addEventListener("submit", (e) => {
  e.preventDefault();
  const form = e.target;
  const missing = markMissing(form);
  $("profile-error").hidden = !missing;
  if (missing) { missing.focus(); return; }
  const data = new FormData(form);
  state = {
    session: newId(),
    profile: {
      native: data.get("native"),
      headphones: data.get("headphones"),
      region: data.get("region"),
      age_range: data.get("age_range"),
    },
    order: listenOrder(clips),
    index: 0,
    queue: [],
    finished: false,
  };
  state.queue.push(row("start", { position: 0 }));
  save();
  show("rate");
  showClip();
  flush();
});

$("play").addEventListener("click", () => {
  if (!audio.paused) { audio.pause(); return; }
  if (current.failed) {
    current = { plays: 0, firstPlay: null, heardToEnd: false, failed: false };
    audio.load();
  }
  startClip();
});
audio.addEventListener("play", () => { setPlaying(true); showHint(); });
audio.addEventListener("pause", () => { setPlaying(false); showHint(); });
audio.addEventListener("error", () => { current.failed = true; setPlaying(false); showHint(); });
audio.addEventListener("timeupdate", () => {
  if (audio.duration) showPlayed(audio.currentTime / audio.duration);
});
audio.addEventListener("ended", () => {
  setPlaying(false);
  current.heardToEnd = true;
  $("q-natural").disabled = false;
  $("q-clear").disabled = false;
  showPlayed(1);
  showHint();
});
document.addEventListener("change", (e) => {
  if (e.target.closest(".scale")) $("next").disabled = !(choice("naturalness") && choice("intelligibility"));
});
$("next").addEventListener("click", next);
$("retry").addEventListener("click", flush);
$("stop").addEventListener("click", finish);
$("stop-here").addEventListener("click", finish);
$("go-on").addEventListener("click", goOn);
$("resume").addEventListener("click", goOn);
$("restart").addEventListener("click", () => {
  if (state.queue.length) return;
  state = null;
  localStorage.removeItem(STORE);
  $("profile").reset();
  drawStars();
  show("welcome");
});
$("share").addEventListener("click", async () => {
  const url = location.href.split(/[?#]/)[0];
  if (navigator.share) {
    try { await navigator.share({ text: t("shareText"), url }); } catch { /* closed without sharing */ }
    return;
  }
  try {
    await navigator.clipboard.writeText(`${t("shareText")} ${url}`);
    $("share").textContent = t("copied");
    setTimeout(() => { $("share").textContent = t("share"); }, 2000);
  } catch {
    window.open(`https://wa.me/?text=${encodeURIComponent(`${t("shareText")} ${url}`)}`, "_blank", "noopener");
  }
});
document.addEventListener("keydown", (e) => {
  if (e.code === "Space" && !$("screen-rate").hidden && !["INPUT", "SELECT", "BUTTON"].includes(e.target.tagName)) {
    e.preventDefault();
    $("play").click();
  }
});

// ---------- start ----------
(async function init() {
  $("test-banner").hidden = Boolean(CONFIG.endpoint);
  for (const path of document.querySelectorAll("[data-star]")) path.setAttribute("d", starPath(Number(path.dataset.star)));
  buildSwitcher();
  setLanguage(load(LANG_STORE) || "ary");
  clips = await (await fetch(`clips.json?v=${CONFIG.version}`)).json();
  state = load(STORE);
  setLanguage(lang); // again, now that the clip count and any saved session are known
  if (state && state.finished) { show("done"); flush(); return; }
  if (state) { show("rate"); showClip(); flush(); return; }
  show("welcome");
})();
