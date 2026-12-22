// Gera a foto final fora da tela principal: recorta, revela, amplia e codifica.
import { analyze, develop } from './engine.js';
import { cleanChroma } from './denoise.js';
import { warp } from './geometry.js';
import { lanczos, sharpen, planSize, upscaleAI, TILE } from './upscale.js';

const RUNTIME = new URL('../vendor/ort/', import.meta.url).href;
const MODEL = new URL('../models/realesr-general-x4v3.onnx', import.meta.url).href;
const SIZES = { wasm: 28747738, model: 2445394 };

let session = null;

async function download(url, size, onBytes) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Falha ao baixar ${url} (${res.status})`);
  const reader = res.body.getReader(), buf = new Uint8Array(size);
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (n + value.length > size) throw new Error('Arquivo da IA com tamanho inesperado');
    buf.set(value, n);
    n += value.length;
    onBytes(n);
  }
  if (n !== size) throw new Error('Download da IA incompleto');
  return buf;
}

async function openSession(progress) {
  if (session) return session;
  const total = SIZES.wasm + SIZES.model;
  const wasm = await download(`${RUNTIME}ort-wasm-simd-threaded.asyncify.wasm`, SIZES.wasm, (n) => progress('load', n / total));
  const model = await download(MODEL, SIZES.model, (n) => progress('load', (SIZES.wasm + n) / total));
  const ort = await import('../vendor/ort/ort.webgpu.min.mjs');
  ort.env.logLevel = 'error';
  ort.env.wasm.wasmBinary = wasm.buffer;
  ort.env.wasm.wasmPaths = { mjs: `${RUNTIME}ort-wasm-simd-threaded.asyncify.mjs` };
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
  progress('prepare', 0);
  const open = async (ep) => {
    const s = await ort.InferenceSession.create(model, { executionProviders: [ep] });
    const run = async (data) => {
      const t = new ort.Tensor('float32', data, [1, 3, TILE, TILE]);
      const { output } = await s.run({ input: t });
      const r = await output.getData();
      output.dispose?.();
      return r;
    };
    // confere um bloco cinza antes de confiar no backend
    const r = await run(new Float32Array(3 * TILE * TILE).fill(0.5));
    const mid = r[(TILE * 2) * TILE * 4 + TILE * 2];
    if (!(Math.abs(mid - 0.5) < 0.15)) throw new Error('Resultado inválido');
    return { run, ep };
  };
  const gpu = navigator.gpu && (await navigator.gpu.requestAdapter().catch(() => null));
  if (gpu) {
    try { return (session = await open('webgpu')); } catch (e) { console.warn('WebGPU indisponível, usando CPU', e); }
  }
  return (session = await open('wasm'));
}

const resize = (img, w, h) => (w === img.width && h === img.height ? img : lanczos(img, w, h));

async function generate({ src, quad, params, analysis, method, factor, maxPixels, type }) {
  const progress = (stage, value) => postMessage({ progress: value, stage });
  progress('develop', 0);
  const cut = warp(src, quad);
  const a = analysis || analyze(cut, params.vignette, params.film === 'slide');
  let img = { data: develop(cut, a, params), width: cut.width, height: cut.height };
  if (['color', 'slide'].includes(params.film) || (params.film === 'auto' && a.isColor)) cleanChroma(img);
  const ai = method === 'ai' && factor > 1;
  const plan = planSize(img.width, img.height, method === 'none' ? 1 : factor, maxPixels, ai);
  let engine = null;
  if (ai) {
    const s = await openSession(progress);
    engine = s.ep;
    img = await upscaleAI(resize(img, plan.inW, plan.inH), plan.scale, s.run, (v) => progress('upscale', v));
  } else {
    if (plan.width !== img.width) img = lanczos(img, plan.width, plan.height, (v) => progress('upscale', v));
    if (method === 'classic') sharpen(img, 0.7, Math.max(1, plan.scale * 0.8));
  }
  progress('encode', 1);
  const canvas = new OffscreenCanvas(img.width, img.height);
  canvas.getContext('2d').putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
  const blob = await canvas.convertToBlob({ type, quality: 0.95 });
  postMessage({ blob, width: img.width, height: img.height, engine });
}

onmessage = (e) => generate(e.data).catch((err) => {
  console.error(err);
  postMessage({ error: String(err?.message || err) });
});
