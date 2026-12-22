// Recorte com perspectiva. quad = [sup.esq, sup.dir, inf.dir, inf.esq] em pixels da foto.

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function quadSize(q) {
  return {
    width: Math.max(8, Math.round((dist(q[0], q[1]) + dist(q[3], q[2])) / 2)),
    height: Math.max(8, Math.round((dist(q[0], q[3]) + dist(q[1], q[2])) / 2)),
  };
}

export const rectToQuad = (r) => [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]];
export const rotateQuad = (q) => [q[3], q[0], q[1], q[2]];
export const mirrorQuad = (q) => [q[1], q[0], q[3], q[2]];

/** O quadrilátero precisa ser convexo para o recorte funcionar. */
export function isConvex(q) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    const z = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(z) < 50) return false;
    if (sign && Math.sign(z) !== sign) return false;
    sign = Math.sign(z);
  }
  return true;
}

// quadrado unitário -> quadrilátero
function homography(q) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
  const sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3;
  const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2;
  const den = dx1 * dy2 - dx2 * dy1;
  const g = (sx * dy2 - dx2 * sy) / den, h = (dx1 * sy - sx * dy1) / den;
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h];
}

/** Recorta e endireita. maxSide limita o lado maior; fits ajusta tamanho exato. */
export function warp(src, quad, maxSide = Infinity) {
  const full = quadSize(quad);
  const k = Math.min(1, maxSide / Math.max(full.width, full.height));
  const w = Math.max(8, Math.round(full.width * k)), h = Math.max(8, Math.round(full.height * k));
  const [a, b, c, d, e, f, g, hh] = homography(quad);
  const S = src.data, sw = src.width, sh = src.height;
  const out = new Uint8ClampedArray(w * h * 4);
  const ss = k < 0.75 ? Math.min(4, Math.ceil(1 / k)) : 1; // amostras por eixo ao reduzir
  const inv = 1 / (ss * ss);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, gr = 0, bl = 0;
      for (let j = 0; j < ss; j++) {
        const v = (y + (j + 0.5) / ss) / h;
        for (let i = 0; i < ss; i++) {
          const u = (x + (i + 0.5) / ss) / w;
          const z = 1 / (g * u + hh * v + 1);
          let px = (a * u + b * v + c) * z - 0.5, py = (d * u + e * v + f) * z - 0.5;
          px = px < 0 ? 0 : px > sw - 1 ? sw - 1 : px;
          py = py < 0 ? 0 : py > sh - 1 ? sh - 1 : py;
          const x0 = px | 0, y0 = py | 0;
          const fx = px - x0, fy = py - y0;
          const p0 = (y0 * sw + x0) * 4;
          const p1 = x0 < sw - 1 ? p0 + 4 : p0;
          const q0 = y0 < sh - 1 ? p0 + sw * 4 : p0;
          const q1 = q0 + p1 - p0;
          const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
          r += S[p0] * w00 + S[p1] * w10 + S[q0] * w01 + S[q1] * w11;
          gr += S[p0 + 1] * w00 + S[p1 + 1] * w10 + S[q0 + 1] * w01 + S[q1 + 1] * w11;
          bl += S[p0 + 2] * w00 + S[p1 + 2] * w10 + S[q0 + 2] * w01 + S[q1 + 2] * w11;
        }
      }
      const o = (y * w + x) * 4;
      out[o] = r * inv; out[o + 1] = gr * inv; out[o + 2] = bl * inv; out[o + 3] = 255;
    }
  }
  return { data: out, width: w, height: h };
}
