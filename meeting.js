/* ChatX - Phòng họp kiểu Zoom (chỉ group, tối đa 5 người)
 * - Lưới camera, chia sẻ màn hình (khung lớn + dải người tham gia), bảng vẽ chung.
 * - Khung chat của group nằm bên TRÁI, phòng họp bên PHẢI (giống Zoom có khung chat bên cạnh).
 * - WebRTC mesh; tín hiệu đi qua server bằng sự kiện webrtc:signal (type bắt đầu bằng "mt_").
 * - Mỗi kết nối có 4 "transceiver" cố định: 0 = mic, 1 = camera, 2 = hình màn hình, 3 = âm thanh màn hình.
 *   Bật/tắt chỉ dùng replaceTrack nên không cần đàm phán lại.
 */
(function () {
  const ICE = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }] };
  const COLORS = ['#ffd60a', '#30d158', '#64d2ff', '#ff6b9d', '#bf5af2', '#ff9f0a'];
  const BW = 1280, BH = 720;

  function init(cfg) {
    const CX = cfg.CX, socket = cfg.socket, roomId = cfg.roomId, esc = CX.esc;
    const me = () => cfg.getMe();
    const colorOf = (n) => { let h = 0; for (const c of String(n)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return COLORS[h % COLORS.length]; };

    const el = document.createElement('aside');
    el.className = 'meet hidden';
    el.innerHTML =
      '<div class="meet-bar"><span class="t" id="mtTitle">🎥 Phòng họp</span><span class="muted" id="mtNote"></span>' +
      '<button class="btn sm" id="mtFs" title="Toàn màn hình">⤢</button></div>' +
      '<div class="meet-area"><div class="meet-main hidden" id="mtMain"></div><div class="meet-strip" id="mtStrip"></div></div>' +
      '<div class="meet-ctl">' +
      '<button class="btn" id="mtMic">🎤 Mic</button><button class="btn" id="mtCam">📷 Camera</button>' +
      (CX.canShareScreen ? '<button class="btn" id="mtScr">🖥️ Chia sẻ màn hình</button>' : '') +
      '<button class="btn" id="mtBoard">🖍️ Bảng vẽ</button><button class="btn danger" id="mtLeave">📞 Rời phòng</button></div>';
    cfg.host.appendChild(el);
    const $ = (s) => el.querySelector(s);
    const mainEl = $('#mtMain'), stripEl = $('#mtStrip');

    let inMeet = false, allowed = new Set(), count = 0, max = 5, focus = null;
    const peers = {};                 // sid -> {sid,user,pc,tr[],cam:MediaStream,scr:MediaStream,st,q[]}
    const local = { mic: null, cam: null, scr: null, scrA: null };
    const st = { mic: false, cam: false, screen: false };
    const board = { on: false, strokes: [] };
    const tiles = {};
    const selfCam = new MediaStream();

    const sig = (sid, type, data) => socket.emit('webrtc:signal', { toSocketId: sid, type, signalData: data || {} });
    const everyone = (fn) => Object.values(peers).forEach(fn);

    /* ---------- tile ---------- */
    function getTile(key) {
      if (tiles[key]) return tiles[key];
      const d = document.createElement('div');
      d.className = 'mt-tile'; d.dataset.k = key;
      d.innerHTML = '<video autoplay playsinline></video><div class="mt-av"></div><div class="mt-cap"><span></span><i></i></div>';
      d.addEventListener('click', (e) => { if (e.target.closest('button,input,canvas')) return; focus = focus === key ? null : key; render(); });
      const t = tiles[key] = { key, el: d, v: d.querySelector('video'), av: d.querySelector('.mt-av'), cap: d.querySelector('.mt-cap span'), mic: d.querySelector('.mt-cap i') };
      return t;
    }
    function setStream(t, stream, muted) {
      t.v.muted = !!muted;
      if (t.v.srcObject !== stream) { t.v.srcObject = stream; t.v.play && t.v.play().catch(() => {}); }
    }

    /* ---------- bảng vẽ ---------- */
    let boardCv = null, boardG = null, penColor = null;
    function boardTile() {
      const key = 'board';
      if (tiles[key]) return tiles[key];
      const d = document.createElement('div');
      d.className = 'mt-tile board'; d.dataset.k = key;
      d.innerHTML = '<canvas width="' + BW + '" height="' + BH + '"></canvas><div class="mt-cap"><span>🖍️ Bảng vẽ chung</span><input type="color" title="Màu bút"><button class="btn sm" data-c>Xóa bảng</button><button class="btn sm" data-f title="Phóng to / thu nhỏ">⤢</button></div>';
      boardCv = d.querySelector('canvas'); boardG = boardCv.getContext('2d');
      penColor = colorOf(me());
      const ci = d.querySelector('input'); ci.value = penColor; ci.oninput = () => (penColor = ci.value);
      d.querySelector('[data-c]').onclick = () => { board.strokes = []; clearBoard(); everyone((p) => sig(p.sid, 'mt_clear')); };
      d.querySelector('[data-f]').onclick = () => { focus = focus === key ? null : key; render(); };
      let last = null;
      const pos = (e) => { const r = boardCv.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; };
      boardCv.addEventListener('pointerdown', (e) => { e.preventDefault(); boardCv.setPointerCapture(e.pointerId); last = pos(e); });
      boardCv.addEventListener('pointermove', (e) => {
        if (!last) return;
        const p = pos(e), s = { a: last[0], b: last[1], x: p[0], y: p[1], c: penColor, w: 4 };
        last = p; addSeg(s, true);
      });
      const end = () => { last = null; };
      boardCv.addEventListener('pointerup', end); boardCv.addEventListener('pointercancel', end);
      return (tiles[key] = { key, el: d, board: true });
    }
    function drawSeg(s) {
      if (!boardG) return;
      boardG.strokeStyle = s.c; boardG.lineWidth = s.w * 1.4; boardG.lineCap = 'round';
      boardG.beginPath(); boardG.moveTo(s.a * BW, s.b * BH); boardG.lineTo(s.x * BW, s.y * BH); boardG.stroke();
    }
    function addSeg(s, mine) {
      if (board.strokes.length < 6000) board.strokes.push(s);
      drawSeg(s);
      if (mine) everyone((p) => sig(p.sid, 'mt_draw', s));
    }
    function clearBoard() { if (boardG) boardG.clearRect(0, 0, BW, BH); }
    function redrawBoard() { clearBoard(); board.strokes.forEach(drawSeg); }

    /* ---------- vẽ giao diện ---------- */
    function render() {
      if (!inMeet) return;
      const wanted = [];
      const list = [{ key: 'cam:self', user: me(), self: true, s: st }];
      Object.values(peers).forEach((p) => list.push({ key: 'cam:' + p.sid, user: p.user, p, s: p.st }));
      list.forEach((it) => {
        wanted.push(it.key);
        const t = getTile(it.key);
        t.el.classList.toggle('self', !!it.self);
        t.cap.textContent = it.user + (it.self ? ' (Bạn)' : '');
        t.mic.textContent = it.s.mic ? '' : '🔇';
        t.el.classList.toggle('nocam', !it.s.cam);
        t.av.innerHTML = CX.avatar(cfg.avatarOf(it.user), it.user);
        setStream(t, it.self ? selfCam : it.p.cam, it.self);
      });
      Object.values(peers).forEach((p) => {
        if (!p.st.screen) return;
        const key = 'scr:' + p.sid; wanted.push(key);
        const t = getTile(key);
        t.cap.textContent = '🖥️ Màn hình của ' + p.user;
        t.mic.textContent = '';
        setStream(t, p.scr, false);
      });
      if (board.on) { wanted.push('board'); boardTile(); }
      Object.keys(tiles).forEach((k) => { if (!wanted.includes(k)) { tiles[k].el.remove(); if (k === 'board') { boardCv = boardG = null; } delete tiles[k]; if (focus === k) focus = null; } });
      if (focus && !tiles[focus]) focus = null;
      let main = focus;
      if (!main && board.on) main = 'board';
      if (!main) { const s = Object.values(peers).find((p) => p.st.screen); if (s) main = 'scr:' + s.sid; }
      const mk = main && tiles[main] ? main : null;
      mainEl.classList.toggle('hidden', !mk);
      stripEl.classList.toggle('grid', !mk);
      stripEl.dataset.n = wanted.length;
      Object.keys(tiles).forEach((k) => {
        const target = k === mk ? mainEl : stripEl;
        const t = tiles[k];
        if (t.el.parentNode !== target) { target.appendChild(t.el); if (t.v) t.v.play && t.v.play().catch(() => {}); }
        t.el.classList.toggle('main', k === mk);
      });
      if (board.on && boardG) redrawBoard();
      $('#mtTitle').textContent = '🎥 Phòng họp (' + count + '/' + max + ')';
      $('#mtNote').textContent = st.screen ? ' · Bạn đang chia sẻ màn hình' : '';
      $('#mtMic').classList.toggle('off', !st.mic); $('#mtMic').textContent = st.mic ? '🎤 Mic' : '🔇 Mic';
      $('#mtCam').classList.toggle('off', !st.cam); $('#mtCam').textContent = st.cam ? '📷 Camera' : '🚫 Camera';
      const sb = $('#mtScr'); if (sb) { sb.classList.toggle('on', st.screen); sb.textContent = st.screen ? '⏹ Dừng chia sẻ' : '🖥️ Chia sẻ màn hình'; }
      $('#mtBoard').classList.toggle('on', board.on);
    }

    /* ---------- trạng thái ---------- */
    function sendState(sid) {
      const data = { mic: st.mic, cam: st.cam, screen: st.screen };
      if (sid) sig(sid, 'mt_state', data); else everyone((p) => sig(p.sid, 'mt_state', data));
    }
    function syncSelf() {
      selfCam.getTracks().forEach((t) => selfCam.removeTrack(t));
      if (local.cam) selfCam.addTrack(local.cam);
      // âm thanh của chính mình không phát lại (tránh vang)
    }
    function applyLocal(p) {
      if (!p.tr || p.tr.length < 4) return;
      const want = [local.mic, local.cam, local.scr, local.scrA];
      p.tr.forEach((tr, i) => { try { tr.sender.replaceTrack(want[i] || null).catch(() => {}); } catch (e) {} });
    }
    const attachAll = () => everyone(applyLocal);
    function changed() { syncSelf(); attachAll(); sendState(); render(); }

    /* ---------- kết nối ngang hàng ---------- */
    function makePC(sid, user) {
      const pc = new RTCPeerConnection(ICE);
      const p = peers[sid] = { sid, user, pc, tr: [], cam: new MediaStream(), scr: new MediaStream(), st: { mic: false, cam: false, screen: false }, q: [] };
      pc.ontrack = (e) => {
        const mid = Number(e.transceiver && e.transceiver.mid);
        (mid >= 2 ? p.scr : p.cam).addTrack(e.track);
        e.track.onunmute = () => render();
        render();
      };
      pc.onicecandidate = (e) => { if (e.candidate) sig(sid, 'mt_ice', { c: e.candidate }); };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed') { CX.toast('Mất kết nối với ' + user, { type: 'err' }); closePeer(sid); }
      };
      return p;
    }
    function closePeer(sid) {
      const p = peers[sid]; if (!p) return;
      try { p.pc.close(); } catch (e) {}
      delete peers[sid]; render();
    }
    async function connectTo(o) {
      const p = makePC(o.sid, o.user);
      p.tr = [p.pc.addTransceiver('audio', { direction: 'sendrecv' }), p.pc.addTransceiver('video', { direction: 'sendrecv' }), p.pc.addTransceiver('video', { direction: 'sendrecv' }), p.pc.addTransceiver('audio', { direction: 'sendrecv' })];
      applyLocal(p);
      const off = await p.pc.createOffer(); await p.pc.setLocalDescription(off);
      sig(o.sid, 'mt_offer', { sdp: p.pc.localDescription });
      sendState(o.sid);
    }
    async function onOffer(sid, user, s) {
      if (peers[sid]) closePeer(sid);
      const p = makePC(sid, user), pc = p.pc;
      await pc.setRemoteDescription(s.sdp);
      while (p.q.length) { try { await pc.addIceCandidate(p.q.shift()); } catch (e) {} }
      p.tr = pc.getTransceivers().slice().sort((a, b) => Number(a.mid) - Number(b.mid)).slice(0, 4);
      p.tr.forEach((t) => { try { t.direction = 'sendrecv'; } catch (e) {} });
      applyLocal(p);
      const ans = await pc.createAnswer(); await pc.setLocalDescription(ans);
      sig(sid, 'mt_answer', { sdp: pc.localDescription });
      sendState(sid);
      if (board.on) { sig(sid, 'mt_board', { on: true }); sig(sid, 'mt_boardsync', { strokes: board.strokes }); }
    }

    socket.on('webrtc:signal', async (d) => {
      const type = d.type || '';
      if (type === 'admin_off') return adminOff(d);
      if (type.indexOf('mt_') !== 0 || !inMeet) return;
      const sid = d.fromSocketId, s = d.signalData || {};
      if (!allowed.has(sid)) return; // chỉ nhận từ người đang trong phòng họp của group
      try {
        if (type === 'mt_offer') return await onOffer(sid, d.fromUser, s);
        const p = peers[sid]; if (!p) return;
        if (type === 'mt_answer') { await p.pc.setRemoteDescription(s.sdp); while (p.q.length) { try { await p.pc.addIceCandidate(p.q.shift()); } catch (e) {} } }
        else if (type === 'mt_ice') { if (p.pc.remoteDescription) { try { await p.pc.addIceCandidate(s.c); } catch (e) {} } else p.q.push(s.c); }
        else if (type === 'mt_state') { p.st = { mic: !!s.mic, cam: !!s.cam, screen: !!s.screen }; render(); }
        else if (type === 'mt_board') { board.on = !!s.on; if (!board.on) board.strokes = []; render(); }
        else if (type === 'mt_boardsync') { board.strokes = (s.strokes || []).slice(0, 6000); redrawBoard(); }
        else if (type === 'mt_draw') { addSeg(s, false); }
        else if (type === 'mt_clear') { board.strokes = []; clearBoard(); }
      } catch (e) { console.warn('meet', type, e); }
    });

    function adminOff(d) {
      const s = d.signalData || {}, g = cfg.getGroup();
      if (!g || d.fromUser !== g.admin || s.target !== me()) return;
      if (!inMeet) return;
      if ((s.what === 'cam' || s.what === 'all') && local.cam) { local.cam.stop(); local.cam = null; st.cam = false; }
      if ((s.what === 'mic' || s.what === 'all') && local.mic) { local.mic.stop(); local.mic = null; st.mic = false; }
      changed();
      CX.toast('Admin đã tắt ' + (s.what === 'cam' ? 'camera' : s.what === 'mic' ? 'mic' : 'camera và mic') + ' của bạn', { type: 'err' });
    }

    /* ---------- danh sách phòng ---------- */
    socket.on('meet:update', (d) => {
      if (!d || d.roomId !== roomId) return;
      count = d.list.length; cfg.onCount && cfg.onCount(count, max);
      if (!inMeet) return;
      allowed = new Set(d.list.map((x) => x.sid).filter((x) => x !== socket.id));
      Object.keys(peers).forEach((sid) => { if (!allowed.has(sid)) closePeer(sid); });
      render();
    });
    socket.on('connect', () => { if (inMeet) { teardown(); CX.toast('Mất kết nối, bạn đã rời phòng họp', { type: 'err' }); } });
    window.addEventListener('beforeunload', () => { if (inMeet) socket.emit('meet:leave'); });

    function refresh() { socket.emit('meet:info', roomId, (r) => { if (!r) return; max = r.max || 5; count = r.list.length; cfg.onCount && cfg.onCount(count, max); }); }

    /* ---------- vào / rời ---------- */
    async function gum(c) { try { return await navigator.mediaDevices.getUserMedia(c); } catch (e) { return null; } }
    function open() {
      if (inMeet) { show(true); return; }
      if (!navigator.mediaDevices) { CX.toast('Cần mở bằng https hoặc localhost để dùng camera/mic', { type: 'err' }); return; }
      if (count >= max) { CX.toast('Phòng họp đã đủ ' + max + ' người', { type: 'err' }); return; }
      CX.modal({
        title: '🎥 Vào phòng họp', width: 420,
        html: '<p class="muted" style="margin-top:0">Phòng họp tối đa ' + max + ' người, chỉ dành cho group này. Khung chat nằm bên trái, phòng họp bên phải.</p>' +
          '<label class="row" style="cursor:pointer"><input type="checkbox" id="jMic" checked> <span>🎤 Bật micro</span></label>' +
          '<label class="row" style="cursor:pointer"><input type="checkbox" id="jCam" checked> <span>📷 Bật camera</span></label>',
        actions: [{ text: 'Hủy' }, { text: 'Vào họp', cls: 'primary', onClick: (api) => { join(api.el.querySelector('#jMic').checked, api.el.querySelector('#jCam').checked); } }]
      });
    }
    async function join(wantMic, wantCam) {
      let s = null;
      if (wantMic || wantCam) {
        s = await gum({ audio: wantMic, video: wantCam });
        if (!s && wantMic && wantCam) s = await gum({ audio: true });
        if (!s) CX.toast('Không bật được camera/mic, bạn vẫn vào họp để xem và nghe', { type: 'err' });
      }
      local.mic = s && s.getAudioTracks()[0] || null; local.cam = s && s.getVideoTracks()[0] || null;
      st.mic = !!local.mic; st.cam = !!local.cam; st.screen = false;
      socket.emit('meet:join', roomId, (res) => {
        if (!res || !res.ok) { releaseLocal(); CX.toast((res && res.msg) || 'Không vào được phòng họp', { type: 'err' }); return; }
        inMeet = true; max = res.max || 5; allowed = new Set(res.others.map((o) => o.sid));
        syncSelf(); show(true);
        res.others.forEach((o) => connectTo(o).catch((e) => console.warn('connect', e)));
        render();
      });
    }
    function show(on) { el.classList.toggle('hidden', !on); cfg.onOpen && cfg.onOpen(on); }
    function releaseLocal() { Object.keys(local).forEach((k) => { if (local[k]) { try { local[k].stop(); } catch (e) {} local[k] = null; } }); }
    function teardown() {
      inMeet = false;
      Object.keys(peers).forEach((sid) => { try { peers[sid].pc.close(); } catch (e) {} delete peers[sid]; });
      releaseLocal(); syncSelf();
      Object.keys(tiles).forEach((k) => { tiles[k].el.remove(); delete tiles[k]; });
      boardCv = boardG = null; board.on = false; board.strokes = []; focus = null; st.mic = st.cam = st.screen = false;
      show(false);
    }
    function leave() { socket.emit('meet:leave'); teardown(); }

    /* ---------- điều khiển ---------- */
    $('#mtLeave').onclick = leave;
    $('#mtFs').onclick = () => { (el.requestFullscreen || el.webkitRequestFullscreen || (() => {})).call(el); };
    $('#mtMic').onclick = async () => {
      if (!local.mic) {
        const s = await gum({ audio: true });
        if (!s) { CX.toast('Không bật được micro', { type: 'err' }); return; }
        local.mic = s.getAudioTracks()[0]; st.mic = true;
      } else { local.mic.enabled = !local.mic.enabled; st.mic = local.mic.enabled; }
      changed();
    };
    $('#mtCam').onclick = async () => {
      if (local.cam) { local.cam.stop(); local.cam = null; st.cam = false; }
      else {
        const s = await gum({ video: true });
        if (!s) { CX.toast('Không bật được camera', { type: 'err' }); return; }
        local.cam = s.getVideoTracks()[0]; st.cam = true;
      }
      changed();
    };
    const scrBtn = $('#mtScr');
    if (scrBtn) scrBtn.onclick = async () => {
      if (st.screen) { stopScreen(); return; }
      if (Object.values(peers).some((p) => p.st.screen)) { CX.toast('Đang có người chia sẻ màn hình, hãy chờ họ dừng', { type: 'err' }); return; }
      let s;
      try { s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true }); }
      catch (e) { CX.toast('Không thể chia sẻ màn hình: ' + (e.message || e.name), { type: 'err' }); return; }
      local.scr = s.getVideoTracks()[0]; local.scrA = s.getAudioTracks()[0] || null; st.screen = true;
      local.scr.addEventListener('ended', stopScreen);
      changed();
    };
    function stopScreen() {
      if (local.scr) { local.scr.stop(); local.scr = null; }
      if (local.scrA) { local.scrA.stop(); local.scrA = null; }
      if (!st.screen) return;
      st.screen = false; changed();
    }
    $('#mtBoard').onclick = () => {
      board.on = !board.on; if (!board.on) board.strokes = [];
      everyone((p) => sig(p.sid, 'mt_board', { on: board.on }));
      render();
    };

    return { open, leave, refresh, isOpen: () => inMeet, show };
  }

  window.ChatMeet = { init };
})();
