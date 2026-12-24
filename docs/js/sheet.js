// Bottom sheet on phones with three heights; on wide screens it is a fixed panel (see app.css).
export class Sheet {
  constructor(el, { grip, head, scroll, dock, onResize }) {
    Object.assign(this, { el, grip, head, scroll, dock, onResize, pos: 'half' });
    this.wide = matchMedia('(min-width: 720px)');
    this.map = document.getElementById('map');
    this.pulled = '';  // 'finger' while it is pulled, 'glide' on the way to its place
    let y0 = 0, h0 = 0, moved = false, id = null, lim = null;
    const down = (e) => {
      if (this.wide.matches || e.button || (e.target.closest('button,a') && e.currentTarget !== grip)) return;
      this.land();
      y0 = e.clientY; h0 = el.offsetHeight; lim = this.heights(); moved = false; id = e.pointerId;
      e.currentTarget.setPointerCapture(id);
    };
    const move = (e) => {
      if (id !== e.pointerId) return;
      const d = y0 - e.clientY;
      if (!moved && Math.abs(d) < 6) return;
      moved = true;
      this.pull(Math.max(lim.peek - 20, Math.min(lim.full, h0 + d)), lim.full);
    };
    const up = (e) => {
      if (id !== e.pointerId) return;
      id = null;
      if (!moved) return;
      if (this.pulled !== 'finger') { this.set(this.pos); return; } // the window has changed meanwhile
      const h = lim, d = y0 - e.clientY, now = this.h;
      const order = ['peek', 'half', 'full'];
      let best = order.reduce((a, b) => (Math.abs(h[b] - now) < Math.abs(h[a] - now) ? b : a));
      if (best === this.pos && Math.abs(d) > 40) best = order[Math.min(2, Math.max(0, order.indexOf(best) + Math.sign(d)))];
      this.glide(best);
      this.justDragged = true;
      setTimeout(() => { this.justDragged = false; }, 60);
    };
    for (const t of [grip, head]) {
      t.addEventListener('pointerdown', down); t.addEventListener('pointermove', move);
      t.addEventListener('pointerup', up); t.addEventListener('pointercancel', up);
    }
    grip.addEventListener('click', () => { if (!this.justDragged) this.set(this.pos === 'peek' ? 'half' : this.pos === 'half' ? 'full' : 'peek'); });
    const again = () => { this.land(); this.set(this.pos); };
    addEventListener('resize', again);
    this.wide.addEventListener('change', again);
    new ResizeObserver(() => this.set(this.pos, true)).observe(head); // quiet: a new text in the head is no new view, else the two call each other for ever
    new ResizeObserver(() => { document.documentElement.style.setProperty('--dock', `${dock.offsetHeight}px`); this.set(this.pos, this.dockH === dock.offsetHeight); this.dockH = dock.offsetHeight; }).observe(dock);
  }

  heights() {
    const free = innerHeight - this.dock.offsetHeight - 76;
    const peek = Math.min(free, 22 + this.head.offsetHeight);
    return { peek, half: Math.max(peek, Math.round(Math.min(free * 0.87, Math.max(peek + (this.needed || 190), free * 0.42)))), full: free };
  }

  /** Below the head there must be room for the filters and two whole rows. */
  need() {
    const r = this.scroll.querySelectorAll('.row')[1];
    return r ? Math.ceil(r.getBoundingClientRect().bottom - this.scroll.getBoundingClientRect().top + this.scroll.scrollTop) : 190;
  }
  /** After new content: the half open sheet only grows, so that it does not jump while the time changes. */
  grow() {
    const n = this.need();
    if (this.wide.matches || n <= (this.needed || 0)) return;
    this.needed = n;
    if (this.pos === 'half') this.set('half');
  }

  px(h) {
    const v = `${Math.round(h)}px`;
    if (v === this.v) return;
    this.v = v;
    for (const el of [this.el, this.map]) el.style.setProperty('--sheet', v); // not at the root: that styles the whole page again
  }

  /** While it is pulled the sheet has its full height and is only shifted: no layout, no new list in each frame. */
  pull(h, full) {
    if (this.pulled !== 'finger') {
      this.pulled = 'finger';
      this.top = this.scroll.scrollTop; // a higher list can shorten the scroll position
      this.el.classList.add('drag');
      this.el.style.height = `${full}px`;
      this.short = this.scroll.scrollTop < this.top;
    }
    this.h = h; this.full = full;
    this.el.style.transform = `translateY(${Math.round(full - h)}px)`;
  }
  glide(pos) {
    this.set(pos); // everything but the height
    this.pulled = 'glide';
    this.el.classList.remove('drag');
    this.el.style.transform = `translateY(${Math.round(this.full - this.heights()[pos])}px)`;
    this.timer = setTimeout(() => this.land(), 300);
  }
  /** The end: the real height again, without a visible change. */
  land() {
    if (!this.pulled) return;
    clearTimeout(this.timer);
    this.pulled = '';
    this.el.classList.add('drag'); // no transition
    this.el.style.transform = this.el.style.height = '';
    if (!this.wide.matches) this.px(this.heights()[this.pos]);
    if (this.short) this.scroll.scrollTop = this.top;
    void this.el.offsetHeight;
    this.el.classList.remove('drag');
  }

  set(pos, quiet) {
    if (this.pulled === 'glide' && !quiet) this.land();
    this.pos = pos;
    if (!this.wide.matches && !this.pulled) this.px(this.heights()[pos]);
    document.body.classList.toggle('full', !this.wide.matches && pos === 'full');
    this.scroll.inert = !this.wide.matches && pos === 'peek';
    this.grip.setAttribute('aria-expanded', String(pos !== 'peek'));
    this.onPos?.(pos);
    if (!quiet) this.onResize?.();
  }

  /** The part of the map that nothing covers, as padding. */
  padding() {
    if (this.wide.matches) return { left: this.el.offsetLeft + this.el.offsetWidth, top: 0, right: 0, bottom: this.dock.offsetHeight + 14 };
    const h = this.heights();
    return { left: 0, right: 0, top: 60, bottom: this.dock.offsetHeight + (this.pos === 'full' ? h.half : h[this.pos]) };
  }
}
