import { DEFAULTS, analyze, develop, neutralAt } from './engine.js';
import { warp, rectToQuad, rotateQuad, mirrorQuad, isConvex, quadSize } from './geometry.js';
import { fitQuad, looksLikeSlide } from './edges.js';
import { toLog, detectFrame } from './detect.js';
import { planSize } from './upscale.js';
import { Camera, shrink, refine } from './camera.js';
import { restorePrompt } from './prompt.js';
import { Overlay } from './overlay.js';

const $ = (id) => document.getElementById(id);
const press = (el, on) => el.setAttribute('aria-pressed', String(on));
const isApple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
// Maior foto que o aparelho consegue montar na memória
const MAX_PIXELS = isApple ? 16.7e6 : (navigator.deviceMemory || 8) <= 4 ? 24e6 : 48e6;
const MAX_SOURCE = isApple ? 12.6e6 : 16.8e6;

function say(text) { $('alertText').textContent = text; if (!$('alert').open) $('alert').showModal(); }

/* ---------- Telas ---------- */
const SCREENS = ['home', 'light', 'camera', 'edit', 'result'];
let screen = 'home';
function show(name, push = true) {
  if (name === 'edit' && !photo) name = 'home';
  if (name === 'result' && !result) name = photo ? 'edit' : 'home';
  if (push && name !== screen) history.pushState({ screen: name }, '');
  screen = name;
  for (const s of SCREENS) $(s).hidden = s !== name;
  if (name === 'camera') startCamera(); else camera.stop();
  if (name === 'edit') layoutEdit();
  keepAwake(name === 'camera' || name === 'light');
}
addEventListener('popstate', (e) => { cancelJob(); if ($('geminiBox').open) $('geminiBox').close(); show(e.state?.screen || 'home', false); });
history.replaceState({ screen: 'home' }, '');

let lock = null;
async function keepAwake(on) {
  try {
    if (on) lock ||= await navigator.wakeLock?.request('screen');
    else { await lock?.release(); lock = null; }
  } catch { lock = null; }
}

$('openCamera').onclick = () => show('camera');
$('openLight').onclick = () => { show('light'); document.documentElement.requestFullscreen?.().catch(() => {}); };
$('closeLight').onclick = () => { if (document.fullscreenElement) document.exitFullscreen(); show('home'); };

/* ---------- Câmera ---------- */
const STATUS = {
  search: 'Procurando o negativo. Aproxime até ele preencher a tela.',
  dark: 'Imagem escura. Aumente o brilho da luz atrás do filme.',
  hold: 'Segure firme',
  focus: 'Ajustando o foco',
  steady: 'Fotografando, não mexa',
  ready: 'Pronto. Toque no botão para fotografar.',
};
const video = $('video'), live = $('live');
let showLive = true, busyShot = false;
let slide = false; // slide/monóculo: a imagem já é positiva
let slideChosen = false; // o usuário escolheu; o reconhecimento não mexe mais
const fresh = () => ({ ...DEFAULTS, film: slide ? 'slide' : 'auto' });
function setSlide(on) {
  slide = on;
  press($('slideMode'), on);
}
$('slideMode').onclick = () => { slideChosen = true; setSlide(!slide); drawFrame(camera.frame); };
// Durante a mira, muda só depois de várias leituras iguais, para não piscar
let votes = 0;
function voteSlide(f) {
  if (slideChosen) return;
  const im = shrink(video, 480), r = { x: f.x * im.width, y: f.y * im.height, w: f.w * im.width, h: f.h * im.height };
  votes = Math.max(-4, Math.min(4, votes + (judgeSlide(im, r) ? 1 : -1)));
  if (Math.abs(votes) >= 3) setSlide(votes > 0);
}
function judgeSlide(im, r, bars = fitQuad(im, r).bars) {
  const cut = warp(im, rectToQuad(r), 300);
  return analyze(cut).isColor && looksLikeSlide(im, r, bars);
}

const camera = new Camera(video, ({ state, frame, progress, fire }) => {
  const text = STATUS[state === 'steady' && !camera.auto ? 'ready' : state];
  if ($('camStatus').textContent !== text) $('camStatus').textContent = text;
  $('shutter').style.setProperty('--p', camera.auto ? progress : 0);
  drawFrame(frame);
  if (fire) shoot();
});

// vídeo (0..1) -> tela, considerando o corte do object-fit: cover
function videoMap() {
  const s = $('camStage'), W = s.clientWidth, H = s.clientHeight;
  const k = Math.max(W / video.videoWidth, H / video.videoHeight);
  const w = video.videoWidth * k, h = video.videoHeight * k;
  return { x: (W - w) / 2, y: (H - h) / 2, w, h, W, H };
}
const camOverlay = new Overlay($('camOverlay'), {
  rect: true,
  onChange: (p) => {
    const m = videoMap();
    camera.manual = { x: (p[0][0] - m.x) / m.w, y: (p[0][1] - m.y) / m.h, w: (p[1][0] - p[0][0]) / m.w, h: (p[3][1] - p[0][1]) / m.h };
    camera.steadySince = 0;
    placeLive(p);
  },
});
function placeLive(p) {
  Object.assign(live.style, { left: `${p[0][0]}px`, top: `${p[0][1]}px`, width: `${p[1][0] - p[0][0]}px`, height: `${p[3][1] - p[0][1]}px` });
}
function drawFrame(f) {
  $('camOverlay').style.visibility = f ? '' : 'hidden';
  live.hidden = !(f && showLive);
  if (!f) return;
  const m = videoMap();
  const p = rectToQuad({ x: m.x + f.x * m.w, y: m.y + f.y * m.h, w: f.w * m.w, h: f.h * m.h });
  const x = Math.max(0, m.x), y = Math.max(0, m.y);
  camOverlay.draw(p, { x: x + 6, y: y + 6, w: m.W - 2 * x - 12, h: m.H - 2 * y - 12 }, !!camera.manual);
  voteSlide(f);
  if (!showLive) return;
  placeLive(p);
  const cut = shrink(video, 420, f);
  live.width = cut.width; live.height = cut.height;
  live.getContext('2d').putImageData(new ImageData(develop(cut, analyze(cut, 0, slide), fresh()), cut.width, cut.height), 0, 0);
}

async function startCamera(deviceId) {
  $('camStatus').textContent = 'Abrindo a câmera';
  drawFrame(null);
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error(), { name: 'Insecure' });
    if (!(await (deviceId ? camera.nextLens() : camera.open()))) return;
    const z = camera.caps.zoom;
    $('zoomRow').hidden = !(z && z.max > z.min);
    if (z) Object.assign($('zoom'), { min: z.min, max: Math.min(z.max, z.min * 8), step: z.step || 0.1, value: camera.track.getSettings().zoom || z.min });
    $('lens').style.visibility = camera.devices.length > 1 ? '' : 'hidden';
  } catch (e) {
    console.warn(e);
    if (screen !== 'camera') return;
    show('home');
    say({
      NotAllowedError: 'O acesso à câmera foi negado. Libere a câmera para este site nas configurações do navegador, ou escolha uma foto da galeria.',
      NotFoundError: 'Nenhuma câmera foi encontrada. Você pode escolher uma foto da galeria.',
      NotReadableError: 'A câmera está em uso por outro app. Feche-o e tente de novo.',
      Insecure: 'A câmera só funciona em endereço seguro (https). Você pode escolher uma foto da galeria.',
    }[e.name] || 'Não foi possível abrir a câmera. Tente de novo ou escolha uma foto da galeria.');
  }
}

async function shoot() {
  if (busyShot || !video.videoWidth) return;
  busyShot = true;
  $('shutter').disabled = true;
  $('camStatus').textContent = 'Fotografando, não mexa';
  try {
    const { image, rect } = await camera.capture();
    if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(40);
    if (screen === 'camera') openPhoto(image, camera.manual ? rectToQuad(rect) : inspect(image, rect));
  } catch (e) {
    console.error(e);
    camera.reset();
    say('A foto não saiu. Tente de novo.');
  } finally {
    busyShot = false;
    $('shutter').disabled = false;
  }
}
$('shutter').onclick = shoot;
$('lens').onclick = () => startCamera(true);
$('zoom').oninput = (e) => { camera.zoom(+e.target.value); camera.steadySince = 0; };
$('autoShot').onclick = () => { camera.auto = !camera.auto; camera.steadySince = 0; press($('autoShot'), camera.auto); };
$('livePositive').onclick = () => { showLive = !showLive; press($('livePositive'), showLive); drawFrame(camera.frame); };
$('manualCrop').onclick = () => {
  if (camera.manual) camera.manual = null;
  else if (video.videoWidth) {
    const m = videoMap(); // começa do recorte detectado, dentro da parte visível
    const f = camera.frame, w = (m.W * 0.8) / m.w, h = (m.W * 0.8 * (2 / 3)) / m.h;
    camera.manual = f || { x: 0.5 - w / 2, y: 0.5 - h / 2, w, h };
  }
  press($('manualCrop'), !!camera.manual);
  camera.steadySince = 0;
  drawFrame(camera.frame = camera.manual);
};

/* ---------- Importar ---------- */
for (const b of document.querySelectorAll('[data-import]')) b.onclick = () => $('file').click();
$('file').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const k = Math.min(1, Math.sqrt(MAX_SOURCE / (bmp.width * bmp.height)));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    const image = ctx.getImageData(0, 0, c.width, c.height);
    slideChosen = false;
    setSlide(false);
    openPhoto(image, findQuad(c) || rectToQuad({ x: 0, y: 0, w: c.width, h: c.height }));
  } catch (err) {
    console.warn(err);
    say('Não foi possível abrir este arquivo. Use uma imagem JPG, PNG ou WebP.');
  }
};
function findQuad(canvas) {
  const f = detectFrame(toLog(shrink(canvas, 240)));
  if (!f) return null;
  const r = refine(canvas, f), W = canvas.width, H = canvas.height;
  return inspect(canvas.getContext('2d').getImageData(0, 0, W, H), { x: r.x * W, y: r.y * H, w: r.w * W, h: r.h * H });
}
// Acerta os cantos do recorte automático e reconhece slides
function inspect(image, rect) {
  const { quad, bars } = fitQuad(image, rect);
  if (!slideChosen) setSlide(judgeSlide(image, rect, bars));
  return quad;
}

/* ---------- Ajustes ---------- */
let photo = null;   // { image, canvas, quad, cut, analysis }
let params = { ...DEFAULTS };
let tab = 'color', picking = false, comparing = false;
const canvas = $('photo'), ctx = canvas.getContext('2d');

function openPhoto(image, quad) {
  const c = document.createElement('canvas');
  c.width = image.width; c.height = image.height;
  c.getContext('2d').putImageData(image, 0, 0);
  photo = { image, canvas: c, quad };
  params = fresh();
  setResult(null);
  recut();
  tab = 'color';
  syncColor();
  show('edit');
  setTab('color');
  reveal();
}

function remeasure() { photo.analysis = analyze(photo.cut, params.vignette, params.film === 'slide'); }
function recut() {
  photo.cut = warp(photo.image, photo.quad, 1100);
  remeasure();
  params.neutral = null;
}

// A foto surge do negativo, como no banho revelador
function reveal() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const top = document.createElement('canvas');
  top.width = photo.cut.width; top.height = photo.cut.height;
  top.getContext('2d').putImageData(new ImageData(photo.cut.data, top.width, top.height), 0, 0);
  top.style.cssText = `position:absolute;pointer-events:none;left:${canvas.style.left};top:${canvas.style.top};width:${canvas.style.width};height:${canvas.style.height}`;
  $('editStage').append(top);
  top.animate({ opacity: [1, 1, 0] }, { duration: 1300, easing: 'ease-in-out' }).finished.finally(() => top.remove());
}

let view = { x: 0, y: 0, k: 1 };
function layoutEdit() {
  if (!photo) return;
  const crop = tab === 'crop', s = $('editStage'), m = crop ? 22 : 10;
  const src = crop ? photo.canvas : photo.cut;
  if (canvas.width !== src.width || canvas.height !== src.height) { canvas.width = src.width; canvas.height = src.height; }
  const k = Math.min((s.clientWidth - 2 * m) / src.width, (s.clientHeight - 2 * m) / src.height);
  if (k <= 0) return;
  view = { k, x: (s.clientWidth - src.width * k) / 2, y: (s.clientHeight - src.height * k) / 2 };
  Object.assign(canvas.style, { left: `${view.x}px`, top: `${view.y}px`, width: `${src.width * k}px`, height: `${src.height * k}px` });
  $('cropOverlay').toggleAttribute('hidden', !crop);
  if (crop) drawCrop();
  paint();
}
let queued = false;
function paint() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    if (!photo) return;
    if (tab === 'crop') return ctx.drawImage(photo.canvas, 0, 0);
    const c = photo.cut;
    const px = comparing ? c.data : develop(c, photo.analysis, params);
    ctx.putImageData(new ImageData(px, c.width, c.height), 0, 0);
  });
}
const observer = new ResizeObserver(() => { if (screen === 'edit') layoutEdit(); });
observer.observe($('editStage'));

function setTab(name) {
  tab = name;
  setPicking(false);
  for (const t of ['crop', 'color', 'save']) $(`tab-${t}`).hidden = t !== name;
  for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-current', String(b.dataset.tab === name));
  $('compare').style.visibility = name === 'crop' ? 'hidden' : '';
  if (name === 'save') syncSave();
  layoutEdit();
}
for (const b of document.querySelectorAll('.tabs button')) b.onclick = () => setTab(b.dataset.tab);
$('again').onclick = () => show('camera');

const hold = (on) => { if (comparing !== on) { comparing = on; paint(); } };
$('compare').onpointerdown = () => hold(true);
for (const ev of ['pointerup', 'pointerleave', 'pointercancel', 'blur']) $('compare').addEventListener(ev, () => hold(false));
$('compare').onkeydown = (e) => { if (e.key === ' ' || e.key === 'Enter') hold(true); };
$('compare').onkeyup = () => hold(false);
$('compare').oncontextmenu = (e) => e.preventDefault();

/* Recorte */
const toScreen = (p) => [view.x + p[0] * view.k, view.y + p[1] * view.k];
const toPhoto = (p) => [(p[0] - view.x) / view.k, (p[1] - view.y) / view.k];
const cropOverlay = new Overlay($('cropOverlay'), {
  onChange: (p, phase, i) => {
    const quad = p.map(toPhoto);
    if (isConvex(quad)) photo.quad = quad;
    const loupe = $('loupe');
    loupe.hidden = i < 0 || phase === 'end';
    if (!loupe.hidden) {
      const [x, y] = quad[i], z = 46 / view.k / 2, L = loupe.width, g = loupe.getContext('2d');
      loupe.style.left = p[i][0] < 170 && p[i][1] < 170 ? 'auto' : '8px';
      loupe.style.right = loupe.style.left === 'auto' ? '8px' : 'auto';
      g.fillStyle = '#161918'; g.fillRect(0, 0, L, L);
      g.drawImage(photo.canvas, x - z, y - z, 2 * z, 2 * z, 0, 0, L, L);
      g.strokeStyle = '#ff9a5c'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(L / 2, 0); g.lineTo(L / 2, L); g.moveTo(0, L / 2); g.lineTo(L, L / 2); g.stroke();
    }
    if (phase === 'end') { recut(); setResult(null); drawCrop(); }
  },
});
function drawCrop() {
  const c = photo.canvas;
  cropOverlay.draw(photo.quad.map(toScreen), { x: view.x, y: view.y, w: c.width * view.k, h: c.height * view.k }, true);
}
function setQuad(q) { photo.quad = q; recut(); setResult(null); layoutEdit(); }
$('cropAuto').onclick = () => {
  const q = findQuad(photo.canvas);
  if (q) setQuad(q); else say('Não encontrei as bordas do fotograma. Arraste os cantos para delimitar.');
};
$('cropAll').onclick = () => setQuad(rectToQuad({ x: 0, y: 0, w: photo.canvas.width, h: photo.canvas.height }));
// O efeito só é visível na foto revelada, então volta para ela
$('rotate').onclick = () => { setQuad(rotateQuad(photo.quad)); setTab('color'); };
$('mirror').onclick = () => { setQuad(mirrorQuad(photo.quad)); setTab('color'); };

/* Cores */
const KNOBS = [
  ['auto', 'Correção automática', 0, 1], ['brightness', 'Brilho', -1, 1], ['contrast', 'Contraste', -1, 1],
  ['warmth', 'Temperatura', -1, 1], ['tint', 'Matiz', -1, 1], ['saturation', 'Saturação', 0, 2], ['vignette', 'Luz nas bordas', 0, 1],
];
let knob = KNOBS[1];
for (const k of KNOBS) {
  const b = document.createElement('button');
  b.className = 'chip'; b.textContent = k[1]; b.dataset.k = k[0];
  b.onclick = () => { knob = k; syncColor(); };
  $('knobs').append(b);
}
const seg = (id, get, set) => {
  const sync = () => { for (const b of $(id).children) press(b, b.dataset.v === String(get())); };
  for (const b of $(id).children) b.onclick = () => { set(b.dataset.v); sync(); };
  sync();
  return sync;
};
const syncFilm = seg('film', () => params.film, (v) => { params.film = v; params.neutral = null; slideChosen = v !== 'auto'; setSlide(v === 'slide'); if (photo) remeasure(); changed(); syncColor(); });
function changed() { setResult(null); paint(); }
function syncColor() {
  const bw = params.film === 'bw' || (params.film === 'auto' && photo && !photo.analysis.isColor);
  for (const b of $('knobs').children) {
    b.hidden = bw && ['auto', 'warmth', 'tint', 'saturation'].includes(b.dataset.k);
    if (b.hidden && b.dataset.k === knob[0]) knob = KNOBS[1];
  }
  for (const b of $('knobs').children) press(b, b.dataset.k === knob[0]);
  $('neutral').hidden = bw;
  const [key, name, min, max] = knob;
  $('knobName').textContent = name;
  Object.assign($('knob'), { min: min * 100, max: max * 100, step: 1, value: Math.round(params[key] * 100) });
  $('knobValue').textContent = Math.round(params[key] * 100);
  syncFilm();
}
$('knob').oninput = (e) => {
  params[knob[0]] = e.target.value / 100;
  $('knobValue').textContent = e.target.value;
  if (knob[0] === 'vignette') remeasure();
  changed();
};
$('invert').onclick = () => {
  slideChosen = true;
  setSlide(params.film !== 'slide');
  params.film = slide ? 'slide' : 'auto';
  params.neutral = null;
  remeasure(); changed(); syncColor();
};
$('resetColor').onclick = () => { params = fresh(); remeasure(); setPicking(false); syncColor(); changed(); };
function setPicking(on) {
  picking = on;
  press($('neutral'), on);
  canvas.classList.toggle('picking', on);
  $('editStatus').hidden = !on;
  $('editStatus').textContent = on ? 'Toque em algo que era branco ou cinza na cena' : '';
}
$('neutral').onclick = () => setPicking(!picking);
canvas.onclick = (e) => {
  if (!picking) return;
  const x = Math.floor(e.offsetX / view.k), y = Math.floor(e.offsetY / view.k);
  params.neutral = neutralAt(photo.cut, photo.analysis, params, x, y);
  params.warmth = params.tint = 0;
  setPicking(false);
  syncColor();
  changed();
};

/* ---------- Ampliar e gerar ---------- */
let method = 'ai', factor = 2, format = 'image/jpeg', result = null, worker = null;
const syncMethod = seg('method', () => method, (v) => { method = v; syncSave(); });
seg('factor', () => factor, (v) => { factor = +v; syncSave(); });
seg('format', () => format, (v) => { format = v; });
const num = (n) => n.toLocaleString('pt-BR');
function syncSave() {
  syncMethod();
  for (const b of $('factor').children) b.disabled = method === 'none';
  if (!photo) return;
  const s = quadSize(photo.quad);
  const p = planSize(s.width, s.height, method === 'none' ? 1 : factor, MAX_PIXELS, method === 'ai');
  const limited = method !== 'none' && p.width < s.width * factor * 0.98 ? ' (limite deste aparelho)' : '';
  $('methodNote').textContent = {
    none: 'Sem ampliar.',
    classic: 'Amplia e realça a nitidez sem criar detalhes.',
    ai: 'Reduz o grão e recria detalhes finos, que podem diferir do original. Baixa 31 MB no primeiro uso.',
  }[method] + ` Resultado: ${num(p.width)} × ${num(p.height)} px${limited}.`;
}

let settle = null; // encerra a promessa do trabalho em curso
function cancelJob() {
  settle?.(null);
  settle = null;
  worker?.terminate();
  worker = null;
  if ($('busy').open) $('busy').close();
}
$('cancel').onclick = cancelJob;
$('busy').oncancel = (e) => { e.preventDefault(); cancelJob(); };

const STAGES = { develop: 'Revelando', load: 'Baixando a IA', prepare: 'Preparando a IA', upscale: 'Ampliando', encode: 'Finalizando' };
// Gera o arquivo no worker. Devolve null se cancelar ou falhar.
function runJob(options) {
  cancelJob();
  const done = new Promise((resolve) => { settle = resolve; });
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  const bar = $('busyBar');
  let stage = '', began = 0;
  $('busyText').textContent = STAGES.develop;
  $('busyNote').textContent = '';
  bar.removeAttribute('value');
  $('busy').showModal();
  keepAwake(true);
  const fail = (msg) => {
    console.error(msg);
    cancelJob();
    say(options.method === 'ai'
      ? 'A ampliação com IA não funcionou neste aparelho. Confira a internet e tente 2×, ou use a ampliação Fiel.'
      : 'Não foi possível gerar a foto. Tente um tamanho menor.');
  };
  worker.onerror = (e) => fail(e.message);
  worker.onmessage = ({ data }) => {
    if (data.error) return fail(data.error);
    if (data.blob) {
      settle(data);
      settle = null;
      cancelJob();
      return keepAwake(false);
    }
    if (data.stage !== stage) { stage = data.stage; began = performance.now(); $('busyText').textContent = STAGES[stage]; $('busyNote').textContent = ''; }
    if (['load', 'upscale'].includes(stage)) bar.value = data.progress; else bar.removeAttribute('value');
    const t = (performance.now() - began) / 1000;
    if (stage === 'upscale' && t > 3 && data.progress > 0.02) {
      const left = (t / data.progress) * (1 - data.progress);
      $('busyNote').textContent = left > 90 ? `Faltam cerca de ${Math.round(left / 60)} min. Mantenha esta tela aberta.` : `Faltam cerca de ${Math.max(1, Math.round(left))} s.`;
    }
  };
  worker.postMessage({ src: photo.image, quad: photo.quad, params, analysis: photo.analysis, maxPixels: MAX_PIXELS, ...options });
  return done;
}
$('generate').onclick = async () => {
  const r = await runJob({ method, factor, type: format });
  if (!r) return;
  setResult(r);
  show('result');
};

/* ---------- Gemini ---------- */
// O Gemini não recebe imagem por link: a foto vai pelo menu Compartilhar,
// ou é baixada para anexar no site. O prompt vai junto e também fica copiado.
const GEMINI = 'https://gemini.google.com/app';
let parcel = null; // arquivo pronto para enviar
const canShare = (file) => !!navigator.canShare?.({ files: [file] });
function openGemini(blob, name) {
  parcel = new File([blob], name, { type: blob.type });
  const share = canShare(parcel);
  const bw = params.film === 'bw' || (params.film === 'auto' && !photo.analysis.isColor);
  $('geminiPrompt').value = restorePrompt({ slide: params.film === 'slide', bw });
  $('geminiShare').hidden = !share;
  $('geminiSite').className = share ? 'plain' : 'primary';
  $('geminiHow').textContent = share
    ? 'Toque em Enviar e escolha o Gemini na lista. Se o prompt não aparecer lá, é só colar: ele já fica copiado.'
    : 'A foto será baixada e o prompt, copiado. No Gemini, anexe a foto e cole o prompt.';
  $('geminiNote').textContent = 'A foto será enviada ao Google.';
  $('geminiBox').showModal();
  $('geminiBox').scrollTop = 0;
}
async function copyPrompt() {
  const box = $('geminiPrompt');
  try { await navigator.clipboard.writeText(box.value); return true; } catch {
    box.focus(); box.select();
    return document.execCommand('copy');
  }
}
const copied = (ok) => { $('geminiNote').textContent = ok ? 'Prompt copiado. Se precisar, cole no Gemini.' : 'Não consegui copiar o prompt. Selecione o texto acima e copie.'; };
$('geminiShare').onclick = async () => {
  copied(await copyPrompt());
  try { await navigator.share({ files: [parcel], text: $('geminiPrompt').value }); } catch (e) {
    if (e.name !== 'AbortError') $('geminiNote').textContent = 'O compartilhamento não abriu. Use Baixar foto e abrir o site.';
  }
};
$('geminiSite').onclick = () => {
  const copy = copyPrompt(), a = document.createElement('a'), url = URL.createObjectURL(parcel);
  Object.assign(a, { href: url, download: parcel.name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  window.open(GEMINI, '_blank', 'noopener');
  copy.then(copied);
};
$('geminiClose').onclick = () => $('geminiBox').close();
$('gemini').onclick = async () => {
  // sem ampliar: o Gemini trabalha melhor sobre detalhes reais
  const r = await runJob({ method: 'none', factor: 1, type: 'image/jpeg' });
  if (r && screen === 'edit') openGemini(r.blob, fileName('jpg'));
};
$('geminiResult').onclick = () => openGemini(result.blob, $('download').download);

/* ---------- Resultado ---------- */
function fileName(ext) {
  const d = new Date(), two = (n) => String(n).padStart(2, '0');
  return `revelada-${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}.${ext}`;
}
function setResult(r) {
  if (result) URL.revokeObjectURL(result.url);
  result = r && { ...r, url: URL.createObjectURL(r.blob) };
  if (!r) return;
  const ext = r.blob.type === 'image/png' ? 'png' : 'jpg';
  const name = fileName(ext);
  $('resultImage').src = result.url;
  $('resultInfo').textContent = `${num(r.width)} × ${num(r.height)} px, ${(r.blob.size / 1e6).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB, ${ext.toUpperCase()}`;
  Object.assign($('download'), { href: result.url, download: name });
  const file = new File([r.blob], name, { type: r.blob.type });
  $('share').hidden = !navigator.canShare?.({ files: [file] });
  $('share').onclick = () => navigator.share({ files: [file] }).catch(() => {});
  setZoom(false);
}
function setZoom(on) {
  const s = $('resultStage'), img = $('resultImage');
  s.classList.toggle('full', on);
  img.style.width = on ? `${result.width / devicePixelRatio}px` : '';
  $('zoomResult').textContent = on ? 'Ver inteira' : 'Ver em 100%';
  if (on) s.scrollTo((s.scrollWidth - s.clientWidth) / 2, (s.scrollHeight - s.clientHeight) / 2);
}
$('zoomResult').onclick = () => setZoom(!$('resultStage').classList.contains('full'));
$('backEdit').onclick = () => show('edit');

document.addEventListener('visibilitychange', () => {
  if (screen !== 'camera') return;
  if (document.hidden) camera.stop(); else startCamera();
});
// Versão nova chegou: recarrega se nada estiver em andamento
if (navigator.serviceWorker?.controller) navigator.serviceWorker.addEventListener('controllerchange', () => { if (screen === 'home') location.reload(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch((e) => console.warn('Sem uso offline', e));
