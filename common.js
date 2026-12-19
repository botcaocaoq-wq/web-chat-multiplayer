/* ChatX - tiện ích dùng chung: socket, đăng nhập phiên, toast, modal, avatar, thông báo */
(function () {
  const SKEY = 'chatx_session', TKEY = 'chatx_theme';
  const CX = (window.ChatX = { user: null, currentRoom: null });
  // Địa chỉ server chat (Render). Thêm ?local vào link để thử với server chạy trên máy (cùng địa chỉ trang).
  const SERVER_URL = 'https://web-chat-multiplayer.onrender.com';
  // ?local bật chế độ máy chủ cùng địa chỉ trang (ghi nhớ), ?remote quay lại Render
  try { if (/[?&]local\b/.test(location.search)) localStorage.setItem('chatx_local', '1'); if (/[?&]remote\b/.test(location.search)) localStorage.removeItem('chatx_local'); } catch (e) {}
  let useLocal = false; try { useLocal = localStorage.getItem('chatx_local') === '1'; } catch (e) {}
  const socket = (CX.socket = useLocal ? io() : io(SERVER_URL, { transports: ['websocket', 'polling'] }));
  CX.serverUrl = useLocal ? location.origin : SERVER_URL;

  /* ---- giao diện ---- */
  CX.applyTheme = (t) => {
    document.documentElement.dataset.theme = t || 'neon';
    try { localStorage.setItem(TKEY, t || 'neon'); } catch (e) {}
  };
  try { document.documentElement.dataset.theme = localStorage.getItem(TKEY) || 'neon'; } catch (e) {}
  CX.theme = () => document.documentElement.dataset.theme || 'neon';

  /* ---- tiện ích ---- */
  CX.esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  CX.norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').toLowerCase();
  CX.go = (u) => { location.href = u; };

  /* ---- phiên đăng nhập ---- */
  CX.session = () => { try { return JSON.parse(localStorage.getItem(SKEY)); } catch (e) { return null; } };
  CX.setSession = (username, password) => { try { localStorage.setItem(SKEY, JSON.stringify({ username, password })); } catch (e) {} };
  CX.clearSession = () => { try { localStorage.removeItem(SKEY); } catch (e) {} };

  const loginCbs = [];
  CX.onLogin = (fn) => { loginCbs.push(fn); if (CX.user) fn(CX.user); };
  CX.start = () => {
    if (!CX.session()) { location.replace('/acc.html'); return; }
    const login = () => {
      const s = CX.session();
      if (!s) return;
      socket.emit('auth:login', { username: s.username, password: s.password }, (res) => {
        if (!res || !res.success) { CX.clearSession(); location.replace('/acc.html'); return; }
        CX.user = res.user;
        loginCbs.forEach((f) => { try { f(res.user); } catch (e) { console.error(e); } });
      });
    };
    socket.on('connect', login);
    if (socket.connected) login();
  };
  CX.logout = () => { socket.emit('auth:logout'); CX.clearSession(); location.replace('/acc.html'); };

  /* ---- toast ---- */
  let toastBox;
  CX.toast = (msg, o = {}) => {
    if (!toastBox) { toastBox = document.createElement('div'); toastBox.className = 'toasts'; document.body.appendChild(toastBox); }
    const el = document.createElement('div');
    el.className = 'toast hud' + (o.onClick ? ' click' : '') + (o.type === 'err' ? ' err' : '');
    el.innerHTML = (o.title ? '<b>' + CX.esc(o.title) + '</b>' : '') + CX.esc(msg);
    if (o.onClick) el.onclick = () => { o.onClick(); el.remove(); };
    toastBox.appendChild(el);
    setTimeout(() => el.remove(), o.ms || 4500);
    return el;
  };

  /* ---- modal ---- */
  CX.modal = ({ title, html, width, actions }) => {
    const ov = document.createElement('div');
    ov.className = 'overlay';
    ov.innerHTML = '<div class="modal hud"' + (width ? ' style="width:min(' + width + 'px,100%)"' : '') + '>' + (title ? '<h3 class="glow-title">' + CX.esc(title) + '</h3>' : '') + '<div class="mbody2">' + (html || '') + '</div><div class="actions"></div></div>';
    document.body.appendChild(ov);
    const api = { el: ov, body: ov.querySelector('.mbody2'), close: () => ov.remove() };
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) api.close(); });
    const act = ov.querySelector('.actions');
    (actions || []).forEach((a) => {
      const b = document.createElement('button');
      b.className = 'btn ' + (a.cls || '');
      b.textContent = a.text;
      b.onclick = () => { if (a.onClick) { if (a.onClick(api, b) === false) return; } if (a.close !== false) api.close(); };
      act.appendChild(b);
    });
    if (!actions || !actions.length) act.remove();
    return api;
  };
  CX.confirm = (title, text, okText, onOk, danger) =>
    CX.modal({ title, html: '<p>' + CX.esc(text) + '</p>', width: 420, actions: [{ text: 'Hủy' }, { text: okText || 'Đồng ý', cls: danger ? 'danger' : 'primary', onClick: () => { onOk(); } }] });

  /* ---- avatar ---- */
  const EMOJIS = ['🐱', '🐶', '🦊', '🐼', '🐯', '🦄', '🐲', '🤖', '👾', '🚀', '🎧', '⚡', '🔥', '🌙', '🐧', '👻'];
  const GRADS = [['#18b4ff', '#8f3dff'], ['#ff8a1f', '#ff2d6f'], ['#17e6a1', '#2d7bff'], ['#ff7ad9', '#9d6bff'], ['#f9d423', '#ff4e50'], ['#43e97b', '#38f9d7']];
  CX.presetAvatars = () => EMOJIS.map((e, i) => {
    const g = GRADS[i % GRADS.length];
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="' + g[0] + '"/><stop offset="1" stop-color="' + g[1] + '"/></linearGradient></defs><rect width="128" height="128" fill="url(#g)"/><text x="64" y="86" font-size="72" text-anchor="middle">' + e + '</text></svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  });
  const okSrc = (s) => /^(data:image\/|https?:\/\/|\/)/i.test(s || '');
  CX.avatar = (src, name, cls) => {
    cls = cls || '';
    if (okSrc(src)) return '<img class="avatar ' + cls + '" src="' + CX.esc(src) + '" alt="">';
    const ch = CX.esc((name || '?').trim().charAt(0).toUpperCase() || '?');
    return '<span class="avatar ' + cls + '" style="background:linear-gradient(135deg,var(--a1),var(--a2))">' + ch + '</span>';
  };
  /* cắt vuông + thu nhỏ ảnh để nhẹ khi gửi qua socket */
  CX.fileToSquare = (file, size = 128, q = 0.82) => new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onerror = reject;
    fr.onload = () => {
      const img = new Image();
      img.onerror = reject;
      img.onload = () => {
        const c = document.createElement('canvas'); c.width = c.height = size;
        const s = Math.min(img.width, img.height);
        c.getContext('2d').drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
        resolve(c.toDataURL('image/jpeg', q));
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
  /* khối chọn avatar: trả về { el, get() } */
  CX.avatarPicker = (current, onChange) => {
    const wrap = document.createElement('div');
    let val = current || '';
    const presets = CX.presetAvatars();
    wrap.innerHTML = '<div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap"><div class="cur">' + CX.avatar(val, '?', 'lg') + '</div><div><button type="button" class="btn sm up">📁 Tải ảnh từ máy</button><input type="file" accept="image/*" hidden><div class="muted" style="font-size:.8rem;margin-top:6px">hoặc chọn logo bên dưới</div></div></div><div class="avatar-grid">' + presets.map((p, i) => '<img class="avatar" data-i="' + i + '" src="' + p + '" alt="">').join('') + '</div>';
    const cur = wrap.querySelector('.cur'), fi = wrap.querySelector('input');
    const set = (v) => { val = v; cur.innerHTML = CX.avatar(val, '?', 'lg'); if (onChange) onChange(v); };
    wrap.querySelector('.up').onclick = () => fi.click();
    fi.onchange = async () => { if (fi.files[0]) { try { set(await CX.fileToSquare(fi.files[0])); } catch (e) { CX.toast('Không đọc được ảnh', { type: 'err' }); } } };
    wrap.querySelectorAll('.avatar-grid .avatar').forEach((im) => (im.onclick = () => set(presets[+im.dataset.i])));
    return { el: wrap, get: () => val };
  };

  /* ---- thông báo ---- */
  CX.notifPermission = () => ('Notification' in window ? Notification.permission : 'unsupported');
  CX.enableNotifications = async () => {
    if (!('Notification' in window)) throw new Error('Trình duyệt không hỗ trợ thông báo');
    const p = await Notification.requestPermission();
    if (p !== 'granted') throw new Error('Bạn chưa cho phép thông báo trong trình duyệt');
    registerSW();
    try { localStorage.setItem('chatx_notif', '1'); } catch (e) {}
    return true;
  };
  CX.disableNotifications = () => { try { localStorage.setItem('chatx_notif', '0'); } catch (e) {} };
  CX.notifOn = () => { try { return localStorage.getItem('chatx_notif') !== '0' && CX.notifPermission() === 'granted'; } catch (e) { return false; } };
  function registerSW() {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
  registerSW();
  CX.systemNotify = (title, body, url) => {
    if (!CX.notifOn()) return;
    const opts = { body, icon: '/icon.png', tag: 'chatx-' + (url || ''), data: { url: url || '/wold.html' } };
    navigator.serviceWorker && navigator.serviceWorker.getRegistration('/').then((reg) => {
      if (reg) reg.showNotification(title, opts); else new Notification(title, opts);
    }).catch(() => { try { new Notification(title, opts); } catch (e) {} });
  };

  /* tin nhắn mới từ nơi khác (server gửi 'notify:push_msg') */
  socket.on('notify:push_msg', (m) => {
    if (m.roomId && m.roomId === CX.currentRoom) { socket.emit('notify:clear_unread', m.from); return; }
    const url = m.roomId ? '/chatall/groupchat.html?id=' + encodeURIComponent(m.roomId) : '/wold.html';
    CX.toast(m.text || '[Tệp]', { title: m.from, onClick: () => CX.go(url) });
    if (document.hidden) CX.systemNotify(m.from, m.text || '[Tệp]', url);
  });
  socket.on('group:kicked', (d) => {
    CX.toast('Bạn không còn ở group "' + (d.groupName || '') + '"', { type: 'err' });
    if (CX.currentRoom === d.groupId) setTimeout(() => CX.go('/wold.html'), 1200);
  });
})();
