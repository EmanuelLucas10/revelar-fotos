// Localiza o fotograma na imagem da câmera e mede foco e movimento.

/** RGBA -> luminância em escala logarítmica (0..1 aprox.). */
export function toLog(img) {
  const n = img.width * img.height, d = img.data;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = (0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2]) / 255;
    out[i] = Math.log2(1 + 15 * v) / 4;
  }
  return { data: out, width: img.width, height: img.height };
}

const EDGE = 0.07;                                   // degrau que já conta como borda cheia
const ASPECTS = [1.5, 4 / 3, 1, 7 / 6, 5 / 4, 2.7];  // 35 mm, 645, 6x6, 6x7, 4x5, panorâmico

// Somas acumuladas da borda ao longo de cada linha; P[line][pos]
function edgeSums(L, w, h, vertical) {
  const lines = vertical ? w : h, len = vertical ? h : w;
  const P = [];
  for (let i = 0; i < lines; i++) {
    const p = new Float32Array(len + 1);
    if (i > 1 && i < lines - 2) {
      for (let j = 0; j < len; j++) {
        const at = (k) => (vertical ? L[j * w + k] : L[k * w + j]);
        const g = (at(i + 1) + at(i) - at(i - 1) - at(i - 2)) / 2;
        p[j + 1] = p[j] + Math.max(-1, Math.min(1, g / EDGE));
      }
    }
    P.push(p);
  }
  return P;
}

// Linhas com borda coerente do sinal pedido, as mais fortes primeiro
function candidates(P, len, sign, count = 12) {
  const win = Math.round(len * 0.28);
  const s = P.map((p) => {
    let best = 0;
    for (let j = 0; j + win <= len; j += 3) best = Math.max(best, sign * (p[j + win] - p[j]));
    return best / win;
  });
  const list = [];
  for (let i = 2; i < s.length - 2; i++) {
    if (s[i] > 0.25 && s[i] >= s[i - 1] && s[i] > s[i + 1]) list.push([s[i], i]);
  }
  return list.sort((a, b) => b[0] - a[0]).slice(0, count).map((v) => v[1]);
}

/**
 * Procura o retângulo do fotograma. Num negativo, a margem do filme é mais clara
 * que a imagem; com porta-negativo, a moldura é mais escura. Os quatro lados
 * precisam concordar sobre qual dos dois casos é.
 */
export function detectFrame(log) {
  const { data: L, width: w, height: h } = log;
  const V = edgeSums(L, w, h, true), H = edgeSums(L, w, h, false);
  // Pixels da própria luz (perfurações, fora do filme) não podem estar no fotograma
  const light = Float32Array.from(L).sort()[Math.floor(L.length * 0.985)] - 0.03;
  const I = new Uint32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      if (L[y * w + x] > light) row++;
      I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row;
    }
  }
  const lit = (x0, y0, x1, y1) => (I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0])
    / ((x1 - x0) * (y1 - y0));
  let best = null;
  for (const s of [-1, 1]) {
    const left = candidates(V, h, s), right = candidates(V, h, -s);
    const top = candidates(H, w, s), bottom = candidates(H, w, -s);
    for (const x0 of left) for (const x1 of right) {
      const fw = x1 - x0;
      if (fw < w * 0.22) continue;
      for (const y0 of top) for (const y1 of bottom) {
        const fh = y1 - y0;
        if (fh < h * 0.12 || fw * fh < w * h * 0.06) continue;
        const r = Math.max(fw / fh, fh / fw);
        let miss = 1;
        for (const a of ASPECTS) miss = Math.min(miss, Math.abs(r / a - 1));
        if (miss > 0.09) continue;
        const e0 = (s * (V[x0][y1] - V[x0][y0])) / fh, e1 = (-s * (V[x1][y1] - V[x1][y0])) / fh;
        const e2 = (s * (H[y0][x1] - H[y0][x0])) / fw, e3 = (-s * (H[y1][x1] - H[y1][x0])) / fw;
        const min = Math.min(e0, e1, e2, e3);
        if (min < 0.28) continue;
        const holes = s < 0 ? Math.min(0.5, 12 * lit(x0 + 2, y0 + 2, x1 - 1, y1 - 1)) : 0;
        const score = (0.5 * min + 0.125 * (e0 + e1 + e2 + e3)) * (1 - miss * 2) + 0.12 * Math.sqrt((fw * fh) / (w * h)) - holes;
        if (score > (best ? best.score : 0.3)) best = { x: x0, y: y0, w: fw, h: fh, score };
      }
    }
  }
  if (!best) return null;
  // entra um pouco para não incluir a margem
  const m = Math.max(1, Math.min(best.w, best.h) * 0.012);
  return { x: (best.x + m) / w, y: (best.y + m) / h, w: (best.w - 2 * m) / w, h: (best.h - 2 * m) / h, score: best.score };
}

/** Contraste e nitidez dentro de um retângulo normalizado. */
export function measure(log, r) {
  const { data: L, width: w, height: h } = log;
  const x0 = Math.max(1, Math.round((r.x + r.w * 0.06) * w)), x1 = Math.min(w - 1, Math.round((r.x + r.w * 0.94) * w));
  const y0 = Math.max(1, Math.round((r.y + r.h * 0.06) * h)), y1 = Math.min(h - 1, Math.round((r.y + r.h * 0.94) * h));
  let n = 0, s = 0, s2 = 0, e = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = y * w + x, v = L[i];
    const l = 4 * v - L[i - 1] - L[i + 1] - L[i - w] - L[i + w];
    s += v; s2 += v * v; e += l * l; n++;
  }
  if (!n) return { mean: 0, contrast: 0, sharpness: 0 };
  const mean = s / n;
  return { mean, contrast: Math.sqrt(Math.max(0, s2 / n - mean * mean)), sharpness: Math.sqrt(e / n) };
}

export function motion(a, b) {
  if (!a || a.data.length !== b.data.length) return 1;
  let s = 0;
  for (let i = 0; i < a.data.length; i += 2) s += Math.abs(a.data[i] - b.data[i]);
  return s / (a.data.length / 2);
}

/**
 * A foto em alta pode ter enquadramento diferente do vídeo. Acha a posição do
 * vídeo dentro da foto. Devolve {x, y, w, h, score} normalizado na foto.
 */
export function locate(photo, video) {
  const gw = 48, gh = Math.round((48 * video.height) / video.width);
  const V = new Float32Array(gw * gh);
  const sample = (im, u, v) => {
    const x = Math.min(im.width - 1, Math.max(0, Math.round(u * im.width - 0.5)));
    const y = Math.min(im.height - 1, Math.max(0, Math.round(v * im.height - 0.5)));
    return im.data[y * im.width + x];
  };
  let vm = 0;
  for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) vm += V[j * gw + i] = sample(video, (i + 0.5) / gw, (j + 0.5) / gh);
  vm /= V.length;
  let vv = 0;
  for (let i = 0; i < V.length; i++) { V[i] -= vm; vv += V[i] * V[i]; }
  const va = video.width / video.height, pa = photo.width / photo.height;
  const fitW = va >= pa ? 1 : va / pa; // maior retângulo com a proporção do vídeo
  const fitH = va >= pa ? pa / va : 1;
  const test = (k, dx, dy) => {
    const w = fitW * k, h = fitH * k, x = 0.5 + dx - w / 2, y = 0.5 + dy - h / 2;
    let m = 0, mm = 0, c = 0;
    for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
      const p = sample(photo, x + ((i + 0.5) / gw) * w, y + ((j + 0.5) / gh) * h);
      m += p; mm += p * p; c += p * V[j * gw + i];
    }
    const pv = mm - (m * m) / V.length;
    return { x, y, w, h, k, dx, dy, score: c / Math.sqrt(Math.max(1e-9, pv * vv)) };
  };
  let best = { score: -1 };
  const search = (ks, ds) => {
    const { k: bk = 0, dx: bx = 0, dy: by = 0 } = best;
    for (const k of ks) for (const dx of ds) for (const dy of ds) {
      const t = test(bk + k, bx + dx, by + dy);
      if (t.score > best.score) best = t;
    }
  };
  search([0.6, 0.66, 0.72, 0.78, 0.84, 0.9, 0.96, 1, 1.06, 1.14, 1.22, 1.32], [-0.09, -0.06, -0.03, 0, 0.03, 0.06, 0.09]);
  search([-0.03, -0.015, 0, 0.015, 0.03], [-0.02, -0.01, 0, 0.01, 0.02]);
  search([-0.008, 0, 0.008], [-0.005, 0, 0.005]);
  return best;
}
