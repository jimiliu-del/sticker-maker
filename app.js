import { toThermal, hasTransparency } from "./thermal.js";
import { toCanvas, flatBackground, splitSubjects, makeSubject, subjectCanvas, tapEdit, rgbOf } from "./segment.js";

const $ = (s) => document.querySelector(s);
const DPI = 300;
const mm2px = (mm) => Math.round(mm / 25.4 * DPI);
const SIZES = { "40x30": [40, 30], "50x30": [50, 30], "50x50": [50, 50], "30x20": [30, 20] };
const PAPER = { white: { type: 1, density: 3 }, clear: { type: 5, density: 5 } };

const settings = Object.assign(
  { size: "40x30", paper: "clear", density: 5, lightness: 0.45, outline: 5 },
  JSON.parse(localStorage.getItem("sticker-settings") || "{}"));
const save = () => localStorage.setItem("sticker-settings", JSON.stringify(settings));

let items = []; // {id, subject, canvas, qty, el}
let nextId = 1;

// ---------- 設定 UI ----------
function bindSettings() {
  $("#size").value = settings.size;
  $("#paper").value = settings.paper;
  $("#density").value = settings.density;
  $("#lightness").value = 1 - settings.lightness;
  $("#outline").value = settings.outline;
  const upd = () => { $("#densityVal").textContent = settings.density; };
  upd();
  $("#size").onchange = (e) => { settings.size = e.target.value; save(); rerenderAll(); };
  $("#paper").onchange = (e) => {
    settings.paper = e.target.value; settings.density = PAPER[settings.paper].density;
    $("#density").value = settings.density; upd(); save();
  };
  $("#density").oninput = (e) => { settings.density = +e.target.value; upd(); save(); };
  $("#lightness").onchange = (e) => { settings.lightness = 1 - +e.target.value; save(); rerenderAll(); };
  $("#outline").onchange = (e) => { settings.outline = +e.target.value; save(); rerenderAll(); };
}

function labelPx() { const [w, h] = SIZES[settings.size]; return { W: mm2px(w), H: mm2px(h) }; }

function render(item) {
  const { W, H } = labelPx();
  item.canvas = toThermal(item.subject, { W, H, lightness: settings.lightness, outline: settings.outline });
  const box = item.el.querySelector(".preview");
  box.innerHTML = ""; box.appendChild(item.canvas);
}
function rerenderAll() { items.forEach((it) => it.subject && render(it)); }

// ---------- 加圖片 ----------
let bgLib = null;
async function removeBg(blob, onProgress) {
  if (!bgLib) bgLib = await import("https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.7.0/+esm");
  return bgLib.removeBackground(blob, {
    model: "isnet_quint8",
    output: { format: "image/png" },
    progress: (key, cur, total) => {
      if (key.startsWith("fetch")) onProgress(`第一次使用：下載去背模型 ${Math.round(cur / total * 100)}%`);
      else onProgress("去背中…");
    },
  });
}

const toBlob = (c) => new Promise((r) => c.toBlob(r, "image/png"));

function newCard() {
  const item = { id: nextId++, qty: 1 };
  item.el = document.createElement("div");
  item.el.className = "card";
  item.el.innerHTML = `
    <div class="preview"><div class="status">處理中…</div></div>
    <div class="row">
      <button class="minus" aria-label="少一張">−</button>
      <span class="qty">1</span> 張
      <button class="plus" aria-label="多一張">＋</button>
      <span class="sp"></span>
      <button class="edit" aria-label="修圖" hidden>修圖</button>
      <button class="del" aria-label="刪除">刪除</button>
    </div>`;
  $("#list").appendChild(item.el);
  items.push(item);
  const qtyEl = item.el.querySelector(".qty");
  item.el.querySelector(".minus").onclick = () => { item.qty = Math.max(1, item.qty - 1); qtyEl.textContent = item.qty; refreshButtons(); };
  item.el.querySelector(".plus").onclick = () => { item.qty = Math.min(20, item.qty + 1); qtyEl.textContent = item.qty; refreshButtons(); };
  item.el.querySelector(".del").onclick = () => { items = items.filter((x) => x !== item); item.el.remove(); refreshButtons(); };
  item.el.querySelector(".edit").onclick = () => openEditor(item);
  item.status = (t) => { const s = item.el.querySelector(".status"); if (s) s.textContent = t; };
  return item;
}

function finishItem(item, s) {
  item.s = s;
  item.subject = subjectCanvas(s);
  item.el.querySelector(".edit").hidden = false;
  render(item);
}

async function addImage(blob) {
  const first = newCard();
  try {
    const bmp = await createImageBitmap(blob);
    const full = toCanvas(bmp);
    const w = full.width, h = full.height, N = w * h;
    const { rgb, data } = rgbOf(full);
    let fg, bg = null;
    if (hasTransparency(full)) {
      // 已用 iPhone 長按去背過
      fg = new Uint8Array(N); for (let i = 0; i < N; i++) fg[i] = data[i * 4 + 3] > 128 ? 1 : 0;
      // 去背圖的透明處是黑色，補成白色避免邊緣發黑
      const ctx = full.getContext("2d"); ctx.globalCompositeOperation = "destination-over"; ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h);
    } else {
      first.status("找背景色…");
      await new Promise((r) => setTimeout(r, 20));
      const flat = flatBackground(rgb, w, h);
      if (flat.ok) {
        bg = flat.bg; fg = new Uint8Array(N); for (let i = 0; i < N; i++) fg[i] = bg[i] ? 0 : 1;
      } else {
        // 背景太複雜：改用 AI 去背
        const out = await createImageBitmap(await removeBg(await toBlob(full), first.status));
        const a = toCanvas(out, Math.max(w, h));
        const ad = a.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, w, h).data;
        fg = new Uint8Array(N); for (let i = 0; i < N; i++) fg[i] = ad[i * 4 + 3] > 128 ? 1 : 0;
      }
    }
    const subs = splitSubjects(fg, bg, w, h);
    if (!subs.length) throw new Error("找不到角色，換一張圖試試");
    subs.forEach((sub, k) => finishItem(k === 0 ? first : newCard(), makeSubject(full, sub)));
  } catch (e) {
    console.error(e);
    first.status("失敗：" + (e.message || e));
  }
  refreshButtons();
}

// ---------- 修圖：點一下擦掉 / 補回 ----------
let ed = null;
function openEditor(item) {
  const s = item.s;
  ed = { item, mode: "erase", undo: [] };
  const cv = $("#edCanvas"); cv.width = s.w; cv.height = s.h;
  drawEditor();
  $("#editor").showModal();
  setMode("erase");
}
function drawEditor() {
  const { s } = ed.item; const cv = $("#edCanvas"); const ctx = cv.getContext("2d");
  const d = s.src.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, s.w, s.h);
  for (let i = 0; i < s.w * s.h; i++) if (!s.mask[i]) {
    // 被去掉的地方：淡淡顯示＋紫色，方便看出來
    d.data[i * 4] = (d.data[i * 4] * 0.25 + 255 * 0.75) | 0;
    d.data[i * 4 + 1] = (d.data[i * 4 + 1] * 0.25 + 0) | 0;
    d.data[i * 4 + 2] = (d.data[i * 4 + 2] * 0.25 + 255 * 0.75) | 0;
  }
  ctx.putImageData(d, 0, 0);
}
function setMode(m) {
  ed.mode = m;
  $("#edErase").classList.toggle("on", m === "erase");
  $("#edRestore").classList.toggle("on", m === "restore");
}
function edTap(e) {
  const cv = $("#edCanvas"); const r = cv.getBoundingClientRect();
  const x = Math.floor((e.clientX - r.left) / r.width * cv.width);
  const y = Math.floor((e.clientY - r.top) / r.height * cv.height);
  if (x < 0 || y < 0 || x >= cv.width || y >= cv.height) return;
  const before = ed.item.s.mask.slice();
  if (tapEdit(ed.item.s, x, y, ed.mode)) { ed.undo.push(before); drawEditor(); }
}
function closeEditor(apply) {
  if (!apply && ed.undo.length) ed.item.s.mask = ed.undo[0];
  $("#editor").close();
  const it = ed.item; ed = null;
  it.subject = subjectCanvas(it.s);
  if (it.subject) render(it);
}

function addFiles(files) { [...files].filter((f) => f.type.startsWith("image/")).forEach(addImage); }

// ---------- 列印（Bluefy / Chrome 等支援藍牙的瀏覽器） ----------
let client = null;
const canBT = !!(navigator.bluetooth && window.niimbluelib);

async function connect() {
  const nb = window.niimbluelib;
  client = new nb.NiimbotBluetoothClient();
  client.on("disconnect", () => { client = null; setPrinterState("未連線"); refreshButtons(); });
  setPrinterState("連線中…");
  try {
    const info = await client.connect();
    setPrinterState(`已連線：${info.deviceName || "印表機"}`);
  } catch (e) {
    client = null; setPrinterState("連線失敗：" + (e.message || e));
  }
  refreshButtons();
}

async function printAll() {
  const nb = window.niimbluelib;
  const ready = items.filter((it) => it.canvas);
  if (!client || !ready.length) return;
  const task = client.getPrintTaskType() || "D110M_V4";
  $("#printBtn").disabled = true;
  try {
    // 一張圖一個列印工作（透明紙一次送多張時前面幾張會空白）
    for (let k = 0; k < ready.length; k++) {
      const it = ready[k];
      setPrinterState(`列印中 ${k + 1}/${ready.length}…`);
      const encoded = nb.ImageEncoder.encodeCanvas(it.canvas, nb.PageColorType.SingleColor, "top");
      const pt = client.protocol.newPrintTask(task, {
        density: settings.density, labelType: PAPER[settings.paper].type,
        totalPages: it.qty, statusPollIntervalMs: 500, statusTimeoutMs: 8000,
      });
      try {
        await pt.printInit();
        await pt.printPage(encoded, it.qty);
        await pt.waitForFinished();
      } finally { await pt.printEnd(); }
      await new Promise((r) => setTimeout(r, 1500));
    }
    setPrinterState("印完了 ✓");
  } catch (e) {
    console.error(e);
    const msg = String(e.message || e);
    setPrinterState(msg.includes("LackPaper") ? "缺紙：檢查紙捲、蓋子蓋緊再試" : "列印失敗：" + msg);
  }
  refreshButtons();
}

// ---------- 存到相簿（Safari 用，之後用 NIIMBOT App 印） ----------
async function saveAll() {
  const ready = items.filter((it) => it.canvas);
  const files = [];
  for (let k = 0; k < ready.length; k++) {
    for (let q = 0; q < ready[k].qty; q++) {
      files.push(new File([await toBlob(ready[k].canvas)], `sticker_${k + 1}_${q + 1}.png`, { type: "image/png" }));
    }
  }
  if (navigator.canShare && navigator.canShare({ files })) {
    try { await navigator.share({ files }); } catch (e) { /* 使用者取消 */ }
  } else {
    files.forEach((f) => { const a = document.createElement("a"); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); });
  }
}

function setPrinterState(t) { $("#printerState").textContent = t; }
function refreshButtons() {
  const n = items.filter((it) => it.canvas).length;
  const total = items.filter((it) => it.canvas).reduce((s, it) => s + it.qty, 0);
  $("#saveBtn").disabled = !n;
  if (canBT) {
    $("#connectBtn").hidden = !!client;
    $("#printBtn").hidden = !client;
    $("#printBtn").disabled = !n;
    $("#printBtn").textContent = `全部列印（${total} 張）`;
  }
  $("#empty").hidden = items.length > 0;
}

// ---------- 啟動 ----------
bindSettings();
$("#file").onchange = (e) => { addFiles(e.target.files); e.target.value = ""; };
$("#pasteZone").addEventListener("paste", (e) => {
  e.preventDefault();
  const files = [...(e.clipboardData?.items || [])].filter((i) => i.type.startsWith("image/")).map((i) => i.getAsFile());
  if (files.length) addFiles(files); else alertBox("剪貼簿裡沒有圖片");
  e.target.textContent = "";
});
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", (e) => { e.preventDefault(); addFiles(e.dataTransfer.files); });
$("#saveBtn").onclick = saveAll;
$("#edCanvas").addEventListener("click", edTap);
$("#edErase").onclick = () => setMode("erase");
$("#edRestore").onclick = () => setMode("restore");
$("#edUndo").onclick = () => { if (ed.undo.length) { ed.item.s.mask = ed.undo.pop(); drawEditor(); } };
$("#edDone").onclick = () => closeEditor(true);
$("#edCancel").onclick = () => closeEditor(false);
if (canBT) {
  $("#btArea").hidden = false; $("#noBtArea").hidden = true;
  $("#connectBtn").onclick = connect;
  $("#printBtn").onclick = printAll;
}
function alertBox(t) { setPrinterState(t); }
refreshButtons();
