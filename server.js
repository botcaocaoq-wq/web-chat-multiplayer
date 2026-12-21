/* ChatX server
 * - Lưu bền vững: đặt biến môi trường MONGODB_URI (MongoDB Atlas miễn phí). Không có -> lưu file database.json (Render sẽ mất khi khởi động lại).
 * - Mật khẩu được băm (scrypt). Tài khoản cũ (mật khẩu thường) tự được nâng cấp khi đăng nhập.
 * - Group tối đa 30 người, mỗi người tạo 1 group. Tin nhắn group không "Lưu" sẽ tự xóa sau 10 giờ.
 */
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const app = express();
const http = require('http').createServer(app);
const io = require('socket.io')(http, {
    cors: { origin: '*', methods: ['GET', 'POST'] },
    maxHttpBufferSize: 15e6,
    pingTimeout: 60000,
    pingInterval: 25000
});

const LIMITS = {
    GROUP_MAX: 30,                 // tối đa thành viên / group
    ROOM_KEEP: 150,                // số tin lưu tối đa / group
    UNSAVED_TTL: 10 * 3600 * 1000, // tin chưa "Lưu" tự xóa sau 10 giờ
    WORLD_CLEAR: 5 * 60 * 1000,    // phòng World dọn mỗi 5 phút
    USER_MAX: +process.env.USER_MAX || 100,                                  // tối đa 100 tài khoản
    INACTIVE_TTL: +process.env.INACTIVE_MS || 10 * 24 * 3600 * 1000,         // 10 ngày không dùng -> tự xóa tài khoản
    MEET_MAX: 5,                   // phòng họp tối đa 5 người (chỉ group)
    DISK_MEDIA_MAX: 60000          // media nặng hơn mức này không ghi xuống DB
};

const possibleDirs = [__dirname, path.join(__dirname, 'chat', 'all'), path.join(__dirname, '..', 'chat', 'all')];
const PUBLIC_DIR = possibleDirs.find(d => fs.existsSync(path.join(d, 'wold.html'))) || __dirname;
const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'database.json');
const MONGO_URI = process.env.MONGODB_URI || process.env.MONGO_URL || '';
const MONGO_DB = process.env.MONGODB_DB || 'chatx';
// Kho dữ liệu từ xa (miễn phí, chạy 24/7): bất kỳ địa chỉ nào hỗ trợ GET + PUT JSON, ví dụ Firebase Realtime Database
// STORE_URL  = https://TEN-DU-AN-default-rtdb.firebaseio.com/chatx.json
// STORE_AUTH = (không bắt buộc) database secret / token, sẽ gắn thêm ?auth=...
const STORE_URL = (process.env.STORE_URL || '').trim();
const STORE_AUTH = (process.env.STORE_AUTH || '').trim();
const storeUrl = () => STORE_URL + (STORE_AUTH ? (STORE_URL.includes('?') ? '&' : '?') + 'auth=' + encodeURIComponent(STORE_AUTH) : '');

app.use(express.json({ limit: '15mb' }));
app.get('/health', (req, res) => res.json({ ok: true, storage: store.kind, uptime: Math.round(process.uptime()) }));
app.use(express.static(PUBLIC_DIR));
app.get('/', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'wold.html')));
app.get('/chatall/:file', (req, res) => {
    const sub = path.join(PUBLIC_DIR, 'chatall', req.params.file);
    const flat = path.join(PUBLIC_DIR, req.params.file);
    res.sendFile(fs.existsSync(sub) ? sub : flat);
});

/* ===================== LƯU TRỮ ===================== */
let db = { users: {}, groups: {}, roomHistory: {} };
const lastSaved = new Map(); // key -> json đã ghi
const store = { kind: 'file', col: null, client: null };

async function initStorage() {
    if (MONGO_URI) {
        try {
            const { MongoClient } = require('mongodb');
            store.client = new MongoClient(MONGO_URI, { serverSelectionTimeoutMS: 15000 });
            await store.client.connect();
            store.col = store.client.db(MONGO_DB).collection('chatx');
            store.kind = 'mongodb';
            const docs = await store.col.find({}).toArray();
            for (const d of docs) {
                const k = String(d._id);
                if (k.startsWith('u:')) db.users[k.slice(2)] = d.v;
                else if (k.startsWith('g:')) db.groups[k.slice(2)] = d.v;
                else if (k.startsWith('r:')) db.roomHistory[k.slice(2)] = d.v;
            }
            console.log('[storage] MongoDB OK - users:', Object.keys(db.users).length, 'groups:', Object.keys(db.groups).length);
        } catch (e) {
            console.error('[storage] KHÔNG kết nối được MongoDB, dùng file tạm:', e.message);
            store.kind = 'file'; store.col = null;
        }
    }
    if (store.kind === 'file' && STORE_URL && typeof fetch === 'function') {
        for (let i = 1; i <= 4 && store.kind === 'file'; i++) {
            try {
                const r = await fetch(storeUrl(), { signal: AbortSignal.timeout(15000) });
                if (!r.ok) throw new Error('HTTP ' + r.status);
                const j = await r.json();
                if (j && typeof j.data === 'string') {
                    const p = JSON.parse(j.data);
                    db.users = p.users || {}; db.groups = p.groups || {}; db.roomHistory = p.roomHistory || {};
                } else if (j) throw new Error('dữ liệu trên kho không đúng định dạng ChatX, từ chối ghi đè');
                store.kind = 'remote'; // chỉ bật ghi khi ĐỌC thành công để không bao giờ ghi đè dữ liệu cũ bằng dữ liệu rỗng
                console.log('[storage] KHO TỪ XA OK - users:', Object.keys(db.users).length, 'groups:', Object.keys(db.groups).length);
            } catch (e) {
                console.error('[storage] lần ' + i + ': không đọc được STORE_URL:', e.message);
                if (/từ chối ghi đè/.test(e.message)) break;
                if (i < 4) await new Promise(r => setTimeout(r, 5000));
            }
        }
    }
    if (store.kind === 'file') {
        try {
            if (fs.existsSync(DB_FILE)) {
                const p = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
                db.users = p.users || {}; db.groups = p.groups || {}; db.roomHistory = p.roomHistory || {};
            }
        } catch (e) { console.error('[storage] đọc file lỗi', e.message); }
        console.log('[storage] FILE ' + DB_FILE + (MONGO_URI || STORE_URL ? ' (KHÔNG kết nối được kho lưu trữ, dữ liệu sẽ mất khi khởi động lại)' : ' (chưa đặt MONGODB_URI hoặc STORE_URL: dữ liệu sẽ mất khi Render khởi động lại)'));
    }
    const now = Date.now();
    Object.values(db.roomHistory).forEach(list => (list || []).forEach(m => { if (!m.ts) m.ts = now; }));
    snapshot().forEach((j, k) => lastSaved.set(k, j));
}

function snapshot() {
    const m = new Map();
    for (const [k, v] of Object.entries(db.users)) m.set('u:' + k, JSON.stringify(v));
    for (const [k, v] of Object.entries(db.groups)) m.set('g:' + k, JSON.stringify(v));
    for (const [k, v] of Object.entries(db.roomHistory)) if (v && v.length) m.set('r:' + k, JSON.stringify(v));
    return m;
}

let saveTimer = null, saving = false, pending = false;
function saveDB() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => { saveTimer = null; persist(); }, (store.kind === 'remote' ? 6000 : 1500));
}
async function persist() {
    if (saving) { pending = true; return; }
    saving = true;
    try {
        const cur = snapshot();
        const ups = [], dels = [];
        for (const [k, j] of cur) if (lastSaved.get(k) !== j) ups.push([k, j]);
        for (const k of lastSaved.keys()) if (!cur.has(k)) dels.push(k);
        if (ups.length || dels.length) {
            if (store.col) {
                const ops = [
                    ...ups.map(([k, j]) => ({ replaceOne: { filter: { _id: k }, replacement: { _id: k, v: JSON.parse(j) }, upsert: true } })),
                    ...dels.map(k => ({ deleteOne: { filter: { _id: k } } }))
                ];
                for (let i = 0; i < ops.length; i += 500) await store.col.bulkWrite(ops.slice(i, i + 500), { ordered: false });
            } else if (store.kind === 'remote') {
                const body = JSON.stringify({ t: Date.now(), data: JSON.stringify({ users: db.users, groups: db.groups, roomHistory: db.roomHistory }) });
                const r = await fetch(storeUrl(), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(20000) });
                if (!r.ok) throw new Error('PUT HTTP ' + r.status);
            } else {
                const tmp = DB_FILE + '.tmp';
                await fs.promises.writeFile(tmp, JSON.stringify(db), 'utf8');
                await fs.promises.rename(tmp, DB_FILE);
            }
            ups.forEach(([k, j]) => lastSaved.set(k, j));
            dels.forEach(k => lastSaved.delete(k));
        }
    } catch (e) { console.error('[storage] ghi lỗi:', e.message); }
    saving = false;
    if (pending) { pending = false; saveDB(); }
}
async function shutdown() {
    console.log('Đang lưu dữ liệu trước khi tắt...');
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    await persist();
    process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

/* ===================== TIỆN ÍCH ===================== */
function hashPw(pw, salt) { return crypto.scryptSync(String(pw), salt, 32).toString('hex'); }
function setPw(u, pw) { u.salt = crypto.randomBytes(16).toString('hex'); u.passHash = hashPw(pw, u.salt); delete u.password; }
function checkPw(u, pw) {
    if (u.passHash) {
        const a = Buffer.from(hashPw(pw, u.salt), 'hex'), b = Buffer.from(u.passHash, 'hex');
        return a.length === b.length && crypto.timingSafeEqual(a, b);
    }
    if (typeof u.password === 'string' && u.password === pw) { setPw(u, pw); saveDB(); return true; } // nâng cấp tài khoản cũ
    return false;
}
const roomSet = (r) => io.sockets.adapter.rooms.get(r) || new Set();
const isOnline = (u) => roomSet('user_' + u).size > 0;
const onlineList = () => Object.keys(db.users).filter(isOnline);
const clean = (s, n) => String(s == null ? '' : s).replace(/[<>]/g, '').trim().slice(0, n);
const okAvatar = (a) => (typeof a === 'string' && (a === '' || (a.startsWith('data:image/') && a.length < 400000))) ? a : null;
const timeNow = () => new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' });

/* ---- tài khoản: ghi nhận lần hoạt động cuối + tự xóa tài khoản bỏ không dùng ---- */
function touch(username, force) {
    const u = db.users[username]; if (!u) return;
    const n = Date.now();
    if (force || !u.lastSeen || n - u.lastSeen > 3600 * 1000) { u.lastSeen = n; saveDB(); }
}
function removeUser(name) {
    const u = db.users[name]; if (!u) return;
    Object.values(db.groups).slice().forEach(g => {
        if (g.admin === name) {
            const old = [...g.members];
            delete db.groups[g.id]; delete db.roomHistory[g.id]; delete ramMediaHistory[g.id];
            old.forEach(x => io.to('user_' + x).emit('group:kicked', { groupId: g.id, groupName: g.name }));
        } else {
            g.members = g.members.filter(x => x !== name);
            if (g.pending) g.pending = g.pending.filter(x => x !== name);
            g.members.forEach(x => io.to('user_' + x).emit('group:updated'));
        }
    });
    Object.values(db.users).forEach(o => {
        o.friends = (o.friends || []).filter(x => x !== name);
        o.requests = (o.requests || []).filter(r => (r && typeof r === 'object' ? r.from || r.username : r) !== name);
    });
    delete db.users[name];
}
function sweepInactive() {
    const now = Date.now(); let n = 0;
    Object.keys(db.users).forEach(name => {
        const u = db.users[name];
        if (isOnline(name)) { touch(name, true); return; }
        if (!u.lastSeen) { u.lastSeen = now; return; }
        if (now - u.lastSeen > LIMITS.INACTIVE_TTL) { removeUser(name); n++; console.log('[dọn dẹp] đã xóa tài khoản không hoạt động:', name); }
    });
    if (n) broadcastOnlineList();
    saveDB();
}

// người vừa được khôi phục tài khoản -> tự vào lại các group đang chờ họ (group do admin khôi phục từ máy admin)
function claimPending(username) {
    Object.values(db.groups).forEach(g => {
        if (!g.pending || !g.pending.includes(username)) return;
        g.pending = g.pending.filter(x => x !== username);
        if (!g.pending.length) delete g.pending;
        if (!g.members.includes(username) && g.members.length < LIMITS.GROUP_MAX) g.members.push(username);
        g.members.forEach(u => io.to('user_' + u).emit('group:updated'));
    });
}

let worldMessages = [];
let ramMediaHistory = {};
let onlineUsers = {}; // socket.id -> username

function broadcastOnlineList() {
    const list = onlineList();
    io.emit('system:online_update', { count: list.length, users: list });
}
function groupView(g) { const { pending, ...rest } = g; return { ...rest, onlineCount: g.members.filter(isOnline).length }; }
function trimRoom(list) {
    while (list.length > LIMITS.ROOM_KEEP) {
        const i = list.findIndex(m => !m.saved);
        list.splice(i >= 0 ? i : 0, 1);
    }
}
function findMsgs(roomId, id) {
    const out = [];
    [db.roomHistory[roomId], ramMediaHistory[roomId]].forEach(l => { const m = (l || []).find(x => x.id === id); if (m) out.push(m); });
    return out;
}
function canAccessRoom(me, roomId) {
    if (roomId === 'room_world') return true;
    const g = db.groups[roomId];
    return !!(g && g.members.includes(me));
}
function pushUnread(user, item) {
    const u = db.users[user]; if (!u) return;
    if (!u.unread) u.unread = [];
    u.unread.push(item);
    if (u.unread.length > 20) u.unread.shift();
}

const meetings = {}; // roomId -> [{sid,user}]
setInterval(() => { worldMessages = []; io.to('room_world').emit('world:clear'); }, LIMITS.WORLD_CLEAR);

/* tin chưa "Lưu" quá 10 giờ -> xóa */
function sweepExpired() {
    const now = Date.now();
    let changed = false;
    for (const roomId of Object.keys(db.roomHistory)) {
        const list = db.roomHistory[roomId] || [];
        const keep = list.filter(m => m.saved || now - (m.ts || now) < LIMITS.UNSAVED_TTL);
        if (keep.length !== list.length) {
            const keepIds = new Set(keep.map(m => m.id));
            const removed = list.filter(m => !keepIds.has(m.id)).map(m => m.id);
            db.roomHistory[roomId] = keep;
            if (ramMediaHistory[roomId]) ramMediaHistory[roomId] = ramMediaHistory[roomId].filter(m => keepIds.has(m.id));
            io.to(roomId).emit('chat:messages_expired', { roomId, ids: removed });
            changed = true;
        }
    }
    if (changed) saveDB();
}
setInterval(sweepExpired, 10 * 60 * 1000);

/* ===================== SOCKET ===================== */
io.on('connection', (socket) => {
    socket.emit('server:info', { storage: store.kind, persistent: store.kind !== 'file' });
    const me = () => onlineUsers[socket.id];

    function loginOk(username, cb) {
        const old = onlineUsers[socket.id];
        if (old && old !== username) socket.leave('user_' + old);
        onlineUsers[socket.id] = username;
        socket.join('user_' + username);
        const u = db.users[username];
        touch(username, true);
        cb({ success: true, user: { username, avatar: u.avatar, friends: u.friends, requests: u.requests, unread: u.unread || [] } });
        broadcastOnlineList();
    }

    socket.on('auth:register', (data, cb) => {
        if (typeof cb !== 'function') return;
        data = data || {};
        const username = clean(data.username, 24).toLowerCase();
        const password = String(data.password || '');
        if (!username || !password) return cb({ success: false, msg: 'Vui lòng nhập đủ tên và mật khẩu!' });
        if (username.length < 2) return cb({ success: false, msg: 'Tên tối thiểu 2 ký tự!' });
        if (password.length < 3) return cb({ success: false, msg: 'Mật khẩu tối thiểu 3 ký tự!' });
        if (db.users[username]) return cb({ success: false, msg: 'Tên tài khoản này đã tồn tại!' });
        sweepInactive();
        if (Object.keys(db.users).length >= LIMITS.USER_MAX) return cb({ success: false, code: 'full', msg: 'Máy chủ đã đủ ' + LIMITS.USER_MAX + ' tài khoản. Hãy thử lại sau khi có tài khoản bị xóa vì 10 ngày không hoạt động.' });
        const u = { avatar: okAvatar(data.avatar) || '', friends: [], requests: [], unread: [], lastSeen: Date.now() };
        setPw(u, password);
        db.users[username] = u;
        claimPending(username);
        saveDB();
        loginOk(username, cb);
    });

    socket.on('auth:login', (data, cb) => {
        if (typeof cb !== 'function') return;
        data = data || {};
        const username = clean(data.username, 24).toLowerCase();
        const u = db.users[username];
        if (!u) return cb({ success: false, code: 'no_user', msg: 'Tài khoản không tồn tại!' });
        if (!checkPw(u, String(data.password || ''))) return cb({ success: false, msg: 'Sai mật khẩu!' });
        if (!u.unread) u.unread = [];
        loginOk(username, cb);
    });

    socket.on('acc:update', (data, cb) => {
        cb = typeof cb === 'function' ? cb : () => {};
        data = data || {};
        const oldName = me();
        if (!oldName || !db.users[oldName]) return cb({ success: false, msg: 'Lỗi phiên đăng nhập!' });
        const newName = clean(data.newName || oldName, 24).toLowerCase();
        if (newName.length < 2) return cb({ success: false, msg: 'Tên tối thiểu 2 ký tự!' });
        if (newName !== oldName && db.users[newName]) return cb({ success: false, msg: 'Tên mới đã có người sử dụng!' });
        const user = db.users[oldName];
        if (data.newPass) { if (String(data.newPass).length < 3) return cb({ success: false, msg: 'Mật khẩu tối thiểu 3 ký tự!' }); setPw(user, String(data.newPass)); }
        if (data.newAvatar !== undefined) { const a = okAvatar(data.newAvatar); if (a !== null) user.avatar = a; }
        if (newName !== oldName) {
            delete db.users[oldName];
            db.users[newName] = user;
            onlineUsers[socket.id] = newName;
            socket.leave('user_' + oldName);
            socket.join('user_' + newName);
            for (const u in db.users) {
                db.users[u].friends = db.users[u].friends.map(f => f === oldName ? newName : f);
                db.users[u].requests = db.users[u].requests.map(r => r === oldName ? newName : r);
            }
            for (const gId in db.groups) {
                const g = db.groups[gId];
                if (g.admin === oldName) g.admin = newName;
                g.members = g.members.map(m => m === oldName ? newName : m);
            }
            [db.roomHistory, ramMediaHistory].forEach(h => Object.values(h).forEach(l => (l || []).forEach(m => { if (m.sender === oldName) m.sender = newName; })));
        }
        saveDB();
        broadcastOnlineList();
        io.emit('group:updated');
        cb({ success: true, user: { username: newName, avatar: user.avatar, friends: user.friends, requests: user.requests, unread: user.unread || [] } });
    });

    socket.on('menu:get_data', (cb) => {
        const m = me();
        if (typeof cb !== 'function' || !m || !db.users[m]) return;
        const players = Object.keys(db.users).map(u => ({ username: u, avatar: db.users[u].avatar, online: isOnline(u) }));
        const groups = Object.values(db.groups).filter(g => g.members.includes(m)).map(groupView);
        cb({ players, friends: db.users[m].friends, requests: db.users[m].requests, unread: db.users[m].unread || [], groups, limits: { groupMax: LIMITS.GROUP_MAX } });
    });

    socket.on('notify:new_private_msg', (data) => {
        const m = me(); data = data || {};
        const target = data.toUser;
        if (!m || !target || !db.users[target]) return;
        pushUnread(target, { from: m, avatar: '', text: clean(data.text, 200) || '[Tệp]', time: timeNow() });
        saveDB();
        io.to('user_' + target).emit('notify:push_msg', { from: m, avatar: '', text: clean(data.text, 200), roomId: data.roomId });
    });

    socket.on('notify:clear_unread', (key) => {
        const m = me();
        if (!m || !db.users[m]) return;
        const u = db.users[m];
        if (key) u.unread = (u.unread || []).filter(i => i.from !== key && i.roomId !== key);
        else u.unread = [];
        saveDB();
    });

    /* ---- bạn bè ---- */
    socket.on('friend:send_request', (target, cb) => {
        const m = me();
        if (!m || !db.users[target] || m === target) return;
        if (db.users[m].friends.includes(target)) return cb && cb({ msg: 'Đã là bạn bè!' });
        if (!db.users[target].requests.includes(m)) {
            db.users[target].requests.push(m);
            saveDB();
            io.to('user_' + target).emit('notify:bell', { type: 'friend_req', from: m, avatar: db.users[m].avatar });
        }
        if (cb) cb({ success: true });
    });
    socket.on('friend:accept_request', (from, cb) => {
        const m = me();
        if (!m || !db.users[from]) return;
        db.users[m].requests = db.users[m].requests.filter(r => r !== from);
        if (!db.users[m].friends.includes(from)) db.users[m].friends.push(from);
        if (!db.users[from].friends.includes(m)) db.users[from].friends.push(m);
        saveDB();
        io.to('user_' + from).emit('friend:accepted', { by: m });
        if (cb) cb({ success: true, friends: db.users[m].friends, requests: db.users[m].requests });
    });

    /* ---- group ---- */
    socket.on('group:get_my_groups', (username, cb) => {
        const m = me();
        if (!m || typeof cb !== 'function') return;
        cb(Object.values(db.groups).filter(g => g.members.includes(m)).map(groupView));
    });

    socket.on('group:create', (data, cb) => {
        cb = typeof cb === 'function' ? cb : () => {};
        data = data || {};
        const m = me();
        if (!m) return cb({ success: false, msg: 'Chưa đăng nhập!' });
        if (Object.values(db.groups).some(g => g.admin === m)) return cb({ success: false, msg: 'Bạn chỉ được tạo tối đa 1 group!' });
        const groupId = 'grp_' + Date.now() + '_' + crypto.randomBytes(2).toString('hex');
        const invited = (Array.isArray(data.members) ? data.members : []).filter(u => db.users[u] && u !== m);
        const members = Array.from(new Set([m, ...invited])).slice(0, LIMITS.GROUP_MAX);
        const name = clean(data.name, 40) || ('Nhóm của ' + m);
        db.groups[groupId] = { id: groupId, name, admin: m, members, avatar: okAvatar(data.avatar) || '' };
        saveDB();
        members.forEach(u => {
            io.to('user_' + u).emit('group:updated');
            if (u !== m) io.to('user_' + u).emit('notify:bell', { type: 'group_invite', from: m, group: name });
        });
        cb({ success: true, group: groupView(db.groups[groupId]) });
    });

    socket.on('group:admin_action', (data, cb) => {
        cb = typeof cb === 'function' ? cb : () => {};
        data = data || {};
        const m = me();
        const grp = db.groups[data.groupId];
        if (!grp || grp.admin !== m) return cb({ success: false, msg: 'Bạn không phải Admin!' });
        const target = data.targetUser;

        if (data.action === 'kick') {
            if (target === grp.admin) return cb({ success: false, msg: 'Không thể kick Admin!' });
            grp.members = grp.members.filter(x => x !== target);
            io.to('user_' + target).emit('group:kicked', { groupId: grp.id, groupName: grp.name });
        } else if (data.action === 'invite') {
            if (!db.users[target]) return cb({ success: false, msg: 'Người dùng không tồn tại!' });
            if (grp.members.length >= LIMITS.GROUP_MAX && !grp.members.includes(target)) return cb({ success: false, msg: 'Group đã đủ ' + LIMITS.GROUP_MAX + ' người!' });
            if (!grp.members.includes(target)) grp.members.push(target);
            io.to('user_' + target).emit('group:updated');
            io.to('user_' + target).emit('notify:bell', { type: 'group_invite', from: m, group: grp.name });
        } else if (data.action === 'delete') {
            const old = [...grp.members];
            delete db.groups[data.groupId];
            delete db.roomHistory[data.groupId];
            delete ramMediaHistory[data.groupId];
            saveDB();
            old.forEach(u => io.to('user_' + u).emit('group:kicked', { groupId: data.groupId, groupName: grp.name }));
            return cb({ success: true });
        } else return cb({ success: false, msg: 'Hành động không hợp lệ' });
        saveDB();
        grp.members.forEach(u => io.to('user_' + u).emit('group:room_info', groupView(grp)));
        cb({ success: true, group: groupView(grp) });
    });

    /* ---- phòng chat ---- */
    socket.on('room:join', (roomId) => {
        const m = me();
        if (!m || typeof roomId !== 'string' || !canAccessRoom(m, roomId)) return;
        socket.join(roomId);
        if (roomId === 'room_world') socket.emit('world:history', worldMessages);
        else {
            socket.emit('room:history', { roomId, messages: ramMediaHistory[roomId] || db.roomHistory[roomId] || [] });
            const u = db.users[m];
            if (u && (u.unread || []).some(i => i.roomId === roomId)) { u.unread = u.unread.filter(i => i.roomId !== roomId); saveDB(); }
        }
        socket.to(roomId).emit('room:user_joined', { socketId: socket.id, username: m });
    });
    socket.on('room:leave', (roomId) => { socket.to(roomId).emit('room:user_left', { socketId: socket.id, username: me() }); socket.leave(roomId); });

    socket.on('chat:send_message', (data) => {
        if (me()) touch(me());
        const m = me();
        data = data || {};
        const roomId = String(data.roomId || '');
        if (!m || !canAccessRoom(m, roomId)) return;
        const text = String(data.text || '').slice(0, 4000);
        const mediaType = ['image', 'gif', 'video', 'audio', 'file'].includes(data.mediaType) ? data.mediaType : null;
        const mediaData = (mediaType && typeof data.mediaData === 'string' && data.mediaData.startsWith('data:')) ? data.mediaData : null;
        if (!text && !mediaData) return;
        const msgObj = {
            id: Date.now() + '_' + Math.random().toString(36).substr(2, 5),
            roomId, sender: m, text, mediaType, mediaData,
            fileName: clean(data.fileName, 120),
            time: timeNow(), ts: Date.now(), saved: false
        };
        const avatar = (db.users[m] && db.users[m].avatar) || '';
        if (roomId === 'room_world') {
            worldMessages.push({ ...msgObj, avatar });
            if (worldMessages.length > 40) worldMessages.shift();
        } else {
            if (!ramMediaHistory[roomId]) ramMediaHistory[roomId] = [...(db.roomHistory[roomId] || [])];
            ramMediaHistory[roomId].push(msgObj);
            trimRoom(ramMediaHistory[roomId]);
            const heavy = msgObj.mediaData && msgObj.mediaData.length > LIMITS.DISK_MEDIA_MAX;
            const diskMsg = heavy ? { ...msgObj, mediaData: null, text: (msgObj.text ? msgObj.text + ' ' : '') + '[Tệp đa phương tiện]' } : { ...msgObj };
            if (!db.roomHistory[roomId]) db.roomHistory[roomId] = [];
            db.roomHistory[roomId].push(diskMsg);
            trimRoom(db.roomHistory[roomId]);
            saveDB();
        }
        io.to(roomId).emit('chat:receive_message', { ...msgObj, avatar });

        // thông báo cho thành viên group không đang ở trong phòng
        const grp = db.groups[roomId];
        if (grp) {
            const here = roomSet(roomId);
            const prev = text || ({ image: '🖼️ [Ảnh]', gif: '🖼️ [GIF]', video: '🎞️ [Video]', audio: '🎵 [Âm thanh]' }[mediaType] || '📎 [Tệp]');
            grp.members.filter(u => u !== m).forEach(u => {
                const inRoom = [...roomSet('user_' + u)].some(id => here.has(id));
                if (inRoom) return;
                const body = m + ': ' + prev.slice(0, 120);
                pushUnread(u, { from: grp.name, group: grp.name, roomId, avatar: '', text: body, time: timeNow() });
                io.to('user_' + u).emit('notify:push_msg', { from: grp.name, avatar: '', text: body, roomId });
            });
            saveDB();
        }
    });

    socket.on('chat:delete_message', (data) => {
        const m = me(); data = data || {};
        const grp = db.groups[data.roomId];
        if (!m || !grp || !grp.members.includes(m)) return;
        const found = findMsgs(data.roomId, data.id);
        if (!found.length) return;
        if (found[0].sender !== m && grp.admin !== m) return;
        db.roomHistory[data.roomId] = (db.roomHistory[data.roomId] || []).filter(x => x.id !== data.id);
        if (ramMediaHistory[data.roomId]) ramMediaHistory[data.roomId] = ramMediaHistory[data.roomId].filter(x => x.id !== data.id);
        saveDB();
        io.to(data.roomId).emit('chat:message_deleted', { roomId: data.roomId, id: data.id });
    });

    socket.on('chat:toggle_save', (data) => {
        const m = me(); data = data || {};
        const grp = db.groups[data.roomId];
        if (!m || !grp || !grp.members.includes(m)) return;
        const found = findMsgs(data.roomId, data.id);
        if (!found.length) return;
        const cur = !!found[0].saved;
        if (cur && found[0].savedBy && found[0].savedBy !== m && grp.admin !== m) return; // chỉ người lưu hoặc admin được bỏ lưu
        found.forEach(x => { x.saved = !cur; x.savedBy = !cur ? m : null; });
        saveDB();
        io.to(data.roomId).emit('chat:message_saved', { roomId: data.roomId, id: data.id, saved: !cur, savedBy: !cur ? m : null });
    });

    socket.on('chat:clear_room', (roomId) => {
        const m = me();
        const grp = db.groups[roomId];
        if (!m || !grp || grp.admin !== m) return;
        db.roomHistory[roomId] = []; ramMediaHistory[roomId] = [];
        saveDB();
        io.to(roomId).emit('chat:room_cleared');
    });

    /* ---- gọi / WebRTC (chuyển tiếp) ---- */
    socket.on('call:request', (data) => {
        const m = me(); data = data || {};
        if (!m) return;
        const payload = { fromSocketId: socket.id, fromUser: m, callType: data.callType, roomId: data.roomId };
        if (data.toUser) io.to('user_' + data.toUser).emit('call:incoming_request', payload);
        if (data.roomId && canAccessRoom(m, data.roomId)) socket.to(data.roomId).emit('call:incoming_request', payload);
    });
    socket.on('call:response', (data) => {
        data = data || {};
        io.to(data.toSocketId).emit('call:response_result', { fromSocketId: socket.id, fromUser: me(), accepted: data.accepted, callType: data.callType });
    });
    socket.on('webrtc:signal', (data) => {
        const m = me(); data = data || {};
        if (!m) return;
        const msg = { fromSocketId: socket.id, fromUser: m, signalData: data.signalData, type: data.type };
        if (data.toSocketId) io.to(data.toSocketId).emit('webrtc:signal', msg);
        else if (data.roomId && canAccessRoom(m, data.roomId)) socket.to(data.roomId).emit('webrtc:signal', msg);
    });


    /* ---- khôi phục từ bản sao lưu nằm trên máy người chơi (khi server vừa khởi động lại và mất dữ liệu) ---- */
    socket.on('friends:restore', (list, cb) => {
        const m = me(); cb = typeof cb === 'function' ? cb : () => {};
        if (!m || !db.users[m] || !Array.isArray(list)) return cb({ success: false });
        let n = 0;
        list.slice(0, 300).forEach(f => {
            f = clean(f, 24).toLowerCase();
            if (!f || f === m || !db.users[f]) return;
            const a = db.users[m], b = db.users[f];
            if (!a.friends.includes(f)) { a.friends.push(f); n++; }
            if (!b.friends.includes(m)) b.friends.push(m);
        });
        if (n) saveDB();
        cb({ success: true, n });
    });
    socket.on('group:restore', (g, cb) => {
        const m = me(); cb = typeof cb === 'function' ? cb : () => {};
        if (!m || !g || typeof g !== 'object' || !/^grp_\d{10,16}_[0-9a-f]{4}$/.test(String(g.id))) return cb({ success: false });
        if (db.groups[g.id] || Object.values(db.groups).some(x => x.admin === m)) return cb({ success: false, msg: 'Group đã tồn tại' });
        const names = Array.from(new Set((Array.isArray(g.members) ? g.members : []).map(x => clean(x, 24).toLowerCase()).filter(Boolean)));
        const members = Array.from(new Set([m, ...names.filter(x => db.users[x])])).slice(0, LIMITS.GROUP_MAX);
        const pending = names.filter(x => !db.users[x]).slice(0, 60);
        const grp = { id: g.id, name: clean(g.name, 40) || ('Nhóm của ' + m), admin: m, members, avatar: okAvatar(g.avatar) || '' };
        if (pending.length) grp.pending = pending;
        db.groups[g.id] = grp; saveDB();
        members.forEach(u => io.to('user_' + u).emit('group:updated'));
        cb({ success: true });
    });

    /* ---- phòng họp kiểu Zoom (chỉ group, tối đa 5 người) ---- */
    const meetList = (roomId) => (meetings[roomId] || []).map(p => ({ sid: p.sid, user: p.user }));
    const meetBroadcast = (roomId) => io.to(roomId).emit('meet:update', { roomId, list: meetList(roomId) });
    function meetRemove(sid) {
        for (const roomId of Object.keys(meetings)) {
            const before = meetings[roomId].length;
            meetings[roomId] = meetings[roomId].filter(p => p.sid !== sid);
            if (!meetings[roomId].length) delete meetings[roomId];
            if ((meetings[roomId] || []).length !== before) meetBroadcast(roomId);
        }
    }
    socket.on('meet:info', (roomId, cb) => { if (typeof cb === 'function') cb({ list: meetList(roomId), max: LIMITS.MEET_MAX }); });
    socket.on('meet:join', (roomId, cb) => {
        const m = me(); cb = typeof cb === 'function' ? cb : () => {};
        if (!m || typeof roomId !== 'string' || roomId === 'room_world' || !canAccessRoom(m, roomId)) return cb({ ok: false, msg: 'Chỉ họp được trong group của bạn' });
        const cur = meetings[roomId] = meetings[roomId] || [];
        if (!cur.some(p => p.sid === socket.id)) {
            if (cur.length >= LIMITS.MEET_MAX) return cb({ ok: false, msg: 'Phòng họp đã đủ ' + LIMITS.MEET_MAX + ' người' });
            cur.push({ sid: socket.id, user: m });
        }
        socket.join(roomId);
        const others = cur.filter(p => p.sid !== socket.id).map(p => ({ sid: p.sid, user: p.user }));
        cb({ ok: true, others, max: LIMITS.MEET_MAX });
        meetBroadcast(roomId);
    });
    socket.on('meet:leave', () => meetRemove(socket.id));

    socket.on('auth:logout', () => {
        meetRemove(socket.id);
        const m = me();
        if (m) { socket.leave('user_' + m); delete onlineUsers[socket.id]; broadcastOnlineList(); }
    });
    socket.on('disconnecting', () => {
        for (const r of socket.rooms) if (r === 'room_world' || r.startsWith('grp_')) socket.to(r).emit('room:user_left', { socketId: socket.id, username: me() });
    });
    socket.on('disconnect', () => {
        meetRemove(socket.id);
        if (onlineUsers[socket.id]) touch(onlineUsers[socket.id], true);
        if (onlineUsers[socket.id]) { delete onlineUsers[socket.id]; broadcastOnlineList(); }
    });
});

/* ===================== KHỞI ĐỘNG ===================== */
const PORT = process.env.PORT || 3000;
initStorage().then(() => {
    setInterval(sweepExpired, 60 * 1000).unref();
    sweepInactive();
    setInterval(sweepInactive, Math.min(3600 * 1000, Math.max(1000, LIMITS.INACTIVE_TTL / 4))).unref();
    if (store.kind === 'remote') setInterval(saveDB, 30 * 1000).unref(); // tự thử lại nếu lần ghi trước lỗi mạng
    sweepExpired();
    // giữ cho Render miễn phí không "ngủ" sau 15 phút không có người truy cập
    const SELF = process.env.RENDER_EXTERNAL_URL || process.env.KEEPALIVE_URL;
    if (SELF && typeof fetch === 'function') setInterval(() => { fetch(SELF.replace(/\/$/, '') + '/health').catch(() => {}); }, 4 * 60 * 1000).unref();
    http.listen(PORT, () => console.log('ChatX server running on port ' + PORT + ' | lưu trữ: ' + store.kind));
});
