// Ruído de cor: a máscara laranja deixa o canal azul fraco e granulado.
// Suaviza só a cor, guiada pela luminância (filtro guiado), sem tocar na nitidez.

// Média em janela (2r+1)² com bordas repetidas; escreve em out
function box(src, w, h, r, tmp, out) {
  const n = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let s = src[o] * r;
    for (let x = 0; x <= r; x++) s += src[o + Math.min(x, w - 1)];
    for (let x = 0; x < w; x++) {
      tmp[o + x] = s * n;
      s += src[o + Math.min(w - 1, x + r + 1)] - src[o + Math.max(0, x - r)];
    }
  }
  const col = new Float64Array(w);
  for (let y = -r; y <= r; y++) {
    const o = Math.min(h - 1, Math.max(0, y)) * w;
    for (let x = 0; x < w; x++) col[x] += tmp[o + x];
  }
  for (let y = 0; y < h; y++) {
    const o = y * w, a = Math.min(h - 1, y + r + 1) * w, b = Math.max(0, y - r) * w;
    for (let x = 0; x < w; x++) { out[o + x] = col[x] * n; col[x] += tmp[a + x] - tmp[b + x]; }
  }
  return out;
}

/** Altera img no lugar. Trabalha em faixas para caber na memória do celular. */
export function cleanChroma(img, r = Math.max(3, Math.round(Math.min(img.width, img.height) / 220)), eps = 150) {
  const { data: d, width: w, height: h } = img;
  const pad = 2 * r + 1, band = Math.max(128, 4 * pad), N = w * (band + 2 * pad);
  const F = () => new Float32Array(N);
  const L = F(), C = F(), mL = F(), mC = F(), A = F(), B = F(), v = F(), t = F();
  const src = d.slice();
  for (let y0 = 0; y0 < h; y0 += band) {
    const top = Math.max(0, y0 - pad), end = Math.min(h, y0 + band), bh = Math.min(h, end + pad) - top, n = w * bh;
    const at = top * w * 4;
    for (let i = 0; i < n; i++) L[i] = 0.299 * src[at + i * 4] + 0.587 * src[at + i * 4 + 1] + 0.114 * src[at + i * 4 + 2];
    box(L, w, bh, r, t, mL);
    for (let i = 0; i < n; i++) A[i] = L[i] * L[i];
    box(A, w, bh, r, t, v);
    for (let i = 0; i < n; i++) v[i] = Math.max(0, v[i] - mL[i] * mL[i]) + eps;
    const out = [];
    for (const ch of [0, 2]) { // R-L e B-L
      for (let i = 0; i < n; i++) { C[i] = src[at + i * 4 + ch] - L[i]; A[i] = C[i] * L[i]; }
      box(C, w, bh, r, t, mC);
      box(A, w, bh, r, t, B);
      for (let i = 0; i < n; i++) { A[i] = (B[i] - mL[i] * mC[i]) / v[i]; B[i] = mC[i] - A[i] * mL[i]; }
      const q = new Float32Array(n);
      box(A, w, bh, r, t, mC);
      for (let i = 0; i < n; i++) q[i] = mC[i] * L[i];
      box(B, w, bh, r, t, mC);
      for (let i = 0; i < n; i++) q[i] += mC[i];
      out.push(q);
    }
    for (let i = (y0 - top) * w; i < (end - top) * w; i++) {
      const o = at + i * 4, l = L[i], cr = out[0][i], cb = out[1][i];
      d[o] = l + cr;
      d[o + 2] = l + cb;
      d[o + 1] = l - (0.299 * cr + 0.114 * cb) / 0.587;
    }
  }
  return img;
}
