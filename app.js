import { firebaseConfig, ADMIN_UID } from "./firebase-config.js";

/* ============================================================
   更表 · Shift Calendar — app.js
   - Firestore realtime roster (public read, admin write)
   - A/B/C/E/L/OD/GH shift types
   - Single-key quick entry: A B C E L O G
   ============================================================ */

const FIREBASE_VERSION = "10.14.1";
const CDN = `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}`;
const THEME_KEY = "shift-calendar-theme";

const SHIFTS = {
  A:  { code: "A",  name: "早更",       start: "07:30", end: "17:06", off: false },
  B:  { code: "B",  name: "下午更",     start: "15:30", end: "01:06", off: false, nextDay: true },
  C:  { code: "C",  name: "夜更",       start: "22:30", end: "08:06", off: false, nextDay: true },
  E:  { code: "E",  name: "日更",       start: "08:30", end: "18:06", off: false },
  L:  { code: "L",  name: "放假",       off: true },
  OD: { code: "OD", name: "休息日",     off: true },
  GH: { code: "GH", name: "公眾假期",   off: true }
};
const ORDER = ["A", "B", "C", "E", "L", "OD", "GH"];
const WEEKDAYS = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
const KEY_TYPE = { A: "A", B: "B", C: "C", E: "E", L: "L", O: "OD", G: "GH" };

function normType(t) {
  if (t === "OFF") return "OD";
  return SHIFTS[t] ? t : "OD";
}
function isOff(t) { return Boolean(SHIFTS[normType(t)]?.off); }

const $ = (s) => document.querySelector(s);
const pad = (n) => String(n).padStart(2, "0");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
));
function keyOf(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
function parseKey(key) {
  const [y, m, d] = String(key).split("-").map(Number);
  return new Date(y, m - 1, d);
}
function shortDate(key) {
  const d = parseKey(key);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}
function fmtClock(date) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const initialNow = new Date();
const state = {
  year: initialNow.getFullYear(),
  month: initialNow.getMonth(),
  days: {},
  selectedKey: null,
  sheetMode: null,
  user: null,
  isOwner: false,
  loading: true,
  fromCache: false,
  slowSync: false,
  restMode: false,
  loadError: false,
  lastSync: null,
  lastSnapshotAt: 0,
  firebase: null,
  unsub: null
};

/* ---------------- Theme ---------------- */
function resolveTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === "light" || saved === "dark") return saved;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}
function applyTheme(theme) {
  const t = theme || resolveTheme();
  document.documentElement.dataset.theme = t;
  const meta = $("#metaTheme");
  if (meta) meta.setAttribute("content", t === "dark" ? "#0a0f1a" : "#eef1f6");
  const btn = $("#btnTheme");
  if (btn) btn.innerHTML = `<svg><use href="#i-${t === "dark" ? "sun" : "moon"}"/></svg>`;
}

/* ---------------- Helpers ---------------- */
function shiftTitle(type) {
  const t = normType(type);
  const s = SHIFTS[t];
  if (s.off) return `${t} ${s.name}`;
  return `${t} 更 · ${s.name}`;
}
function dayTimes(day) {
  const t = normType(day.type);
  const s = SHIFTS[t];
  if (s.off) return { start: "", end: "", nextDay: false };
  const start = day.start || s.start || "";
  const end = day.end || s.end || "";
  return { start, end, nextDay: Boolean(start && end && end <= start) };
}
function timeLine(day) {
  if (!day) return "";
  const t = normType(day.type);
  if (SHIFTS[t].off) return SHIFTS[t].name;
  const x = dayTimes(day);
  if (!x.start && !x.end) return "";
  return `${x.start} – ${x.end}${x.nextDay ? "（翌日）" : ""}`;
}
function toast(message, variant = "") {
  const el = $("#toast");
  if (!el) return;
  el.textContent = message;
  el.className = `toast${variant ? ` ${variant}` : ""} is-visible`;
  window.clearTimeout(toast._t);
  toast._t = window.setTimeout(() => el.classList.remove("is-visible"), 2300);
}

/* ---------------- Rendering ---------------- */
function renderToday() {
  const now = new Date();
  $("#todayDate").textContent = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 ${WEEKDAYS[now.getDay()]}`;

  const key = keyOf(now);
  const day = state.days[key];
  const card = $("#todayCard");
  const badge = $("#todayBadge");
  const name = $("#todayName");
  const time = $("#todayTime");
  const note = $("#todayNote");

  if (day) {
    const type = normType(day.type);
    card.style.setProperty("--today-c", `var(--shift-${type.toLowerCase()})`);
    badge.textContent = type;
    badge.className = `today-badge${type.length > 1 ? " is-two" : ""}`;
    badge.style.setProperty("--c", `var(--shift-${type.toLowerCase()})`);
    name.textContent = shiftTitle(type);
    time.textContent = timeLine(day);
    if (day.note && day.note.trim()) {
      note.hidden = false;
      note.textContent = `備註：${day.note.trim()}`;
    } else {
      note.hidden = true;
    }
  } else {
    card.style.setProperty("--today-c", "var(--brand)");
    badge.textContent = "—";
    badge.className = "today-badge is-empty";
    badge.style.removeProperty("--c");
    name.textContent = "未編排";
    time.textContent = "未設定更份";
    note.hidden = true;
  }

  // 下一個更
  let found = null;
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  for (let i = 1; i <= 90; i++) {
    const d = new Date(base);
    d.setDate(base.getDate() + i);
    const dd = state.days[keyOf(d)];
    if (dd && !isOff(dd.type)) {
      found = { date: d, day: dd, diff: i };
      break;
    }
  }
  if (found) {
    const t = normType(found.day.type);
    const label = found.diff === 1
      ? "聽日"
      : `${found.date.getMonth() + 1}月${found.date.getDate()}日`;
    $("#nextVal").textContent = `${label} · ${t} 更`;
  } else {
    $("#nextVal").textContent = "—";
  }
}

function renderSummary() {
  const counts = { A: 0, B: 0, C: 0, E: 0, L: 0, OD: 0, GH: 0 };
  const prefix = `${state.year}-${pad(state.month + 1)}-`;
  Object.keys(state.days).forEach((k) => {
    if (!k.startsWith(prefix)) return;
    const day = state.days[k];
    if (!day || !day.type) return;
    const t = normType(day.type);
    if (t in counts) counts[t] += 1;
  });
  const work = counts.A + counts.B + counts.C + counts.E;
  const off = counts.L + counts.OD + counts.GH;
  const cards = [
    { label: "工作日", value: work, c: "var(--brand)", title: "" },
    { label: "A 早更", value: counts.A, c: "var(--shift-a)", title: "" },
    { label: "B 下午更", value: counts.B, c: "var(--shift-b)", title: "" },
    { label: "C 夜更", value: counts.C, c: "var(--shift-c)", title: "" },
    { label: "E 日更", value: counts.E, c: "var(--shift-e)", title: "" },
    { label: "放假", value: off, c: "var(--shift-l)", title: `L ${counts.L} · OD ${counts.OD} · GH ${counts.GH}` }
  ];
  $("#summary").innerHTML = cards.map((c) => (
    `<div class="sum-card" style="--c:${c.c}"${c.title ? ` title="${esc(c.title)}"` : ""}><b>${c.value}</b><span>${c.label}</span></div>`
  )).join("");
}

function renderCalendar() {
  const first = new Date(state.year, state.month, 1);
  const monthLen = new Date(state.year, state.month + 1, 0).getDate();
  const lead = first.getDay();
  const todayKey = keyOf(new Date());
  const html = [];

  for (let i = 0; i < lead; i++) html.push('<div class="cell empty" aria-hidden="true"></div>');

  for (let d = 1; d <= monthLen; d++) {
    const key = `${state.year}-${pad(state.month + 1)}-${pad(d)}`;
    const day = state.days[key];
    const type = day && day.type ? normType(day.type) : null;
    const s = type ? SHIFTS[type] : null;
    const off = Boolean(s?.off);
    const hasNote = Boolean(day?.note?.trim());
    const aria = `${state.month + 1}月${d}日${type ? `，${shiftTitle(type)}${off ? "" : `，${timeLine(day)}`}` : "，未編排"}`;
    const timeShort = type ? (off ? s.name : (day.start || s.start || "")) : "";
    html.push(
      `<button class="cell${key === todayKey ? " is-today" : ""}" type="button" data-key="${key}" aria-label="${esc(aria)}">
        <span class="cell-top"><span class="dnum">${d}</span>${hasNote ? '<span class="note-dot" title="有備註"></span>' : ""}</span>
        ${type ? `<span class="badge" style="--c:var(--shift-${type.toLowerCase()})">${esc(type)}</span>` : ""}
        ${type ? `<span class="ptime">${esc(timeShort)}</span>` : ""}
      </button>`
    );
  }
  const tail = (7 - ((lead + monthLen) % 7)) % 7;
  for (let i = 0; i < tail; i++) html.push('<div class="cell empty" aria-hidden="true"></div>');

  $("#calendar").innerHTML = html.join("");
  $("#monthLabel").textContent = `${state.year}年 ${state.month + 1}月`;
  $("#calHint").textContent = state.isOwner
    ? "點一下日期 → 按 A／B／C／E／L／O／G 即時儲存"
    : "只可查看；只有管理員登入後可以修改";
  renderSummary();
}

function renderYearSelect() {
  const sel = $("#yearSelect");
  const cur = new Date().getFullYear();
  const years = [];
  const from = Math.min(2024, cur - 1, state.year);
  const to = Math.max(cur + 3, state.year);
  for (let y = from; y <= to; y++) years.push(y);
  sel.innerHTML = years.map((y) => `<option value="${y}"${y === state.year ? " selected" : ""}>${y} 年</option>`).join("");
}

function renderStatus() {
  const pill = $("#syncPill");
  const text = $("#syncText");
  pill.classList.remove("ok", "cache", "err");
  let cls = "";
  let label = "連線中…";
  let banner = "";
  let showRetry = false;
  const online = navigator.onLine;

  if (state.loadError) {
    cls = "err"; label = "連線失敗";
    banner = `未能讀取更表${state.lastSync ? `（最後同步 ${fmtClock(state.lastSync)}）` : ""}。`;
    showRetry = true;
  } else if (!online) {
    cls = "cache"; label = "離線";
    banner = `離線中，顯示本機資料${state.lastSync ? `（最後同步 ${fmtClock(state.lastSync)}）` : ""}。`;
    showRetry = true;
  } else if (state.loading) {
    label = "連線中…";
  } else if (state.fromCache) {
    cls = "cache"; label = "本機快取";
    if (state.slowSync) {
      banner = `未能連接伺服器，顯示本機資料${state.lastSync ? `（最後同步 ${fmtClock(state.lastSync)}）` : ""}。`;
      showRetry = true;
    }
  } else {
    cls = "ok"; label = "已同步";
  }

  if (cls) pill.classList.add(cls);
  text.textContent = label;
  const b = $("#banner");
  b.hidden = !banner;
  b.classList.toggle("is-error", state.loadError);
  $("#bannerText").textContent = banner;
  $("#bannerRetry").hidden = !showRetry;
}

function renderAll() {
  $("#btnAdmin").classList.toggle("is-owner", state.isOwner);
  $("#footNote").textContent = state.isOwner
    ? "管理員模式：點日期即可修改更表"
    : "資料即時同步 · 只有管理員可以修改";
  renderToday();
  renderCalendar();
  renderYearSelect();
  renderStatus();
}

/* ---------------- Sheet ---------------- */
function openSheet() {
  $("#backdrop").hidden = false;
  $("#sheet").hidden = false;
  document.body.classList.add("sheet-open");
}
function closeSheet() {
  $("#backdrop").hidden = true;
  $("#sheet").hidden = true;
  document.body.classList.remove("sheet-open");
  state.sheetMode = null;
  state.selectedKey = null;
}
function sheetHead(key, kicker, sub) {
  const d = parseKey(key);
  return `<div class="sheet-head">
    <div>
      <div class="sheet-kicker">${kicker}</div>
      <h2>${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${WEEKDAYS[d.getDay()]}</h2>
      <div class="sheet-sub">${sub}</div>
    </div>
    <button class="close-btn" type="button" data-close aria-label="關閉"><svg><use href="#i-x"/></svg></button>
  </div>`;
}
function currentHtml(day) {
  if (!day) return `<div class="sheet-current"><span>未編排</span></div>`;
  const t = normType(day.type);
  const off = SHIFTS[t].off;
  return `<div class="sheet-current">
    <span class="badge" style="--c:var(--shift-${t.toLowerCase()})">${t}</span>
    <div><b>${esc(shiftTitle(t))}</b>${off ? "" : ` · ${esc(timeLine(day))}`}${day.note ? `<br>備註：${esc(day.note)}` : ""}</div>
  </div>`;
}

function renderDaySheet() {
  const key = state.selectedKey;
  const day = state.days[key];
  const t = day && day.type ? normType(day.type) : null;
  const s = t ? SHIFTS[t] : null;

  if (!state.isOwner) {
    $("#sheetBody").innerHTML =
      sheetHead(key, "DAY VIEW", "只可檢視") +
      currentHtml(day) +
      `<div class="sheet-readonly-note">只有管理員登入後可以修改更表。<br>撳右上角「管理員」登入。</div>`;
    return;
  }

  const noteValue = day?.note || "";
  const quick = ORDER.map((tp) => {
    const info = SHIFTS[tp];
    const kbd = tp === "OD" ? "O" : tp === "GH" ? "G" : tp;
    const time = info.off ? "全日" : `${info.start}–${info.end}`;
    return `<button class="qbtn${t === tp ? " is-active" : ""}" type="button" data-type="${tp}" style="--c:var(--shift-${tp.toLowerCase()})">
      <kbd>${kbd}</kbd>
      <span class="qcode">${tp}</span>
      <span class="qname">${esc(info.name)}</span>
      <span class="qtime">${time}</span>
    </button>`;
  }).join("");

  const canCustom = Boolean(s && !s.off);
  const customStart = day?.start || s?.start || "";
  const customEnd = day?.end || s?.end || "";

  $("#sheetBody").innerHTML = `
    ${sheetHead(key, "QUICK ENTRY", day ? "已編排" : "未編排")}
    ${currentHtml(day)}
    <div class="quick-grid">${quick}</div>
    <label class="note-field">備註（可選）
      <input id="noteInput" type="text" maxlength="70" placeholder="例如：調更／特別安排" value="${esc(noteValue)}" autocomplete="off">
    </label>
    <div class="sheet-actions">
      <button class="btn ghost" id="btnSaveNote" type="button" ${day ? "" : "disabled"}>只儲存備註</button>
      ${canCustom ? '<button class="btn ghost" id="btnCustom" type="button">自訂時間</button>' : ""}
    </div>
    ${canCustom ? `<div class="custom-box" id="customBox" hidden>
      <div class="time-row">
        <label>上班時間<input type="time" id="customStart" value="${esc(customStart)}"></label>
        <label>下班時間<input type="time" id="customEnd" value="${esc(customEnd)}"></label>
      </div>
      <button class="btn primary" id="btnApplyCustom" type="button" style="width:100%">套用自訂時間</button>
    </div>` : ""}
    <div class="sheet-hint">按鍵盤 <b>A</b>／<b>B</b>／<b>C</b>／<b>E</b>／<b>L</b>／<b>O</b>／<b>G</b> 即時儲存 · Esc 關閉</div>
  `;
}

function openDaySheet(key) {
  state.selectedKey = key;
  state.sheetMode = "day";
  renderDaySheet();
  openSheet();
}

function renderAdminSheet() {
  if (state.sheetMode !== "admin") return;
  const url = location.origin + location.pathname;
  let html = `<div class="sheet-head">
    <div><div class="sheet-kicker">ADMIN</div><h2>管理員</h2><div class="sheet-sub">只有你可以修改更表</div></div>
    <button class="close-btn" type="button" data-close aria-label="關閉"><svg><use href="#i-x"/></svg></button>
  </div>`;

  const fb = state.firebase;
  if (!fb) {
    html += `<div class="admin-hint">載入中，請稍等…</div>`;
  } else if (!fb.auth) {
    html += `<div class="admin-hint">認證模組載入中，請稍等…</div>`;
  } else if (!state.user) {
    html += `
      <div class="admin-hint">用你嘅 Google 管理員帳戶登入就可以修改更表。其他人唔使登入，開連結即可查看。</div>
      <button class="btn primary" id="btnGoogleSignIn" type="button" style="width:100%;margin-top:14px">用 Google 登入</button>
      <div class="admin-hint" id="authMsg" style="color:#dc2626;margin-top:10px"></div>`;
  } else if (state.isOwner) {
    html += `
      <div class="admin-status"><span class="avatar">✓</span><div class="who">
        <b>管理員已登入</b><span>${esc(state.user.email || state.user.displayName || "")}</span>
      </div></div>
      <div class="admin-hint">你可以：點日曆任何一日 → 按鍵盤 <b>A／B／C／E／L／O／G</b> 或撳掣，即時改更份。</div>
      <button class="btn danger" id="btnSignOut" type="button" style="width:100%;margin-top:12px">登出</button>`;
  } else {
    html += `
      <div class="admin-status"><span class="avatar">!</span><div class="who">
        <b>已登入，但唔係管理員</b><span>${esc(state.user.email || "")}</span>
      </div></div>
      <div class="admin-hint">呢個帳戶只可以查看。請登出，再用你嘅管理員 Google 帳戶登入。</div>
      <button class="btn ghost" id="btnSignOut" type="button" style="width:100%;margin-top:12px">登出</button>`;
  }

  html += `
    <div class="share-box">
      <input id="shareUrl" readonly value="${esc(url)}">
      <button class="btn ghost" id="btnCopyLink" type="button">複製連結</button>
    </div>
    <div class="admin-hint">把呢條連結俾其他人，佢哋只可以睇；只有你登入後可以改。</div>`;

  $("#sheetBody").innerHTML = html;
}

function openAdminSheet() {
  state.sheetMode = "admin";
  renderAdminSheet();
  openSheet();
  if (state.firebase && !state.firebase.auth) {
    window.setTimeout(() => { if (state.sheetMode === "admin") renderAdminSheet(); }, 1200);
  }
}

let deferredInstallPrompt = null;

function isWindowsDevice() {
  return /Windows/i.test(navigator.userAgent || "") || /^Win/.test(navigator.platform || "");
}

function isStandaloneApp() {
  return window.matchMedia("(display-mode: standalone)").matches ||
    window.matchMedia("(display-mode: minimal-ui)").matches ||
    navigator.standalone === true;
}

function renderInstallSheet() {
  if (state.sheetMode !== "install") return;
  const win = isWindowsDevice();
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const installed = isStandaloneApp();

  let title = "安裝 App";
  let steps;
  if (installed) {
    title = "已經安裝";
    steps = ["你而家用緊嘅已經係獨立 App 版本", "可以喺開始功能表或主畫面搵到「更表」", "唔使再安裝"];
  } else if (win) {
    title = "安裝到 Windows 11";
    steps = [
      "用 Microsoft Edge 或 Chrome 開呢個網頁",
      "撳瀏覽器右上角「…」選單",
      "揀「應用程式」→「將此網站安裝為應用程式」（Chrome 揀「安裝更表」）",
      "或者直接撳下面「安裝」掣（如果見到）"
    ];
  } else if (isIOS) {
    steps = ["用 Safari 開呢個網頁", "撳底部「分享」圖示", "揀「加入主畫面」", "撳「加入」就完成"];
  } else {
    steps = ["用 Chrome／Edge 開呢個網頁", "撳右上角選單（⋮）", "揀「安裝應用程式」或「加到主畫面」", "撳「安裝」就完成"];
  }

  const installBtn = deferredInstallPrompt && !installed
    ? `<button class="btn primary" id="btnDoInstall" type="button" style="width:100%;margin-bottom:12px">${win ? "安裝「更表」到 Windows 11" : "安裝「更表」"}</button>`
    : "";

  $("#sheetBody").innerHTML = `
    <div class="sheet-head">
      <div><div class="sheet-kicker">APP · PWA</div><h2>${title}</h2><div class="sheet-sub">好似 App 咁用，有獨立視窗同圖示</div></div>
      <button class="close-btn" type="button" data-close aria-label="關閉"><svg><use href="#i-x"/></svg></button>
    </div>
    ${installBtn}
    <div class="steps">${steps.map((s, i) => `<div class="step"><span class="n">${i + 1}</span><span>${esc(s)}</span></div>`).join("")}</div>
    <div class="sheet-hint">${installed ? "已安裝版本會自動更新。" : win ? "安裝後「更表」會出現喺開始功能表，可以釘選到工作列；打開時係獨立視窗，唔係瀏覽器分頁。" : "安裝後主畫面會有「更表」圖示，一撳即開。"}</div>`;
}

function openInstallSheet() {
  state.sheetMode = "install";
  renderInstallSheet();
  openSheet();
}

async function triggerInstall() {
  if (!deferredInstallPrompt) {
    toast("請用瀏覽器選單安裝（見下面步驟）");
    return;
  }
  const promptEvent = deferredInstallPrompt;
  deferredInstallPrompt = null;
  try {
    promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    if (choice?.outcome === "accepted") {
      toast("已開始安裝「更表」");
    }
  } catch (error) {
    console.error("Install prompt failed:", error);
    toast("安裝失敗，請用瀏覽器選單安裝", "error");
  }
  renderInstallSheet();
}

/* ---------------- Firebase ---------------- */
function friendlyError(err) {
  const code = err?.code || "";
  if (code.includes("permission-denied")) return "你冇修改權限（請用管理員帳戶登入）";
  if (code.includes("unavailable")) return "網絡連線問題";
  if (code.includes("failed-precondition")) return "資料格式問題";
  if (code.includes("unauthenticated")) return "請先登入";
  return err?.message || "請檢查網絡同登入狀態";
}

let restTimer = null;
let restBusy = false;

function stopRestFallback() {
  state.restMode = false;
  if (restTimer) {
    window.clearTimeout(restTimer);
    restTimer = null;
  }
}

function restUrl(year) {
  return `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}` +
    `/databases/(default)/documents/rosters/calendar-${year}?key=${firebaseConfig.apiKey}`;
}

async function fetchRosterRest(year) {
  const res = await fetch(restUrl(year), { cache: "no-store" });
  if (res.status === 404) return { days: {} };
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  const map = json?.fields?.days?.mapValue?.fields || {};
  const days = {};
  for (const k of Object.keys(map)) {
    const v = map[k].mapValue?.fields || {};
    days[k] = {
      type: v.type?.stringValue || "",
      start: v.start?.stringValue || "",
      end: v.end?.stringValue || "",
      note: v.note?.stringValue || ""
    };
  }
  return { days };
}

function scheduleRestPoll() {
  if (restTimer) window.clearTimeout(restTimer);
  restTimer = window.setTimeout(() => {
    if (!state.firebase || !state.restMode) return;
    if (!document.hidden && navigator.onLine) {
      void useRestFallback("poll");
      return;
    }
    scheduleRestPoll();
  }, 2000);
}

async function useRestFallback(reason) {
  if (!state.firebase || restBusy) return;
  restBusy = true;
  const year = state.year;
  try {
    const { days } = await fetchRosterRest(year);
    if (state.year !== year) { restBusy = false; return; }
    state.days = days;
    state.loading = false;
    state.loadError = false;
    state.fromCache = false;
    state.slowSync = false;
    state.restMode = true;
    state.lastSync = new Date();
    state.lastSnapshotAt = Date.now();
    restBusy = false;
    renderAll();
  } catch (error) {
    restBusy = false;
    console.warn("REST fallback failed:", reason, error);
    if (Object.keys(state.days).length === 0) {
      state.loading = false;
      state.loadError = true;
    }
    renderAll();
  }
  scheduleRestPoll();
}

async function subscribeYear(year) {
  if (!state.firebase) return;
  if (state.unsub) {
    try { state.unsub(); } catch { /* ignore */ }
    state.unsub = null;
  }
  stopRestFallback();
  state.year = year;
  state.loading = true;
  state.loadError = false;
  state.fromCache = false;
  state.slowSync = false;
  renderAll();

  const { db, doc, onSnapshot } = state.firebase;
  const ref = doc(db, "rosters", `calendar-${year}`);
  state.unsub = onSnapshot(ref, (snap) => {
    if (state.year !== year) return;
    if (snap.metadata.fromCache && state.restMode) return;
    const data = snap.exists() ? snap.data() : null;
    state.days = data?.days || {};
    state.loading = false;
    state.loadError = false;
    state.fromCache = snap.metadata.fromCache;
    state.lastSync = new Date();
    state.lastSnapshotAt = Date.now();
    if (!snap.metadata.fromCache) stopRestFallback();
    if (snap.metadata.fromCache) {
      window.setTimeout(() => {
        if (state.year === year && state.fromCache && state.loading === false && !state.restMode) {
          state.slowSync = true;
          renderAll();
          void useRestFallback("slow-sync");
        }
      }, 2500);
    }
    renderAll();
  }, (error) => {
    if (state.year !== year) return;
    console.error("Roster subscribe failed:", error);
    state.loading = false;
    state.loadError = true;
    renderAll();
    void useRestFallback("snapshot-error");
  });

  // 看門狗：8 秒都收唔到伺服器版本就用備用連線
  window.setTimeout(() => {
    if (state.year !== year || !state.firebase) return;
    if (state.loading || state.fromCache) void useRestFallback("watchdog");
  }, 3000);
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      const error = new Error("timeout");
      error.timeout = true;
      reject(error);
    }, ms);
    promise.then(
      (value) => { window.clearTimeout(timer); resolve(value); },
      (error) => { window.clearTimeout(timer); reject(error); }
    );
  });
}

function dayToRestValue(day) {
  return {
    mapValue: {
      fields: {
        type: { stringValue: day.type || "" },
        start: { stringValue: day.start || "" },
        end: { stringValue: day.end || "" },
        note: { stringValue: day.note || "" }
      }
    }
  };
}

async function publishRest(key, day) {
  const user = state.firebase?.auth?.currentUser || state.user;
  if (!user) {
    const error = new Error("請先用管理員帳戶登入");
    error.code = "auth";
    throw error;
  }
  const token = await user.getIdToken();
  const mask = `days.\`${key}\``;
  const url = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}` +
    `/databases/(default)/documents/rosters/calendar-${state.year}?key=${firebaseConfig.apiKey}` +
    `&updateMask.fieldPaths=${encodeURIComponent(mask)}` +
    `&updateMask.fieldPaths=updatedAt&updateMask.fieldPaths=updatedBy`;
  const res = await fetch(url, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({
      fields: {
        days: { mapValue: { fields: { [key]: dayToRestValue(day) } } },
        updatedAt: { timestampValue: new Date().toISOString() },
        updatedBy: { stringValue: user.uid }
      }
    })
  });
  if (!res.ok) {
    const text = await res.text();
    console.error("REST publish failed:", res.status, text.slice(0, 200));
    const error = new Error(`備用連線發布失敗（${res.status}）`);
    error.code = res.status === 403 ? "permission-denied" : "rest";
    throw error;
  }
  state.lastSync = new Date();
  renderStatus();
}

async function publishViaSdk(key, day) {
  const { db, doc, updateDoc, setDoc, serverTimestamp } = state.firebase;
  const ref = doc(db, "rosters", `calendar-${state.year}`);
  try {
    await updateDoc(ref, {
      [`days.${key}`]: day,
      updatedAt: serverTimestamp(),
      updatedBy: state.user.uid
    });
  } catch (error) {
    const code = error?.code || "";
    if (code !== "not-found" && code !== "invalid-argument") throw error;
    await setDoc(ref, {
      year: state.year,
      days: { ...state.days, [key]: day },
      updatedAt: serverTimestamp(),
      updatedBy: state.user.uid
    }, { merge: true });
  }
}

async function publishDay(key, day) {
  if (state.restMode) return publishRest(key, day);
  if (!navigator.onLine) return publishViaSdk(key, day);
  try {
    await withTimeout(publishViaSdk(key, day), 8000);
  } catch (error) {
    if (error?.timeout) return publishRest(key, day);
    throw error;
  }
}

function rollbackDay(key, prev) {
  const next = { ...state.days };
  if (prev) next[key] = prev;
  else delete next[key];
  state.days = next;
  renderAll();
}

async function applyShift(type) {
  if (!state.isOwner || !state.firebase || !state.selectedKey) return;
  const key = state.selectedKey;
  const info = SHIFTS[type];
  if (!info) return;
  const note = ($("#noteInput")?.value || "").trim();
  const day = {
    type,
    start: info.off ? "" : info.start,
    end: info.off ? "" : info.end,
    note
  };
  const prev = state.days[key];
  state.days = { ...state.days, [key]: day };
  closeSheet();
  renderAll();
  const offline = !navigator.onLine;
  toast(`${shortDate(key)} · ${shiftTitle(type)} ${offline ? "已記錄（連線後同步）" : "已儲存"}`);
  try {
    await publishDay(key, day);
  } catch (error) {
    console.error("Publish failed:", error);
    rollbackDay(key, prev);
    toast(`儲存失敗：${friendlyError(error)}`, "error");
  }
}

async function saveNoteOnly() {
  if (!state.isOwner || !state.firebase || !state.selectedKey) return;
  const key = state.selectedKey;
  const day = state.days[key];
  if (!day) { toast("請先揀一個更份", "error"); return; }
  const type = normType(day.type);
  const info = SHIFTS[type];
  const note = ($("#noteInput")?.value || "").trim();
  const newDay = {
    type,
    start: info.off ? "" : (day.start || info.start),
    end: info.off ? "" : (day.end || info.end),
    note
  };
  const prev = day;
  state.days = { ...state.days, [key]: newDay };
  closeSheet();
  renderAll();
  toast("備註已儲存");
  try {
    await publishDay(key, newDay);
  } catch (error) {
    console.error("Save note failed:", error);
    rollbackDay(key, prev);
    toast(`備註儲存失敗：${friendlyError(error)}`, "error");
  }
}

async function applyCustomTime() {
  if (!state.isOwner || !state.firebase || !state.selectedKey) return;
  const key = state.selectedKey;
  const day = state.days[key];
  const type = day ? normType(day.type) : null;
  if (!type || !day || SHIFTS[type].off) { toast("請先揀 A／B／C／E 更份", "error"); return; }
  const start = $("#customStart")?.value || SHIFTS[type].start;
  const end = $("#customEnd")?.value || SHIFTS[type].end;
  const note = ($("#noteInput")?.value || "").trim();
  const newDay = { type, start, end, note };
  const prev = day;
  state.days = { ...state.days, [key]: newDay };
  closeSheet();
  renderAll();
  toast(`${shortDate(key)} · 已套用自訂時間`);
  try {
    await publishDay(key, newDay);
  } catch (error) {
    console.error("Publish custom failed:", error);
    rollbackDay(key, prev);
    toast(`儲存失敗：${friendlyError(error)}`, "error");
  }
}

/* ---------------- Auth ---------------- */
async function initAuth() {
  if (!state.firebase) return;
  try {
    const authMod = await import(`${CDN}/firebase-auth.js`);
    const auth = authMod.getAuth(state.firebase.app);
    state.firebase.auth = auth;
    state.firebase.GoogleAuthProvider = authMod.GoogleAuthProvider;
    state.firebase.signInWithPopup = authMod.signInWithPopup;
    state.firebase.signOut = authMod.signOut;
    authMod.onAuthStateChanged(auth, (user) => {
      state.user = user || null;
      state.isOwner = Boolean(user && user.uid === ADMIN_UID);
      renderAll();
      if (state.sheetMode === "admin") renderAdminSheet();
    });
  } catch (error) {
    console.error("Auth init failed:", error);
    if (state.sheetMode === "admin") renderAdminSheet();
  }
}

function authErrorText(error) {
  const code = error?.code || "";
  if (code.includes("popup-closed")) return "你已取消登入。";
  if (code.includes("popup-blocked")) return "瀏覽器阻擋咗彈出視窗，請允許後再試。";
  if (code.includes("unauthorized-domain")) return "呢個網域未加入 Firebase 授權網域。";
  if (code.includes("network")) return "網絡問題，請檢查連線再試。";
  return `登入失敗：${error?.message || code || "未知錯誤"}`;
}

async function signIn() {
  const fb = state.firebase;
  if (!fb?.auth) {
    const msg = $("#authMsg");
    if (msg) msg.textContent = "認證模組仲載入緊，請等一秒再試。";
    return;
  }
  const msg = $("#authMsg");
  if (msg) msg.textContent = "正在開啟 Google 登入…";
  try {
    const provider = new fb.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    await fb.signInWithPopup(fb.auth, provider);
  } catch (error) {
    console.error("Sign in failed:", error);
    if (msg) msg.textContent = authErrorText(error);
  }
}

async function signOut() {
  try {
    await state.firebase?.signOut(state.firebase.auth);
    toast("已登出");
  } catch (error) {
    console.error("Sign out failed:", error);
    toast("登出失敗", "error");
  }
}

async function copyLink() {
  const url = location.origin + location.pathname;
  try {
    await navigator.clipboard.writeText(url);
    toast("連結已複製");
  } catch {
    const input = $("#shareUrl");
    if (input) {
      input.select();
      try { document.execCommand("copy"); toast("連結已複製"); }
      catch { toast("請手動複製連結", "error"); }
    }
  }
}

function setView(year, month) {
  let y = year;
  let m = month;
  while (m < 0) { m += 12; y -= 1; }
  while (m > 11) { m -= 12; y += 1; }
  const yearChanged = y !== state.year;
  state.month = m;
  if (yearChanged) {
    state.year = y;
    state.days = {};
    subscribeYear(y);
  } else {
    renderAll();
  }
}

/* ---------------- Events ---------------- */
function bindEvents() {
  $("#calendar").addEventListener("click", (e) => {
    const cell = e.target.closest(".cell[data-key]");
    if (cell) openDaySheet(cell.dataset.key);
  });

  $("#sheetBody").addEventListener("click", (e) => {
    const t = e.target;
    if (t.closest("[data-close]")) { closeSheet(); return; }
    const q = t.closest(".qbtn[data-type]");
    if (q && state.sheetMode === "day" && state.isOwner) { applyShift(q.dataset.type); return; }
    if (t.closest("#btnSaveNote")) { saveNoteOnly(); return; }
    if (t.closest("#btnCustom")) {
      const box = $("#customBox");
      if (box) box.hidden = !box.hidden;
      return;
    }
    if (t.closest("#btnApplyCustom")) { applyCustomTime(); return; }
    if (t.closest("#btnDoInstall")) { triggerInstall(); return; }
    if (t.closest("#btnGoogleSignIn")) { signIn(); return; }
    if (t.closest("#btnSignOut")) { signOut(); return; }
    if (t.closest("#btnCopyLink")) { copyLink(); return; }
  });

  $("#backdrop").addEventListener("click", closeSheet);
  $("#btnAdmin").addEventListener("click", openAdminSheet);
  $("#btnInstall").addEventListener("click", openInstallSheet);
  if (isWindowsDevice()) $("#btnInstall").textContent = "安裝到 Windows 11";

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
    if (state.sheetMode === "install") renderInstallSheet();
  });
  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    toast("已安裝「更表」到電腦");
    if (state.sheetMode === "install") renderInstallSheet();
  });

  $("#btnTheme").addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    localStorage.setItem(THEME_KEY, next);
    applyTheme(next);
  });

  $("#prevMonth").addEventListener("click", () => setView(state.year, state.month - 1));
  $("#nextMonth").addEventListener("click", () => setView(state.year, state.month + 1));
  $("#btnToday").addEventListener("click", () => {
    const now = new Date();
    setView(now.getFullYear(), now.getMonth());
  });
  $("#yearSelect").addEventListener("change", (e) => setView(Number(e.target.value), state.month));
  $("#bannerRetry").addEventListener("click", () => {
    state.loadError = false;
    subscribeYear(state.year);
  });

  window.addEventListener("online", () => {
    renderStatus();
    if (state.restMode) { void useRestFallback("online"); return; }
    if (state.loadError || state.fromCache) subscribeYear(state.year);
  });
  window.addEventListener("offline", renderStatus);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    if (!navigator.onLine || !state.firebase) return;
    if (state.restMode) { void useRestFallback("visible"); return; }
    if (Date.now() - state.lastSnapshotAt > 30000) subscribeYear(state.year);
  });

  document.addEventListener("keydown", (e) => {
    if (!state.sheetMode) return;
    if (e.key === "Escape") {
      e.preventDefault();
      closeSheet();
      return;
    }
    if (state.sheetMode !== "day" || !state.isOwner) return;
    const el = e.target;
    if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT")) {
      if (e.key === "Enter" && el.id === "noteInput") {
        e.preventDefault();
        saveNoteOnly();
      }
      return;
    }
    const type = KEY_TYPE[String(e.key).toUpperCase()];
    if (type) {
      e.preventDefault();
      applyShift(type);
    }
  });
}

/* ---------------- Init ---------------- */
async function initFirebase() {
  try {
    const [appMod, fsMod] = await Promise.all([
      import(`${CDN}/firebase-app.js`),
      import(`${CDN}/firebase-firestore.js`)
    ]);
    const app = appMod.initializeApp(firebaseConfig);
    let db;
    try {
      db = fsMod.initializeFirestore(app, {
        localCache: fsMod.persistentLocalCache({
          tabManager: fsMod.persistentMultipleTabManager()
        })
      });
    } catch (error) {
      console.warn("Persistent cache unavailable, fallback:", error);
      db = fsMod.getFirestore(app);
    }
    state.firebase = {
      app,
      db,
      doc: fsMod.doc,
      onSnapshot: fsMod.onSnapshot,
      updateDoc: fsMod.updateDoc,
      setDoc: fsMod.setDoc,
      serverTimestamp: fsMod.serverTimestamp,
      auth: null
    };
    await subscribeYear(state.year);
    void initAuth();
  } catch (error) {
    console.error("Firebase init failed:", error);
    state.loading = false;
    state.loadError = true;
    renderAll();
  }
}

function init() {
  applyTheme();
  bindEvents();
  renderAll();
  void initFirebase();

  window.matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", () => {
    if (!localStorage.getItem(THEME_KEY)) applyTheme();
  });

  if ("serviceWorker" in navigator && location.protocol === "https:") {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
}

init();
