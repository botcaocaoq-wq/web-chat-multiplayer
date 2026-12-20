/* ChatX - lõi khung chat dùng chung cho woldchat.html và groupchat.html
 * Bố cục: chat nằm bên TRÁI, khung camera / màn hình / web đang chia sẻ nằm bên PHẢI.
 * World: tối đa 4 luồng. Group: tối đa 30 luồng (cuộn xuống xem thêm).
 */
(function () {
  const CX = window.ChatX, socket = CX.socket, esc = CX.esc;
  const MAX = 10 * 1024 * 1024;
  const ICE = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }] };
  const KIND_LABEL = { camera: '📷 Camera', screen: '🖥️ Màn hình', web: '🌐 Web' };
  const PTR_COLORS = ['#ffd60a', '#30d158', '#64d2ff', '#ff6b9d', '#bf5af2', '#ff9f0a'];
  const colorOf = (name) => { let h = 0; for (const c of String(name)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return PTR_COLORS[h % PTR_COLORS.length]; };

  /* ---------- link / media ---------- */
  const URL_RE = /https?:\/\/[^\s<>"']+/gi;
  function classify(url) {
    let u; try { u = new URL(url); } catch (e) { return { t: 'link' }; }
    const p = u.pathname.toLowerCase(), h = u.hostname.toLowerCase();
    if (/\.(png|jpe?g|gif|webp|bmp|avif|svg)$/.test(p) || /(^|\.)(media\.tenor\.com|i\.giphy\.com|media\d*\.giphy\.com|i\.imgur\.com|gstatic\.com|klipy\.com|klipy\.co|nekos\.best)$/.test(h) && /\.(gif|webp|png|jpe?g)$/.test(p)) return { t: 'image' };
    if (/\.(mp4|webm|mov|m4v|ogv)$/.test(p)) return { t: 'video' };
    if (/\.(mp3|wav|ogg|oga|m4a|aac|flac|opus)$/.test(p)) return { t: 'audio' };
    let id = null;
    if (/(^|\.)youtu\.be$/.test(h)) id = p.split('/')[1];
    else if (/(^|\.)youtube\.com$/.test(h)) id = u.searchParams.get('v') || (/^\/(shorts|embed|live)\//.test(p) ? p.split('/')[2] : null);
    if (id && /^[\w-]{6,15}$/.test(id)) return { t: 'youtube', id };
    return { t: 'link' };
  }

  const TEMPLATE = `
  <div class="chat-page"><div class="chat-shell hud">
    <header class="chat-head">
      <a class="icon-btn" href="/wold.html" title="Về menu">←</a>
      <div class="info"><span id="hAvatar"></span><div style="min-width:0"><div class="title" id="hTitle">...</div><div class="sub" id="hSub"></div></div></div>
      <button class="btn sm hidden" id="stageBtn">🎥 <span id="stageN">0</span></button>
      <a class="btn sm primary hidden" id="adminBtn">🛡️ Admin</a>
      <button class="icon-btn" id="memBtn" title="Thành viên">👥</button>
    </header>
    <div class="chat-main" id="chatMain">
      <section class="chat-col">
        <div class="banners" id="banners"></div>
        <div class="msgs" id="msgs"></div>
        <div class="composer">
          <div class="emoji-pop hud hidden" id="emojiPop"></div>
          <div class="tools" id="tools"></div>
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
      <aside class="stage" id="stage">
        <div class="stage-bar"><span class="t" id="stTitle">🎥 Đang chia sẻ</span><button class="btn sm" id="stHide">Ẩn khung ›</button></div>
        <div class="stage-body" id="stBody"><div id="stMain"></div><div class="thumbs" id="stThumbs"></div></div>
      </aside>
      <aside class="members hidden" id="members"></aside>
    </div>
  </div></div>`;

  function init(cfg) {
    const isWorld = cfg.mode === 'world';
    const roomId = isWorld ? 'room_world' : cfg.groupId;
    const MAX_STREAMS = isWorld ? 4 : 30;
    CX.currentRoom = roomId;
    document.getElementById('app').innerHTML = TEMPLATE;
    const $ = (s) => document.querySelector(s);
    const msgsEl = $('#msgs'), input = $('#msgInput'), chatMain = $('#chatMain');

    let me = null, group = null, players = [], playerMap = {}, onlineNames = new Set(), booted = false;
    const shares = {};   // kind -> {stream, src, peers:{sid:pc}}
    const viewers = {};  // "sid:kind" -> {pc, sid, kind, user}
    const known = {};    // "sid:kind" -> {sid,user,kind}  (mọi luồng đang có trong phòng)
    const offers = {};   // "sid:kind" -> banner el
    const msgInfo = {};  // id -> sender
    const ctl = {};      // ownerSid|'me' -> Set(users được điều khiển con trỏ)
    const tiles = {};    // key -> {key, el, kind, label, mine, minimized, sid, user}
    let focusKey = null, stageHidden = false;

    /* ---------- khởi động / đăng nhập lại ---------- */
    CX.start();
    CX.onLogin((u) => {
      me = u.username;
      if (booted) { Object.keys(shares).forEach((k) => stopShare(k, true)); Object.keys(viewers).forEach(removeViewer); Object.keys(known).forEach((k) => delete known[k]); }
      booted = true;
      loadInfo(true);
    });
    function loadInfo(join) {
      socket.emit('menu:get_data', (d) => {
        if (!d) return;
        players = d.players || [];
        playerMap = {}; players.forEach((p) => (playerMap[p.username] = p));
        onlineNames = new Set(players.filter((p) => p.online).map((p) => p.username));
        if (!isWorld) {
          group = (d.groups || []).find((g) => g.id === roomId);
          if (!group || !group.members.includes(me)) { CX.toast('Bạn không thuộc group này', { type: 'err' }); setTimeout(() => CX.go('/wold.html'), 1200); return; }
        }
        renderHeader(); renderMembers();
        if (join) { socket.emit('room:join', roomId); if (!isWorld) socket.emit('notify:clear_unread', roomId); }
      });
    }
    const avatarOf = (name, fallback) => fallback || (playerMap[name] && playerMap[name].avatar) || '';

    function renderHeader() {
      if (isWorld) {
        $('#hAvatar').innerHTML = '<span class="avatar" style="font-size:1.3rem">🌐</span>';
        $('#hTitle').textContent = 'Chat World';
        $('#hSub').textContent = onlineNames.size + ' người online · phòng tự xóa mỗi 5 phút · tối đa 4 camera';
      } else {
        $('#hAvatar').innerHTML = group.avatar ? CX.avatar(group.avatar, group.name) : '<span class="avatar" style="font-size:1.3rem">👥</span>';
        $('#hTitle').textContent = group.name;
        const on = group.members.filter((m) => onlineNames.has(m)).length;
        $('#hSub').textContent = group.members.length + '/30 thành viên · ' + on + ' online · tin không 📌 lưu sẽ tự xóa sau 10 giờ';
        if (group.admin === me) { const a = $('#adminBtn'); a.classList.remove('hidden'); a.href = '/chatall/admin.html?id=' + encodeURIComponent(roomId); }
      }
    }
    function renderMembers() {
      const list = isWorld ? players.filter((p) => onlineNames.has(p.username)) : group.members.map((m) => playerMap[m] || { username: m });
      $('#members').innerHTML = '<h4>' + (isWorld ? 'Đang online (' + list.length + ')' : 'Thành viên (' + list.length + '/30)') + '</h4>' +
        list.map((p) => '<div class="mem">' + CX.avatar(p.avatar, p.username, 'sm') + '<span class="n"><i class="dot ' + (onlineNames.has(p.username) ? 'on' : '') + '"></i>' + esc(p.username) + '</span>' + (!isWorld && group.admin === p.username ? '<span class="tag">admin</span>' : '') + '</div>').join('');
    }
    $('#memBtn').onclick = () => $('#members').classList.toggle('hidden');
    socket.on('system:online_update', (d) => {
      onlineNames = new Set(d.users || []);
      players.forEach((p) => (p.online = onlineNames.has(p.username)));
      if (me && (isWorld || group)) { renderHeader(); renderMembers(); }
    });
    socket.on('group:updated', () => { if (!isWorld && me) loadInfo(false); });
    socket.on('group:room_info', (g) => { if (!isWorld && g.id === roomId) { group = Object.assign({}, group, g); renderHeader(); renderMembers(); } });

    /* ---------- tin nhắn ---------- */
    function sys(t) { const d = document.createElement('div'); d.className = 'sys'; d.textContent = t; msgsEl.appendChild(d); scrollDown(true); }
    function scrollDown(force) { if (force || msgsEl.scrollHeight - msgsEl.scrollTop - msgsEl.clientHeight < 160) msgsEl.scrollTop = msgsEl.scrollHeight; }
    const canDelete = (sender) => !isWorld && (sender === me || (group && group.admin === me));

    function renderMsg(m) {
      msgInfo[m.id] = m.sender;
      const mine = m.sender === me;
      const row = document.createElement('div');
      row.className = 'msg' + (mine ? ' me' : '') + (m.saved ? ' saved' : '');
      row.dataset.id = m.id;
      const text = m.text || '', media = [];
      let html = '';
      if (text) {
        let last = 0, out = '';
        text.replace(URL_RE, (full, idx) => {
          const url = full.replace(/[.,;:!?)\]]+$/, '');
          out += esc(text.slice(last, idx));
          const c = classify(url);
          if (c.t !== 'link') media.push({ url, c });
          if (!(c.t !== 'link' && text.trim() === url)) out += '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(url) + '</a>';
          last = idx + url.length;
          return full;
        });
        out += esc(text.slice(last));
        const plain = !media.length && !m.mediaData && text.length <= 24 && !/^https?:/.test(text) && /[^\p{L}\p{N}\s]/u.test(text);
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
      row.innerHTML = CX.avatar(avatarOf(m.sender, m.avatar), m.sender, 'sm') +
        '<div class="mbody"><div class="mhead"><b>' + esc(m.sender) + '</b><span class="time">' + esc(CX.fmtTime(m.ts, m.time)) + '</span>' +
        (!isWorld ? '<button class="sv' + (m.saved ? ' on' : '') + '" title="' + (m.saved ? 'Bỏ lưu' : 'Lưu tin này (không lưu sẽ tự xóa sau 10 giờ)') + '">📌</button>' : '') +
        (canDelete(m.sender) ? '<button class="del" title="Xóa tin nhắn">🗑️</button>' : '') + '</div>' + html + (mm ? '<div class="mmedia">' + mm + '</div>' : '') + '</div>';
      const del = row.querySelector('.del'), sv = row.querySelector('.sv');
      if (del) del.onclick = () => socket.emit('chat:delete_message', { roomId, id: m.id });
      if (sv) sv.onclick = () => socket.emit('chat:toggle_save', { roomId, id: m.id });
      row.querySelectorAll('.mmedia img').forEach((im) => (im.onclick = () => { const lb = document.createElement('div'); lb.className = 'lightbox'; lb.innerHTML = '<img src="' + esc(im.src) + '" alt="">'; lb.onclick = () => lb.remove(); document.body.appendChild(lb); }));
      msgsEl.appendChild(row);
      return row;
    }
    const msgEl = (id) => msgsEl.querySelector('[data-id="' + CSS.escape(id) + '"]');
    function renderAll(list) { msgsEl.innerHTML = ''; (list || []).forEach(renderMsg); scrollDown(true); }
    socket.on('world:history', (list) => { if (isWorld) renderAll(list); });
    socket.on('room:history', (d) => { if (!isWorld && d.roomId === roomId) renderAll(d.messages); });
    socket.on('chat:receive_message', (m) => {
      if (m.roomId !== roomId) return;
      if (!playerMap[m.sender] && me) loadInfo(false);
      const near = msgsEl.scrollHeight - msgsEl.scrollTop - msgsEl.clientHeight < 200 || m.sender === me;
      renderMsg(m); if (near) scrollDown(true);
    });
    socket.on('chat:message_deleted', (d) => { if (d.roomId === roomId) { const e = msgEl(d.id); if (e) e.remove(); } });
    socket.on('chat:messages_expired', (d) => { if (d.roomId === roomId) d.ids.forEach((id) => { const e = msgEl(id); if (e) e.remove(); }); });
    socket.on('chat:message_saved', (d) => {
      if (d.roomId !== roomId) return;
      const e = msgEl(d.id); if (!e) return;
      e.classList.toggle('saved', !!d.saved);
      const b = e.querySelector('.sv'); if (b) { b.classList.toggle('on', !!d.saved); b.title = d.saved ? 'Bỏ lưu' : 'Lưu tin này (không lưu sẽ tự xóa sau 10 giờ)'; }
    });
    socket.on('world:clear', () => { if (isWorld) { msgsEl.innerHTML = ''; sys('🧹 Server đã dọn sạch phòng World (5 phút/lần)'); } });
    socket.on('chat:room_cleared', () => { msgsEl.innerHTML = ''; sys('Phòng đã được xóa tin nhắn'); });

    let lastSend = 0;
    function send(p) {
      if (!me) return;
      const now = Date.now(); if (now - lastSend < 250) return; lastSend = now;
      socket.emit('chat:send_message', { roomId, sender: me, text: p.text || '', mediaType: p.mediaType || null, mediaData: p.mediaData || null, fileName: p.fileName || '' });
    }
    function sendText() { const t = input.value.trim(); if (!t) return; send({ text: t.slice(0, 4000) }); input.value = ''; autosize(); }
    $('#sendBtn').onclick = sendText;
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !CX.device.touch) { e.preventDefault(); sendText(); } });
    const autosize = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 120) + 'px'; };
    input.addEventListener('input', autosize);

    /* ---------- gửi tệp ---------- */
    const readAsDataURL = (f) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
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
      const type = forced || (f.type.startsWith('image/') ? 'image' : f.type.startsWith('video/') ? 'video' : f.type.startsWith('audio/') ? 'audio' : 'file');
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
      if (!plain && html) {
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
    const tools = [['camera', '📷 Camera'], ['screen', '🖥️ Màn hình'], ['web', '🌐 Chia sẻ web'], ['image', '🖼️ Ảnh'], ['video', '🎞️ Video'], ['audio', '🎵 Âm thanh'], ['file', '📎 File'], ['emoji', '😊 Emoji/GIF']]
      .filter(([a]) => (a !== 'web' || !isWorld) && ((a !== 'screen' && a !== 'web') || CX.canShareScreen));
    $('#tools').innerHTML = tools.map(([a, l]) => '<button class="btn" data-act="' + a + '">' + l + '</button>').join('');
    document.querySelectorAll('.tools [data-act]').forEach((b) => (b.onclick = () => {
      const a = b.dataset.act;
      if (a === 'camera' || a === 'screen') askShare(a);
      else if (a === 'web') startWebFlow();
      else if (a === 'emoji') toggleEmoji();
      else $(pickers[a]).click();
    }));

    /* ---------- emoji / kaomoji / GIF ---------- */
    const pop = $('#emojiPop');
    let emTab = 'kao', emQuery = '', sendNow = true, gifTimer = null;
    function toggleEmoji() { if (pop.classList.contains('hidden')) { pop.classList.remove('hidden'); drawEmoji(true); } else pop.classList.add('hidden'); }
    document.addEventListener('mousedown', (e) => { if (!pop.classList.contains('hidden') && !pop.contains(e.target) && !e.target.closest('[data-act=emoji]')) pop.classList.add('hidden'); });

    const GIF_CATS = { 'ôm': 'hug', 'vỗ': 'pat', 'khóc': 'cry', 'cười': 'laugh', 'vui': 'happy', 'mỉm cười': 'smile', 'vẫy': 'wave', 'nhảy': 'dance', 'hôn': 'kiss', 'yêu': 'kiss', 'đỏ mặt': 'blush', 'xấu hổ': 'blush', 'giận': 'angry', 'ngủ': 'sleep', 'nhún vai': 'shrug', 'suy nghĩ': 'think', 'like': 'thumbsup', 'ok': 'thumbsup', 'ăn': 'nom', 'nháy': 'wink', 'dỗi': 'pout', 'chán': 'bored', 'tự mãn': 'smug', 'chọc': 'poke', 'tát': 'slap', 'đấm': 'punch', 'facepalm': 'facepalm', 'bye': 'wave', 'hi': 'wave' };
    const GIF_QUICK = ['happy', 'laugh', 'cry', 'hug', 'dance', 'wave', 'blush', 'angry', 'sleep', 'thumbsup', 'wink', 'facepalm'];
    function deepUrls(o, out) { if (!o) return out; if (typeof o === 'string') { if (/^https?:\/\//.test(o)) out.push(o); } else if (typeof o === 'object') for (const k in o) deepUrls(o[k], out); return out; }
    function klipyPick(it) {
      const f = it.file || it.files || {};
      const g = (s) => f[s] && f[s].gif && f[s].gif.url;
      let prev = g('sm') || g('xs') || g('md') || g('hd'), full = g('md') || g('sm') || g('hd') || g('xs');
      if (!prev) { const u = deepUrls(f, []).filter((x) => /\.(gif|webp)(\?|$)/i.test(x)); prev = u[0]; full = u[Math.min(1, u.length - 1)] || u[0]; }
      return prev ? { prev, full: full || prev } : null;
    }
    async function loadGifs(q, box) {
      box.innerHTML = '<p class="muted">Đang tải GIF…</p>';
      try {
        const key = CX.klipyKey();
        let list = [];
        if (key) {
          const base = 'https://api.klipy.com/api/v1/' + encodeURIComponent(key) + '/gifs/';
          const r = await fetch(q ? base + 'search?per_page=30&q=' + encodeURIComponent(q) : base + 'trending?per_page=30');
          const j = await r.json();
          const arr = (j && j.data && (j.data.data || j.data)) || [];
          list = (Array.isArray(arr) ? arr : []).map(klipyPick).filter(Boolean);
        } else {
          const nq = CX.norm(q.trim());
          let cat = GIF_QUICK.includes(nq) ? nq : null;
          if (!cat) for (const k in GIF_CATS) if (nq && (nq.includes(CX.norm(k)) || CX.norm(k).includes(nq))) { cat = GIF_CATS[k]; break; }
          cat = cat || (nq ? null : 'happy');
          if (!cat) { box.innerHTML = '<p class="muted">Kho GIF mini chỉ có các chủ đề như: ôm, cười, khóc, nhảy, vẫy tay, ngủ… Để tìm GIF theo bất kỳ từ khóa nào, hãy dán key Klipy (miễn phí) trong Cài đặt → Giao diện.</p>'; return; }
          const r = await fetch('https://nekos.best/api/v2/' + cat + '?amount=24');
          const j = await r.json();
          list = (j.results || []).map((x) => ({ prev: x.url, full: x.url }));
        }
        if (!list.length) { box.innerHTML = '<p class="muted">Không tìm thấy GIF.</p>'; return; }
        box.innerHTML = '<div class="gifs">' + list.map((g, i) => '<img loading="lazy" referrerpolicy="no-referrer" src="' + esc(g.prev) + '" data-i="' + i + '" alt="gif">').join('') + '</div>';
        box.querySelectorAll('img').forEach((im) => (im.onclick = () => { lastSend = 0; send({ text: list[+im.dataset.i].full }); pop.classList.add('hidden'); }));
      } catch (e) { box.innerHTML = '<p class="muted">Không tải được kho GIF (' + esc(e.message || 'lỗi mạng') + '). Kiểm tra key Klipy hoặc kết nối mạng.</p>'; }
    }

    function drawEmoji(focus) {
      const tab = (t, l) => '<button class="btn sm ' + (emTab === t ? 'act' : '') + '" data-t="' + t + '">' + l + '</button>';
      pop.innerHTML = '<div class="top"><div class="tabs">' + tab('kao', 'Mặt chữ') + tab('std', 'Emoji') + tab('gif', 'GIF') + '</div><input class="input" id="emQ" placeholder="' + (emTab === 'gif' ? 'Tìm GIF… (vd: cười, ôm, khóc)' : 'Tìm tên emoji… (vd: khóc, cười, love)') + '" value="' + esc(emQuery) + '">' + (emTab === 'gif' ? '' : '<label><input type="checkbox" id="emNow" ' + (sendNow ? 'checked' : '') + '> Gửi ngay</label>') + '</div><div class="body" id="emBody"></div>';
      const body = pop.querySelector('#emBody'), q = CX.norm(emQuery.trim());
      pop.querySelectorAll('[data-t]').forEach((b) => (b.onclick = () => { emTab = b.dataset.t; drawEmoji(true); }));
      const qi = pop.querySelector('#emQ');
      if (emTab === 'gif') {
        if (!CX.klipyKey()) body.innerHTML = '<div style="margin-bottom:8px;display:flex;gap:6px;flex-wrap:wrap">' + GIF_QUICK.map((c) => '<button class="btn sm" data-c="' + c + '">' + c + '</button>').join('') + '</div><div id="gifBox"></div>';
        else body.innerHTML = '<div id="gifBox"></div>';
        const box = body.querySelector('#gifBox');
        body.querySelectorAll('[data-c]').forEach((b) => (b.onclick = () => { emQuery = b.dataset.c; qi.value = emQuery; loadGifs(emQuery, box); }));
        qi.oninput = () => { emQuery = qi.value; clearTimeout(gifTimer); gifTimer = setTimeout(() => loadGifs(emQuery, box), 450); };
        loadGifs(emQuery, box);
      } else {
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
        qi.oninput = () => { emQuery = qi.value; const pos = qi.selectionStart; drawEmoji(true); const n = pop.querySelector('#emQ'); n.setSelectionRange(pos, pos); };
        pop.querySelector('#emNow').onchange = (e) => (sendNow = e.target.checked);
        body.querySelectorAll('.e').forEach((b) => (b.onclick = () => { const v = b.dataset.v; if (sendNow) { lastSend = 0; send({ text: v }); } else { input.value += v; input.focus(); } }));
      }
      if (focus) { qi.focus(); const l = qi.value.length; qi.setSelectionRange(l, l); }
    }

    /* =====================================================================
     *  KHUNG CHIA SẺ BÊN PHẢI (stage)
     * ===================================================================== */
    const stage = $('#stage'), stMain = $('#stMain'), stThumbs = $('#stThumbs');
    $('#stHide').onclick = () => { stageHidden = true; stageRender(); };
    $('#stageBtn').onclick = () => { stageHidden = !stageHidden; stageRender(); };
    const streamCount = () => Object.keys(known).length + Object.keys(shares).length;

    function makeTile(key, kind, label, mine, user) {
      const el = document.createElement('div');
      el.className = 'tile thumb'; el.dataset.k = key;
      el.innerHTML = '<video autoplay playsinline></video><div class="ptr-layer"></div><div class="cap"><span></span><button class="ctlb hidden" title="Xin quyền điều khiển con trỏ">🖱</button><button class="mn" title="Thu nhỏ">➖</button><button class="fs" title="Phóng to">⤢</button><button class="x" title="' + (mine ? 'Dừng chia sẻ' : 'Đóng') + '">' + (mine ? '⏹' : '✕') + '</button></div>';
      const t = { key, el, kind, label, mine, user, minimized: false, sid: key.split(':')[0] };
      tiles[key] = t;
      el.querySelector('.cap span').textContent = label;
      el.onclick = (e) => { if (e.target.closest('button')) return; if (!t.minimized) { focusKey = key; stageRender(); } };
      el.querySelector('.mn').onclick = () => { t.minimized = !t.minimized; if (t.minimized && focusKey === key) focusKey = null; stageRender(); };
      el.querySelector('.fs').onclick = () => {
        if (focusKey === key && !t.minimized) { (el.requestFullscreen || el.webkitRequestFullscreen || (() => {})).call(el); }
        else { t.minimized = false; focusKey = key; stageRender(); }
      };
      return t;
    }
    function stageRender() {
      const keys = Object.keys(tiles);
      stageHidden = stageHidden && keys.length > 0;
      chatMain.classList.toggle('has-stage', keys.length > 0 && !stageHidden);
      $('#stageBtn').classList.toggle('hidden', !keys.length);
      $('#stageN').textContent = keys.length;
      $('#stTitle').textContent = '🎥 Đang chia sẻ (' + keys.length + (isWorld ? '/4' : '') + ')';
      if (!keys.length) { stMain.innerHTML = ''; stThumbs.innerHTML = ''; return; }
      if (!tiles[focusKey] || tiles[focusKey].minimized) {
        const cand = keys.map((k) => tiles[k]).filter((t) => !t.minimized);
        const pick = cand.find((t) => t.kind === 'web') || cand.find((t) => t.kind === 'screen') || cand[0];
        focusKey = pick ? pick.key : null;
      }
      keys.forEach((k) => {
        const t = tiles[k], isMain = k === focusKey;
        t.el.classList.toggle('main', isMain); t.el.classList.toggle('thumb', !isMain); t.el.classList.toggle('minimized', t.minimized);
        t.el.querySelector('.mn').textContent = t.minimized ? '🔼' : '➖';
        t.el.querySelector('.mn').title = t.minimized ? 'Mở lại' : 'Thu nhỏ';
        t.el.querySelector('.fs').title = isMain ? 'Toàn màn hình' : 'Phóng to (làm khung chính)';
        const target = isMain ? stMain : stThumbs;
        if (t.el.parentNode !== target) { target.appendChild(t.el); const v = t.el.querySelector('video'); if (v) v.play && v.play().catch(() => {}); }
        const cb = t.el.querySelector('.ctlb'); cb.classList.toggle('hidden', !(t.kind === 'web' && !t.mine && !isWorld));
        t.el.classList.toggle('ctl', !!(t.kind === 'web' && ctl[t.sid] && ctl[t.sid].has(me)));
      });
      stThumbs.style.display = stThumbs.children.length ? '' : 'none';
    }
    function addTile(key, stream, label, mine, kind, user, onClose) {
      let t = tiles[key];
      if (!t) {
        t = makeTile(key, kind, label, mine, user);
        t.el.querySelector('.x').onclick = onClose;
        if (t.kind === 'web') wirePointer(t);
        stageHidden = false;
      }
      t.label = label; t.el.querySelector('.cap span').textContent = label;
      const v = t.el.querySelector('video'); v.muted = !!mine; if (stream) { v.srcObject = stream; v.play && v.play().catch(() => {}); }
      stageRender();
      return t;
    }
    function removeTile(key) { const t = tiles[key]; if (!t) return; t.el.remove(); delete tiles[key]; stageRender(); }

    /* ---------- tín hiệu ---------- */
    const signal = (target, type, data) => socket.emit('webrtc:signal', Object.assign({ type, signalData: data }, target));

    /* ---------- bắt đầu chia sẻ ---------- */
    function capOk() {
      if (streamCount() >= MAX_STREAMS) { CX.toast(isWorld ? 'Phòng World chỉ cho tối đa 4 camera/màn hình cùng lúc' : 'Đã đủ ' + MAX_STREAMS + ' luồng chia sẻ', { type: 'err' }); return false; }
      return true;
    }
    function askShare(kind) {
      if (!navigator.mediaDevices) { CX.toast('Cần mở bằng https hoặc localhost để chia sẻ', { type: 'err' }); return; }
      if (shares[kind]) { CX.toast('Bạn đang chia sẻ ' + KIND_LABEL[kind], { type: 'err' }); return; }
      if (!capOk()) return;
      CX.modal({
        title: 'Chia sẻ ' + (kind === 'camera' ? 'camera' : 'màn hình'), width: 420,
        html: '<label class="row" style="cursor:pointer"><input type="checkbox" id="shAudio" checked> <span>' + (kind === 'camera' ? '🎤 Chia sẻ âm thanh (micro)' : '🔊 Chia sẻ âm thanh của màn hình/tab') + '</span></label><p class="muted" style="font-size:.85rem">Khung chat sẽ dời sang trái, khung hình của bạn hiện bên phải cho mọi người.</p>',
        actions: [{ text: 'Hủy' }, { text: 'Bắt đầu chia sẻ', cls: 'primary', onClick: (api) => { startShare(kind, api.el.querySelector('#shAudio').checked); } }]
      });
    }
    async function startShare(kind, audio) {
      let stream;
      try { stream = kind === 'camera' ? await navigator.mediaDevices.getUserMedia({ video: true, audio }) : await navigator.mediaDevices.getDisplayMedia({ video: true, audio }); }
      catch (e) { CX.toast('Không thể bắt đầu: ' + (e.message || e.name), { type: 'err' }); return; }
      registerShare(kind, stream, stream);
    }
    function registerShare(kind, stream, src) {
      shares[kind] = { stream, src, peers: {} };
      src.getVideoTracks()[0].addEventListener('ended', () => stopShare(kind));
      addTile('self:' + kind, stream, 'Bạn · ' + KIND_LABEL[kind], true, kind, me, () => stopShare(kind));
      announce(kind);
      sys('Bạn đang chia sẻ ' + KIND_LABEL[kind]);
    }
    const announce = (kind) => socket.emit('call:request', { fromUser: me, callType: kind, roomId });
    function stopShare(kind, silent) {
      const sh = shares[kind]; if (!sh) return;
      sh.stream.getTracks().forEach((t) => t.stop());
      if (sh.src && sh.src !== sh.stream) sh.src.getTracks().forEach((t) => t.stop());
      if (sh.stream._cleanup) sh.stream._cleanup();
      Object.values(sh.peers).forEach((pc) => { try { pc.close(); } catch (e) {} });
      delete shares[kind]; delete ctl['me'];
      removeTile('self:' + kind);
      if (!silent) signal({ roomId }, 'stop', { kind });
    }
    socket.on('room:user_joined', () => { Object.keys(shares).forEach(announce); if (shares.web) signal({ roomId }, 'web_ctl_list', { list: [...(ctl['me'] || [])] }); });
    socket.on('room:user_left', (d) => {
      Object.keys(known).filter((k) => k.startsWith(d.socketId + ':')).forEach((k) => dropRemote(k));
    });
    window.addEventListener('beforeunload', () => Object.keys(shares).forEach((k) => signal({ roomId }, 'stop', { kind: k })));
    function dropRemote(key) {
      if (offers[key]) { offers[key].remove(); delete offers[key]; }
      delete known[key]; removeViewer(key); delete ctl[key.split(':')[0]];
    }

    /* ---------- người xem ---------- */
    socket.on('call:incoming_request', (d) => {
      if (d.roomId !== roomId || d.fromSocketId === socket.id) return;
      const key = d.fromSocketId + ':' + d.callType;
      if (viewers[key] || offers[key]) return;
      if (!known[key] && Object.keys(known).length + Object.keys(shares).length >= MAX_STREAMS) return; // vượt giới hạn: bỏ qua
      known[key] = { sid: d.fromSocketId, user: d.fromUser, kind: d.callType };
      const b = document.createElement('div'); b.className = 'banner';
      b.innerHTML = '<span><b>' + esc(d.fromUser) + '</b> đang chia sẻ ' + esc(KIND_LABEL[d.callType] || d.callType) + '</span><button class="btn sm primary">▶ Xem</button><button class="btn sm">Bỏ qua</button>';
      const [watch, skip] = b.querySelectorAll('button');
      watch.onclick = () => { b.remove(); delete offers[key]; startWatch(d.fromSocketId, d.fromUser, d.callType); };
      skip.onclick = () => { b.remove(); delete offers[key]; };
      $('#banners').appendChild(b); offers[key] = b;
    });
    function startWatch(sid, user, kind) {
      const key = sid + ':' + kind;
      addTile(key, null, user + ' · ' + KIND_LABEL[kind] + ' (đang kết nối…)', false, kind, user, () => { signal({ toSocketId: sid }, 'unwatch', { kind }); removeViewer(key); });
      viewers[key] = { sid, kind, user, pc: null };
      signal({ toSocketId: sid }, 'watch', { kind });
    }
    function removeViewer(key) {
      const v = viewers[key];
      if (v) { try { v.pc && v.pc.close(); } catch (e) {} delete viewers[key]; }
      removeTile(key);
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
      if (kind === 'web') signal({ toSocketId: sid }, 'web_ctl_list', { list: [...(ctl['me'] || [])] });
    }
    const flushQ = async (pc) => { while (pc._q.length) { try { await pc.addIceCandidate(pc._q.shift()); } catch (e) {} } };

    /* ---------- chia sẻ WEB (chỉ group): vùng / toàn bộ + quyền ---------- */
    const webOwners = () => Object.values(known).filter((k) => k.kind === 'web');
    function startWebFlow() {
      if (shares.web) { CX.toast('Bạn đang chia sẻ web rồi', { type: 'err' }); return; }
      const others = webOwners();
      if (others.length) {
        // đã có người chia sẻ trước -> phải được họ đồng ý mới chia sẻ chung
        const o = others[0];
        CX.toast('Đã gửi yêu cầu chia sẻ chung tới ' + o.user + ', chờ họ đồng ý…');
        pendingCo = o.sid;
        signal({ toSocketId: o.sid }, 'web_req', { mode: 'coshare' });
        return;
      }
      openWebDialog();
    }
    let pendingCo = null;
    function openWebDialog() {
      if (!capOk()) return;
      CX.modal({
        title: 'Chia sẻ web', width: 460,
        html: '<p class="muted" style="margin-top:0">Chọn tab/cửa sổ trình duyệt bạn muốn chia sẻ (YouTube, game, Discord web, Zalo web, Facebook…). Người bạn cho phép sẽ có <b>con trỏ chỉ trỏ</b> hiển thị trên màn hình của bạn. Chỉ bạn mới dừng được luồng này.</p><label class="row" style="cursor:pointer"><input type="checkbox" id="wAudio" checked> <span>🔊 Kèm âm thanh của tab</span></label>',
        actions: [
          { text: 'Hủy' },
          { text: '▭ Chia sẻ vùng (chọn khung)', onClick: (api) => { startWeb('region', api.el.querySelector('#wAudio').checked); } },
          { text: '🖥 Chia sẻ toàn bộ', cls: 'primary', onClick: (api) => { startWeb('full', api.el.querySelector('#wAudio').checked); } }
        ]
      });
    }
    async function startWeb(mode, audio) {
      let src;
      try { src = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'browser' }, audio }); }
      catch (e) { CX.toast('Không thể chia sẻ: ' + (e.message || e.name), { type: 'err' }); return; }
      if (mode === 'full') { registerShare('web', src, src); return; }
      pickRegion(src);
    }
    function pickRegion(src) {
      const vid = document.createElement('video'); vid.srcObject = src; vid.muted = true; vid.autoplay = true; vid.playsInline = true;
      let sel = null;
      const m = CX.modal({
        title: 'Kéo chuột để chọn vùng cần chia sẻ', width: 760,
        html: '<div class="region-wrap" id="rw"><div class="region-box hidden" id="rb"></div></div><p class="muted" style="font-size:.85rem">Kéo một khung (có thể vuông hoặc chữ nhật). Vùng này cũng nhận con trỏ từ người được cho phép.</p>',
        actions: [
          { text: 'Hủy', onClick: () => { src.getTracks().forEach((t) => t.stop()); } },
          { text: 'Chia sẻ vùng đã chọn', cls: 'primary', onClick: () => {
            if (!sel || sel.w < 20 || sel.h < 20) { CX.toast('Hãy kéo chọn một vùng trước', { type: 'err' }); return false; }
            registerShare('web', cropStream(src, sel), src);
          } }
        ]
      });
      const rw = m.el.querySelector('#rw'), rb = m.el.querySelector('#rb');
      rw.insertBefore(vid, rb);
      let st = null;
      const pos = (e) => { const r = vid.getBoundingClientRect(); const t = e.touches ? e.touches[0] : e; return [Math.max(0, Math.min(r.width, t.clientX - r.left)), Math.max(0, Math.min(r.height, t.clientY - r.top)), r]; };
      const down = (e) => { e.preventDefault(); const [x, y] = pos(e); st = [x, y]; rb.classList.remove('hidden'); };
      const move = (e) => {
        if (!st) return; const [x, y, r] = pos(e);
        const l = Math.min(st[0], x), t = Math.min(st[1], y), w = Math.abs(x - st[0]), h = Math.abs(y - st[1]);
        rb.style.cssText = 'left:' + l + 'px;top:' + t + 'px;width:' + w + 'px;height:' + h + 'px';
        const k = vid.videoWidth / r.width; sel = { x: Math.round(l * k), y: Math.round(t * k), w: Math.round(w * k), h: Math.round(h * k) };
      };
      const up = () => { st = null; };
      rw.addEventListener('mousedown', down); window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
      rw.addEventListener('touchstart', down, { passive: false }); rw.addEventListener('touchmove', move, { passive: false }); rw.addEventListener('touchend', up);
      const obs = new MutationObserver(() => { if (!document.body.contains(m.el)) { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); obs.disconnect(); } });
      obs.observe(document.body, { childList: true });
    }
    function cropStream(src, r) {
      const v = document.createElement('video'); v.srcObject = src; v.muted = true; v.playsInline = true; v.style.cssText = 'position:fixed;left:-9999px;width:2px;height:2px;opacity:0'; document.body.appendChild(v); v.play().catch(() => {});
      const c = document.createElement('canvas'); c.width = r.w; c.height = r.h; const g = c.getContext('2d');
      // dùng Worker làm nhịp vẽ để không bị trình duyệt làm chậm khi tab chat nằm nền
      const wk = new Worker(URL.createObjectURL(new Blob(['setInterval(function(){postMessage(0)},33)'], { type: 'text/javascript' })));
      wk.onmessage = () => { try { g.drawImage(v, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h); } catch (e) {} };
      const out = c.captureStream(30);
      src.getAudioTracks().forEach((t) => out.addTrack(t));
      out._cleanup = () => { wk.terminate(); v.remove(); };
      return out;
    }

    /* ---- con trỏ từ xa + xin quyền ---- */
    function ctlSet(owner) { return (ctl[owner] = ctl[owner] || new Set()); }
    function drawPointer(tile, user, x, y, click) {
      const layer = tile.el.querySelector('.ptr-layer'); if (!layer) return;
      let p = layer.querySelector('[data-u="' + CSS.escape(user) + '"]');
      if (!p) { p = document.createElement('div'); p.className = 'ptr'; p.dataset.u = user; p.style.setProperty('--c', colorOf(user)); p.innerHTML = '<i></i><b></b>'; p.querySelector('b').textContent = user; layer.appendChild(p); }
      p.style.left = x * 100 + '%'; p.style.top = y * 100 + '%'; clearTimeout(p._t); p._t = setTimeout(() => p.remove(), 4000);
      if (click) { const r = document.createElement('div'); r.className = 'ripple'; r.style.cssText = 'left:' + x * 100 + '%;top:' + y * 100 + '%;--c:' + colorOf(user); layer.appendChild(r); setTimeout(() => r.remove(), 650); }
    }
    function wirePointer(t) {
      const el = t.el; let lastT = 0;
      const send_ = (e, click) => {
        const owner = t.mine ? 'me' : t.sid;
        if (!(ctl[owner] && ctl[owner].has(me))) return;
        const v = el.querySelector('video'), r = v.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
        if (x < 0 || y < 0 || x > 1 || y > 1) return;
        const now = Date.now(); if (!click && now - lastT < 40) return; lastT = now;
        drawPointer(t, me, x, y, click);
        signal({ roomId }, 'ptr', { owner: t.mine ? socket.id : t.sid, x, y, click: !!click });
      };
      el.addEventListener('mousemove', (e) => send_(e, false));
      el.addEventListener('mousedown', (e) => { if (!e.target.closest('button')) send_(e, true); });
      el.querySelector('.ctlb').onclick = () => { signal({ toSocketId: t.sid }, 'web_req', { mode: 'control' }); CX.toast('Đã xin quyền điều khiển con trỏ từ ' + t.user + '…'); };
    }
    function manageCtl() {
      const set = ctlSet('me');
      CX.modal({ title: 'Người đang có quyền con trỏ', width: 380, html: set.size ? [...set].map((u) => '<div class="row"><b style="flex:1">' + esc(u) + '</b><button class="btn sm danger" data-u="' + esc(u) + '">Thu hồi</button></div>').join('') : '<p class="muted">Chưa cấp cho ai.</p>', actions: [{ text: 'Đóng' }] })
        .el.querySelectorAll('[data-u]').forEach((b) => (b.onclick = () => { set.delete(b.dataset.u); broadcastCtl(); b.closest('.row').remove(); }));
    }
    function broadcastCtl() { signal({ roomId }, 'web_ctl_list', { list: [...ctlSet('me')], owner: socket.id }); stageRender(); }

    /* ---------- nhận tín hiệu ---------- */
    socket.on('webrtc:signal', async (d) => {
      const s = d.signalData || {}, kind = s.kind, sid = d.fromSocketId;
      try {
        switch (d.type) {
          case 'watch': await serveViewer(kind, sid); break;
          case 'unwatch': { const sh = shares[kind]; if (sh && sh.peers[sid]) { sh.peers[sid].close(); delete sh.peers[sid]; } break; }
          case 'offer': {
            const v = viewers[sid + ':' + kind]; if (!v) return;
            const pc = new RTCPeerConnection(ICE); pc._q = []; v.pc = pc;
            pc.ontrack = (e) => { addTile(sid + ':' + kind, e.streams[0], v.user + ' · ' + KIND_LABEL[kind], false, kind, v.user, () => { signal({ toSocketId: sid }, 'unwatch', { kind }); removeViewer(sid + ':' + kind); }); };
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
          case 'stop': { const key = sid + ':' + kind; dropRemote(key); break; }
          case 'admin_off': {
            if (isWorld || !group || d.fromUser !== group.admin || s.target !== me) return;
            if (s.what === 'cam' || s.what === 'all') { if (shares.camera) stopShare('camera'); }
            if (s.what === 'mic' || s.what === 'all') Object.values(shares).forEach((sh) => sh.stream.getAudioTracks().forEach((t) => t.stop()));
            CX.toast('Admin đã tắt ' + (s.what === 'cam' ? 'camera' : s.what === 'mic' ? 'mic' : 'camera và mic') + ' của bạn', { type: 'err' });
            break;
          }
          /* ---- quyền chia sẻ web ---- */
          case 'web_req': { // có người xin: chia sẻ chung ('coshare') hoặc điều khiển con trỏ ('control')
            if (!shares.web) return;
            const ctlMode = s.mode === 'control';
            CX.modal({
              title: ctlMode ? '🖱 Xin quyền điều khiển' : '🤝 Xin chia sẻ chung', width: 440,
              html: '<p><b>' + esc(d.fromUser) + '</b> ' + (ctlMode ? 'muốn dùng con trỏ trên màn hình web bạn đang chia sẻ.' : 'muốn chia sẻ web của họ để hai người cùng thao tác.') + '</p><p class="muted" style="font-size:.85rem">' + (ctlMode ? 'Họ chỉ trỏ/bấm trên khung hình của bạn (hiện cho mọi người). Trình duyệt không cho phép điều khiển chuột/bàn phím thật của máy bạn.' : 'Bạn vẫn là chủ luồng web đầu tiên.') + '</p>',
              actions: [{ text: 'Từ chối', onClick: () => signal({ toSocketId: sid }, 'web_res', { ok: false, mode: s.mode }) }, { text: 'Đồng ý', cls: 'primary', onClick: () => { if (ctlMode) { ctlSet('me').add(d.fromUser); broadcastCtl(); } signal({ toSocketId: sid }, 'web_res', { ok: true, mode: s.mode }); } }]
            });
            break;
          }
          case 'web_res': {
            if (s.mode === 'control') { CX.toast(s.ok ? d.fromUser + ' đã cho phép bạn dùng con trỏ' : d.fromUser + ' từ chối', { type: s.ok ? '' : 'err' }); break; }
            if (pendingCo === sid) { pendingCo = null; if (s.ok) { CX.toast(d.fromUser + ' đã đồng ý chia sẻ chung'); openWebDialog(); } else CX.toast(d.fromUser + ' không đồng ý chia sẻ chung', { type: 'err' }); }
            break;
          }
          case 'web_ctl_list': { // chủ luồng thông báo danh sách người có quyền con trỏ
            const owner = sid; const set = ctlSet(owner); set.clear(); (s.list || []).forEach((u) => set.add(u));
            if (viewers[owner + ':web']) stageRender();
            break;
          }
          case 'ptr': {
            const ownerSid = s.owner; const isMine = ownerSid === socket.id;
            const set = isMine ? ctlSet('me') : ctlSet(ownerSid);
            if (!set.has(d.fromUser)) return;
            const t = tiles[isMine ? 'self:web' : ownerSid + ':web'];
            if (t && !t.minimized) drawPointer(t, d.fromUser, s.x, s.y, s.click);
            break;
          }
        }
      } catch (e) { console.warn('signal', d.type, e); }
    });
    // chủ luồng web: bấm vào nhãn để quản lý quyền
    stage.addEventListener('click', (e) => { const t = e.target.closest('.tile'); if (t && t.dataset.k === 'self:web' && e.target.closest('.cap span')) manageCtl(); });
  }

  window.ChatCore = { init };
})();
