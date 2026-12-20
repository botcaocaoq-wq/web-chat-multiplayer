/* ChatX - hiệu ứng nền động cho từng giao diện (canvas, nhẹ, tự dừng khi tab ẩn)
 * Dùng: FX.set('snow'|'sakura'|'leaves'|'aurora'|'circuit'|'electric'|'volt')
 */
(function () {
  const TAU = Math.PI * 2;
  const rand = (a, b) => a + Math.random() * (b - a);
  const FX = (window.FX = { name: null, enabled: true });
  let cv, ctx, W = 0, H = 0, DPR = 1, raf = 0, last = 0, T = 0, theme = null;
  const FPS = 34, small = () => W < 760;

  function resize() {
    if (!cv) return;
    DPR = Math.min(window.devicePixelRatio || 1, 1.5);
    W = innerWidth; H = innerHeight;
    cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    if (theme && theme.init) theme.init();
  }
  function ensure() {
    if (cv) return;
    cv = document.createElement('canvas');
    cv.id = 'fxCanvas';
    cv.style.cssText = 'position:fixed;left:0;top:0;width:100%;height:100%;z-index:0;pointer-events:none';
    document.body.insertBefore(cv, document.body.firstChild);
    ctx = cv.getContext('2d');
    addEventListener('resize', () => { clearTimeout(ensure._t); ensure._t = setTimeout(resize, 150); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); else start(); });
    resize();
  }
  function loop(now) {
    raf = requestAnimationFrame(loop);
    if (!last) last = now;
    const el = now - last;
    if (el < 1000 / FPS) return;
    const dt = Math.min(el / 1000, 0.08);
    last = now; T += dt;
    ctx.clearRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    if (theme) theme.draw(dt, T);
  }
  function start() { if (!raf && FX.enabled && theme && !document.hidden) { last = 0; raf = requestAnimationFrame(loop); } }
  function stop() { if (raf) cancelAnimationFrame(raf); raf = 0; }

  FX.setEnabled = (on) => {
    FX.enabled = !!on;
    if (!on) { stop(); if (ctx) ctx.clearRect(0, 0, W, H); } else start();
  };
  FX.set = (name) => {
    FX.name = name;
    const maker = THEMES[name];
    stop();
    if (!maker) { theme = null; if (ctx) ctx.clearRect(0, 0, W, H); return; }
    ensure();
    theme = maker();
    if (W) theme.init();
    start();
  };

  /* ---------- hạt rơi dùng chung (tuyết / hoa đào / lá) ---------- */
  function drawSprite(s, img, size) { ctx.drawImage(img, -size / 2, -size / 2, size, size); }

  /* ===== TUYẾT ===== */
  function flakeSprite(R, v) {
    const S = Math.ceil(R * 2 + 6), c = document.createElement('canvas'); c.width = c.height = S;
    const g = c.getContext('2d'); g.translate(S / 2, S / 2);
    g.strokeStyle = '#fff'; g.fillStyle = '#fff'; g.lineCap = 'round'; g.lineJoin = 'round';
    g.lineWidth = Math.max(1.2, R / 9);
    for (let i = 0; i < 6; i++) {
      g.save(); g.rotate(i * Math.PI / 3);
      g.beginPath(); g.moveTo(0, 0); g.lineTo(0, -R); g.stroke();
      const b = [[0.42, 0.34], [0.68, 0.24]];
      b.forEach(([p, l]) => {
        g.beginPath(); g.moveTo(0, -R * p); g.lineTo(R * l * 0.8, -R * (p + l * 0.7)); g.moveTo(0, -R * p); g.lineTo(-R * l * 0.8, -R * (p + l * 0.7)); g.stroke();
      });
      if (v === 1) { g.beginPath(); g.arc(0, -R, R * 0.08, 0, TAU); g.fill(); }
      if (v === 2) { g.beginPath(); g.moveTo(0, -R * 1.0); g.lineTo(R * 0.12, -R * 0.78); g.lineTo(0, -R * 0.6); g.lineTo(-R * 0.12, -R * 0.78); g.closePath(); g.stroke(); }
      if (v === 3) { g.beginPath(); g.ellipse(0, -R * 0.78, R * 0.1, R * 0.2, 0, 0, TAU); g.fill(); }
      g.restore();
    }
    g.beginPath(); g.arc(0, 0, R * (v === 1 ? 0.2 : 0.12), 0, TAU); v === 1 ? g.stroke() : g.fill();
    return c;
  }
  function sparkle(R) {
    const S = Math.ceil(R * 2 + 4), c = document.createElement('canvas'); c.width = c.height = S;
    const g = c.getContext('2d'); g.translate(S / 2, S / 2); g.strokeStyle = '#fff'; g.lineWidth = 1.2; g.lineCap = 'round';
    g.beginPath(); g.moveTo(-R, 0); g.lineTo(R, 0); g.moveTo(0, -R); g.lineTo(0, R); g.stroke();
    return c;
  }
  function snow() {
    let sprites = [], P = [];
    return {
      init() {
        sprites = [0, 1, 2, 3].map((v) => flakeSprite(32, v));
        const sp = sparkle(6);
        const n = small() ? 26 : 46;
        P = Array.from({ length: n }, () => mk(true));
        P.sp = sp;
        function mk(rnd) {
          const sz = rand(12, 52);
          return { x: rand(0, W), y: rnd ? rand(-H, H) : rand(-80, -20), sz, vy: rand(22, 60) * (0.5 + sz / 60), amp: rand(10, 36), f: rand(0.4, 1.1), ph: rand(0, TAU), rot: rand(0, TAU), rs: rand(-0.5, 0.5), a: rand(0.35, 0.95), v: (Math.random() * 4) | 0, star: Math.random() < 0.18, mk };
        }
        P.mk = mk;
      },
      draw(dt, t) {
        for (const p of P) {
          p.y += p.vy * dt; p.rot += p.rs * dt;
          const x = p.x + Math.sin(t * p.f + p.ph) * p.amp;
          if (p.y > H + 60) { Object.assign(p, P.mk(false)); }
          ctx.save(); ctx.translate(x, p.y); ctx.rotate(p.rot); ctx.globalAlpha = p.a;
          if (p.star) { ctx.globalAlpha = p.a * (0.5 + 0.5 * Math.sin(t * 3 + p.ph)); drawSprite(p, P.sp, p.sz * 0.35); } else drawSprite(p, sprites[p.v], p.sz);
          ctx.restore();
        }
      }
    };
  }

  /* ===== HOA ĐÀO (vật lý: gió, lực cản, xoay, lật) ===== */
  function petalPath(g, w, h) {
    g.beginPath(); g.moveTo(0, h);
    g.bezierCurveTo(w * 1.1, h * 0.6, w * 1.0, -h * 0.5, w * 0.22, -h);
    g.lineTo(0, -h * 0.78); g.lineTo(-w * 0.22, -h);
    g.bezierCurveTo(-w * 1.0, -h * 0.5, -w * 1.1, h * 0.6, 0, h); g.closePath();
  }
  function petalSprite(col1, col2) {
    const c = document.createElement('canvas'); c.width = 64; c.height = 96; const g = c.getContext('2d'); g.translate(32, 48);
    const gr = g.createLinearGradient(0, 40, 0, -44); gr.addColorStop(0, col1); gr.addColorStop(1, col2);
    petalPath(g, 24, 42); g.fillStyle = gr; g.fill(); g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 1.2; g.stroke();
    g.beginPath(); g.moveTo(0, 36); g.lineTo(0, -20); g.strokeStyle = 'rgba(255,255,255,.18)'; g.stroke();
    return c;
  }
  function blossomSprite() {
    const c = document.createElement('canvas'); c.width = c.height = 160; const g = c.getContext('2d'); g.translate(80, 80);
    for (let i = 0; i < 5; i++) {
      g.save(); g.rotate(i * TAU / 5);
      g.translate(0, -34); const gr = g.createLinearGradient(0, 30, 0, -36); gr.addColorStop(0, '#ffe4ee'); gr.addColorStop(1, '#ff8fb5');
      petalPath(g, 26, 38); g.fillStyle = gr; g.globalAlpha = 0.92; g.fill(); g.strokeStyle = 'rgba(255,255,255,.4)'; g.stroke(); g.restore();
    }
    g.globalAlpha = 1; for (let i = 0; i < 9; i++) { g.save(); g.rotate(i * TAU / 9); g.beginPath(); g.moveTo(0, 0); g.lineTo(0, -16); g.strokeStyle = '#ffd36b'; g.lineWidth = 1.5; g.stroke(); g.beginPath(); g.arc(0, -17, 2, 0, TAU); g.fillStyle = '#ffb347'; g.fill(); g.restore(); }
    return c;
  }
  function faller(opts) {
    // opts: sprites[], count, size[a,b], g (gravity px/s2), term (terminal vy), sway, spin
    let P = [], gust = 0, gustT = 0;
    return {
      init() {
        P = Array.from({ length: small() ? Math.round(opts.count * 0.6) : opts.count }, () => mk(true));
        function mk(rnd) {
          const sz = rand(opts.size[0], opts.size[1]);
          return { x: rand(0, W), y: rnd ? rand(-H * 0.2, H) : rand(-120, -30), vx: rand(-10, 10), vy: rand(10, 40), sz, rot: rand(0, TAU), w: rand(-1.2, 1.2), flip: rand(0, TAU), fs: rand(1.5, 4.5), ph: rand(0, TAU), s: opts.sprites[(Math.random() * opts.sprites.length) | 0], a: rand(0.6, 1), mass: rand(0.7, 1.4), mk };
        }
        P.mk = mk;
      },
      draw(dt, t) {
        gustT -= dt; if (gustT <= 0) { gust = rand(-35, 55) * (Math.random() < 0.4 ? 1.8 : 1); gustT = rand(2, 6); }
        const wind = Math.sin(t * 0.35) * 28 + gust * 0.6;
        for (const p of P) {
          const ax = (wind + Math.sin(t * 1.3 + p.ph) * opts.sway - p.vx) * (1.1 / p.mass);
          const ay = opts.g - (p.vy / opts.term) * opts.g * 1.0 * (0.9 + 0.4 * Math.abs(Math.cos(p.flip))); // bị cản mạnh khi bề mặt hứng gió
          p.vx += ax * dt; p.vy += ay * dt;
          p.x += p.vx * dt; p.y += p.vy * dt;
          p.w += (p.vx * 0.012 - p.w * 0.6) * dt * 2; // xoay theo gió
          p.rot += (p.w + opts.spin) * dt; p.flip += p.fs * dt;
          if (p.y > H + 60 || p.x < -120 || p.x > W + 120) Object.assign(p, P.mk(false));
          ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot); ctx.scale(1, Math.max(0.18, Math.abs(Math.cos(p.flip)))); ctx.globalAlpha = p.a;
          drawSprite(p, p.s, p.sz); ctx.restore();
        }
      }
    };
  }
  function sakura() {
    const sp = [petalSprite('#ffc2d6', '#ff7aa8'), petalSprite('#ffd9e6', '#ff9cbd'), petalSprite('#ffb0cc', '#f06292')];
    const bl = blossomSprite();
    const petals = faller({ sprites: sp, count: 26, size: [22, 44], g: 26, term: 52, sway: 26, spin: 0.15 });
    const flowers = faller({ sprites: [bl], count: 3, size: [64, 96], g: 18, term: 34, sway: 14, spin: 0.25 });
    return { init() { petals.init(); flowers.init(); }, draw(dt, t) { petals.draw(dt, t); flowers.draw(dt, t); } };
  }

  /* ===== LÁ PHONG ===== */
  function mapleSprite(col, vein) {
    const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d'); g.translate(64, 70);
    g.beginPath();
    for (let i = 0; i <= 360; i++) {
      const th = (i / 360) * TAU;
      const r = (1 + Math.sin(th)) * (1 + 0.9 * Math.cos(8 * th)) * (1 + 0.1 * Math.cos(24 * th)) * (0.9 + 0.05 * Math.cos(200 * th)) * (1 + Math.sin(th)) ;
      const rr = Math.pow(r, 0.55) * 30;
      const x = rr * Math.cos(th), y = -rr * Math.sin(th) * -1;
      i ? g.lineTo(x, -y) : g.moveTo(x, -y);
    }
    g.closePath(); g.fillStyle = col; g.fill(); g.strokeStyle = vein; g.lineWidth = 1.4; g.stroke();
    g.beginPath(); g.moveTo(0, 8); g.lineTo(0, -44); g.moveTo(0, -4); g.lineTo(-26, -26); g.moveTo(0, -4); g.lineTo(26, -26); g.moveTo(0, 6); g.lineTo(-20, -4); g.moveTo(0, 6); g.lineTo(20, -4); g.strokeStyle = 'rgba(80,25,5,.45)'; g.stroke();
    g.beginPath(); g.moveTo(0, 8); g.lineTo(0, 40); g.strokeStyle = vein; g.lineWidth = 3; g.stroke();
    return c;
  }
  function leaves() {
    const sp = [mapleSprite('#d9531e', '#8a2b0c'), mapleSprite('#e8832a', '#9c4a10'), mapleSprite('#c0392b', '#7a1d12'), mapleSprite('#f0a53a', '#a8641a'), mapleSprite('#b8651b', '#6b3510')];
    const f = faller({ sprites: sp, count: 24, size: [34, 78], g: 34, term: 64, sway: 40, spin: 0.1 });
    return f;
  }

  /* ===== AURORA / GALAXY ===== */
  function aurora() {
    let stars = [], shoot = null, nextShoot = 4;
    const blobs = [['122,60,255', 0.34], ['31,107,255', 0.3], ['18,214,196', 0.24], ['193,60,255', 0.26], ['60,120,255', 0.22]];
    return {
      init() { stars = Array.from({ length: small() ? 70 : 150 }, () => ({ x: rand(0, W), y: rand(0, H), r: rand(0.4, 1.5), ph: rand(0, TAU), sp: rand(0.6, 2.2) })); },
      draw(dt, t) {
        ctx.globalCompositeOperation = 'lighter';
        blobs.forEach((b, i) => {
          const x = W * (0.5 + 0.42 * Math.sin(t * (0.07 + i * 0.023) + i * 1.7)), y = H * (0.5 + 0.38 * Math.cos(t * (0.05 + i * 0.019) + i * 2.3));
          const r = Math.max(W, H) * (0.38 + 0.08 * Math.sin(t * 0.2 + i));
          const g = ctx.createRadialGradient(x, y, 0, x, y, r); g.addColorStop(0, 'rgba(' + b[0] + ',' + b[1] + ')'); g.addColorStop(1, 'rgba(' + b[0] + ',0)');
          ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
        });
        // dải cực quang
        for (let k = 0; k < 3; k++) {
          ctx.beginPath();
          const base = H * (0.22 + k * 0.1), amp = 40 + k * 14;
          ctx.moveTo(0, base);
          for (let x = 0; x <= W; x += 14) ctx.lineTo(x, base + Math.sin(x * 0.006 + t * (0.5 + k * 0.17) + k) * amp + Math.sin(x * 0.015 - t * 0.7) * 14);
          ctx.lineTo(W, base + 260); ctx.lineTo(0, base + 260); ctx.closePath();
          const g = ctx.createLinearGradient(0, base - 60, 0, base + 260);
          const c = ['40,255,170', '90,140,255', '190,90,255'][k]; g.addColorStop(0, 'rgba(' + c + ',0)'); g.addColorStop(0.25, 'rgba(' + c + ',0.16)'); g.addColorStop(1, 'rgba(' + c + ',0)');
          ctx.fillStyle = g; ctx.fill();
        }
        ctx.globalCompositeOperation = 'source-over';
        for (const s of stars) { ctx.globalAlpha = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * s.sp + s.ph)); ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, TAU); ctx.fill(); }
        ctx.globalAlpha = 1;
        nextShoot -= dt;
        if (nextShoot <= 0 && !shoot) { shoot = { x: rand(W * 0.2, W), y: rand(0, H * 0.4), vx: -rand(500, 800), vy: rand(220, 360), life: 1 }; nextShoot = rand(5, 11); }
        if (shoot) {
          shoot.x += shoot.vx * dt; shoot.y += shoot.vy * dt; shoot.life -= dt * 1.1;
          const g = ctx.createLinearGradient(shoot.x, shoot.y, shoot.x - shoot.vx * 0.12, shoot.y - shoot.vy * 0.12); g.addColorStop(0, 'rgba(255,255,255,' + Math.max(0, shoot.life) + ')'); g.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.strokeStyle = g; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(shoot.x, shoot.y); ctx.lineTo(shoot.x - shoot.vx * 0.12, shoot.y - shoot.vy * 0.12); ctx.stroke();
          if (shoot.life <= 0) shoot = null;
        }
      }
    };
  }

  /* ===== MẠCH TRẮNG: mọc dần từ mép trái, vài xung chạy nhẹ ===== */
  function circuit() {
    let traces = [];
    function build() {
      traces = [];
      const n = small() ? 9 : 16;
      for (let i = 0; i < n; i++) {
        let x = -10, y = (H * (i + 0.5)) / n + rand(-18, 18);
        const pts = [[x, y]], maxX = W * rand(0.22, 0.5);
        let guard = 0;
        while (x < maxX && guard++ < 14) {
          const run = rand(50, 200); x += run; pts.push([x, y]);
          if (Math.random() < 0.8) { const d = rand(30, 110) * (Math.random() < 0.5 ? -1 : 1); x += Math.abs(d); y += d; y = Math.max(10, Math.min(H - 10, y)); pts.push([x, y]); }
        }
        let len = 0; const cum = [0];
        for (let k = 1; k < pts.length; k++) { len += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]); cum.push(len); }
        traces.push({ pts, cum, len, delay: rand(0, 6), prog: 0, speed: rand(110, 220), hold: 0, fade: 1, pulse: -1, pulseWait: rand(3, 12), a: rand(0.22, 0.42) });
      }
    }
    const at = (tr, d) => {
      d = Math.max(0, Math.min(tr.len, d));
      for (let k = 1; k < tr.pts.length; k++) if (tr.cum[k] >= d) { const f = (d - tr.cum[k - 1]) / (tr.cum[k] - tr.cum[k - 1] || 1); return [tr.pts[k - 1][0] + (tr.pts[k][0] - tr.pts[k - 1][0]) * f, tr.pts[k - 1][1] + (tr.pts[k][1] - tr.pts[k - 1][1]) * f]; }
      return tr.pts[tr.pts.length - 1];
    };
    return {
      init: build,
      draw(dt, t) {
        let allDone = true;
        for (const tr of traces) {
          if (tr.delay > 0) { tr.delay -= dt; allDone = false; continue; }
          if (tr.prog < tr.len) { tr.prog += tr.speed * dt; allDone = false; }
          else { tr.hold += dt; if (tr.hold > 22) tr.fade -= dt * 0.5; if (tr.fade > 0) allDone = false; tr.pulseWait -= dt; if (tr.pulseWait <= 0 && tr.pulse < 0) tr.pulse = 0; }
          if (tr.fade <= 0) continue;
          ctx.globalAlpha = tr.a * Math.max(0, tr.fade);
          ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.3; ctx.lineJoin = 'round'; ctx.beginPath();
          ctx.moveTo(tr.pts[0][0], tr.pts[0][1]);
          for (let k = 1; k < tr.pts.length; k++) {
            if (tr.cum[k] <= tr.prog) ctx.lineTo(tr.pts[k][0], tr.pts[k][1]);
            else { const p = at(tr, tr.prog); ctx.lineTo(p[0], p[1]); break; }
          }
          ctx.stroke();
          const end = at(tr, Math.min(tr.prog, tr.len));
          ctx.globalAlpha = Math.min(1, tr.a * 1.8) * Math.max(0, tr.fade);
          ctx.beginPath(); ctx.arc(end[0], end[1], tr.prog >= tr.len ? 4 : 2.2, 0, TAU); ctx.lineWidth = 1.4; tr.prog >= tr.len ? ctx.stroke() : (ctx.fillStyle = '#fff', ctx.fill());
          if (tr.pulse >= 0) {
            tr.pulse += 190 * dt; if (tr.pulse > tr.len) { tr.pulse = -1; tr.pulseWait = rand(8, 20); }
            else { const p = at(tr, tr.pulse), g = ctx.createRadialGradient(p[0], p[1], 0, p[0], p[1], 9); g.addColorStop(0, 'rgba(255,255,255,.95)'); g.addColorStop(1, 'rgba(255,255,255,0)'); ctx.globalAlpha = Math.max(0, tr.fade); ctx.fillStyle = g; ctx.fillRect(p[0] - 9, p[1] - 9, 18, 18); }
          }
        }
        ctx.globalAlpha = 1;
        if (allDone) build();
      }
    };
  }

  /* ===== ĐIỆN: sét chạy 4 mép + 4 góc + tia chạy vòng quanh màn hình ===== */
  function electric(rgb) {
    // rgb: [glowR,G,B] , core luôn trắng ngả màu
    let corners = [], edges = [], flashT = rand(3, 6), flash = 0, runner = 0;
    const col = (a) => 'rgba(' + rgb[0] + ',' + rgb[1] + ',' + rgb[2] + ',' + a + ')';
    function jag(x1, y1, x2, y2, disp, out, depth) {
      if (depth === 0 || Math.hypot(x2 - x1, y2 - y1) < 8) { out.push([x2, y2]); return; }
      const mx = (x1 + x2) / 2 + rand(-disp, disp), my = (y1 + y2) / 2 + rand(-disp, disp);
      jag(x1, y1, mx, my, disp / 1.9, out, depth - 1); jag(mx, my, x2, y2, disp / 1.9, out, depth - 1);
    }
    function boltFrom(x, y, ang, len, depth, lines) {
      const pts = [[x, y]]; let cx = x, cy = y, a = ang, L = 0;
      while (L < len) {
        const step = rand(9, 17); a += rand(-0.5, 0.5); cx += Math.cos(a) * step; cy += Math.sin(a) * step; L += step; pts.push([cx, cy]);
        if (depth > 0 && Math.random() < 0.16) boltFrom(cx, cy, a + (Math.random() < 0.5 ? -1 : 1) * rand(0.5, 1.1), (len - L) * rand(0.35, 0.7), depth - 1, lines);
      }
      lines.push({ pts, w: 1 + depth * 0.7 });
    }
    function perim(s) { // s: 0..1 quanh chu vi -> điểm
      const P = 2 * (W + H); let d = ((s % 1) + 1) % 1 * P;
      if (d < W) return [d, 0]; d -= W; if (d < H) return [W, d]; d -= H; if (d < W) return [W - d, H]; d -= W; return [0, H - d];
    }
    function genEdge(e) {
      const ins = 6, out = [];
      const seg = [[ins, ins, W - ins, ins], [W - ins, ins, W - ins, H - ins], [W - ins, H - ins, ins, H - ins], [ins, H - ins, ins, ins]][e];
      out.push([seg[0], seg[1]]); jag(seg[0], seg[1], seg[2], seg[3], 16, out, 6);
      return out;
    }
    function genCorner(c) {
      const lines = [], R = Math.min(W, H) * rand(0.2, 0.34);
      const base = [Math.PI / 4, (3 * Math.PI) / 4, (-3 * Math.PI) / 4, -Math.PI / 4][c];
      const pos = [[0, 0], [W, 0], [W, H], [0, H]][c];
      for (let k = 0; k < 2; k++) boltFrom(pos[0], pos[1], base + rand(-0.5, 0.5), R * rand(0.7, 1), 2, lines);
      return lines;
    }
    function stroke(pts, w, a) {
      ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.strokeStyle = col(a * 0.14); ctx.lineWidth = w * 9; ctx.stroke();
      ctx.strokeStyle = col(a * 0.4); ctx.lineWidth = w * 3.6; ctx.stroke();
      ctx.strokeStyle = 'rgba(235,250,255,' + Math.min(1, a * 1.05) + ')'; ctx.lineWidth = w * 1.1; ctx.stroke();
    }
    return {
      init() {
        corners = [0, 1, 2, 3].map((c) => ({ lines: genCorner(c), t: rand(0, 0.2), c }));
        edges = [0, 1, 2, 3].map((e) => ({ pts: genEdge(e), t: rand(0, 0.15), e }));
      },
      draw(dt, t) {
        ctx.globalCompositeOperation = 'lighter'; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
        flashT -= dt; if (flashT <= 0) { flash = 0.07; flashT = rand(3, 7); } if (flash > 0) { ctx.fillStyle = col(flash); ctx.fillRect(0, 0, W, H); flash -= dt * 0.35; }
        for (const e of edges) { e.t -= dt; if (e.t <= 0) { e.pts = genEdge(e.e); e.t = rand(0.07, 0.16); } stroke(e.pts, 0.9, 0.55 + Math.random() * 0.3); }
        for (const c of corners) { c.t -= dt; if (c.t <= 0) { c.lines = genCorner(c.c); c.t = rand(0.1, 0.26); } const a = Math.random() < 0.12 ? 0.25 : 0.8 + Math.random() * 0.2; c.lines.forEach((l) => stroke(l.pts, l.w * 0.9, a)); }
        // tia sáng chạy vòng quanh màn hình
        runner += dt * 0.11;
        const out = []; const a0 = perim(runner), a1 = perim(runner + 0.03);
        out.push(a0); const mid = []; jag(a0[0], a0[1], a1[0], a1[1], 18, mid, 5); mid.forEach((p) => out.push(p));
        stroke(out, 2.1, 1);
        const g = ctx.createRadialGradient(a0[0], a0[1], 0, a0[0], a0[1], 70); g.addColorStop(0, col(0.55)); g.addColorStop(1, col(0)); ctx.fillStyle = g; ctx.fillRect(a0[0] - 70, a0[1] - 70, 140, 140);
        // thêm tia thứ hai chạy ngược
        const b0 = perim(0.5 - runner * 0.8), b1 = perim(0.5 - runner * 0.8 - 0.022); const o2 = [b0]; jag(b0[0], b0[1], b1[0], b1[1], 14, o2, 5); stroke(o2, 1.5, 0.85);
        ctx.globalCompositeOperation = 'source-over';
      }
    };
  }

  const THEMES = {
    snow, sakura, leaves, aurora, circuit,
    electric: () => electric([60, 160, 255]),
    volt: () => electric([90, 255, 60])
  };
})();
