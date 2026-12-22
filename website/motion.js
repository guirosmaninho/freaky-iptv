'use strict';
// Decorative motion for the public site. The pages are complete without this file.
(() => {
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const SOURCE = 256;
  // First row of the cat photo, and the eye in it: the two corners, how far the lids open
  // above and below the line between them, and the pupil (source pixels).
  const TOP = 12;
  const EYE = { left: 127, right: 158, y: 91, above: 6.5, below: 9.5, pupil: 143.5, slit: 1.7 };
  const INKS = {
    ink: { line: '#101315', eye: '#35bd57', invert: false },
    paper: { line: '#eceeee', eye: '#35bd57', invert: true }
  };

  let pixelsPromise = null;
  function loadCat() {
    pixelsPromise ||= (async () => {
      const image = new Image();
      image.src = '/assets/cat-256.webp';
      await image.decode();
      const buffer = document.createElement('canvas');
      buffer.width = buffer.height = SOURCE;
      const context = buffer.getContext('2d', { willReadFrequently: true });
      context.drawImage(image, 0, 0, SOURCE, SOURCE);
      return context.getImageData(0, 0, SOURCE, SOURCE).data;
    })();
    return pixelsPromise;
  }

  // Draws the cat as horizontal scan lines whose thickness follows the brightness of the
  // photo. Each line has its own sideways offset on a spring, so the picture can lose sync
  // and settle again. The loop only runs while something is moving.
  class ScanCat {
    constructor(canvas, pixels) {
      this.canvas = canvas;
      this.context = canvas.getContext('2d');
      this.pixels = pixels;
      this.ink = INKS[canvas.dataset.cat] || INKS.ink;
      this.frame = 0;
      this.visible = true;
      this.resize();
    }

    resize() {
      const { clientWidth: width, clientHeight: height } = this.canvas;
      if (!width || !height || (width === this.width && height === this.height)) return;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      this.width = width;
      this.height = height;
      this.canvas.width = Math.round(width * ratio);
      this.canvas.height = Math.round(height * ratio);
      this.context.setTransform(ratio, 0, 0, ratio, 0, 0);
      this.size = this.ink.invert ? width : width * 0.76;
      this.pitch = Math.max(3.4, this.size / 104);
      this.rows = Math.ceil(height / this.pitch);
      this.offset = new Float32Array(this.rows);
      this.speed = new Float32Array(this.rows);
      this.draw();
    }

    sample(sx, sy) {
      const x = Math.min(SOURCE - 1, Math.max(0, sx | 0));
      const y = Math.min(SOURCE - 1, Math.max(0, sy | 0));
      const i = (y * SOURCE + x) * 4;
      const alpha = this.pixels[i + 3] / 255;
      const light = (this.pixels[i] * 0.3 + this.pixels[i + 1] * 0.59 + this.pixels[i + 2] * 0.11) / 255;
      const level = Math.min(1, Math.max(0, (light - 0.06) / 0.78));
      return alpha * (this.ink.invert ? level ** 0.8 : 1 - level ** 0.72);
    }

    draw() {
      const { context, pitch, size, rows } = this;
      context.clearRect(0, 0, this.width, this.height);
      const scale = SOURCE / size;
      const step = Math.max(2, size / 190);
      const columns = Math.ceil(size / step);
      const body = new Path2D();
      const eye = new Path2D();
      for (let row = 0; row < rows; row += 1) {
        const y = (row + 0.5) * pitch;
        const sy = y * scale + TOP;
        if (sy > 239) break;
        const shift = this.offset[row];
        const span = this.eyeSpan(sy);
        for (let column = 0; column <= columns; column += 1) {
          const x = column * step;
          const sx = x * scale;
          if (span && sx > span[0] - 1.5 && sx < span[1] + 0.5) continue;
          const half = this.sample(sx, sy) * pitch * 0.49;
          if (half < 0.12) continue;
          body.rect(x + shift, y - half, step + 0.35, half * 2);
        }
        if (!span) continue;
        const [from, to, slit] = span;
        const line = (path, x0, x1) => path.rect(x0 / scale + shift, y - pitch * 0.42, (x1 - x0) / scale, pitch * 0.84);
        line(eye, from, EYE.pupil - slit);
        line(eye, EYE.pupil + slit, to);
        if (slit && !this.ink.invert) line(body, EYE.pupil - slit, EYE.pupil + slit);
      }
      context.fillStyle = this.ink.line;
      context.fill(body);
      context.fillStyle = this.ink.eye;
      context.fill(eye);
    }

    // Where the open eye starts and ends on one scan line, or null above and below it.
    eyeSpan(sy) {
      const reach = (EYE.y - sy) / (sy < EYE.y ? EYE.above : -EYE.below);
      if (reach >= 0.98) return null;
      const middle = (EYE.left + EYE.right) / 2;
      const half = ((EYE.right - EYE.left) / 2) * Math.sqrt(1 - reach);
      return [middle - half, middle + half, reach < 0.72 ? EYE.slit * (1 - reach) : 0];
    }

    loseSync(strength = 1) {
      if (still.matches) return;
      const phase = Math.random() * 6;
      for (let row = 0; row < this.rows; row += 1) {
        const tear = Math.sin(row * 0.23 + phase) * 0.22 + Math.sin(row * 0.041 + phase) * 0.3 + (Math.random() - 0.5) * 0.16;
        this.offset[row] += tear * this.size * strength;
      }
      this.run();
    }

    push(y, amount) {
      const centre = y / this.pitch;
      for (let row = Math.max(0, Math.floor(centre - 14)); row < Math.min(this.rows, centre + 14); row += 1) {
        const near = Math.exp(-(((row - centre) / 6) ** 2));
        this.speed[row] += amount * near * (0.75 + Math.random() * 0.5);
      }
      this.run();
    }

    run() {
      if (this.frame || !this.visible) return;
      let last = performance.now();
      const tick = (now) => {
        const steps = Math.min(4, Math.max(1, Math.round((now - last) / 8)));
        last = now;
        let energy = 0;
        for (let n = 0; n < steps; n += 1) {
          for (let row = 0; row < this.rows; row += 1) {
            this.speed[row] = (this.speed[row] - this.offset[row] * 0.012) * 0.91;
            this.offset[row] += this.speed[row];
          }
        }
        for (let row = 0; row < this.rows; row += 1) energy = Math.max(energy, Math.abs(this.offset[row]), Math.abs(this.speed[row]) * 4);
        if (energy < 0.15) { this.offset.fill(0); this.speed.fill(0); }
        this.draw();
        this.frame = energy < 0.15 || !this.visible ? 0 : requestAnimationFrame(tick);
      };
      this.frame = requestAnimationFrame(tick);
    }
  }

  async function initCats() {
    const canvases = [...document.querySelectorAll('canvas[data-cat]')];
    if (!canvases.length) return;
    let pixels;
    try { pixels = await loadCat(); } catch { return; }
    for (const canvas of canvases) {
      const cat = new ScanCat(canvas, pixels);
      new ResizeObserver(() => cat.resize()).observe(canvas);
      const card = canvas.closest('[data-testcard]');
      card?.classList.add('drawn');
      let seen = false;
      new IntersectionObserver(([entry]) => {
        cat.visible = entry.isIntersecting;
        if (!entry.isIntersecting) return;
        if (!seen) { seen = true; cat.loseSync(card ? 1 : 0.7); } else cat.run();
      }, { threshold: 0.12 }).observe(canvas);
      const surface = card || canvas.closest('.final-screen');
      const mirrored = !card;
      let lastX = null;
      surface.addEventListener('pointermove', (event) => {
        if (still.matches) return;
        const box = canvas.getBoundingClientRect();
        if (lastX !== null && event.clientX > box.left && event.clientX < box.right) {
          const move = Math.max(-40, Math.min(40, event.clientX - lastX));
          cat.push(event.clientY - box.top, (mirrored ? -move : move) * 0.16);
        }
        lastX = event.clientX;
      });
      surface.addEventListener('pointerleave', () => { lastX = null; });
      card?.addEventListener('click', () => cat.loseSync(0.8));
    }
  }

  // Channel change: a burst of static while the next picture loads, then the number.
  function initStatic() {
    const stage = document.querySelector('.screen-stage');
    const noise = stage?.querySelector('.static');
    const number = stage?.querySelector('.osd');
    if (!noise) return;
    const context = noise.getContext('2d');
    const image = context.createImageData(noise.width, noise.height);
    const words = new Uint32Array(image.data.buffer);
    let until = 0;
    let frame = 0;
    const tick = (now) => {
      for (let i = 0; i < words.length; i += 1) {
        const v = (Math.random() * 225) | 0;
        words[i] = 0xff000000 | (v << 16) | (v << 8) | v;
      }
      context.putImageData(image, 0, 0);
      if (now < until) { frame = requestAnimationFrame(tick); return; }
      frame = 0;
      noise.hidden = true;
    };
    document.addEventListener('freaky:channel', (event) => {
      if (still.matches) return;
      number.textContent = event.detail.number;
      number.getAnimations().forEach((animation) => animation.cancel());
      number.animate([{ opacity: 1 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }], { duration: 1500 });
      noise.hidden = false;
      until = performance.now() + 230;
      if (!frame) frame = requestAnimationFrame(tick);
      event.detail.ready.then(() => { until = Math.min(until + 400, performance.now() + 160); });
    });
  }

  // Lights the programmes under the "now" line of the guide.
  function initGuide() {
    const view = document.querySelector('.guide-view');
    if (!view) return;
    const slots = view.querySelectorAll('.slot');
    let observer = null;
    const connect = () => {
      observer?.disconnect();
      const panning = getComputedStyle(view.querySelector('.playhead')).display !== 'none';
      slots.forEach((slot) => slot.classList.remove('on'));
      observer = panning
        ? new IntersectionObserver((entries) => entries.forEach((entry) => entry.target.classList.toggle('on', entry.isIntersecting)), { root: view, rootMargin: '0px -68.7% 0px -31.2%' })
        : new IntersectionObserver((entries) => entries.forEach((entry) => entry.isIntersecting && entry.target.classList.add('on')), { rootMargin: '0px 0px -20% 0px' });
      slots.forEach((slot) => observer.observe(slot));
    };
    connect();
    window.matchMedia('(min-width: 1001px) and (min-height: 620px)').addEventListener('change', connect);
    still.addEventListener('change', connect);
  }

  initCats();
  initStatic();
  initGuide();
})();
