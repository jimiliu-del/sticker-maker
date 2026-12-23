import { cropSubject, toThermal, hasTransparency } from "./thermal.js";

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

async function shrink(blob, max = 1280) {
  const bmp = await createImageBitmap(blob);
  const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  return c;
}

const toBlob = (c) => new Promise((r) => c.toBlob(r, "image/png"));

async function addImage(blob) {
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
      <button class="del" aria-label="刪除">刪除</button>
    </div>`;
  $("#list").appendChild(item.el);
  items.push(item);
  const qtyEl = item.el.querySelector(".qty");
  item.el.querySelector(".minus").onclick = () => { item.qty = Math.max(1, item.qty - 1); qtyEl.textContent = item.qty; };
  item.el.querySelector(".plus").onclick = () => { item.qty = Math.min(20, item.qty + 1); qtyEl.textContent = item.qty; };
  item.el.querySelector(".del").onclick = () => { items = items.filter((x) => x !== item); item.el.remove(); refreshButtons(); };
  const status = (t) => { const s = item.el.querySelector(".status"); if (s) s.textContent = t; };
  try {
    const img = await shrink(blob);
    let cut = img;
    if (!hasTransparency(img)) {
      const out = await removeBg(await toBlob(img), status);
      cut = await createImageBitmap(out);
    }
    item.subject = cropSubject(cut);
    render(item);
  } catch (e) {
    console.error(e);
    status("失敗：" + (e.message || e));
  }
  refreshButtons();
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
if (canBT) {
  $("#btArea").hidden = false; $("#noBtArea").hidden = true;
  $("#connectBtn").onclick = connect;
  $("#printBtn").onclick = printAll;
}
function alertBox(t) { setPrinterState(t); }
refreshButtons();
