/* ChatX - lõi khung chat dùng chung cho woldchat.html và groupchat.html */
(function () {
  const CX = window.ChatX, socket = CX.socket, esc = CX.esc;
  const MAX = 10 * 1024 * 1024; // 10MB / tệp (server cho phép ~15MB gói tin)
  const ICE = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }] };
  const KIND_LABEL = { camera: '📷 Camera', screen: '🖥️ Màn hình' };

  const TEMPLATE = `
  <div class="chat-page"><div class="chat-shell hud">
    <header class="chat-head">
      <a class="icon-btn" href="/wold.html" title="Về menu">←</a>
      <div class="info"><span id="hAvatar"></span><div style="min-width:0"><div class="title" id="hTitle">...</div><div class="sub" id="hSub"></div></div></div>
      <a class="btn sm primary hidden" id="adminBtn">🛡️ Admin</a>
      <button class="icon-btn" id="memBtn" title="Thành viên">👥</button>
    </header>
    <div class="chat-main">
      <section class="chat-col">
        <div class="streams hidden" id="streams"></div>
        <div class="banners" id="banners"></div>
        <div class="msgs" id="msgs"></div>
        <div class="composer">
          <div class="emoji-pop hud hidden" id="emojiPop"></div>
          <div class="tools">
            <button class="btn" data-act="camera">📷 Camera</button>
            <button class="btn" data-act="screen">🖥️ Màn hình</button>
            <button class="btn" data-act="image">🖼️ Ảnh/GIF</button>
            <button class="btn" data-act="video">🎞️ Video</button>
            <button class="btn" data-act="audio">🎵 Âm thanh</button>
            <button class="btn" data-act="file">📎 File</button>
            <button class="btn" data-act="emoji">😊 Emoji</button>
          </div>
          <div class="inputrow">
            <textarea class="input" id="msgInput" rows="1" placeholder="Nhập tin nhắn… (dán ảnh/GIF/link cũng được)"></textarea>
            <button class="btn primary" id="sendBtn">Gửi ➤</button>
          </div>
          <input type="file" id="fImage" accept="image/*" multiple hidden>
          <input type="file" id="fVideo" accept="video/*" multiple hidden>
          <input type="file" id="fAudio" accept="audio/*" multiple hidden>
          <input type="file" id="fFile" multiple hidden>
        </div>
      </section>
      <aside class="members hidden" id="members"></aside>
    </div>
  </div></div>`;

  /* ---------- hiển thị link / media ---------- */
  const URL_RE = /https?:\/\/[^\s<>"']+/gi;
  function classify(url) {
    let u; try { u = new URL(url); } catch (e) { return { t: 'link' }; }
    const p = u.pathname.toLowerCase(), h = u.hostname.toLowerCase();
    if (/\.(png|jpe?g|gif|webp|bmp|avif|svg)$/.test(p) || /(^|\.)(media\.tenor\.com|i\.giphy\.com|media\d*\.giphy\.com|i\.imgur\.com|gstatic\.com)$/.test(h)) return { t: 'image' };
    if (/\.(mp4|webm|mov|m4v|ogv)$/.test(p)) return { t: 'video' };
    if (/\.(mp3|wav|ogg|oga|m4a|aac|flac|opus)$/.test(p)) return { t: 'audio' };
    let id = null;
    if (/(^|\.)youtu\.be$/.test(h)) id = p.split('/')[1];
    else if (/(^|\.)youtube\.com$/.test(h)) id = u.searchParams.get('v') || (/^\/(shorts|embed|live)\//.test(p) ? p.split('/')[2] : null);
    if (id && /^[\w-]{6,15}$/.test(id)) return { t: 'youtube', id };
    return { t: 'link' };
  }
  const fmtSize = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

  function init(cfg) {
    const isWorld = cfg.mode === 'world';
    const roomId = isWorld ? 'room_world' : cfg.groupId;
    CX.currentRoom = roomId;
    document.getElementById('app').innerHTML = TEMPLATE;
    const $ = (s) => document.querySelector(s);
    const msgsEl = $('#msgs'), input = $('#msgInput');

    let me = null, group = null, players = [], onlineNames = new Set(), booted = false;
    const shares = {};   // kind -> {stream, peers:{sid:pc}}
    const viewers = {};  // "sid:kind" -> {pc, tile, sid, kind}
    const offers = {};   // "sid:kind" -> banner
    const msgInfo = {};  // id -> sender

    /* ---------- khởi động / đăng nhập lại ---------- */
    CX.start();
    CX.onLogin((u) => {
      me = u.username;
      if (booted) { Object.keys(shares).forEach((k) => stopShare(k, true)); Object.keys(viewers).forEach(removeViewer); }
      booted = true;
      socket.emit('menu:get_data', (d) => {
        if (!d) return;
        players = d.players || [];
        onlineNames = new Set(players.filter((p) => p.online).map((p) => p.username));
        if (!isWorld) {
          group = (d.groups || []).find((g) => g.id === roomId);
          if (!group || !group.members.includes(me)) { CX.toast('Bạn không thuộc group này', { type: 'err' }); setTimeout(() => CX.go('/wold.html'), 1200); return; }
        }
        renderHeader(); renderMembers();
        socket.emit('room:join', roomId);
        if (!isWorld) socket.emit('notify:clear_unread', group.name);
      });
    });

    function renderHeader() {
      if (isWorld) {
        $('#hAvatar').innerHTML = '<span class="avatar" style="font-size:1.3rem">🌐</span>';
        $('#hTitle').textContent = 'Chat World';
        $('#hSub').textContent = onlineNames.size + ' người online · phòng tự xóa định kỳ';
      } else {
        $('#hAvatar').innerHTML = group.avatar ? CX.avatar(group.avatar, group.name) : '<span class="avatar" style="font-size:1.3rem">👥</span>';
        $('#hTitle').textContent = group.name;
        const on = group.members.filter((m) => onlineNames.has(m)).length;
        $('#hSub').textContent = group.members.length + ' thành viên · ' + on + ' online';
        if (group.admin === me) { const a = $('#adminBtn'); a.classList.remove('hidden'); a.href = '/chatall/admin.html?id=' + encodeURIComponent(roomId); }
      }
    }
    function renderMembers() {
      const list = isWorld ? players.filter((p) => onlineNames.has(p.username)) : group.members.map((m) => players.find((p) => p.username === m) || { username: m });
      $('#members').innerHTML = '<h4>' + (isWorld ? 'Đang online (' + list.length + ')' : 'Thành viên (' + list.length + ')') + '</h4>' +
        list.map((p) => '<div class="mem">' + CX.avatar(p.avatar, p.username, 'sm') + '<span class="n"><i class="dot ' + (onlineNames.has(p.username) ? 'on' : '') + '"></i>' + esc(p.username) + '</span>' + (!isWorld && group.admin === p.username ? '<span class="tag">admin</span>' : '') + '</div>').join('');
    }
    $('#memBtn').onclick = () => $('#members').classList.toggle('hidden');
    socket.on('system:online_update', (d) => {
      onlineNames = new Set(d.users || []);
      if (!me) return;
      if (isWorld || group) { renderHeader(); renderMembers(); }
    });
    socket.on('group:updated', () => { if (!isWorld) CX.onLogin && socket.emit('menu:get_data', (d) => { const g = (d.groups || []).find((x) => x.id === roomId); if (g) { group = g; players = d.players; renderHeader(); renderMembers(); } }); });
    socket.on('group:room_info', (g) => { if (!isWorld && g.id === roomId) { group = Object.assign({}, group, g); renderHeader(); renderMembers(); } });

    /* ---------- tin nhắn ---------- */
    function sys(t) { const d = document.createElement('div'); d.className = 'sys'; d.textContent = t; msgsEl.appendChild(d); scrollDown(true); }
    function scrollDown(force) { if (force || msgsEl.scrollHeight - msgsEl.scrollTop - msgsEl.clientHeight < 160) msgsEl.scrollTop = msgsEl.scrollHeight; }
    function canDelete(sender) { return !isWorld && (sender === me || (group && group.admin === me)); }

    function renderMsg(m) {
      msgInfo[m.id] = m.sender;
      const mine = m.sender === me;
      const row = document.createElement('div');
      row.className = 'msg' + (mine ? ' me' : '');
      row.dataset.id = m.id;
      const text = m.text || '';
      const media = [];
      let html = '';
      if (text) {
        let last = 0, out = '';
        text.replace(URL_RE, (full, idx) => {
          let url = full.replace(/[.,;:!?)\]]+$/, '');
          out += esc(text.slice(last, idx));
          const c = classify(url);
          if (c.t !== 'link') media.push({ url, c });
          const soloEmbed = c.t !== 'link' && text.trim() === url;
          if (!soloEmbed) out += '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(url) + '</a>';
          last = idx + url.length;
          return full;
        });
        out += esc(text.slice(last));
        const plain = !media.length && !m.mediaData && text.length <= 24 && !/\s{2,}/.test(text) && !/^https?:/.test(text) && /[^\p{L}\p{N}\s]/u.test(text);
        html = out.trim() ? '<div class="mtext' + (plain ? ' big' : '') + '">' + out + '</div>' : '';
      }
      let mm = '';
      media.forEach(({ url, c }) => {
        if (c.t === 'image') mm += '<img src="' + esc(url) + '" referrerpolicy="no-referrer" loading="lazy" alt="">';
        else if (c.t === 'video') mm += '<video src="' + esc(url) + '" controls preload="metadata"></video>';
        else if (c.t === 'audio') mm += '<audio src="' + esc(url) + '" controls preload="none"></audio>';
        else if (c.t === 'youtube') mm += '<iframe src="https://www.youtube-nocookie.com/embed/' + esc(c.id) + '" allowfullscreen loading="lazy" referrerpolicy="strict-origin-when-cross-origin"></iframe>';
      });
      if (m.mediaData && /^data:/.test(m.mediaData)) {
        const d = esc(m.mediaData);
        if (m.mediaType === 'image' || m.mediaType === 'gif') mm += '<img src="' + d + '" alt="">';
        else if (m.mediaType === 'video') mm += '<video src="' + d + '" controls preload="metadata"></video>';
        else if (m.mediaType === 'audio') mm += '<audio src="' + d + '" controls></audio><span class="muted" style="font-size:.8rem">' + esc(m.fileName || '') + '</span>';
        else mm += '<a class="filebox" download="' + esc(m.fileName || 'file') + '" href="' + d + '">📎 <span>' + esc(m.fileName || 'Tệp đính kèm') + '</span> ⬇</a>';
      }
      row.innerHTML = CX.avatar(m.avatar, m.sender, 'sm') +
        '<div class="mbody"><div class="mhead"><b>' + esc(m.sender) + '</b><span class="time">' + esc(m.time || '') + '</span>' +
        (canDelete(m.sender) ? '<button class="del" title="Xóa tin nhắn">🗑️</button>' : '') + '</div>' + html + (mm ? '<div class="mmedia">' + mm + '</div>' : '') + '</div>';
      const del = row.querySelector('.del');
      if (del) del.onclick = () => { removeMsg(m.id); signal({ roomId }, 'delete_msg', { id: m.id }); };
      row.querySelectorAll('.mmedia img').forEach((im) => (im.onclick = () => { const lb = document.createElement('div'); lb.className = 'lightbox'; lb.innerHTML = '<img src="' + esc(im.src) + '" alt="">'; lb.onclick = () => lb.remove(); document.body.appendChild(lb); }));
      msgsEl.appendChild(row);
      return row;
    }
    function removeMsg(id) { const el = msgsEl.querySelector('[data-id="' + CSS.escape(id) + '"]'); if (el) el.remove(); }

    function renderAll(list) {
      msgsEl.innerHTML = '';
      (list || []).forEach(renderMsg);
      scrollDown(true);
    }
    socket.on('world:history', (list) => { if (isWorld) renderAll(list); });
    socket.on('room:history', (d) => { if (!isWorld && d.roomId === roomId) renderAll(d.messages); });
    socket.on('chat:receive_message', (m) => { if (m.roomId !== roomId) return; const near = msgsEl.scrollHeight - msgsEl.scrollTop - msgsEl.clientHeight < 200 || m.sender === me; renderMsg(m); if (near) scrollDown(true); });
    socket.on('world:clear', () => { if (isWorld) { msgsEl.innerHTML = ''; sys('🧹 Server đã dọn sạch phòng World'); } });
    socket.on('chat:room_cleared', () => { msgsEl.innerHTML = ''; sys('Phòng đã được xóa tin nhắn'); });

    let lastSend = 0;
    function send(p) {
      if (!me) return;
      const now = Date.now(); if (now - lastSend < 250) return; lastSend = now;
      const avatar = (CX.user && CX.user.avatar) || '';
      socket.emit('chat:send_message', { roomId, sender: me, avatar, text: p.text || '', mediaType: p.mediaType || null, mediaData: p.mediaData || null, fileName: p.fileName || '' });
      if (!isWorld && group) {
        const prev = p.text || (p.mediaType === 'image' ? '🖼️ [Ảnh]' : p.mediaType === 'video' ? '🎞️ [Video]' : p.mediaType === 'audio' ? '🎵 [Âm thanh]' : '📎 [Tệp]');
        group.members.filter((m) => m !== me).forEach((m) => socket.emit('notify:new_private_msg', { toUser: m, from: group.name, avatar: '', text: me + ': ' + prev.slice(0, 120), roomId }));
      }
    }
    function sendText() { const t = input.value.trim(); if (!t) return; send({ text: t.slice(0, 4000) }); input.value = ''; autosize(); }
    $('#sendBtn').onclick = sendText;
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendText(); } });
    const autosize = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 120) + 'px'; };
    input.addEventListener('input', autosize);

    /* ---------- gửi tệp ---------- */
    function readAsDataURL(f) { return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); }); }
    async function shrinkImage(f) {
      if (f.type === 'image/gif' || f.size < 1.2 * 1048576 || !/^image\/(png|jpeg|webp)$/.test(f.type)) return readAsDataURL(f);
      const url = URL.createObjectURL(f);
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
      const k = Math.min(1, 1600 / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      return c.toDataURL('image/jpeg', 0.85);
    }
    async function sendFile(f, forced) {
      if (!f) return;
      if (f.size > MAX) { CX.toast('"' + f.name + '" lớn hơn 10MB, hãy dán link thay thế', { type: 'err' }); return; }
      let type = forced || (f.type.startsWith('image/') ? 'image' : f.type.startsWith('video/') ? 'video' : f.type.startsWith('audio/') ? 'audio' : 'file');
      try {
        const t = CX.toast('Đang gửi ' + f.name + '…', { ms: 2000 });
        const data = type === 'image' ? await shrinkImage(f) : await readAsDataURL(f);
        lastSend = 0; send({ mediaType: type, mediaData: data, fileName: f.name }); t.remove();
      } catch (e) { CX.toast('Không gửi được tệp', { type: 'err' }); }
    }
    const pickers = { image: '#fImage', video: '#fVideo', audio: '#fAudio', file: '#fFile' };
    Object.keys(pickers).forEach((k) => {
      const el = $(pickers[k]);
      el.onchange = async () => { for (const f of el.files) { await sendFile(f, k === 'file' ? null : k); await new Promise((r) => setTimeout(r, 300)); } el.value = ''; };
    });
    input.addEventListener('paste', (e) => {
      const cd = e.clipboardData; if (!cd) return;
      const plain = cd.getData('text/plain').trim(), html = cd.getData('text/html');
      if (!plain && html) { // copy ảnh từ Google/web -> gửi bằng link để GIF vẫn chuyển động
        const mm = html.match(/<img[^>]+src=["'](https?:[^"']+)["']/i);
        if (mm) { e.preventDefault(); send({ text: mm[1].replace(/&amp;/g, '&') }); return; }
      }
      const files = [...(cd.files || [])];
      if (files.length) { e.preventDefault(); files.forEach((f) => sendFile(f)); }
    });
    const dropEl = document.querySelector('.chat-col');
    ['dragover', 'dragenter'].forEach((ev) => dropEl.addEventListener(ev, (e) => { e.preventDefault(); dropEl.classList.add('dropzone'); }));
    ['dragleave', 'drop'].forEach((ev) => dropEl.addEventListener(ev, (e) => { e.preventDefault(); dropEl.classList.remove('dropzone'); }));
    dropEl.addEventListener('drop', (e) => [...(e.dataTransfer.files || [])].forEach((f) => sendFile(f)));

    /* ---------- thanh công cụ ---------- */
    document.querySelectorAll('.tools [data-act]').forEach((b) => (b.onclick = () => {
      const a = b.dataset.act;
      if (a === 'camera' || a === 'screen') askShare(a);
      else if (a === 'emoji') toggleEmoji();
      else $(pickers[a]).click();
    }));

    /* ---------- emoji ---------- */
    const pop = $('#emojiPop');
    let emTab = 'kao', emQuery = '', sendNow = true;
    function toggleEmoji() { if (pop.classList.contains('hidden')) { pop.classList.remove('hidden'); drawEmoji(true); } else pop.classList.add('hidden'); }
    document.addEventListener('mousedown', (e) => { if (!pop.classList.contains('hidden') && !pop.contains(e.target) && !e.target.closest('[data-act=emoji]')) pop.classList.add('hidden'); });
    function drawEmoji(focus) {
      pop.innerHTML = '<div class="top"><div class="tabs"><button class="btn sm ' + (emTab === 'kao' ? 'act' : '') + '" data-t="kao">Mặt chữ (kaomoji)</button><button class="btn sm ' + (emTab === 'std' ? 'act' : '') + '" data-t="std">Emoji</button></div><input class="input" id="emQ" placeholder="Tìm tên emoji… (vd: khóc, cười, love)" value="' + esc(emQuery) + '"><label><input type="checkbox" id="emNow" ' + (sendNow ? 'checked' : '') + '> Gửi ngay</label></div><div class="body" id="emBody"></div>';
      const body = pop.querySelector('#emBody'), q = CX.norm(emQuery.trim());
      let html = '';
      if (emTab === 'kao') {
        (window.KAOMOJI || []).forEach((c) => c.groups.forEach((g) => {
          const labelHit = !q || CX.norm(c.cat + ' ' + g.label).includes(q);
          const items = labelHit ? g.items : g.items.filter((i) => CX.norm(i).includes(q));
          if (items.length) html += '<h5>' + esc(g.label) + '</h5><div class="grid">' + items.map((i) => '<button class="e k" data-v="' + esc(i) + '">' + esc(i) + '</button>').join('') + '</div>';
        }));
      } else {
        (window.STDEMOJI || []).forEach((c) => {
          const catHit = !q || CX.norm(c.cat).includes(q);
          const items = catHit ? c.items : c.items.filter((i) => CX.norm(i[1]).includes(q) || i[0] === q);
          if (items.length) html += '<h5>' + esc(c.cat) + '</h5><div class="grid">' + items.map((i) => '<button class="e" title="' + esc(i[1]) + '" data-v="' + esc(i[0]) + '">' + i[0] + '</button>').join('') + '</div>';
        });
      }
      body.innerHTML = html || '<p class="muted">Không tìm thấy emoji nào.</p>';
      pop.querySelectorAll('[data-t]').forEach((b) => (b.onclick = () => { emTab = b.dataset.t; drawEmoji(); }));
      const qi = pop.querySelector('#emQ');
      qi.oninput = () => { emQuery = qi.value; const pos = qi.selectionStart; drawEmoji(true); const n = pop.querySelector('#emQ'); n.setSelectionRange(pos, pos); };
      pop.querySelector('#emNow').onchange = (e) => (sendNow = e.target.checked);
      body.querySelectorAll('.e').forEach((b) => (b.onclick = () => {
        const v = b.dataset.v;
        if (sendNow) { lastSend = 0; send({ text: v }); } else { input.value += v; input.focus(); }
      }));
      if (focus) qi.focus();
    }

    /* ---------- chia sẻ camera / màn hình (WebRTC) ---------- */
    function signal(target, type, data) {
      socket.emit('webrtc:signal', Object.assign({ type, signalData: data }, target));
    }
    function askShare(kind) {
      if (!navigator.mediaDevices) { CX.toast('Cần mở bằng https hoặc localhost để chia sẻ', { type: 'err' }); return; }
      if (shares[kind]) { CX.toast('Bạn đang chia sẻ ' + KIND_LABEL[kind], { type: 'err' }); return; }
      CX.modal({
        title: 'Chia sẻ ' + (kind === 'camera' ? 'camera' : 'màn hình'), width: 420,
        html: '<label class="row" style="cursor:pointer"><input type="checkbox" id="shAudio" checked> <span>' + (kind === 'camera' ? '🎤 Chia sẻ âm thanh (micro)' : '🔊 Chia sẻ âm thanh của màn hình/tab') + '</span></label><p class="muted" style="font-size:.85rem">Mọi người trong phòng sẽ thấy nút “Xem” để mở luồng của bạn.</p>',
        actions: [{ text: 'Hủy' }, { text: 'Bắt đầu chia sẻ', cls: 'primary', onClick: (api) => { startShare(kind, api.el.querySelector('#shAudio').checked); } }]
      });
    }
    async function startShare(kind, audio) {
      let stream;
      try {
        stream = kind === 'camera' ? await navigator.mediaDevices.getUserMedia({ video: true, audio }) : await navigator.mediaDevices.getDisplayMedia({ video: true, audio });
      } catch (e) { CX.toast('Không thể bắt đầu: ' + (e.message || e.name), { type: 'err' }); return; }
      shares[kind] = { stream, peers: {} };
      stream.getVideoTracks()[0].addEventListener('ended', () => stopShare(kind));
      addTile('self:' + kind, stream, 'Bạn · ' + KIND_LABEL[kind], true, () => stopShare(kind));
      announce(kind);
      sys('Bạn đang chia sẻ ' + KIND_LABEL[kind]);
    }
    function announce(kind) { socket.emit('call:request', { fromUser: me, callType: kind, roomId }); }
    function stopShare(kind, silent) {
      const sh = shares[kind]; if (!sh) return;
      sh.stream.getTracks().forEach((t) => t.stop());
      Object.values(sh.peers).forEach((pc) => { try { pc.close(); } catch (e) {} });
      delete shares[kind];
      removeTile('self:' + kind);
      if (!silent) signal({ roomId }, 'stop', { kind });
    }
    socket.on('room:user_joined', () => { Object.keys(shares).forEach(announce); });
    window.addEventListener('beforeunload', () => Object.keys(shares).forEach((k) => signal({ roomId }, 'stop', { kind: k })));

    function addTile(key, stream, label, mine, onClose) {
      const box = $('#streams'); box.classList.remove('hidden');
      let tile = box.querySelector('[data-k="' + key + '"]');
      if (!tile) {
        tile = document.createElement('div'); tile.className = 'tile'; tile.dataset.k = key;
        tile.innerHTML = '<video autoplay playsinline></video><div class="cap"><span></span><button class="fs">⛶</button><button class="x">' + (mine ? '⏹ Dừng' : '✕') + '</button></div>';
        box.appendChild(tile);
        tile.querySelector('.fs').onclick = () => tile.requestFullscreen && tile.requestFullscreen();
        tile.querySelector('.x').onclick = onClose;
      }
      const v = tile.querySelector('video'); v.muted = !!mine; v.srcObject = stream; v.play && v.play().catch(() => {});
      tile.querySelector('.cap span').textContent = label;
      return tile;
    }
    function removeTile(key) {
      const box = $('#streams'), t = box.querySelector('[data-k="' + key + '"]'); if (t) t.remove();
      if (!box.children.length) box.classList.add('hidden');
    }

    /* người xem: nhận thông báo có người chia sẻ */
    socket.on('call:incoming_request', (d) => {
      if (d.roomId !== roomId || d.fromSocketId === socket.id) return;
      const key = d.fromSocketId + ':' + d.callType;
      if (viewers[key] || offers[key]) return;
      const b = document.createElement('div'); b.className = 'banner';
      b.innerHTML = '<span><b>' + esc(d.fromUser) + '</b> đang chia sẻ ' + esc(KIND_LABEL[d.callType] || d.callType) + '</span><button class="btn sm primary">▶ Xem</button><button class="btn sm">Bỏ qua</button>';
      const [watch, skip] = b.querySelectorAll('button');
      watch.onclick = () => { b.remove(); delete offers[key]; startWatch(d.fromSocketId, d.fromUser, d.callType); };
      skip.onclick = () => { b.remove(); delete offers[key]; };
      $('#banners').appendChild(b); offers[key] = b;
    });
    function startWatch(sid, user, kind) {
      const key = sid + ':' + kind;
      const tile = addTile(key, null, user + ' · ' + KIND_LABEL[kind] + ' (đang kết nối…)', false, () => { signal({ toSocketId: sid }, 'unwatch', { kind }); removeViewer(key); });
      viewers[key] = { sid, kind, user, tile, pc: null };
      signal({ toSocketId: sid }, 'watch', { kind });
    }
    function removeViewer(key) {
      const v = viewers[key]; if (!v) return;
      try { v.pc && v.pc.close(); } catch (e) {}
      delete viewers[key]; removeTile(key);
    }

    async function serveViewer(kind, sid) {
      const sh = shares[kind]; if (!sh) return;
      if (sh.peers[sid]) { try { sh.peers[sid].close(); } catch (e) {} }
      const pc = new RTCPeerConnection(ICE); pc._q = [];
      sh.peers[sid] = pc;
      sh.stream.getTracks().forEach((t) => pc.addTrack(t, sh.stream));
      pc.onicecandidate = (e) => { if (e.candidate) signal({ toSocketId: sid }, 'ice', { kind, from: 'sharer', candidate: e.candidate }); };
      pc.onconnectionstatechange = () => { if (['failed', 'closed'].includes(pc.connectionState) && sh.peers[sid] === pc) delete sh.peers[sid]; };
      const off = await pc.createOffer(); await pc.setLocalDescription(off);
      signal({ toSocketId: sid }, 'offer', { kind, sdp: pc.localDescription });
    }
    async function flushQ(pc) { while (pc._q.length) { try { await pc.addIceCandidate(pc._q.shift()); } catch (e) {} } }

    socket.on('webrtc:signal', async (d) => {
      const s = d.signalData || {}, kind = s.kind, sid = d.fromSocketId;
      try {
        switch (d.type) {
          case 'watch': await serveViewer(kind, sid); break;
          case 'unwatch': { const sh = shares[kind]; if (sh && sh.peers[sid]) { sh.peers[sid].close(); delete sh.peers[sid]; } break; }
          case 'offer': {
            const v = viewers[sid + ':' + kind]; if (!v) return;
            const pc = new RTCPeerConnection(ICE); pc._q = []; v.pc = pc;
            pc.ontrack = (e) => { addTile(sid + ':' + kind, e.streams[0], v.user + ' · ' + KIND_LABEL[kind], false, () => { signal({ toSocketId: sid }, 'unwatch', { kind }); removeViewer(sid + ':' + kind); }); };
            pc.onicecandidate = (e) => { if (e.candidate) signal({ toSocketId: sid }, 'ice', { kind, from: 'viewer', candidate: e.candidate }); };
            pc.onconnectionstatechange = () => {
              if (['failed', 'closed'].includes(pc.connectionState)) removeViewer(sid + ':' + kind);
              else if (pc.connectionState === 'disconnected') setTimeout(() => { if (viewers[sid + ':' + kind] && pc.connectionState !== 'connected') removeViewer(sid + ':' + kind); }, 6000);
            };
            await pc.setRemoteDescription(s.sdp); await flushQ(pc);
            const ans = await pc.createAnswer(); await pc.setLocalDescription(ans);
            signal({ toSocketId: sid }, 'answer', { kind, sdp: pc.localDescription });
            break;
          }
          case 'answer': { const pc = shares[kind] && shares[kind].peers[sid]; if (pc) { await pc.setRemoteDescription(s.sdp); await flushQ(pc); } break; }
          case 'ice': {
            const pc = s.from === 'sharer' ? (viewers[sid + ':' + kind] || {}).pc : shares[kind] && shares[kind].peers[sid];
            if (!pc) return;
            if (pc.remoteDescription) { try { await pc.addIceCandidate(s.candidate); } catch (e) {} } else pc._q.push(s.candidate);
            break;
          }
          case 'stop': {
            const key = sid + ':' + kind;
            if (offers[key]) { offers[key].remove(); delete offers[key]; }
            removeViewer(key); break;
          }
          case 'delete_msg': {
            if (isWorld || !group) return;
            const owner = msgInfo[s.id];
            if (owner && (d.fromUser === owner || d.fromUser === group.admin)) removeMsg(s.id);
            break;
          }
          case 'admin_off': {
            if (isWorld || !group || d.fromUser !== group.admin || s.target !== me) return;
            if (s.what === 'cam' || s.what === 'all') { if (shares.camera) stopShare('camera'); }
            if (s.what === 'mic' || s.what === 'all') Object.values(shares).forEach((sh) => sh.stream.getAudioTracks().forEach((t) => t.stop()));
            CX.toast('Admin đã tắt ' + (s.what === 'cam' ? 'camera' : s.what === 'mic' ? 'mic' : 'camera và mic') + ' của bạn', { type: 'err' });
            break;
          }
        }
      } catch (e) { console.warn('signal', d.type, e); }
    });
  }

  window.ChatCore = { init };
})();
