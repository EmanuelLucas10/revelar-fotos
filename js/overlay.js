// Moldura arrastável em SVG, usada na câmera (retângulo) e no recorte (quatro cantos livres).
const NS = 'http://www.w3.org/2000/svg';
const NAMES = ['superior esquerdo', 'superior direito', 'inferior direito', 'inferior esquerdo'];
const el = (tag, cls, parent) => {
  const e = document.createElementNS(NS, tag);
  if (cls) e.setAttribute('class', cls);
  parent.append(e);
  return e;
};

export class Overlay {
  /** onChange(pontos na tela, fase, canto) ; os pontos chegam e saem em pixels do SVG */
  constructor(svg, { rect = false, onChange }) {
    this.rect = rect;
    this.onChange = onChange;
    this.svg = svg;
    this.shade = el('path', 'shade', svg);
    this.shade.setAttribute('fill-rule', 'evenodd');
    this.body = el('polygon', 'body', svg);
    this.under = el('polygon', 'edge under', svg);
    this.edge = el('polygon', 'edge', svg);
    this.under.style.pointerEvents = this.edge.style.pointerEvents = 'none';
    this.grips = NAMES.map((name, i) => {
      const g = el('g', '', svg);
      g.setAttribute('tabindex', '0');
      g.setAttribute('role', 'button');
      g.setAttribute('aria-label', `Canto ${name}; use as setas para mover`);
      const hit = el('circle', 'grip', g), dot = el('circle', 'dot', g);
      hit.setAttribute('r', 26); dot.setAttribute('r', 8);
      this.drag(hit, i);
      g.addEventListener('keydown', (e) => {
        const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!d) return;
        e.preventDefault();
        const k = e.shiftKey ? 10 : 2;
        this.move(this.points, i, d[0] * k, d[1] * k);
        this.onChange(this.points, 'end', i);
      });
      return g;
    });
    this.drag(this.body, -1);
  }

  drag(target, i) {
    let from = null;
    target.addEventListener('pointerdown', (e) => {
      from = { x: e.clientX, y: e.clientY, p: this.points.map((q) => [...q]) };
      target.setPointerCapture(e.pointerId);
      this.onChange(this.points, 'start', i);
    });
    target.addEventListener('pointermove', (e) => {
      if (!from) return;
      this.move(from.p, i, e.clientX - from.x, e.clientY - from.y);
      this.onChange(this.points, 'move', i);
    });
    const end = () => { if (from) { from = null; this.onChange(this.points, 'end', i); } };
    target.addEventListener('pointerup', end);
    target.addEventListener('pointercancel', end);
  }

  move(p, i, dx, dy) {
    const b = this.bounds, lim = (v, a, z) => Math.max(a, Math.min(z, v));
    const n = p.map((q) => [...q]);
    if (i < 0) {
      const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
      dx = lim(dx, b.x - Math.min(...xs), b.x + b.w - Math.max(...xs));
      dy = lim(dy, b.y - Math.min(...ys), b.y + b.h - Math.max(...ys));
      n.forEach((q) => { q[0] += dx; q[1] += dy; });
    } else {
      n[i] = [lim(p[i][0] + dx, b.x, b.x + b.w), lim(p[i][1] + dy, b.y, b.y + b.h)];
      if (this.rect) {
        const o = p[(i + 2) % 4], s = 60;
        n[i][0] = p[i][0] < o[0] ? Math.min(n[i][0], o[0] - s) : Math.max(n[i][0], o[0] + s);
        n[i][1] = p[i][1] < o[1] ? Math.min(n[i][1], o[1] - s) : Math.max(n[i][1], o[1] + s);
        const v = i % 2 ? [(i + 3) % 4, (i + 1) % 4] : [(i + 1) % 4, (i + 3) % 4]; // vizinhos: mesma linha, mesma coluna
        n[v[0]][1] = n[i][1];
        n[v[1]][0] = n[i][0];
      }
    }
    this.draw(n, this.bounds, this.editable);
  }

  draw(points, bounds, editable) {
    this.points = points; this.bounds = bounds; this.editable = editable;
    const s = points.map((p) => p.map((v) => v.toFixed(1)).join()).join(' ');
    for (const e of [this.body, this.under, this.edge]) e.setAttribute('points', s);
    this.shade.setAttribute('d', `M-9 -9H9999V9999H-9ZM${s.split(' ').join('L')}Z`);
    this.body.style.display = editable ? '' : 'none';
    this.grips.forEach((g, i) => {
      g.style.display = editable ? '' : 'none';
      g.setAttribute('transform', `translate(${points[i][0]} ${points[i][1]})`);
    });
  }
}
