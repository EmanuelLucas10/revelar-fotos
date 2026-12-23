// Ajuste fino do recorte: segue bordas tortas e as tarjas pretas do filme,
// e decide se o filme é negativo ou slide.
import { isConvex } from './geometry.js';

const LINES = 48, STEPS = 120;
const FROM = -0.09, TO = 0.15; // trecho examinado em cada lado, em fração do recorte

const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];

// Reta p = a + b*t com mais pontos de acordo
function fitLine(pts, tol) {
  let best = { n: 0 };
  for (let i = 0; i < pts.length; i++) for (let j = i + 6; j < pts.length; j++) {
    const b = (pts[j][1] - pts[i][1]) / (pts[j][0] - pts[i][0]);
    if (Math.abs(b) > 0.12) continue;
    const a = pts[i][1] - b * pts[i][0];
    const inl = pts.filter((p) => Math.abs(p[1] - a - b * p[0]) < tol);
    if (inl.length > best.n) best = { n: inl.length, inl };
  }
  if (best.n < LINES * 0.5) return null;
  let st = 0, sp = 0, tt = 0, tp = 0;
  for (const [t, p] of best.inl) { st += t; sp += p; tt += t * t; tp += t * p; }
  const n = best.n, b = (n * tp - st * sp) / (n * tt - st * st || 1);
  return { a: (sp - b * st) / n, b };
}

/** rect em pixels da foto -> { quad, bars } ; bars = fração do contorno com tarja preta */
export function fitQuad(img, r) {
  const { data: d, width: W, height: H } = img;
  const lum = (x, y) => {
    let s = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const o = (Math.min(H - 1, Math.max(0, Math.round(y) + j)) * W + Math.min(W - 1, Math.max(0, Math.round(x) + i))) * 4;
      s += 0.3 * d[o] + 0.59 * d[o + 1] + 0.11 * d[o + 2];
    }
    return s / 9;
  };
  const inner = [];
  for (let j = 1; j < 20; j++) for (let i = 1; i < 20; i++) inner.push(lum(r.x + (r.w * i) / 20, r.y + (r.h * j) / 20));
  const mid = median(inner), dark = Math.min(mid * 0.42, 70);
  // Fora de um slide há luz branca; fora do fotograma de uma tira há filme alaranjado
  const isLight = (x, y) => {
    const o = (Math.min(H - 1, Math.max(0, Math.round(y))) * W + Math.min(W - 1, Math.max(0, Math.round(x)))) * 4;
    return d[o + 1] > dark * 1.8 && d[o + 2] > d[o] * 0.75;
  };
  let barLines = 0;
  // lado: 0 esquerda, 1 direita, 2 topo, 3 base ; p = profundidade a partir do lado, t = posição ao longo dele
  const at = (side, t, p) => (side === 0 ? [r.x + p * r.w, r.y + t * r.h] : side === 1 ? [r.x + (1 - p) * r.w, r.y + t * r.h]
    : side === 2 ? [r.x + t * r.w, r.y + p * r.h] : [r.x + t * r.w, r.y + (1 - p) * r.h]);
  const lines = [0, 1, 2, 3].map((side) => {
    const pts = [];
    let bars = 0;
    for (let k = 0; k < LINES; k++) {
      const t = 0.04 + (0.92 * k) / (LINES - 1), v = [];
      for (let i = 0; i <= STEPS; i++) v.push(lum(...at(side, t, FROM + ((TO - FROM) * i) / STEPS)));
      const pos = (i) => FROM + ((TO - FROM) * i) / STEPS;
      // tarja: trecho preto com luz do lado de fora e imagem do lado de dentro
      let a = v.findIndex((x) => x < dark), hit = -1;
      if (a > 2 && pos(a) > -0.045 && pos(a) < 0.07 && isLight(...at(side, t, pos(a - 3)))) {
        let b = a;
        while (b < STEPS && v[b + 1] < dark * 1.25) b++;
        if (b < STEPS - 4 && b > a) { hit = b + 1; bars++; }
      }
      if (hit < 0) {
        let g = 0;
        for (let i = 3; i <= STEPS - 3 && pos(i) < 0.06; i++) {
          if (pos(i) < -0.04) continue; // além disso já é a foto vizinha
          const s = Math.abs(v[i + 1] + v[i + 2] + v[i + 3] - v[i - 1] - v[i - 2] - v[i - 3]) * (1 - 4 * Math.abs(pos(i)));
          if (s > g) { g = s; hit = i; }
        }
        if (g < 24) continue;
      }
      pts.push([t, pos(hit)]);
    }
    if (bars > LINES * 0.5) barLines += bars / LINES;
    const l = fitLine(pts, 0.009);
    if (!l) return { a: 0, b: 0 };
    // borda curva: recua até quase nenhum ponto de fora ficar dentro do recorte
    const over = pts.map(([t, p]) => p - l.a - l.b * t).filter((e) => e < 0.035).sort((x, y) => x - y);
    return { a: l.a + Math.max(0, over[Math.floor(over.length * 0.93)]), b: l.b };
  });
  const [L, R, T, B] = lines.map((l) => ({ a: l.a + 0.006, b: l.b }));
  // cruza a reta vertical (x em função de y) com a horizontal (y em função de x), em 0..1
  const cross = (v, h) => {
    const x = (v.a + v.b * h.a) / (1 - v.b * h.b);
    return [r.x + x * r.w, r.y + (h.a + h.b * x) * r.h];
  };
  const flip = (l) => ({ a: 1 - l.a, b: -l.b });
  const quad = [cross(L, T), cross(flip(R), T), cross(flip(R), flip(B)), cross(L, flip(B))]
    .map(([x, y]) => [Math.min(W, Math.max(0, x)), Math.min(H, Math.max(0, y))]);
  const plain = [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]];
  return { quad: isConvex(quad) ? quad : plain, bars: barLines };
}

// Cor média dos pontos mais claros de um conjunto
function brightest(list) {
  list.sort((a, b) => b[0] + b[1] + b[2] - a[0] - a[1] - a[2]);
  const top = list.slice(Math.floor(list.length * 0.01), Math.max(3, Math.ceil(list.length * 0.06)));
  return [0, 1, 2].map((c) => top.reduce((s, p) => s + p[c], 0) / top.length);
}

/**
 * Slide ou negativo colorido? O negativo nunca tem borda preta e, contra luz
 * branca, até o ponto mais claro dele é alaranjado. Só vale para filme colorido.
 */
export function looksLikeSlide(img, r, bars) {
  if (bars >= 0.5) return true;
  const { data: d, width: W, height: H } = img, inside = [], around = [];
  const st = Math.max(1, Math.round(Math.max(r.w, r.h) / 90)), m = 0.25;
  for (let y = Math.max(0, r.y - r.h * m); y < Math.min(H, r.y + r.h * (1 + m)); y += st) {
    for (let x = Math.max(0, r.x - r.w * m); x < Math.min(W, r.x + r.w * (1 + m)); x += st) {
      const o = (Math.floor(y) * W + Math.floor(x)) * 4, p = [d[o], d[o + 1], d[o + 2]];
      const u = (x - r.x) / r.w, v = (y - r.y) / r.h;
      if (u > 0.05 && u < 0.95 && v > 0.05 && v < 0.95) inside.push(p);
      else if (u < -0.05 || u > 1.05 || v < -0.05 || v > 1.05) around.push(p);
    }
  }
  if (inside.length < 50 || around.length < 50) return false;
  const film = brightest(inside), light = brightest(around);
  // sem luz neutra e clara à vista não dá para julgar a cor da base
  if (Math.min(...light) < 130 || light[2] / light[0] < 0.8) return false;
  return (film[2] / film[0]) / (light[2] / light[0]) > 0.66;
}
