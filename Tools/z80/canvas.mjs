// A small 2D canvas in plain JavaScript, so web/game.js can draw without a browser (screens of 256x212, no smoothing).
// Only what game.js uses. Pixels are RGBA bytes.
import fs from 'node:fs';
import zlib from 'node:zlib';

const pngs = new Map();
export const pngSize = (f) => { const h = Buffer.alloc(24), d = fs.openSync(f); fs.readSync(d, h, 0, 24, 0); fs.closeSync(d); return [h.readUInt32BE(16), h.readUInt32BE(20)]; };
export function readPng(f) {                     // 8 bits RGBA, as all our pictures are
  if (pngs.has(f)) return pngs.get(f);
  const b = fs.readFileSync(f), w = b.readUInt32BE(16), h = b.readUInt32BE(20), idat = [];
  if (b[24] !== 8 || b[25] !== 6 || b[28]) throw new Error('not an 8-bit RGBA picture: ' + f);
  for (let p = 8; p < b.length;) { const n = b.readUInt32BE(p); if (b.toString('latin1', p + 4, p + 8) === 'IDAT') idat.push(b.subarray(p + 8, p + 8 + n)); p += n + 12; }
  const raw = zlib.inflateSync(Buffer.concat(idat)), data = new Uint8ClampedArray(w * h * 4), row = w * 4;
  for (let y = 0, p = 0; y < h; y++) {
    const type = raw[p++];
    for (let i = 0; i < row; i++) {
      const at = y * row + i, a = i > 3 ? data[at - 4] : 0, u = y ? data[at - row] : 0, c = i > 3 && y ? data[at - row - 4] : 0;
      let v = raw[p++];
      if (type === 1) v += a; else if (type === 2) v += u; else if (type === 3) v += (a + u) >> 1;
      else if (type === 4) { const q = a + u - c, pa = Math.abs(q - a), pb = Math.abs(q - u), pc = Math.abs(q - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? u : c; }
      data[at] = v & 255;
    }
  }
  const out = { width: w, height: h, data }; pngs.set(f, out); return out;
}

function colour(s) {
  if (typeof s !== 'string') return [0, 0, 0, 1];
  if (s[0] === '#') { const h = s.length < 6 ? [...s.slice(1)].map((c) => c + c).join('') : s.slice(1); return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), h.length > 6 ? parseInt(h.slice(6, 8), 16) / 255 : 1]; }
  const m = s.match(/[\d.]+/g); if (/^rgb/.test(s) && m) return [+m[0], +m[1], +m[2], m[3] == null ? 1 : +m[3]];
  throw new Error('unknown colour ' + s);
}

export class Canvas {
  constructor(w = 0, h = 0, scale = 1) { this.scaled = scale; this._w = w; this._h = h; this.data = new Uint8ClampedArray(w * h * 4); this.style = {}; this.classList = { add() {}, remove() {} }; }
  get width() { return this._w; } set width(v) { this._w = v; this.data = new Uint8ClampedArray(this._w * this._h * 4); this.ctx?.reset(); }
  get height() { return this._h; } set height(v) { this._h = v; this.data = new Uint8ClampedArray(this._w * this._h * 4); this.ctx?.reset(); }
  addEventListener() {} blur() {}
  getContext() { return (this.ctx ||= new Context(this)); }
}

class Context {
  constructor(c) { this.canvas = c; this.reset(); }
  reset() { Object.assign(this, { m: [1, 0, 0, 1, 0, 0], mask: null, fillStyle: '#000', strokeStyle: '#000', globalAlpha: 1, globalCompositeOperation: 'source-over', filter: 'none', font: '', lineWidth: 1, textAlign: 'left', textBaseline: 'top' }); this.stack = []; this.path = []; this.log = null; }
  save() { this.stack.push(['m', 'mask', 'fillStyle', 'strokeStyle', 'globalAlpha', 'globalCompositeOperation', 'filter', 'font', 'lineWidth', 'textAlign', 'textBaseline'].map((k) => [k, k === 'm' ? [...this.m] : this[k]])); }
  restore() { for (const [k, v] of this.stack.pop() || []) this[k] = v; }
  transform(a, b, c, d, e, f) { const m = this.m; this.m = [m[0] * a + m[2] * b, m[1] * a + m[3] * b, m[0] * c + m[2] * d, m[1] * c + m[3] * d, m[0] * e + m[2] * f + m[4], m[1] * e + m[3] * f + m[5]]; }
  setTransform(...a) { this.m = [1, 0, 0, 1, 0, 0]; this.transform(...a); }
  translate(x, y) { this.transform(1, 0, 0, 1, x, y); }
  scale(x, y) { this.transform(x / this.canvas.scaled, 0, 0, y / this.canvas.scaled, 0, 0); }        // the big canvas is drawn at its real size
  to(x, y) { const m = this.m; return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]; }
  measureText(t) { return { width: String(t).length * 8 }; }
  fillText() {} strokeText() {}
  beginPath() { this.path = []; } closePath() {}
  moveTo(x, y) { this.path.push([this.to(x, y)]); } lineTo(x, y) { this.path.at(-1).push(this.to(x, y)); }
  rect(x, y, w, h) { this.path.push([this.to(x, y), this.to(x + w, y), this.to(x + w, y + h), this.to(x, y + h)]); }
  arc(x, y, r, a, b) { this.path.push(Array.from({ length: 33 }, (_, i) => this.to(x + r * Math.cos(a + (b - a) * i / 32), y + r * Math.sin(a + (b - a) * i / 32)))); }
  covered(paths) {                               // which pixel centres lie inside
    const { _w: W, _h: H } = this.canvas, out = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      const cy = y + 0.5, xs = [];
      for (const p of paths) for (let i = 0; i < p.length; i++) { const [x0, y0] = p[i], [x1, y1] = p[(i + 1) % p.length]; if (y0 <= cy !== y1 <= cy) xs.push([x0 + (cy - y0) * (x1 - x0) / (y1 - y0), y1 > y0 ? 1 : -1]); }
      xs.sort((a, b) => a[0] - b[0]); let n = 0;
      for (let i = 0; i < xs.length; i++) { n += xs[i][1]; if (n) for (let x = Math.max(0, Math.ceil(xs[i][0] - 0.5)); x < W && x + 0.5 < xs[i + 1][0]; x++) out[y * W + x] = 1; }
    }
    return out;
  }
  clip() { const c = this.covered(this.path), old = this.mask; if (old) for (let i = 0; i < c.length; i++) c[i] &= old[i]; this.mask = c; }
  fill() { const c = this.covered(this.path), q = colour(this.fillStyle), W = this.canvas._w; for (let i = 0; i < c.length; i++) if (c[i]) this.dot(i % W, i / W | 0, q[0], q[1], q[2], q[3]); }
  stroke() {}
  dot(x, y, r, g, b, a) {
    const c = this.canvas; if (x < 0 || y < 0 || x >= c._w || y >= c._h) return; const at = y * c._w + x; if (this.mask && !this.mask[at]) return;
    const d = c.data, i = at * 4, op = this.globalCompositeOperation; a *= this.globalAlpha; if (!a) return;
    if (this.filter !== 'none') { if (this.filter !== 'grayscale(1)') throw new Error('filter ' + this.filter); r = g = b = 0.2126 * r + 0.7152 * g + 0.0722 * b; }
    if (op === 'lighten') { r = Math.max(r, d[i]); g = Math.max(g, d[i + 1]); b = Math.max(b, d[i + 2]); }
    else if (op === 'difference') { r = Math.abs(r - d[i]); g = Math.abs(g - d[i + 1]); b = Math.abs(b - d[i + 2]); }
    else if (op !== 'source-over') throw new Error('drawing mode ' + op);
    if (a >= 1) { d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255; return; }
    const o = d[i + 3] / 255, t = a + o * (1 - a);
    d[i] = (r * a + d[i] * o * (1 - a)) / t; d[i + 1] = (g * a + d[i + 1] * o * (1 - a)) / t; d[i + 2] = (b * a + d[i + 2] * o * (1 - a)) / t; d[i + 3] = t * 255;
  }
  // Every canvas pixel whose centre lies in the rectangle, with its place inside the rectangle (0..1).
  each(x, y, w, h, f) {
    if (w < 0) { x += w; w = -w; } if (h < 0) { y += h; h = -h; }
    const [a, b, c, d, e, g] = this.m, det = a * d - b * c, q = [this.to(x, y), this.to(x + w, y), this.to(x, y + h), this.to(x + w, y + h)], { _w: W, _h: H } = this.canvas;
    const x0 = Math.max(0, Math.floor(Math.min(...q.map((p) => p[0])))), x1 = Math.min(W, Math.ceil(Math.max(...q.map((p) => p[0]))));
    const y0 = Math.max(0, Math.floor(Math.min(...q.map((p) => p[1])))), y1 = Math.min(H, Math.ceil(Math.max(...q.map((p) => p[1]))));
    for (let py = y0; py < y1; py++) for (let px = x0; px < x1; px++) {
      const u = px + 0.5 - e, v = py + 0.5 - g, sx = ((d * u - c * v) / det - x) / w, sy = ((a * v - b * u) / det - y) / h;
      if (sx >= 0 && sx < 1 && sy >= 0 && sy < 1) f(px, py, sx, sy);
    }
  }
  fillRect(x, y, w, h) { const [r, g, b, a] = colour(this.fillStyle); this.each(x, y, w, h, (px, py) => this.dot(px, py, r, g, b, a)); }
  strokeRect(x, y, w, h) { const o = this.fillStyle, l = this.lineWidth; this.fillStyle = this.strokeStyle; for (const q of [[x - l / 2, y - l / 2, w + l, l], [x - l / 2, y + h - l / 2, w + l, l], [x - l / 2, y + l / 2, l, h - l], [x + w - l / 2, y + l / 2, l, h - l]]) this.fillRect(...q); this.fillStyle = o; }
  clearRect(x, y, w, h) { const c = this.canvas; this.each(x, y, w, h, (px, py) => { const at = py * c._w + px; if (!this.mask || this.mask[at]) c.data.fill(0, at * 4, at * 4 + 4); }); }
  drawImage(img, ...a) {
    const src = img instanceof Canvas ? img : img.pixels(), [sx, sy, sw, sh, dx, dy, dw, dh] = a.length === 8 ? a : [0, 0, src.width, src.height, a[0], a[1], a[2] ?? src.width, a[3] ?? src.height];
    if (!(sw && sh && dw && dh)) return; const s = src.data, W = src.width, H = src.height;
    if (this.globalCompositeOperation === 'destination-in') {
      const c = this.canvas, keep = new Uint8Array(c._w * c._h); this.each(dx, dy, dw, dh, (px, py, u, v) => { const x = Math.floor(sx + u * sw), y = Math.floor(sy + v * sh); keep[py * c._w + px] = x < 0 || y < 0 || x >= W || y >= H ? 0 : s[(y * W + x) * 4 + 3]; });
      for (let i = 0; i < keep.length; i++) c.data[i * 4 + 3] = c.data[i * 4 + 3] * keep[i] / 255; return;
    }
    this.log?.push([img.src || 'canvas', ...a]);
    this.each(dx, dy, dw, dh, (px, py, u, v) => { const x = Math.floor(sx + u * sw), y = Math.floor(sy + v * sh); if (x < 0 || y < 0 || x >= W || y >= H) return; const i = (y * W + x) * 4; if (s[i + 3]) this.dot(px, py, s[i], s[i + 1], s[i + 2], s[i + 3] / 255); });
  }
  getImageData(x, y, w, h) { const c = this.canvas, data = new Uint8ClampedArray(w * h * 4); for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) for (let k = 0; k < 4; k++) data[(j * w + i) * 4 + k] = c.data[((y + j) * c._w + x + i) * 4 + k]; return { width: w, height: h, data }; }
  putImageData(q, x, y) { const c = this.canvas; for (let j = 0; j < q.height; j++) for (let i = 0; i < q.width; i++) for (let k = 0; k < 4; k++) c.data[((y + j) * c._w + x + i) * 4 + k] = q.data[(j * q.width + i) * 4 + k]; }
}
