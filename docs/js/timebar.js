// The time control: bars show how many places are sunny at each time; drag anywhere on it to set the time.
import { STEP, STEPS } from './model.js';
import { GREY } from './logic.js';

const HAND = 20; // width of the picture of the hand

export class TimeBar {
  /** onChange(minutes, final) */
  constructor(box, onChange) {
    this.box = box;
    this.canvas = box.querySelector('canvas');
    this.input = box.querySelector('input');
    this.ctx = this.canvas.getContext('2d');
    this.k0 = 80; this.k1 = 240; this.k = 100;
    this.counts = new Uint16Array(STEPS);
    this.cloud = new Float32Array(STEPS).fill(1); // expected share of sunshine
    this.max = 1;
    this.own = null; // steps of one place (5 points: sun in bits 0-2, trees above) while it is open
    this.pad = 9;
    this.key = '';
    this.hand = document.createElement('canvas'); // the white line: its own picture, a new time only moves it
    this.hand.id = 'hand';
    this.canvas.after(this.hand);
    document.fonts?.addEventListener?.('loadingdone', () => { this.key = ''; this.draw(); });
    const set = (e, final) => {
      const r = box.getBoundingClientRect();
      const f = (e.clientX - r.left - this.pad) / (r.width - 2 * this.pad);
      onChange(Math.round(this.k0 + Math.min(1, Math.max(0, f)) * (this.k1 - this.k0)) * STEP, final);
    };
    box.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      box.setPointerCapture(e.pointerId);
      this.dragging = true;
      this.input.focus({ preventScroll: true, focusVisible: false });
      set(e, false);
      e.preventDefault();
    });
    box.addEventListener('pointermove', (e) => { if (this.dragging) set(e, false); });
    const end = (e) => { if (this.dragging) { this.dragging = false; if (e.type === 'pointerup') set(e, true); else onChange(null, true); } };
    box.addEventListener('pointerup', end);
    box.addEventListener('pointercancel', end);
    this.input.addEventListener('input', () => onChange(+this.input.value, true));
    this.input.addEventListener('keydown', (e) => { // Page keys: one hour
      const d = { PageUp: 60, PageDown: -60 }[e.key];
      if (!d) return;
      e.preventDefault();
      onChange(Math.min(this.k1 * STEP, Math.max(this.k0 * STEP, +this.input.value + d)), true);
    });
    const size = () => { this.size = { w: box.clientWidth, h: box.clientHeight }; }; // kept: reading it in each frame forces a layout
    size();
    new ResizeObserver(() => { size(); this.draw(); }).observe(box);
  }

  setDay(k0, k1) {
    this.k0 = k0; this.k1 = k1;
    this.input.min = k0 * STEP;
    this.input.max = k1 * STEP;
  }

  setTime(min) { this.k = Math.min(this.k1, Math.max(this.k0, min / STEP)); }
  /** For the keyboard and screen readers; not needed in every frame of a drag. */
  setText(min, text) {
    this.input.value = min;
    this.input.setAttribute('aria-valuetext', text);
  }

  /** Changes with everything that the bars show. */
  _key(w, h, dpr) {
    let x = 7;
    for (let k = this.k0; k <= this.k1; k++) x = (Math.imul(x, 31) + (this.own ? this.own[k] : this.counts[k] * 2) * 2 + (this.cloud[k] >= GREY ? 1 : 0)) | 0;
    return `${x},${!!this.own},${this.k0},${this.k1},${this.max},${w},${h},${dpr}`;
  }

  draw() {
    const { w, h } = this.size, dpr = Math.min(3, devicePixelRatio || 1);
    if (!w) return;
    const X = (k) => this.pad + ((k - this.k0) / (this.k1 - this.k0)) * (w - 2 * this.pad), key = this._key(w, h, dpr);
    if (key !== this.key) { this.key = key; this._bars(w, h, dpr, X); this._hand(h, dpr); }
    const at = `translateX(${(X(this.k) - HAND / 2).toFixed(2)}px)`;
    if (at !== this.at) this.hand.style.transform = this.at = at;
  }

  _hand(h, dpr) {
    const cv = this.hand, c = cv.getContext('2d'), base = h - 19, top = 7, x = HAND / 2;
    cv.width = HAND * dpr; cv.height = Math.round(h * dpr);
    cv.style.width = `${HAND}px`; cv.style.height = `${h}px`;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = 'rgba(12,24,70,.55)';
    c.fillRect(x - 3, top - 4, 6, base - top + 6);
    c.fillStyle = '#fff';
    c.fillRect(x - 1.5, top - 4, 3, base - top + 6);
    c.beginPath(); c.arc(x, base, 8.5, 0, 7); c.fill();
    c.fillStyle = '#1f6b4c';
    c.beginPath(); c.arc(x, base, 4, 0, 7); c.fill();
  }

  _bars(w, h, dpr, X) {
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr);
    }
    const c = this.ctx, { k0, k1, pad } = this, base = h - 19, top = 7;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    const bw = (w - 2 * pad) / (k1 - k0);
    c.fillStyle = '#16307a';
    c.fillRect(X(k0) - bw / 2, top, w - 2 * pad + bw, base - top);
    // two passes: clouds expected (grey-blue) and sun expected (yellow)
    if (this.own) {
      const u = (base - top - 2) / 5;
      for (let k = k0; k <= k1; k++) {
        const s = this.own[k] & 7, n = this.own[k] >> 3;
        c.fillStyle = '#7d9b62';
        if (n) c.fillRect(X(k) - bw / 2, base - (s + n) * u, bw + 0.3, n * u);
        c.fillStyle = this.cloud[k] >= GREY ? '#ffc91f' : '#aebbdf';
        if (s) c.fillRect(X(k) - bw / 2, base - s * u, bw + 0.3, s * u);
      }
    } else for (let pass = 0; pass < 2; pass++) {
      c.fillStyle = pass ? '#ffc91f' : '#aebbdf';
      for (let k = k0; k <= k1; k++) {
        if (!this.counts[k] || (this.cloud[k] >= GREY) !== !!pass) continue;
        const y = Math.max(2, (this.counts[k] / this.max) * (base - top - 2));
        c.fillRect(X(k) - bw / 2, base - y, bw + 0.3, y);
      }
    }
    c.fillStyle = '#fff';
    c.font = "600 13px Archivo, 'Helvetica Neue', Arial, sans-serif";
    c.textAlign = 'center';
    const hours = (k1 - k0) / 12, every = (w - 2 * pad) / hours > 34 ? 1 : (w - 2 * pad) / hours > 17 ? 2 : 3;
    for (let m = Math.ceil(k0 / 12); m <= k1 / 12; m++) {
      const x = X(m * 12);
      c.fillRect(x - 0.5, base, 1, m % every ? 3 : 5);
      if (m % every === 0 && x > 6 && x < w - 6) c.fillText(m, x, h - 1);
    }
  }
}
