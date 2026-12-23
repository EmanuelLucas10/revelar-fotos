// node tests/engine.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyze, darkMargins, develop, neutralAt, DEFAULTS } from '../js/engine.js';
import { cleanChroma } from '../js/denoise.js';
import { fitQuad, looksLikeSlide } from '../js/edges.js';
import { detectFrame, toLog } from '../js/detect.js';
import { quadSize, rectToQuad, rotateQuad, mirrorQuad, warp, isConvex } from '../js/geometry.js';
import { lanczos, planSize, upscaleAI, TILE } from '../js/upscale.js';

const image = (w, h, f) => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set([...f(x, y), 255], (y * w + x) * 4);
  return { data, width: w, height: h };
};
const enc = (t) => 255 * (t <= 0.0031308 ? t * 12.92 : 1.055 * t ** (1 / 2.4) - 0.055);
// negativo simulado: densidade cresce com a luz da cena, mais a máscara do filme
const film = (rgb, base = [0.2, 0.55, 0.9], g = [0.52, 0.6, 0.66]) =>
  rgb.map((v, c) => enc(10 ** -(base[c] + g[c] * (Math.log10(v + 0.004) + 2.4))));
const PATCH = [[1, 1, 1], [0.5, 0.5, 0.5], [0.2, 0.2, 0.2], [0.05, 0.05, 0.05], [0, 0, 0], [0.6, 0.1, 0.1], [0.1, 0.5, 0.1], [0.1, 0.15, 0.6]];
const chart = (mono) => image(320, 200, (x) => {
  const p = PATCH[Math.min(7, Math.floor(x / 40))];
  return mono ? film(p.map(() => (p[0] + p[1] + p[2]) / 3), [0.1, 0.1, 0.1], [0.5, 0.5, 0.5]) : film(p);
});
const px = (d, w, x, y) => [...d.slice((y * w + x) * 4, (y * w + x) * 4 + 3)];

test('negativo colorido: inverte, tira a máscara e mantém os matizes', () => {
  const im = chart(false), a = analyze(im), o = develop(im, a, DEFAULTS);
  assert.ok(a.isColor);
  const p = PATCH.map((_, i) => px(o, 320, i * 40 + 20, 100));
  const lum = p.map((v) => v[0] + v[1] + v[2]);
  assert.ok(lum[0] > lum[1] && lum[1] > lum[2] && lum[2] > lum[3] && lum[3] > lum[4], 'ordem dos cinzas');
  for (let i = 0; i < 5; i++) assert.ok(Math.max(...p[i]) - Math.min(...p[i]) < 40, `cinza ${i}: ${p[i]}`);
  assert.equal(p[5].indexOf(Math.max(...p[5])), 0);
  assert.equal(p[6].indexOf(Math.max(...p[6])), 1);
  assert.equal(p[7].indexOf(Math.max(...p[7])), 2);
});
test('preto e branco é reconhecido e sai neutro', () => {
  const im = chart(true), a = analyze(im);
  assert.equal(a.isColor, false);
  const v = px(develop(im, a, DEFAULTS), 320, 60, 50);
  assert.ok(v[0] === v[1] && v[1] === v[2]);
});
test('ponto neutro zera o desvio de cor', () => {
  const im = chart(false), a = analyze(im);
  const p = { ...DEFAULTS, neutral: neutralAt(im, a, DEFAULTS, 100, 100) };
  const v = px(develop(im, a, p), 320, 100, 100);
  assert.ok(Math.max(...v) - Math.min(...v) <= 3, String(v));
});
test('encontra o fotograma', () => {
  const im = image(240, 180, (x, y) => {
    if (y < 25 || y > 155) return [240, 240, 235];
    if (x >= 45 && x < 195 && y >= 40 && y < 140) return film([0.3 + 0.2 * Math.sin(x / 9), 0.3, 0.2 + 0.1 * Math.cos(y / 7)]);
    return film([0, 0, 0]);
  });
  const r = detectFrame(toLog(im));
  assert.ok(r);
  for (const [v, e] of [[r.x * 240, 45], [r.y * 180, 40], [r.w * 240, 150], [r.h * 180, 100]]) assert.ok(Math.abs(v - e) < 6, `${v} ~ ${e}`);
});
test('luz sem filme não dispara detecção', () => {
  assert.equal(detectFrame(toLog(image(240, 180, (x, y) => [235 - x / 20, 235 - y / 20, 230]))), null);
});
test('recorte, giro e espelho', () => {
  const im = image(40, 30, (x, y) => [x * 5, y * 5, 0]), q = rectToQuad({ x: 10, y: 5, w: 20, h: 10 });
  assert.deepEqual(px(warp(im, q).data, 20, 0, 0), [50, 25, 0]);
  assert.deepEqual(px(warp(im, mirrorQuad(q)).data, 20, 0, 0), [145, 25, 0]);
  assert.deepEqual(quadSize(rotateQuad(q)), { width: 10, height: 20 });
  assert.deepEqual(px(warp(im, rotateQuad(q)).data, 10, 0, 0), [50, 70, 0]);
  assert.equal(isConvex([[0, 0], [100, 100], [100, 0], [0, 100]]), false);
});
test('ampliação: sem emendas e dentro do limite', async () => {
  const im = image(200, 150, (x, y) => [x, y, (x * y) % 200]);
  const nearest = (a) => {
    const n = TILE * 4, o = new Float32Array(3 * n * n);
    for (let c = 0; c < 3; c++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) o[(c * n + y) * n + x] = a[(c * TILE + (y >> 2)) * TILE + (x >> 2)];
    return o;
  };
  for (const s of [2, 4]) {
    const u = await upscaleAI(im, s, nearest);
    for (const [x, y] of [[0, 0], [127, 5], [128, 128], [199, 149]]) assert.deepEqual(px(u.data, 200 * s, x * s, y * s), px(im.data, 200, x, y));
  }
  const flat = lanczos(image(30, 20, () => [90, 120, 200]), 90, 60);
  assert.deepEqual(px(flat.data, 90, 0, 0), [90, 120, 200]);
  for (const ai of [true, false]) { const p = planSize(3000, 2000, 4, 16e6, ai); assert.ok(p.width * p.height <= 16e6); }
});
test('ruído de cor cai e a borda fica', () => {
  let s = 1; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647 - 0.5) * 50;
  const im = image(120, 300, (x) => { const n = rnd(); return x < 60 ? [180 + n, 60, 60 - n] : [60 + n, 90, 190 - n]; });
  const dev = (d) => { let t = 0; for (let y = 50; y < 250; y++) t += Math.abs(d[(y * 120 + 20) * 4] - d[(y * 120 + 20) * 4 + 1] - 120); return t / 200; };
  const before = dev(im.data); cleanChroma(im);
  assert.ok(dev(im.data) < before * 0.5);
  assert.ok(px(im.data, 120, 50, 150)[0] > 140 && px(im.data, 120, 70, 150)[2] > 140);
});
test('slide desbotado: não inverte e recupera o neutro, mesmo com tarja preta', () => {
  const im = image(320, 200, (x) => (x > 300 ? [8, 6, 9] : PATCH[Math.min(7, Math.floor(x / 38))].map((v, c) => 30 + [190, 140, 90][c] * v ** 0.45)));
  const m = darkMargins(im);
  assert.ok(Math.abs(m.right - 19 / 320) < 0.02 && !m.left && !m.top && !m.bottom, JSON.stringify(m));
  const p = { ...DEFAULTS, film: 'slide' }, o = develop(im, analyze(im, 0, true), p);
  const v = [0, 1, 2, 3, 4].map((i) => px(o, 320, i * 38 + 19, 100));
  for (let i = 0; i < 4; i++) assert.ok(v[i][1] > v[i + 1][1], 'ordem');
  for (const g of v) assert.ok(Math.max(...g) - Math.min(...g) < 40, String(g));
  assert.equal(px(o, 320, 5 * 38 + 19, 100).indexOf(Math.max(...px(o, 320, 5 * 38 + 19, 100))), 0);
});
const strip = (slide) => image(480, 360, (x, y) => {
  const tilt = (y - 180) * 0.03, u = x - 120 - tilt, v = y - 90;
  if (slide) {
    if (u < 0 || u > 250 || v < 0 || v > 180) return [225, 226, 230];
    if (u < 8 || u > 238) return [14, 10, 16];
    return [150 + 40 * Math.sin(u / 15), 110 + 40 * Math.cos(v / 12), 100 + 30 * Math.sin(v / 20)];
  }
  if (v < -30 || v > 210) return [240, 240, 235];
  const n = ((x - 120) % 260 + 260) % 260; // fotogramas vizinhos, separados por 10 px
  if (v < 0 || v > 180 || n > 250) return film([0, 0, 0]);
  return film([0.4 + 0.3 * Math.sin(n / 15), 0.3 + 0.2 * Math.cos(v / 12), 0.3]);
});
test('separa slide de negativo e segue a borda torta', () => {
  const s = strip(true), rs = { x: 122, y: 91, w: 246, h: 178 }, a = fitQuad(s, rs);
  assert.ok(looksLikeSlide(s, rs, a.bars));
  assert.ok(Math.abs(a.quad[0][0] - 125.5) < 4 && Math.abs(a.quad[3][0] - 131) < 4, String(a.quad));
  const n = strip(false), rn = { x: 122, y: 92, w: 246, h: 176 }, b = fitQuad(n, rn);
  assert.equal(looksLikeSlide(n, rn, b.bars), false);
  assert.ok(Math.abs(b.quad[0][0] - 121) < 4 && Math.abs(b.quad[1][0] - 369) < 4, String(b.quad));
});
