// Câmera: abre a lente traseira, cuida do foco e decide a hora de fotografar.
import { toLog, detectFrame, measure, motion, locate } from './detect.js';

const SMALL = 240;       // lado maior da imagem analisada
const HOLD_MS = 900;     // tempo firme e nítido antes do disparo
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const canvas2d = (w, h) => {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c.getContext('2d', { willReadFrequently: true });
};
const lerp = (a, b, k) => a + (b - a) * k;

export class Camera {
  constructor(video, onTick) {
    this.video = video;
    this.onTick = onTick;     // ({state, frame, progress})
    this.auto = true;
    this.manual = null;       // recorte definido pelo usuário, normalizado no vídeo
    this.frame = null;
    this.devices = [];
  }

  async open(deviceId) {
    this.stop();
    const turn = (this.turn = {}); // invalida aberturas anteriores ainda em curso
    const video = {
      width: { ideal: 4032 }, height: { ideal: 3024 }, frameRate: { ideal: 30 },
      ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: 'environment' } }),
    };
    const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video });
    if (this.turn !== turn) { stream.getTracks().forEach((t) => t.stop()); return false; }
    this.stream = stream;
    this.track = stream.getVideoTracks()[0];
    this.caps = this.track.getCapabilities?.() || {};
    this.video.srcObject = stream;
    await this.video.play();
    const all = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    const back = all.filter((d) => /back|rear|environment|traseira|trás/i.test(d.label));
    this.devices = back.length ? back : all;
    this.deviceId = this.track.getSettings().deviceId;
    await this.continuousFocus();
    this.reset();
    this.loop(turn);
    return true;
  }

  stop() {
    this.turn = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = this.track = null;
    this.video.srcObject = null;
  }

  reset() {
    this.prev = this.frame = null;
    this.steadySince = 0;
    this.peak = 0;
    this.lost = 0;
    this.focusedAt = performance.now();
    this.shot = false;
  }

  nextLens() {
    const i = this.devices.findIndex((d) => d.deviceId === this.deviceId);
    return this.open(this.devices[(i + 1) % this.devices.length].deviceId);
  }

  set(c) { return this.track?.applyConstraints({ advanced: [c] }).then(() => true, () => false); }
  zoom(v) { return this.set({ zoom: v }); }

  continuousFocus() {
    return this.caps.focusMode?.includes('continuous') ? this.set({ focusMode: 'continuous' }) : false;
  }

  /** Foca no centro do recorte quando o aparelho permite. */
  async focusAt(x, y) {
    this.focusedAt = performance.now();
    this.peak = 0;
    const c = {};
    if ('pointsOfInterest' in (navigator.mediaDevices.getSupportedConstraints?.() || {})) c.pointsOfInterest = [{ x, y }];
    if (this.caps.focusMode?.includes('single-shot')) c.focusMode = 'single-shot';
    else if (this.caps.focusMode?.includes('continuous')) c.focusMode = 'continuous';
    if (Object.keys(c).length) await this.set(c);
  }

  grab(max) {
    const v = this.video, k = Math.min(1, max / Math.max(v.videoWidth, v.videoHeight));
    const w = Math.round(v.videoWidth * k), h = Math.round(v.videoHeight * k);
    if (this.ctx?.canvas.width !== w || this.ctx.canvas.height !== h) this.ctx = canvas2d(w, h);
    this.ctx.drawImage(v, 0, 0, w, h);
    return this.ctx.getImageData(0, 0, w, h);
  }

  async loop(turn) {
    while (this.turn === turn) {
      if (this.video.videoWidth && !this.shot && !document.hidden) this.tick();
      await wait(110);
    }
  }

  tick() {
    const now = performance.now();
    const log = toLog(this.grab(SMALL));
    const moved = motion(this.prev, log);
    this.prev = log;

    if (this.manual) this.frame = this.manual;
    else {
      const f = detectFrame(log);
      if (f) {
        this.lost = 0;
        const p = this.frame;
        const near = p && Math.abs(p.x - f.x) + Math.abs(p.y - f.y) + Math.abs(p.w - f.w) + Math.abs(p.h - f.h) < 0.12;
        this.frame = near
          ? { x: lerp(p.x, f.x, 0.4), y: lerp(p.y, f.y, 0.4), w: lerp(p.w, f.w, 0.4), h: lerp(p.h, f.h, 0.4) }
          : f;
        if (!near) this.steadySince = 0;
      } else if (++this.lost > 4) this.frame = null;
    }

    let state = 'search', progress = 0;
    if (this.frame) {
      const m = measure(log, this.frame);
      this.peak = Math.max(this.peak * 0.985, m.sharpness);
      const sharp = m.sharpness > this.peak * 0.88;
      const still = moved < 0.018;
      if (m.contrast < 0.012) state = 'search';       // recorte vazio, só luz
      else if (m.mean < 0.12) state = 'dark';
      else if (!still) state = 'hold';
      else if (!sharp || now - this.focusedAt < 700) state = 'focus';
      else state = 'steady';

      if (state === 'steady') {
        this.steadySince ||= now;
        progress = Math.min(1, (now - this.steadySince) / HOLD_MS);
      } else this.steadySince = 0;
      // refaz o foco se a nitidez cair e ficar assim
      if (state === 'focus' && now - this.focusedAt > 2500) this.focusAt(this.frame.x + this.frame.w / 2, this.frame.y + this.frame.h / 2);
    } else this.steadySince = 0;

    const fire = this.auto && progress >= 1;
    if (fire) this.shot = true;
    this.onTick({ state, frame: this.frame, progress, fire });
  }

  /** Fotografa e devolve { image, rect } com o recorte em pixels da foto. */
  async capture() {
    this.shot = true;
    const v = this.video;
    const frame = this.frame || { x: 0.08, y: 0.2, w: 0.84, h: 0.6 };
    const manual = !!this.manual || !this.frame;
    const ctx = canvas2d(v.videoWidth, v.videoHeight);
    ctx.drawImage(v, 0, 0);
    const still = { width: v.videoWidth, height: v.videoHeight };
    let best = { ctx, view: { x: 0, y: 0, w: 1, h: 1 } };

    // Foto em resolução total do sensor, quando for maior que o vídeo
    if ('ImageCapture' in window) {
      try {
        const ic = new ImageCapture(this.track);
        const opts = (await ic.getPhotoCapabilities().catch(() => null))?.fillLightMode?.includes('off') ? { fillLightMode: 'off' } : {};
        const blob = await Promise.race([ic.takePhoto(opts), wait(5000).then(() => { throw new Error('tempo esgotado'); })]);
        const bmp = await createImageBitmap(blob);
        if (bmp.width * bmp.height > still.width * still.height * 1.1) {
          const p = canvas2d(bmp.width, bmp.height);
          p.drawImage(bmp, 0, 0);
          const view = locate(toLog(shrink(p.canvas, 200)), toLog(shrink(ctx.canvas, 200)));
          if (view.score > 0.9) best = { ctx: p, view };
        }
        bmp.close();
      } catch (e) { console.warn('Foto em alta indisponível, usando o vídeo', e); }
    }
    const { width: W, height: H } = best.ctx.canvas, q = best.view;
    let r = { x: q.x + frame.x * q.w, y: q.y + frame.y * q.h, w: frame.w * q.w, h: frame.h * q.h };
    if (!manual) r = refine(best.ctx.canvas, r);
    const x = Math.max(0, r.x), y = Math.max(0, r.y);
    const rect = { x: x * W, y: y * H, w: (Math.min(1, r.x + r.w) - x) * W, h: (Math.min(1, r.y + r.h) - y) * H };
    return { image: best.ctx.getImageData(0, 0, W, H), rect };
  }
}

export function shrink(source, max, r = { x: 0, y: 0, w: 1, h: 1 }) {
  const sw = source.videoWidth || source.width, sh = source.videoHeight || source.height;
  const W = sw * r.w, H = sh * r.h, k = Math.min(1, max / Math.max(W, H));
  const c = canvas2d(Math.max(8, Math.round(W * k)), Math.max(8, Math.round(H * k)));
  c.imageSmoothingQuality = 'high';
  c.drawImage(source, sw * r.x, sh * r.y, W, H, 0, 0, c.canvas.width, c.canvas.height);
  return c.getImageData(0, 0, c.canvas.width, c.canvas.height);
}

/** Repete a detecção com mais detalhe em volta do recorte já achado. */
export function refine(source, r) {
  const m = 0.12;
  const x = Math.max(0, r.x - r.w * m), y = Math.max(0, r.y - r.h * m);
  const a = { x, y, w: Math.min(1, r.x + r.w * (1 + m)) - x, h: Math.min(1, r.y + r.h * (1 + m)) - y };
  const f = detectFrame(toLog(shrink(source, 420, a)));
  if (!f) return r;
  const n = { x: a.x + f.x * a.w, y: a.y + f.y * a.h, w: f.w * a.w, h: f.h * a.h };
  const off = Math.max(Math.abs(n.x - r.x), Math.abs(n.w - r.w)) / r.w + Math.max(Math.abs(n.y - r.y), Math.abs(n.h - r.h)) / r.h;
  return off < 0.12 ? n : r;
}
