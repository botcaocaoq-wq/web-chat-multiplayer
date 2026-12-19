const express = require('express');
const path = require('path');
const fs = require('fs');
const app = express();
const http = require('http').createServer(app);
const io = require('socket.io')(http, {
    cors: { origin: "*", methods: ["GET", "POST"] },
    maxHttpBufferSize: 15e6,
    pingTimeout: 60000,
    pingInterval: 25000
});

const possibleDirs = [__dirname, path.join(__dirname, 'chat', 'all'), path.join(__dirname, '..', 'chat', 'all')];
const PUBLIC_DIR = possibleDirs.find(d => fs.existsSync(path.join(d, 'wold.html'))) || __dirname;
const DB_FILE = path.join(__dirname, 'database.json');

app.use(express.json({ limit: '15mb' }));
app.use(express.static(PUBLIC_DIR));

app.get('/', (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'wold.html'));
});

app.get('/chatall/:file', (req, res) => {
    const sub = path.join(PUBLIC_DIR, 'chatall', req.params.file);
    const flat = path.join(PUBLIC_DIR, req.params.file);
    res.sendFile(fs.existsSync(sub) ? sub : flat);
});

let db = { users: {}, groups: {}, roomHistory: {} };

function loadDB() {
    try {
        if (fs.existsSync(DB_FILE)) {
            const p = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
            db.users = p.users || {};
            db.groups = p.groups || {};
            db.roomHistory = p.roomHistory || {};
        } else {
            fs.writeFileSync(DB_FILE, JSON.stringify(db), 'utf8');
        }
    } catch (e) { console.error(e); }
}

let saveTimer = null;
function saveDB() {
    if (saveTimer) return;
    saveTimer = setTimeout(async () => {
        saveTimer = null;
        try { await fs.promises.writeFile(DB_FILE, JSON.stringify(db), 'utf8'); } catch (e) {}
    }, 1500);
}
loadDB();

let worldMessages = [];
let ramMediaHistory = {};
let onlineUsers = {};
let userSockets = {};

setInterval(() => {
    worldMessages = [];
    io.to('room_world').emit('world:clear');
}, 300000); // 5 phút xóa phòng World 1 lần

function broadcastOnlineList() {
    const onlineList = Object.keys(userSockets);
    io.emit('system:online_update', { count: onlineList.length, users: onlineList });
}
io.on('connection', (socket) => {
    broadcastOnlineList();

    socket.on('register_identity', (username, cb) => {
        if (!username) return;
        onlineUsers[socket.id] = username;
        userSockets[username] = socket.id;
        socket.join('user_' + username);
        if (cb && db.users[username]) cb({ unread: db.users[username].unread || [] });
    });

    socket.on('auth:register', (data, cb) => {
        const username = (data.username || '').trim().toLowerCase();
        const password = data.password || '';
        const avatar = data.avatar || '';
        if (!username || !password) return cb({ success: false, msg: 'Vui lòng nhập đủ tên và mật khẩu!' });
        if (db.users[username]) return cb({ success: false, msg: 'Tên tài khoản này đã tồn tại!' });

        db.users[username] = { password, avatar, friends: [], requests: [], unread: [] };
        saveDB();
        dangNhapThanhCong(socket, username, cb);
    });

    socket.on('auth:login', (data, cb) => {
        const username = (data.username || '').trim().toLowerCase();
        const password = data.password || '';
        if (!db.users[username]) return cb({ success: false, msg: 'Tài khoản không tồn tại!' });
        if (db.users[username].password !== password) return cb({ success: false, msg: 'Sai mật khẩu!' });
        if (!db.users[username].unread) db.users[username].unread = [];
        dangNhapThanhCong(socket, username, cb);
    });

    function dangNhapThanhCong(socket, username, cb) {
        onlineUsers[socket.id] = username;
        userSockets[username] = socket.id;
        socket.join('user_' + username);
        cb({
            success: true,
            user: {
                username,
                avatar: db.users[username].avatar,
                friends: db.users[username].friends,
                requests: db.users[username].requests,
                unread: db.users[username].unread || []
            }
        });
        broadcastOnlineList();
    }

    socket.on('acc:update', (data, cb) => {
        const oldName = onlineUsers[socket.id];
        if (!oldName || !db.users[oldName]) return cb({ success: false, msg: 'Lỗi phiên đăng nhập!' });
        const newName = (data.newName || oldName).trim().toLowerCase();
        const newPass = data.newPass || db.users[oldName].password;
        const newAvatar = data.newAvatar !== undefined ? data.newAvatar : db.users[oldName].avatar;
        if (newName !== oldName && db.users[newName]) return cb({ success: false, msg: 'Tên mới đã có người sử dụng!' });

        const userData = { ...db.users[oldName], password: newPass, avatar: newAvatar };
        if (newName !== oldName) {
            delete db.users[oldName];
            db.users[newName] = userData;
            onlineUsers[socket.id] = newName;
            delete userSockets[oldName];
            userSockets[newName] = socket.id;
            socket.leave('user_' + oldName);
            socket.join('user_' + newName);
            for (let u in db.users) {
                db.users[u].friends = db.users[u].friends.map(f => f === oldName ? newName : f);
                db.users[u].requests = db.users[u].requests.map(r => r === oldName ? newName : r);
            }
            for (let gId in db.groups) {
                if (db.groups[gId].admin === oldName) db.groups[gId].admin = newName;
                db.groups[gId].members = db.groups[gId].members.map(m => m === oldName ? newName : m);
            }
        } else {
            db.users[oldName] = userData;
        }
        saveDB();
        broadcastOnlineList();
        cb({ success: true, user: { username: newName, avatar: newAvatar, friends: userData.friends, requests: userData.requests, unread: userData.unread || [] } });
    });
    socket.on('menu:get_data', (cb) => {
        const me = onlineUsers[socket.id];
        if (!me || !db.users[me]) return;
        const allPlayers = Object.keys(db.users).map(u => ({ username: u, avatar: db.users[u].avatar, online: !!userSockets[u] }));
        const myGroups = Object.values(db.groups).filter(g => g.members.includes(me)).map(g => ({
            ...g,
            onlineCount: g.members.filter(m => !!userSockets[m]).length
        }));
        cb({ players: allPlayers, friends: db.users[me].friends, requests: db.users[me].requests, unread: db.users[me].unread || [], groups: myGroups });
    });

    socket.on('notify:new_private_msg', (data) => {
        const target = data.toUser;
        if (!target || !db.users[target]) return;
        if (!db.users[target].unread) db.users[target].unread = [];
        db.users[target].unread.push({ from: data.from, avatar: data.avatar || '', text: data.text || '[Tệp]', time: new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) });
        if (db.users[target].unread.length > 20) db.users[target].unread.shift();
        saveDB();
        io.to('user_' + target).emit('notify:push_msg', { from: data.from, avatar: data.avatar || '', text: data.text, roomId: data.roomId });
    });

    socket.on('notify:clear_unread', (fromUser) => {
        const me = onlineUsers[socket.id];
        if (!me || !db.users[me]) return;
        if (fromUser) db.users[me].unread = (db.users[me].unread || []).filter(item => item.from !== fromUser);
        else db.users[me].unread = [];
        saveDB();
    });

    socket.on('friend:send_request', (targetUser, cb) => {
        const me = onlineUsers[socket.id];
        if (!me || !db.users[targetUser] || me === targetUser) return;
        if (db.users[me].friends.includes(targetUser)) return cb && cb({ msg: 'Đã là bạn bè!' });
        if (!db.users[targetUser].requests.includes(me)) {
            db.users[targetUser].requests.push(me);
            saveDB();
            io.to('user_' + targetUser).emit('notify:bell', { type: 'friend_req', from: me, avatar: db.users[me].avatar });
        }
        if (cb) cb({ success: true });
    });

    socket.on('friend:accept_request', (fromUser, cb) => {
        const me = onlineUsers[socket.id];
        if (!me || !db.users[fromUser]) return;
        db.users[me].requests = db.users[me].requests.filter(r => r !== fromUser);
        if (!db.users[me].friends.includes(fromUser)) db.users[me].friends.push(fromUser);
        if (!db.users[fromUser].friends.includes(me)) db.users[fromUser].friends.push(me);
        saveDB();
        io.to('user_' + fromUser).emit('friend:accepted', { by: me });
        if (cb) cb({ success: true, friends: db.users[me].friends, requests: db.users[me].requests });
    });

    socket.on('group:get_my_groups', (username, cb) => {
        const myGroups = Object.values(db.groups).filter(g => g.members.includes(username)).map(g => ({
            ...g,
            onlineCount: g.members.filter(m => !!userSockets[m]).length
        }));
        if (cb) cb(myGroups);
    });

    socket.on('group:create', (data, cb) => {
        const me = data.admin || onlineUsers[socket.id];
        if (!me) return;
        if (Object.values(db.groups).some(g => g.admin === me)) return cb && cb({ success: false, msg: 'Bạn chỉ được tạo tối đa 1 group!' });
        const groupId = 'grp_' + Date.now();
        const members = Array.from(new Set([me, ...(data.members || [])]));
        const gAvatar = (typeof data.avatar === 'string' && data.avatar.startsWith('data:image/') && data.avatar.length < 400000) ? data.avatar : '';
        db.groups[groupId] = { id: groupId, name: data.name || 'Nhóm của ' + me, admin: me, members, avatar: gAvatar };
        saveDB();
        members.forEach(m => io.to('user_' + m).emit('group:updated'));
        if (cb) cb({ success: true, group: db.groups[groupId] });
    });

    socket.on('group:admin_action', (data, cb) => {
        const me = data.admin || onlineUsers[socket.id];
        const grp = db.groups[data.groupId];
        if (!grp || grp.admin !== me) return cb && cb({ success: false, msg: 'Bạn không phải Admin!' });

        if (data.action === 'kick') {
            grp.members = grp.members.filter(m => m !== data.targetUser);
            io.to('user_' + data.targetUser).emit('group:kicked', { groupId: grp.id, groupName: grp.name });
        } else if (data.action === 'invite') {
            if (!grp.members.includes(data.targetUser)) grp.members.push(data.targetUser);
            io.to('user_' + data.targetUser).emit('group:updated');
        } else if (data.action === 'delete') {
            const oldMembers = [...grp.members];
            delete db.groups[data.groupId];
            delete db.roomHistory[data.groupId];
            delete ramMediaHistory[data.groupId];
            saveDB();
            oldMembers.forEach(m => io.to('user_' + m).emit('group:kicked', { groupId: data.groupId, groupName: grp.name }));
            return cb && cb({ success: true });
        }
        saveDB();
        grp.members.forEach(m => io.to('user_' + m).emit('group:room_info', grp));
        if (cb) cb({ success: true, group: grp });
    });
    socket.on('room:join', (roomId) => {
        socket.join(roomId);
        if (roomId === 'room_world') socket.emit('world:history', worldMessages);
        else socket.emit('room:history', { roomId, messages: ramMediaHistory[roomId] || db.roomHistory[roomId] || [] });
        socket.to(roomId).emit('room:user_joined', { socketId: socket.id, username: onlineUsers[socket.id] });
    });

    socket.on('room:leave', (roomId) => { socket.leave(roomId); });

    socket.on('chat:send_message', (data) => {
        const me = data.sender || onlineUsers[socket.id];
        if (!me) return;
        const msgObj = {
            id: Date.now() + '_' + Math.random().toString(36).substr(2, 5),
            roomId: data.roomId,
            sender: me,
            avatar: data.avatar || (db.users[me] ? db.users[me].avatar : ''),
            text: data.text || '',
            mediaType: data.mediaType || null,
            mediaData: data.mediaData || null,
            time: new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
        };

        if (data.roomId === 'room_world') {
            worldMessages.push(msgObj);
            if (worldMessages.length > 40) worldMessages.shift();
        } else {
            if (!ramMediaHistory[data.roomId]) ramMediaHistory[data.roomId] = [...(db.roomHistory[data.roomId] || [])];
            ramMediaHistory[data.roomId].push(msgObj);
            if (ramMediaHistory[data.roomId].length > 30) ramMediaHistory[data.roomId].shift();

            const isHeavy = msgObj.mediaData && msgObj.mediaData.length > 300000;
            const diskMsg = isHeavy ? { ...msgObj, mediaData: null, text: msgObj.text + ' [Tệp đa phương tiện]' } : msgObj;
            if (!db.roomHistory[data.roomId]) db.roomHistory[data.roomId] = [];
            db.roomHistory[data.roomId].push(diskMsg);
            if (db.roomHistory[data.roomId].length > 30) db.roomHistory[data.roomId].shift();
            saveDB();
        }

        io.to(data.roomId).emit('chat:receive_message', msgObj);
    });

    socket.on('chat:clear_room', (roomId) => {
        if (roomId === 'room_world') worldMessages = [];
        else { db.roomHistory[roomId] = []; ramMediaHistory[roomId] = []; saveDB(); }
        io.to(roomId).emit('chat:room_cleared');
    });

    socket.on('call:request', (data) => {
        const me = data.fromUser || onlineUsers[socket.id];
        const payload = { fromSocketId: socket.id, fromUser: me, callType: data.callType, roomId: data.roomId };
        if (data.toUser) io.to('user_' + data.toUser).emit('call:incoming_request', payload);
        if (data.roomId) socket.to(data.roomId).emit('call:incoming_request', payload);
    });

    socket.on('call:response', (data) => {
        io.to(data.toSocketId).emit('call:response_result', { fromSocketId: socket.id, fromUser: onlineUsers[socket.id], accepted: data.accepted });
    });

    socket.on('webrtc:signal', (data) => {
        if (data.toSocketId) io.to(data.toSocketId).emit('webrtc:signal', { fromSocketId: socket.id, fromUser: onlineUsers[socket.id], signalData: data.signalData, type: data.type });
        else if (data.roomId) socket.to(data.roomId).emit('webrtc:signal', { fromSocketId: socket.id, fromUser: onlineUsers[socket.id], signalData: data.signalData, type: data.type });
    });

    socket.on('auth:logout', () => {
        const me = onlineUsers[socket.id];
        if (me) { socket.leave('user_' + me); delete userSockets[me]; delete onlineUsers[socket.id]; broadcastOnlineList(); }
    });

    socket.on('disconnect', () => {
        const me = onlineUsers[socket.id];
        if (me) { delete userSockets[me]; delete onlineUsers[socket.id]; broadcastOnlineList(); }
    });
});

const PORT = process.env.PORT || 3000;
http.listen(PORT, () => console.log('Server 1 (Core + Fallback) running on port ' + PORT));
