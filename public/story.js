// Ray animations for the CertiChain site.
// Hero: scroll-driven story (pinned). Other sections: each has its own ray background
// that moves as the section crosses the screen, plus a fade-in reveal for its content.
(() => {
  const root = document.documentElement;
  root.classList.add('js');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = t => t * t * (3 - 2 * t);

  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  // ----- shapes: map strand seed s and position u (0..1) along it to x,y in 0..1 -----
  const SHAPES = {
    fan(s, u, e) {
      const oy = e.portrait ? 0.36 : 0.55;
      const th = Math.PI + (s[0] - 0.5) * 1.5;
      const L = (e.portrait ? 1.25 : 1.0) * (0.55 + 0.45 * s[1]);
      let x = 0.97 + L * u * Math.cos(th);
      let y = oy + L * u * Math.sin(th) + 0.22 * u * u * s[2];
      const w = Math.sin(u * (3 + 4 * s[1]) * Math.PI + s[3] * 6.28) * 0.07 * u;
      x += -Math.sin(th) * w;
      y += Math.cos(th) * w;
      return [x, y];
    },
    wall(s, u, e) {
      const oy = e.portrait ? 0.36 : 0.55;
      const ex = 0.5 + (s[1] - 0.5) * 0.02;
      const ey = 0.1 + 0.8 * s[0];
      const x = lerp(0.97, ex, smooth(u));
      const y = lerp(oy, ey, smooth(u)) + Math.sin(u * Math.PI * 2 * (1 + s[2])) * 0.03 * (1 - u);
      return [x, y];
    },
    brush(s, u) {
      const th = (s[0] - 0.5) * 2.2;
      const L = 0.42 + 0.3 * s[1];
      return [0.55 + L * u * Math.cos(th), 0.5 + L * u * Math.sin(th) + 0.12 * u * u * s[2]];
    },
    beam(s, u) {
      return [
        0.08 + 0.84 * u,
        0.5 + (s[0] - 0.5) * 0.42 + 0.05 * Math.sin(Math.PI * u) * (s[1] - 0.5) * 2 + 0.01 * Math.sin(u * 12 + s[2] * 6),
      ];
    },
    loop(s, u, e) {
      const t = u * Math.PI * 2;
      const cx = 0.5 + 0.33 * Math.sin(t);
      const cy = 0.5 + 0.1 * Math.sin(2 * t);
      const r = 0.012 + 0.01 * s[1];
      const ph = s[0] * Math.PI * 2 + t * 2;
      return [cx + r * Math.cos(ph), cy + r * Math.sin(ph) * (e.portrait ? 0.6 : 1)];
    },
    iris(s, u, e) {
      const th = s[0] * Math.PI * 2;
      const r = 0.04 + u * (0.18 + 0.14 * s[1]);
      const k = e.portrait ? 0.45 : 1;
      const ratio = e.W > 0 ? e.H / e.W : 1;
      return [0.5 + r * k * Math.cos(th) * ratio, 0.5 + r * Math.sin(th)];
    },
  };

  // ----- one ray field (one canvas) -----
  function createField(canvas, o) {
    const ctx = canvas.getContext('2d');
    const N = o.count, M = 40;
    const rnd = mulberry32(o.seed);
    const S = Array.from({ length: N }, () => [rnd(), rnd(), rnd(), rnd()]);
    const buf = new Float32Array(N * M * 2);
    let W = 0, H = 0, dpr = 1, portrait = false, SH = [];

    // rebuilds the shapes when the canvas size changes; returns false if hidden
    function ensure() {
      const r = canvas.getBoundingClientRect();
      if (!r.width || !r.height) { W = 0; H = 0; return false; }
      if (SH.length && Math.abs(r.width - W) < 0.5 && Math.abs(r.height - H) < 0.5) return true;
      W = r.width; H = r.height;
      dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      portrait = W < 820 || W / H < 1;
      const env = { W, H, portrait };
      SH = o.shapes.map(name => {
        const fn = SHAPES[name];
        const out = new Float32Array(N * M * 2);
        for (let i = 0; i < N; i++) {
          for (let j = 0; j < M; j++) {
            const [x, y] = fn(S[i], j / (M - 1), env);
            const k = (i * M + j) * 2;
            out[k] = x; out[k + 1] = y;
          }
        }
        return out;
      });
      return true;
    }

    function draw(p, t) {
      const n = SH.length;
      const f = clamp(p, 0, 1) * (n - 1);
      const k = Math.min(n - 2, Math.floor(f));
      const w = smooth(f - k);
      if (n === 1) buf.set(SH[0]);
      else {
        const A = SH[k], B = SH[k + 1];
        for (let i = 0; i < buf.length; i++) buf[i] = A[i] + (B[i] - A[i]) * w;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      ctx.globalCompositeOperation = o.light ? 'source-over' : 'lighter';
      const sc = clamp(Math.min(W, H) / 900, 0.55, 1.2);
      const g = o.glow;
      for (let i = 0; i < N; i++) {
        const s = S[i];
        ctx.beginPath();
        for (let j = 0; j < M; j++) {
          const idx = (i * M + j) * 2;
          const x = (buf[idx] + 0.004 * Math.sin(t * 1.3 + i * 0.37 + j * 0.21)) * W;
          const y = (buf[idx + 1] + 0.004 * Math.cos(t * 1.1 + i * 0.29 + j * 0.17)) * H;
          if (j === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        const a = 0.25 + 0.6 * s[3];
        if (o.light) {
          ctx.strokeStyle = `rgba(232,115,90,${(a * 0.16 * g).toFixed(3)})`;
          ctx.lineWidth = (5 + 4 * s[1]) * sc;
          ctx.stroke();
          ctx.strokeStyle = `rgba(201,87,63,${(a * 0.55 * g).toFixed(3)})`;
          ctx.lineWidth = (0.9 + 0.6 * s[2]) * sc;
          ctx.stroke();
        } else {
          ctx.strokeStyle = `rgba(232,115,90,${(a * 0.22 * g).toFixed(3)})`;
          ctx.lineWidth = (5 + 4 * s[1]) * sc;
          ctx.stroke();
          ctx.strokeStyle = `rgba(245,236,217,${(a * 0.7 * g).toFixed(3)})`;
          ctx.lineWidth = (0.9 + 0.6 * s[2]) * sc;
          ctx.stroke();
        }
      }
      ctx.globalCompositeOperation = 'source-over';
    }

    return { ensure, draw };
  }

  // ----- hero (pinned, scroll-driven) -----
  const story = document.getElementById('home');
  const heroCanvas = document.getElementById('storyCanvas');
  const moments = story ? Array.from(story.querySelectorAll('.moment')).map(el => ({
    el, range: el.dataset.range.split(',').map(Number),
  })) : [];
  if (story && reduced) story.classList.add('static');

  const hero = story && heroCanvas ? createField(heroCanvas, {
    shapes: ['fan', 'wall', 'brush', 'beam', 'loop', 'iris'],
    count: 240, seed: 7, glow: 0.5, light: false,
  }) : null;

  function updateMoments(p) {
    for (const m of moments) {
      const [a, b] = m.range;
      const inA = a <= 0 ? 1 : clamp((p - a) / 0.05, 0, 1);
      const outA = b >= 1 ? 1 : clamp((b - p) / 0.05, 0, 1);
      const al = Math.min(inA, outA);
      m.el.style.opacity = al.toFixed(3);
      m.el.style.transform = `translateY(${((1 - al) * 24).toFixed(1)}px)`;
      m.el.style.visibility = al < 0.01 ? 'hidden' : 'visible';
    }
  }

  function heroTarget() {
    if (!story) return 0;
    const scrollable = story.offsetHeight - window.innerHeight;
    if (scrollable <= 0) return 0;
    return clamp(-story.getBoundingClientRect().top / scrollable, 0, 1);
  }

  // ----- sections: each section's rays move as it crosses the screen -----
  const sections = [];
  const visIO = new IntersectionObserver(entries => {
    for (const e of entries) {
      const s = sections.find(x => x.host === e.target);
      if (s) s.vis = e.isIntersecting;
    }
  }, { rootMargin: '150px 0px' });

  document.querySelectorAll('canvas.rays').forEach((cv, idx) => {
    const host = cv.closest('.rays-host');
    const light = cv.dataset.theme === 'light';
    const field = createField(cv, {
      shapes: cv.dataset.rays.split(','),
      count: 110,
      seed: 101 + idx * 17,
      glow: light ? 0.9 : 0.55,
      light,
    });
    sections.push({ host, field, vis: false });
    visIO.observe(host);
  });

  function sectionProgress(el) {
    const r = el.getBoundingClientRect();
    return clamp((window.innerHeight - r.top) / (window.innerHeight + r.height), 0, 1);
  }

  // ----- content reveal (fade and rise as each block scrolls in) -----
  const revealSel = '.rays-host .section-head, .rays-host .card, .rays-host details, .rays-host .sec-list li, .rays-host .cta-row, .cta-band .wrap > *, .strip-grid > div';
  const revealIO = new IntersectionObserver(entries => {
    for (const e of entries) {
      if (e.isIntersecting) {
        e.target.classList.add('in');
        revealIO.unobserve(e.target);
      }
    }
  }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });

  const perParent = new Map();
  document.querySelectorAll(revealSel).forEach(el => {
    const parent = el.parentElement;
    const i = perParent.get(parent) || 0;
    perParent.set(parent, i + 1);
    el.classList.add('reveal');
    el.style.setProperty('--d', (Math.min(i, 6) * 0.09).toFixed(2) + 's');
    revealIO.observe(el);
  });

  // ----- main loop -----
  let sp = 0, last = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const t = reduced ? 0 : now / 1000;

    if (hero && story.offsetHeight && hero.ensure()) {
      sp += (heroTarget() - sp) * (1 - Math.exp(-dt / 0.12));
      updateMoments(sp);
      hero.draw(sp, t);
    }
    for (const s of sections) {
      if (s.vis && s.field.ensure()) s.field.draw(sectionProgress(s.host), t);
    }
  }

  if (moments.length) updateMoments(0);
  requestAnimationFrame(frame);
})();
