// 卡通截圖去背：平塗背景色辨識（主）＋多角色分開＋點選擦掉/補回
// 規則與 ~/Projects/TIDI貼紙/flat_cut.py 相同。

const MAX_SIDE = 1400;

// ---------- 小工具 ----------
export function toCanvas(src, max = MAX_SIDE) {
  const s = Math.min(1, max / Math.max(src.width, src.height));
  const c = document.createElement("canvas");
  c.width = Math.round(src.width * s); c.height = Math.round(src.height * s);
  c.getContext("2d", { willReadFrequently: true }).drawImage(src, 0, 0, c.width, c.height);
  return c;
}

// 連通區塊標記（4 鄰），mask: Uint8Array(0/1)
function label(mask, w, h) {
  const lab = new Int32Array(w * h); const sizes = [0]; let n = 0;
  const stack = new Int32Array(w * h); let sp;
  for (let i = 0; i < w * h; i++) {
    if (!mask[i] || lab[i]) continue;
    n++; let size = 0; sp = 0; stack[sp++] = i; lab[i] = n;
    while (sp) {
      const p = stack[--sp]; size++;
      const x = p % w;
      if (x > 0 && mask[p - 1] && !lab[p - 1]) { lab[p - 1] = n; stack[sp++] = p - 1; }
      if (x < w - 1 && mask[p + 1] && !lab[p + 1]) { lab[p + 1] = n; stack[sp++] = p + 1; }
      if (p >= w && mask[p - w] && !lab[p - w]) { lab[p - w] = n; stack[sp++] = p - w; }
      if (p < w * (h - 1) && mask[p + w] && !lab[p + w]) { lab[p + w] = n; stack[sp++] = p + w; }
    }
    sizes.push(size);
  }
  return { lab, sizes, n };
}

function box(src, w, h, r, isMax) {
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  const pick = isMax ? 1 : 0, other = 1 - pick;
  for (let y = 0; y < h; y++) { let c = 0; const row = y * w;
    for (let x = -r; x < w; x++) {
      const a = x + r; if (a < w && src[row + a] === pick) c++;
      const b = x - r - 1; if (b >= 0 && src[row + b] === pick) c--;
      if (x >= 0) tmp[row + x] = c > 0 ? pick : other; } }
  for (let x = 0; x < w; x++) { let c = 0;
    for (let y = -r; y < h; y++) {
      const a = y + r; if (a < h && tmp[a * w + x] === pick) c++;
      const b = y - r - 1; if (b >= 0 && tmp[b * w + x] === pick) c--;
      if (y >= 0) out[y * w + x] = c > 0 ? pick : other; } }
  return out;
}

function borderLabels(lab, w, h) {
  const s = new Set();
  for (let x = 0; x < w; x++) { s.add(lab[x]); s.add(lab[(h - 1) * w + x]); }
  for (let y = 0; y < h; y++) { s.add(lab[y * w]); s.add(lab[y * w + w - 1]); }
  s.delete(0); return s;
}

// ---------- 平塗背景辨識 ----------
/** 回傳 { bg: Uint8Array, ok: 是否適用（背景夠平） } */
export function flatBackground(rgb, w, h, tol = 28, shadeTol = 0.08) {
  const N = w * h, T2 = tol * tol;
  // 1) 邊框像素分群
  const border = [];
  const push = (i) => border.push(i);
  for (let k = 0; k < 3; k++) {
    for (let x = 0; x < w; x += 3) { push(k * w + x); push((h - 1 - k) * w + x); }
    for (let y = 0; y < h; y += 3) { push(y * w + k); push(y * w + w - 1 - k); }
  }
  let clusters = [];
  for (const i of border) {
    const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
    let hit = null;
    for (const c of clusters) {
      const dr = c.r / c.n - r, dg = c.g / c.n - g, db = c.b / c.n - b;
      if (dr * dr + dg * dg + db * db < T2) { hit = c; break; }
    }
    if (hit) { hit.r += r; hit.g += g; hit.b += b; hit.n++; }
    else clusters.push({ r, g, b, n: 1 });
  }
  const seedsC = clusters.filter((c) => c.n >= border.length * 0.008);
  const coverage = seedsC.reduce((s, c) => s + c.n, 0) / border.length;
  const seeds = seedsC.map((c) => [c.r / c.n, c.g / c.n, c.b / c.n]);
  if (!seeds.length) return { bg: new Uint8Array(N), ok: false };

  // 2) 每個像素最接近的背景色
  const near = new Uint8Array(N), cand = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
    let best = 1e9, bi = 0;
    for (let k = 0; k < seeds.length; k++) {
      const dr = seeds[k][0] - r, dg = seeds[k][1] - g, db = seeds[k][2] - b;
      const d = dr * dr + dg * dg + db * db; if (d < best) { best = d; bi = k; }
    }
    near[i] = bi; cand[i] = best < T2 ? 1 : 0;
  }
  const L = label(cand, w, h);
  const edge = borderLabels(L.lab, w, h);
  const bg = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const l = L.lab[i];
    if (l && (edge.has(l) || L.sizes[l] >= N * 0.0005)) bg[i] = 1;
  }
  // 3) 影子：同色相、較暗、貼著同一種背景色
  const extra = new Uint8Array(N);
  for (let k = 0; k < seeds.length; k++) {
    const [sr, sg, sb] = seeds[k]; const ss = sr + sg + sb + 1e-3;
    const cr = sr / ss, cg = sg / ss, cb = sb / ss;
    const m = new Uint8Array(N); const isBg = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      if (bg[i]) { if (near[i] === k) { m[i] = 1; isBg[i] = 1; } continue; }
      const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2]; const s = r + g + b;
      if (s <= 60 || s >= ss) continue;
      const dr = r / s - cr, dg = g / s - cg, db = b / s - cb;
      if (dr * dr + dg * dg + db * db < shadeTol * shadeTol) m[i] = 1;
    }
    const L2 = label(m, w, h);
    const touch = new Uint8Array(L2.n + 1);
    for (let i = 0; i < N; i++) if (isBg[i]) touch[L2.lab[i]] = 1;
    for (let i = 0; i < N; i++) if (m[i] && !isBg[i] && touch[L2.lab[i]]) extra[i] = 1;
  }
  let cnt = 0;
  for (let i = 0; i < N; i++) { if (extra[i]) bg[i] = 1; cnt += bg[i]; }
  return { bg, ok: coverage >= 0.75 && cnt / N >= 0.3 };
}

// ---------- 分出各個角色 ----------
/**
 * @param fg Uint8Array 前景
 * @param bg Uint8Array 背景（補洞時不補回背景色；可為 null）
 * @returns [{x0,y0,x1,y1,mask(全圖大小)}]
 */
export function splitSubjects(fg, bg, w, h) {
  const N = w * h;
  const opened = box(box(fg, w, h, 2, false), w, h, 2, true);
  const L = label(opened, w, h);
  const max = Math.max(0, ...L.sizes);
  const out = [];
  for (let l = 1; l <= L.n; l++) {
    if (L.sizes[l] < max * 0.08 || L.sizes[l] < N * 0.004) continue;
    const m = new Uint8Array(N);
    for (let i = 0; i < N; i++) if (L.lab[i] === l) m[i] = 1;
    // 開運算吃掉的細邊補回來（限原本前景、且貼著這塊）
    const grown = box(m, w, h, 3, true);
    for (let i = 0; i < N; i++) if (grown[i] && fg[i]) m[i] = 1;
    // 補洞（眼白等），但不補背景色
    const inv = new Uint8Array(N); for (let i = 0; i < N; i++) inv[i] = m[i] ? 0 : 1;
    const L2 = label(inv, w, h); const edge = borderLabels(L2.lab, w, h);
    for (let i = 0; i < N; i++) if (inv[i] && !edge.has(L2.lab[i]) && !(bg && bg[i])) m[i] = 1;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (m[y * w + x]) {
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    out.push({ x0, y0, x1, y1, mask: m });
  }
  out.sort((a, b) => a.x0 - b.x0);
  return out;
}

/** 從整張圖切出單一角色（含邊界留白），回傳 { src: canvas(RGB), mask: Uint8Array, w, h } */
export function makeSubject(full, sub, pad = 12) {
  const W = full.width, H = full.height;
  const x0 = Math.max(0, sub.x0 - pad), y0 = Math.max(0, sub.y0 - pad);
  const x1 = Math.min(W - 1, sub.x1 + pad), y1 = Math.min(H - 1, sub.y1 + pad);
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  const src = document.createElement("canvas"); src.width = w; src.height = h;
  src.getContext("2d", { willReadFrequently: true }).drawImage(full, x0, y0, w, h, 0, 0, w, h);
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) mask[y * w + x] = sub.mask[(y + y0) * W + x + x0];
  return { src, mask, w, h };
}

/** 依遮罩產出去背 canvas（裁到主角範圍） */
export function subjectCanvas(s) {
  const { src, mask, w, h } = s;
  const d = src.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, w, h);
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    d.data[i * 4 + 3] = mask[i] ? 255 : 0;
    if (mask[i]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 < 0) return null;
  const tmp = document.createElement("canvas"); tmp.width = w; tmp.height = h;
  tmp.getContext("2d").putImageData(d, 0, 0);
  const out = document.createElement("canvas"); out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
  out.getContext("2d").drawImage(tmp, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

/** 點一下：擦掉（mode='erase'）或補回（'restore'）與點選處顏色相近的相連區域 */
export function tapEdit(s, px, py, mode, tol = 32) {
  const { src, mask, w, h } = s;
  const d = src.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const i0 = py * w + px; const T2 = tol * tol;
  const r0 = d[i0 * 4], g0 = d[i0 * 4 + 1], b0 = d[i0 * 4 + 2];
  const want = mode === "erase" ? 1 : 0; // 只在目前是前景(擦)/背景(補)的地方擴張
  if (mask[i0] !== want) return 0;
  const seen = new Uint8Array(w * h); const stack = [i0]; seen[i0] = 1; let n = 0;
  while (stack.length) {
    const p = stack.pop();
    mask[p] = 1 - want; n++;
    const x = p % w, y = (p / w) | 0;
    for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1]) {
      if (q < 0 || seen[q] || mask[q] !== want) continue;
      const dr = d[q * 4] - r0, dg = d[q * 4 + 1] - g0, db = d[q * 4 + 2] - b0;
      if (dr * dr + dg * dg + db * db < T2) { seen[q] = 1; stack.push(q); }
    }
  }
  // 擦掉後順便清掉沒連到主體的小碎塊
  if (mode === "erase") {
    const L = label(mask, w, h); const max = Math.max(0, ...L.sizes);
    for (let i = 0; i < w * h; i++) if (mask[i] && L.sizes[L.lab[i]] < max * 0.03) mask[i] = 0;
  }
  return n;
}

/** 取 RGB 陣列 */
export function rgbOf(c) {
  const d = c.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
  const N = c.width * c.height; const rgb = new Uint8Array(N * 3);
  for (let i = 0; i < N; i++) { rgb[i * 3] = d[i * 4]; rgb[i * 3 + 1] = d[i * 4 + 1]; rgb[i * 3 + 2] = d[i * 4 + 2]; }
  return { rgb, alpha: Array.from({ length: 0 }), data: d };
}
