// Ampliação fiel (Lanczos + nitidez) e ampliação com IA em blocos.

export const TILE = 160;   // entrada fixa do modelo
const PAD = 16;            // sobra descartada, esconde as emendas
const CORE = TILE - 2 * PAD;

function kernel(inN, outN) {
  const r = outN / inN, s = Math.max(1, 1 / r), sup = 3 * s, taps = Math.ceil(sup * 2) + 1;
  const start = new Int32Array(outN), W = new Float32Array(outN * taps);
  const sinc = (x) => (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x));
  for (let i = 0; i < outN; i++) {
    const c = (i + 0.5) / r - 0.5, a = Math.ceil(c - sup);
    start[i] = a;
    let t = 0;
    for (let k = 0; k < taps; k++) {
      const d = (a + k - c) / s;
      t += W[i * taps + k] = Math.abs(d) < 3 ? sinc(d) * sinc(d / 3) : 0;
    }
    for (let k = 0; k < taps; k++) W[i * taps + k] /= t;
  }
  return { start, W, taps };
}

/** Redimensiona com Lanczos-3. */
export function lanczos(img, outW, outH, onProgress = () => {}) {
  const { data, width: w, height: h } = img;
  const X = kernel(w, outW), Y = kernel(h, outH);
  // linhas já ampliadas na horizontal, guardadas só enquanto necessárias
  const ring = Array.from({ length: Y.taps }, () => new Float32Array(outW * 3));
  const held = new Int32Array(Y.taps).fill(-1);
  const row = (sy) => {
    const slot = sy % Y.taps;
    if (held[slot] === sy) return ring[slot];
    const o = ring[slot];
    for (let x = 0; x < outW; x++) {
      let r = 0, g = 0, b = 0;
      for (let k = 0; k < X.taps; k++) {
        const wt = X.W[x * X.taps + k];
        if (!wt) continue;
        const i = (sy * w + Math.min(w - 1, Math.max(0, X.start[x] + k))) * 4;
        r += data[i] * wt; g += data[i + 1] * wt; b += data[i + 2] * wt;
      }
      o[x * 3] = r; o[x * 3 + 1] = g; o[x * 3 + 2] = b;
    }
    held[slot] = sy;
    return o;
  };
  const out = new Uint8ClampedArray(outW * outH * 4).fill(255);
  const acc = new Float32Array(outW * 3);
  for (let y = 0; y < outH; y++) {
    acc.fill(0);
    for (let k = 0; k < Y.taps; k++) {
      const wt = Y.W[y * Y.taps + k];
      if (!wt) continue;
      const src = row(Math.min(h - 1, Math.max(0, Y.start[y] + k)));
      for (let i = 0; i < acc.length; i++) acc[i] += src[i] * wt;
    }
    for (let x = 0, o = y * outW * 4; x < outW; x++, o += 4) {
      out[o] = acc[x * 3]; out[o + 1] = acc[x * 3 + 1]; out[o + 2] = acc[x * 3 + 2];
    }
    if (y % 64 === 0) onProgress(y / outH);
  }
  return { data: out, width: outW, height: outH };
}

/** Máscara de nitidez na luminância, no próprio buffer. radius em pixels. */
export function sharpen(img, amount, radius) {
  const { data: d, width: w, height: h } = img;
  const L = new Uint8Array(w * h);
  for (let i = 0; i < L.length; i++) L[i] = (77 * d[i * 4] + 150 * d[i * 4 + 1] + 29 * d[i * 4 + 2]) >> 8;
  const r = Math.max(1, Math.round(radius)), n = (2 * r + 1) ** 2;
  const col = new Int32Array(w);
  const cy = (y) => Math.min(h - 1, Math.max(0, y)) * w;
  for (let y = -r; y <= r; y++) for (let x = 0; x < w; x++) col[x] += L[cy(y) + x];
  for (let y = 0; y < h; y++) {
    let s = 0;
    for (let x = -r; x <= r; x++) s += col[Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let e = L[i] - s / n;
      e = Math.abs(e) < 2 ? 0 : (e - Math.sign(e) * 2) * amount; // não realça o grão fino
      e = Math.max(-28, Math.min(28, e));
      d[i * 4] += e; d[i * 4 + 1] += e; d[i * 4 + 2] += e;
      s += col[Math.min(w - 1, x + r + 1)] - col[Math.max(0, x - r)];
    }
    const add = cy(y + r + 1), sub = cy(y - r);
    for (let x = 0; x < w; x++) col[x] += L[add + x] - L[sub + x];
  }
  return img;
}

/**
 * Tamanho final respeitando o limite do aparelho.
 * A IA só trabalha em 2x ou 4x; a entrada encolhe se nem 2x couber.
 */
export function planSize(w, h, factor, maxPixels, ai) {
  if (factor === 1 || !ai) {
    const k = Math.min(factor, Math.sqrt(maxPixels / (w * h)));
    return { inW: w, inH: h, scale: k, width: Math.floor(w * k), height: Math.floor(h * k) };
  }
  const scale = factor === 4 && w * h * 16 <= maxPixels ? 4 : 2;
  const k = Math.min(1, Math.sqrt(maxPixels / (w * h * scale * scale)));
  const inW = Math.floor(w * k), inH = Math.floor(h * k);
  return { inW, inH, scale, width: inW * scale, height: inH * scale };
}

/** run(Float32Array 1x3xTxT) -> Float32Array 1x3x4Tx4T */
export async function upscaleAI(img, scale, run, onProgress = () => {}) {
  const { data, width: w, height: h } = img;
  const W = w * scale, H = h * scale, big = TILE * 4;
  const out = new Uint8ClampedArray(W * H * 4).fill(255);
  const nx = Math.ceil(w / CORE), ny = Math.ceil(h / CORE);
  const input = new Float32Array(3 * TILE * TILE), P = TILE * TILE;
  const mirror = (v, n) => { // espelha fora da imagem
    if (n === 1) return 0;
    const m = 2 * (n - 1);
    v = ((v % m) + m) % m;
    return v < n ? v : m - v;
  };
  let done = 0;
  for (let ty = 0; ty < ny; ty++) for (let tx = 0; tx < nx; tx++) {
    const x0 = tx * CORE, y0 = ty * CORE;
    for (let y = 0; y < TILE; y++) {
      const sy = mirror(y0 + y - PAD, h) * w;
      for (let x = 0; x < TILE; x++) {
        const i = (sy + mirror(x0 + x - PAD, w)) * 4, o = y * TILE + x;
        input[o] = data[i] / 255; input[P + o] = data[i + 1] / 255; input[2 * P + o] = data[i + 2] / 255;
      }
    }
    const R = await run(input);
    const Q = big * big, st = 4 / scale, norm = 255 / (st * st);
    const cw = Math.min(CORE, w - x0) * scale, ch = Math.min(CORE, h - y0) * scale;
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
      const o = ((y0 * scale + y) * W + x0 * scale + x) * 4;
      for (let c = 0; c < 3; c++) {
        let s = 0;
        for (let j = 0; j < st; j++) for (let i = 0; i < st; i++) s += R[c * Q + (PAD * 4 + y * st + j) * big + PAD * 4 + x * st + i];
        out[o + c] = s * norm;
      }
    }
    onProgress(++done / (nx * ny));
  }
  return { data: out, width: W, height: H };
}
