// 去背後的彩色圖 → 熱感標籤用 1-bit 黑白（與 Mac 版 make_stickers.py 同一套規則）
// 細線全黑、大片色塊（含黑毛）用網點、外加粗外框。

// 方形最大/最小濾波（可分離，O(n)）
function boxFilter(src, w, h, r, isMax) {
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  const pick = isMax ? 1 : 0, other = 1 - pick;
  for (let y = 0; y < h; y++) {
    let cnt = 0; const row = y * w;
    for (let x = -r; x < w; x++) {
      const add = x + r; if (add < w && src[row + add] === pick) cnt++;
      const rem = x - r - 1; if (rem >= 0 && src[row + rem] === pick) cnt--;
      if (x >= 0) tmp[row + x] = cnt > 0 ? pick : other;
    }
  }
  for (let x = 0; x < w; x++) {
    let cnt = 0;
    for (let y = -r; y < h; y++) {
      const add = y + r; if (add < h && tmp[add * w + x] === pick) cnt++;
      const rem = y - r - 1; if (rem >= 0 && tmp[rem * w + x] === pick) cnt--;
      if (y >= 0) out[y * w + x] = cnt > 0 ? pick : other;
    }
  }
  return out;
}
const dilate = (m, w, h, r) => boxFilter(m, w, h, r, true);
const erode = (m, w, h, r) => boxFilter(m, w, h, r, false);

// 只留大塊（角色），丟掉零碎雜點
function keepBigBlobs(mask, w, h, ratio = 0.08) {
  const lab = new Int32Array(w * h); const sizes = [0]; let n = 0;
  const stack = [];
  for (let i = 0; i < w * h; i++) {
    if (!mask[i] || lab[i]) continue;
    n++; let size = 0; stack.push(i); lab[i] = n;
    while (stack.length) {
      const p = stack.pop(); size++;
      const x = p % w, y = (p / w) | 0;
      if (x > 0 && mask[p - 1] && !lab[p - 1]) { lab[p - 1] = n; stack.push(p - 1); }
      if (x < w - 1 && mask[p + 1] && !lab[p + 1]) { lab[p + 1] = n; stack.push(p + 1); }
      if (y > 0 && mask[p - w] && !lab[p - w]) { lab[p - w] = n; stack.push(p - w); }
      if (y < h - 1 && mask[p + w] && !lab[p + w]) { lab[p + w] = n; stack.push(p + w); }
    }
    sizes.push(size);
  }
  const max = Math.max(0, ...sizes);
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (lab[i] && sizes[lab[i]] >= max * ratio) out[i] = 1;
  return out;
}

/** 把去背圖（canvas/ImageBitmap/img，含透明度）裁到主角範圍，回傳 canvas */
export function cropSubject(src) {
  const c = document.createElement("canvas");
  c.width = src.width; c.height = src.height;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(src, 0, 0);
  const { width: w, height: h } = c;
  const id = ctx.getImageData(0, 0, w, h); const d = id.data;
  const m = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) m[i] = d[i * 4 + 3] > 128 ? 1 : 0;
  const keep = keepBigBlobs(m, w, h);
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!keep[i]) { d[i * 4 + 3] = 0; continue; }
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (x1 < 0) throw new Error("找不到主角，換一張圖試試");
  ctx.putImageData(id, 0, 0);
  const out = document.createElement("canvas");
  out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
  out.getContext("2d").drawImage(c, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

/**
 * @param subject 已裁好的去背 canvas
 * @param opt { W, H, margin, lightness(0–1，越大越淡；預設 .45), outline(px，預設 5) }
 * @returns canvas（W×H，純黑白）
 */
export function toThermal(subject, opt) {
  const { W, H, margin = 14, lightness = 0.45, outline = 5 } = opt;
  const scale = Math.min((W - 2 * margin) / subject.width, (H - 2 * margin) / subject.height);
  const w = Math.max(1, Math.round(subject.width * scale)), h = Math.max(1, Math.round(subject.height * scale));
  const sc = document.createElement("canvas"); sc.width = w; sc.height = h;
  const sctx = sc.getContext("2d", { willReadFrequently: true });
  sctx.imageSmoothingQuality = "high";
  sctx.drawImage(subject, 0, 0, w, h);
  const d = sctx.getImageData(0, 0, w, h).data;
  const N = w * h;
  const alpha = new Uint8Array(N), lum = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    alpha[i] = d[i * 4 + 3] > 128 ? 1 : 0;
    // 與 PIL convert("L") 相同係數
    lum[i] = (d[i * 4] * 299 + d[i * 4 + 1] * 587 + d[i * 4 + 2] * 114) / 1000;
  }
  // autocontrast（前後各去 1%）
  const hist = new Uint32Array(256); let cntA = 0;
  for (let i = 0; i < N; i++) if (alpha[i]) { hist[lum[i] | 0]++; cntA++; }
  let lo = 0, hi = 255, acc = 0; const cut = cntA * 0.01;
  for (lo = 0; lo < 255 && (acc += hist[lo]) <= cut; lo++);
  acc = 0; for (hi = 255; hi > 0 && (acc += hist[hi]) <= cut; hi--);
  if (hi <= lo) { lo = 0; hi = 255; }
  const ac = new Float32Array(N);
  for (let i = 0; i < N; i++) ac[i] = Math.min(255, Math.max(0, (lum[i] - lo) * 255 / (hi - lo)));

  // 細線：深色但不是大片
  const dark = new Uint8Array(N);
  for (let i = 0; i < N; i++) dark[i] = lum[i] < 55 ? 1 : 0;
  const thick = dilate(erode(dark, w, h, 4), w, h, 4);

  const g = new Float32Array(N);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!alpha[i]) { g[i] = 1; continue; }
    // 邊緣（PIL FIND_EDGES：8*中心 - 周圍 8 格）
    let e = 0;
    if (x > 0 && y > 0 && x < w - 1 && y < h - 1) {
      e = 8 * ac[i] - ac[i - 1] - ac[i + 1] - ac[i - w] - ac[i + w]
        - ac[i - w - 1] - ac[i - w + 1] - ac[i + w - 1] - ac[i + w + 1];
    }
    if ((dark[i] && !thick[i]) || e > 70) { g[i] = 0; continue; }
    g[i] = lightness + (1 - lightness) * Math.pow(ac[i] / 255, 0.6);
  }
  // Floyd–Steinberg 網點
  const bw = new Uint8Array(N); // 1=黑
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; const old = g[i]; const nv = old < 0.5 ? 0 : 1;
    bw[i] = nv ? 0 : 1; const err = old - nv;
    if (x + 1 < w) g[i + 1] += err * 7 / 16;
    if (y + 1 < h) {
      if (x > 0) g[i + w - 1] += err * 3 / 16;
      g[i + w] += err * 5 / 16;
      if (x + 1 < w) g[i + w + 1] += err * 1 / 16;
    }
  }
  // 畫到標籤畫布：外框（alpha 外擴）＋圖
  const out = document.createElement("canvas"); out.width = W; out.height = H;
  const octx = out.getContext("2d");
  const od = octx.createImageData(W, H); const o = od.data;
  o.fill(255);
  const ox = ((W - w) / 2) | 0, oy = ((H - h) / 2) | 0;
  // 外框需要在較大的區域算
  const pw = w + 2 * outline, ph = h + 2 * outline;
  const pad = new Uint8Array(pw * ph);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) pad[(y + outline) * pw + x + outline] = alpha[y * w + x];
  const outer = outline > 0 ? dilate(pad, pw, ph, outline) : pad;
  for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
    const X = ox - outline + x, Y = oy - outline + y;
    if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
    const pi = y * pw + x; let black = false;
    if (pad[pi]) black = bw[(y - outline) * w + (x - outline)] === 1;
    else if (outer[pi]) black = true;
    if (black) { const k = (Y * W + X) * 4; o[k] = o[k + 1] = o[k + 2] = 0; }
  }
  octx.putImageData(od, 0, 0);
  return out;
}

/** 圖片是否已經去過背（有明顯透明區） */
export function hasTransparency(img) {
  const c = document.createElement("canvas");
  const s = Math.min(1, 200 / Math.max(img.width, img.height));
  c.width = Math.max(1, img.width * s | 0); c.height = Math.max(1, img.height * s | 0);
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, c.width, c.height);
  const d = ctx.getImageData(0, 0, c.width, c.height).data;
  let t = 0; for (let i = 3; i < d.length; i += 4) if (d[i] < 200) t++;
  return t / (d.length / 4) > 0.03;
}
