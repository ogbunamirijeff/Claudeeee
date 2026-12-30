/** North-up corner map: a pre-rendered city sheet, panned under a heading arrow. */
import type { City, Pt } from './data';
import type { Network } from './network';

const SCALE = 0.5; // sheet pixels per metre
const SPAN = 720; // metres across the visible window

export class Minimap {
  private readonly sheet = document.createElement('canvas');
  private readonly g: CanvasRenderingContext2D;
  private readonly px: number;
  private readonly ox: number;
  private readonly oz: number;

  constructor(canvas: HTMLCanvasElement, city: City, net: Network) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.px = 216 * dpr;
    canvas.width = canvas.height = this.px;
    this.g = canvas.getContext('2d')!;
    const b = city.bounds;
    this.ox = b.x0;
    this.oz = b.z0;
    this.sheet.width = Math.ceil((b.x1 - b.x0) * SCALE);
    this.sheet.height = Math.ceil((b.z1 - b.z0) * SCALE);
    const g = this.sheet.getContext('2d', { alpha: false })!;
    g.fillStyle = '#33352f';
    g.fillRect(0, 0, this.sheet.width, this.sheet.height);
    const path = (pts: Pt[], close = false) => {
      pts.forEach(([x, z], i) =>
        i
          ? g.lineTo((x - b.x0) * SCALE, (z - b.z0) * SCALE)
          : g.moveTo((x - b.x0) * SCALE, (z - b.z0) * SCALE),
      );
      if (close) g.closePath();
    };
    const fill = (rings: Pt[][], c: string) => {
      g.fillStyle = c;
      g.beginPath();
      for (const r of rings) path(r, true);
      g.fill('evenodd');
    };
    for (const a of city.areas) if (a.park || a.kind === 'wood') fill(a.rings, '#46583a');
    for (const x of city.buildings) fill([x.ring], x.h > 60 ? '#6d685e' : '#46463f');
    for (const w of city.water) if (w.kind !== 'pool') fill(w.rings, '#5fa8b8');
    g.lineCap = g.lineJoin = 'round';
    const lines = (ok: (c: string) => boolean, c: string, w: (r: { w: number }) => number) => {
      g.strokeStyle = c;
      for (const r of net.roads) {
        if (!ok(r.c)) continue;
        g.lineWidth = w(r);
        g.beginPath();
        path(r.p.map(([x, z]): Pt => [x / 10, z / 10]));
        g.stroke();
      }
    };
    lines(
      (c) => c === 'path' || c === 'service',
      '#5b5a51',
      () => 0.8,
    );
    lines(
      (c) => /residential|unclassified|tertiary/.test(c),
      '#8b877a',
      (r) => r.w * SCALE * 0.62,
    );
    lines(
      (c) => /secondary|primary|trunk|link/.test(c),
      '#b5ae9d',
      (r) => r.w * SCALE * 0.75,
    );
    lines(
      (c) => c === 'motorway',
      '#cfc6b2',
      (r) => r.w * SCALE * 0.9,
    );
    lines(
      (c) => c === 'cycleway',
      '#33352f',
      () => 5,
    );
    lines(
      (c) => c === 'cycleway',
      '#ffb02e',
      () => 3,
    );
  }

  draw(x: number, z: number, heading: number) {
    const { g, px } = this;
    const view = SPAN * SCALE;
    g.fillStyle = '#26271f';
    g.fillRect(0, 0, px, px);
    g.drawImage(
      this.sheet,
      (x - this.ox) * SCALE - view / 2,
      (z - this.oz) * SCALE - view / 2,
      view,
      view,
      0,
      0,
      px,
      px,
    );
    const c = px / 2;
    const u = px / 216;
    g.save();
    g.translate(c, c);
    g.rotate(heading);
    const cone = g.createRadialGradient(0, 0, 0, 0, 0, 58 * u);
    cone.addColorStop(0, 'rgba(255,255,255,.42)');
    cone.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = cone;
    g.beginPath();
    g.moveTo(0, 0);
    g.arc(0, 0, 58 * u, -Math.PI / 2 - 0.5, -Math.PI / 2 + 0.5);
    g.fill();
    g.beginPath();
    g.moveTo(0, -10 * u);
    g.lineTo(7 * u, 8 * u);
    g.lineTo(0, 4.5 * u);
    g.lineTo(-7 * u, 8 * u);
    g.closePath();
    g.fillStyle = '#fff';
    g.strokeStyle = '#8d2f12';
    g.lineWidth = 2 * u;
    g.stroke();
    g.fill();
    g.restore();
    g.fillStyle = 'rgba(24,27,26,.7)';
    g.beginPath();
    g.arc(px - 16 * u, 16 * u, 10 * u, 0, 7);
    g.fill();
    g.fillStyle = '#fff';
    g.font = `600 ${14 * u}px "Barlow Condensed", sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('N', px - 16 * u, 16.5 * u);
  }
}
