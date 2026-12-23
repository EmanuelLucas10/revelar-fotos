// Motor de revelação: transforma o negativo em positivo no espaço de densidade.
// Funções puras, sem DOM: rodam na página, no worker e nos testes em Node.

const D_MAX = 3.5;          // densidade máxima representada
const STEPS = 4096;         // resolução das tabelas
const TO_STEP = (STEPS - 1) / D_MAX;

// densidade (em passos) de cada valor sRGB de 8 bits
const DENSITY = new Float32Array(256);
for (let v = 0; v < 256; v++) {
  const s = v / 255;
  const lin = s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  DENSITY[v] = Math.min(D_MAX, -Math.log10(Math.max(lin, 1e-6))) * TO_STEP;
}

// Slide já é positivo: usa o próprio tom, sem inverter
const POSITIVE = Float32Array.from({ length: 256 }, (_, v) => (v / 255) * (STEPS - 1));
const tableFor = (slide) => (slide ? POSITIVE : DENSITY);

export const DEFAULTS = {
  film: 'auto',      // auto | color | bw | slide
  auto: 1,           // força da correção automática de cores, 0..1
  brightness: 0,     // -1..1
  contrast: 0.2,     // -1..1
  warmth: 0,         // -1..1
  tint: 0,           // -1..1
  saturation: 1.1,   // 0..2
  vignette: 0,       // 0..1, compensa luz mais fraca nas bordas
  neutral: null,     // [r,g,b] desvios medidos no ponto neutro tocado
};

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

function percentile(hist, total, p) {
  let need = total * p;
  for (let i = 0; i < hist.length; i++) {
    need -= hist[i];
    if (need <= 0) return i;
  }
  return hist.length - 1;
}

// perda de luz nas bordas, em passos de densidade no canto da imagem
const vignetteSteps = (k) => k * 0.45 * TO_STEP;

/**
 * Largura das tarjas pretas do filme em cada lado, como fração (0 a 0,15).
 * Só conta se a tarja encosta na borda e acaba logo depois.
 */
export function darkMargins(img) {
  const { data, width: w, height: h } = img;
  const line = (vertical, i) => {
    const len = vertical ? h : w, st = Math.max(1, Math.floor(len / 120));
    let s = 0, n = 0;
    for (let j = Math.floor(len * 0.1); j < len * 0.9; j += st) {
      const o = (vertical ? j * w + i : i * w + j) * 4;
      s += data[o] + data[o + 1] + data[o + 2];
      n++;
    }
    return s / n;
  };
  const side = (vertical, end) => {
    const len = vertical ? w : h, max = Math.floor(len * 0.15), at = (i) => line(vertical, end ? len - 1 - i : i);
    const inner = [0.2, 0.3, 0.4, 0.5, 0.6].map((f) => at(Math.floor(len * f))).sort((a, b) => a - b)[2];
    let last = -1;
    for (let i = 0; i < max; i++) if (at(i) < inner * 0.6) last = i;
    if (last < 0 || last >= max - 2) return 0;
    let dark = 0;
    for (let i = 0; i <= last; i++) if (at(i) < inner * 0.45) dark++;
    return dark > (last + 1) * 0.3 ? (last + 1) / len + 0.004 : 0;
  };
  return { left: side(true, false), right: side(true, true), top: side(false, false), bottom: side(false, true) };
}

/** Mede o filme. img = {data, width, height} já recortado. */
export function analyze(img, vignette = 0, slide = false) {
  const T = tableFor(slide), dir = slide ? -1 : 1;
  const { data, width: w, height: h } = img;
  const m = darkMargins(img), edge = (n, f) => Math.round(n * (f + 0.04));
  const x0 = edge(w, m.left), x1 = w - edge(w, m.right), y0 = edge(h, m.top), y1 = h - edge(h, m.bottom);
  const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 60000)));
  const vig = vignetteSteps(vignette);
  const cap = Math.ceil((w / step + 1)) * Math.ceil((h / step + 1));
  const S = [new Float32Array(cap), new Float32Array(cap), new Float32Array(cap)];
  const H = [new Uint32Array(STEPS), new Uint32Array(STEPS), new Uint32Array(STEPS)];
  let n = 0;
  for (let y = y0; y < y1; y += step) {
    const ny = (y / h) * 2 - 1;
    for (let x = x0; x < x1; x += step) {
      const nx = (x / w) * 2 - 1;
      const off = (dir * vig * (nx * nx + ny * ny)) / 2;
      const i = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        const d = clamp(T[data[i + c]] - off, 0, STEPS - 1);
        S[c][n] = d;
        H[c][d | 0]++;
      }
      n++;
    }
  }
  if (!n) n = 1;
  const lo = [], hi = [];
  for (let c = 0; c < 3; c++) {
    lo[c] = percentile(H[c], n, 0.004);
    hi[c] = percentile(H[c], n, slide ? 0.98 : 0.996);
  }

  // Filme colorido: a relação entre os canais muda de um ponto a outro.
  // Preto e branco: os três canais andam juntos, mesmo com luz colorida.
  const range = lo.map((l, c) => Math.max(hi[c] - l, 0.12 * TO_STEP));
  let sum = 0;
  for (let k = 0; k < n; k++) {
    const r = (S[0][k] - lo[0]) / range[0];
    const g = (S[1][k] - lo[1]) / range[1];
    const b = (S[2][k] - lo[2]) / range[2];
    sum += Math.max(r, g, b) - Math.min(r, g, b);
  }
  const chroma = sum / n;

  // Desvio médio dos tons quase neutros (cinza-mundo restrito)
  const cast = [0, 0, 0];
  let wsum = 0;
  for (let k = 0; k < n; k++) {
    const v = [0, 1, 2].map((c) => (S[c][k] - lo[c]) / range[c]);
    const m = (v[0] + v[1] + v[2]) / 3;
    const ch = Math.max(...v) - Math.min(...v);
    const wt = Math.max(0, 1 - ch / 0.3) * clamp(4 * m * (1 - m), 0, 1);
    for (let c = 0; c < 3; c++) cast[c] += wt * (v[c] - m);
    wsum += wt;
  }
  if (wsum > n * 0.02) for (let c = 0; c < 3; c++) cast[c] /= wsum;
  else cast.fill(0);

  const lum = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    lum[k] = 0.3 * ((S[0][k] - lo[0]) / range[0]) + 0.5 * ((S[1][k] - lo[1]) / range[1])
      + 0.2 * ((S[2][k] - lo[2]) / range[2]);
  }
  lum.sort();
  return { lo, range, cast, chroma, median: clamp(lum[n >> 1], 0.05, 0.95), isColor: chroma > 0.075 };
}

const isColor = (a, p) => (p.film === 'auto' ? a.isColor : p.film !== 'bw');

/** Três tabelas: densidade medida -> valor final de 0 a 255. */
function buildCurves(a, p) {
  const color = isColor(a, p);
  const mean = (a.range[0] + a.range[1] + a.range[2]) / 3;
  const target = 0.46, contrast = p.film === 'slide' ? Math.max(-1, p.contrast - 0.2) : p.contrast;
  // exposição automática: aproxima o tom médio do cinza médio, sem clarear cenas noturnas à força
  let g = clamp((Math.log(target) / Math.log(a.median)) ** 0.6, 0.65, 1.6);
  g = g * 2 ** -p.brightness;
  const user = [p.warmth * 0.12 + p.tint * 0.05, -p.tint * 0.09, -p.warmth * 0.12 + p.tint * 0.05];
  return [0, 1, 2].map((c) => {
    const lut = new Float32Array(STEPS);
    const range = color ? mean + (a.range[c] - mean) * p.auto : a.range[c];
    const cast = color ? -a.cast[c] * 0.8 * p.auto : 0;
    const shift = color ? user[c] + (p.neutral ? p.neutral[c] : 0) : 0;
    for (let i = 0; i < STEPS; i++) {
      let n = clamp((i - a.lo[c]) / range, 0, 1);
      n = clamp(n + cast * 4 * n * (1 - n) + shift, 0, 1) ** g;
      const s = n * n * (3 - 2 * n);
      n = contrast >= 0 ? n + (s - n) * contrast * 1.4 : 0.5 + (n - 0.5) * (1 + contrast * 0.6);
      lut[i] = clamp(n, 0, 1) * 255;
    }
    return lut;
  });
}

/** Revela img e devolve RGBA do mesmo tamanho. */
export function develop(img, a, p, out = new Uint8ClampedArray(img.width * img.height * 4)) {
  const { data, width: w, height: h } = img;
  const [R, G, B] = buildCurves(a, p);
  const color = isColor(a, p);
  const sat = p.saturation;
  const vig = vignetteSteps(p.vignette);
  const last = STEPS - 1, T = tableFor(p.film === 'slide'), dir = p.film === 'slide' ? -1 : 1;
  for (let y = 0; y < h; y++) {
    const ny = (y / h) * 2 - 1;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      let off = 0;
      if (vig) {
        const nx = (x / w) * 2 - 1;
        off = (dir * vig * (nx * nx + ny * ny)) / 2;
      }
      const dr = T[data[i]] - off, dg = T[data[i + 1]] - off, db = T[data[i + 2]] - off;
      const r = R[dr < 0 ? 0 : dr > last ? last : dr | 0];
      const g = G[dg < 0 ? 0 : dg > last ? last : dg | 0];
      const b = B[db < 0 ? 0 : db > last ? last : db | 0];
      if (color) {
        const l = 0.299 * r + 0.587 * g + 0.114 * b;
        out[i] = l + (r - l) * sat;
        out[i + 1] = l + (g - l) * sat;
        out[i + 2] = l + (b - l) * sat;
      } else {
        out[i] = out[i + 1] = out[i + 2] = 0.3 * r + 0.5 * g + 0.2 * b;
      }
      out[i + 3] = 255;
    }
  }
  return out;
}

/** Desvio que torna neutro o ponto (x, y) do recorte. */
export function neutralAt(img, a, p, x, y) {
  const { data, width: w, height: h } = img;
  const rad = Math.max(2, Math.round(Math.min(w, h) * 0.008));
  const nx = (x / w) * 2 - 1, ny = (y / h) * 2 - 1;
  const slide = p.film === 'slide', T = tableFor(slide);
  const off = ((slide ? -1 : 1) * vignetteSteps(p.vignette) * (nx * nx + ny * ny)) / 2;
  const d = [0, 0, 0];
  let k = 0;
  for (let j = Math.max(0, y - rad); j <= Math.min(h - 1, y + rad); j++) {
    for (let i = Math.max(0, x - rad); i <= Math.min(w - 1, x + rad); i++) {
      for (let c = 0; c < 3; c++) d[c] += T[data[(j * w + i) * 4 + c]] - off;
      k++;
    }
  }
  const mean = (a.range[0] + a.range[1] + a.range[2]) / 3;
  const v = d.map((s, c) => {
    const n = clamp((s / k - a.lo[c]) / (mean + (a.range[c] - mean) * p.auto), 0, 1);
    return n - a.cast[c] * 0.8 * p.auto * 4 * n * (1 - n);
  });
  const m = (v[0] + v[1] + v[2]) / 3;
  return v.map((n) => clamp(m - n, -0.35, 0.35));
}
