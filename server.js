const express = require('express');
const path = require('path');
const fs = require('fs');
const app = express();
const http = require('http').createServer(app);
const io = require('socket.io')(http, {
    maxHttpBufferSize: 15e6
});

const PUBLIC_DIR = __dirname;
const DB_FILE = path.join(__dirname, 'database.json');

app.use(express.json({ limit: '15mb' }));
app.use(express.static(PUBLIC_DIR));

app.get('/', (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'wold.html'));
});

app.get('/chatall/:file', (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, req.params.file));
});

let db = {
    users: {},
    groups: {},
    privateHistory: {}
};

function loadDB() {
    try {
        if (fs.existsSync(DB_FILE)) {
            const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
            db.users = parsed.users || {};
            db.groups = parsed.groups || {};
            db.privateHistory = parsed.privateHistory || {};
            for (let u in db.users) {
                if (!db.users[u].unread) db.users[u].unread = [];
            }
        } else {
            saveDB();
        }
    } catch (e) { console.error('Loi doc DB:', e); }
}

function saveDB() {
    try {
        fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf8');
    } catch (e) { console.error('Loi luu DB:', e); }
}
loadDB();

let worldMessages = [];
let onlineUsers = {};
let userSockets = {};

setInterval(() => {
    worldMessages = [];
    io.to('room_world').emit('world:clear');
}, 1800000);

function broadcastOnlineList() {
    const onlineList = Object.keys(userSockets);
    io.emit('system:online_update', {
        count: onlineList.length,
        users: onlineList
    });
}

io.on('connection', (socket) => {
    broadcastOnlineList();

    socket.on('auth:register', (data, cb) => {
        const username = (data.username || '').trim().toLowerCase();
        const password = data.password || '';
        const avatar = data.avatar || '';

        if (!username || !password) return cb({ success: false, msg: 'Vui long nhap du ten va mat khau!' });
        if (db.users[username]) return cb({ success: false, msg: 'Ten tai khoan nay da ton tai!' });

        db.users[username] = {
            password: password,
            avatar: avatar,
            friends: [],
            requests: [],
            unread: []
        };
        saveDB();
        dangNhapThanhCong(socket, username, cb);
    });

    socket.on('auth:login', (data, cb) => {
        const username = (data.username || '').trim().toLowerCase();
        const password = data.password || '';

        if (!db.users[username]) return cb({ success: false, msg: 'Tai khoan khong ton tai!' });
        if (db.users[username].password !== password) return cb({ success: false, msg: 'Sai mat khau!' });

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
                username: username,
                avatar: db.users[username].avatar,
                friends: db.users[username].friends,
                requests: db.users[username].requests,
                unread: db.users[username].unread
            }
        });
        broadcastOnlineList();
    }

    socket.on('acc:update', (data, cb) => {
        const oldName = onlineUsers[socket.id];
        if (!oldName || !db.users[oldName]) return cb({ success: false, msg: 'Loi phien dang nhap!' });

        const newName = (data.newName || oldName).trim().toLowerCase();
        const newPass = data.newPass || db.users[oldName].password;
        const newAvatar = data.newAvatar !== undefined ? data.newAvatar : db.users[oldName].avatar;

        if (newName !== oldName && db.users[newName]) {
            return cb({ success: false, msg: 'Ten moi da co nguoi su dung!' });
        }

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
                if (db.users[u].unread) {
                    db.users[u].unread = db.users[u].unread.map(item => item.from === oldName ? { ...item, from: newName } : item);
                }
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
        cb({
            success: true,
            user: {
                username: newName,
                avatar: newAvatar,
                friends: userData.friends,
                requests: userData.requests,
                unread: userData.unread || []
            }
        });
    });

    socket.on('menu:get_data', (cb) => {
        const me = onlineUsers[socket.id];
        if (!me || !db.users[me]) return;
        const allPlayers = Object.keys(db.users).map(u => ({
            username: u,
            avatar: db.users[u].avatar,
            online: !!userSockets[u]
        }));
        const myGroups = Object.values(db.groups).filter(g => g.members.includes(me)).map(g => ({
            ...g,
            onlineCount: g.members.filter(m => !!userSockets[m]).length
        }));
        cb({
            players: allPlayers,
            friends: db.users[me].friends,
            requests: db.users[me].requests,
            unread: db.users[me].unread || [],
            groups: myGroups
        });
    });

    socket.on('notify:clear_unread', (fromUser, cb) => {
        const me = onlineUsers[socket.id];
        if (!me || !db.users[me]) return;
        if (fromUser) {
            db.users[me].unread = (db.users[me].unread || []).filter(u => u.from !== fromUser);
        } else {
            db.users[me].unread = [];
        }
        saveDB();
        if (cb) cb({ success: true, unread: db.users[me].unread });
    });

    socket.on('friend:send_request', (targetUser, cb) => {
        const me = onlineUsers[socket.id];
        if (!me || !db.users[targetUser] || me === targetUser) return;
        if (db.users[me].friends.includes(targetUser)) return cb && cb({ msg: 'Da la ban be!' });
        if (!db.users[targetUser].requests.includes(me)) {
            db.users[targetUser].requests.push(me);
            saveDB();
            io.to('user_' + targetUser).emit('notify:bell', {
                type: 'friend_req',
                from: me,
                avatar: db.users[me].avatar
            });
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

    socket.on('group:create', (data, cb) => {
        const me = onlineUsers[socket.id];
        if (!me) return;
        const groupId = 'grp_' + Date.now();
        const members = Array.from(new Set([me, ...(data.members || [])]));

        db.groups[groupId] = {
            id: groupId,
            name: data.name || 'Nhom cua ' + me,
            admin: me,
            members: members
        };
        saveDB();

        members.forEach(m => {
            io.to('user_' + m).emit('group:updated');
        });
        cb({ success: true, group: db.groups[groupId] });
    });

    socket.on('group:admin_action', (data, cb) => {
        const me = onlineUsers[socket.id];
        const grp = db.groups[data.groupId];
        if (!grp || grp.admin !== me) return cb({ success: false, msg: 'Ban khong phai Admin!' });

        if (data.action === 'kick') {
            grp.members = grp.members.filter(m => m !== data.targetUser);
            io.to('user_' + data.targetUser).emit('group:kicked', { groupId: grp.id, groupName: grp.name });
        } else if (data.action === 'invite') {
            if (!grp.members.includes(data.targetUser)) grp.members.push(data.targetUser);
            io.to('user_' + data.targetUser).emit('group:updated');
        } else if (data.action === 'delete') {
            const oldMembers = [...grp.members];
            delete db.groups[data.groupId];
            saveDB();
            oldMembers.forEach(m => io.to('user_' + m).emit('group:kicked', { groupId: data.groupId, groupName: grp.name }));
            return cb({ success: true });
        }

        saveDB();
        io.to(grp.id).emit('group:room_info', grp);
        cb({ success: true, group: grp });
    });

    socket.on('room:join', (roomId) => {
        socket.join(roomId);
        if (roomId === 'room_world') {
            socket.emit('world:history', worldMessages);
        } else if (roomId.startsWith('private_')) {
            const history = db.privateHistory[roomId] || [];
            socket.emit('private:history', history);
            const me = onlineUsers[socket.id];
            if (me && db.users[me] && db.users[me].unread) {
                db.users[me].unread = db.users[me].unread.filter(u => u.roomId !== roomId);
                saveDB();
            }
        }
        socket.to(roomId).emit('room:user_joined', {
            socketId: socket.id,
            username: onlineUsers[socket.id]
        });
    });

    socket.on('room:leave', (roomId) => {
        socket.leave(roomId);
    });

    socket.on('chat:send_message', (data) => {
        const me = onlineUsers[socket.id];
        if (!me) return;

        const msgObj = {
            id: Date.now() + '_' + Math.random().toString(36).substr(2, 5),
            roomId: data.roomId,
            sender: me,
            avatar: db.users[me] ? db.users[me].avatar : '',
            text: data.text || '',
            mediaType: data.mediaType || null,
            mediaData: data.mediaData || null,
            time: new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
        };

        if (data.roomId === 'room_world') {
            worldMessages.push(msgObj);
        } else if (data.roomId.startsWith('private_')) {
            if (!db.privateHistory[data.roomId]) db.privateHistory[data.roomId] = [];
            db.privateHistory[data.roomId].push(msgObj);
            if (db.privateHistory[data.roomId].length > 50) {
                db.privateHistory[data.roomId] = db.privateHistory[data.roomId].slice(-50);
            }

            if (data.toUser && db.users[data.toUser]) {
                if (!db.users[data.toUser].unread) db.users[data.toUser].unread = [];
                db.users[data.toUser].unread.push({
                    from: me,
                    avatar: msgObj.avatar,
                    text: msgObj.text || '[Da gui tep dinh kem]',
                    roomId: data.roomId,
                    time: msgObj.time
                });
            }
            saveDB();
        }

        io.to(data.roomId).emit('chat:receive_message', msgObj);

        if (data.roomId.startsWith('private_') && data.toUser) {
            io.to('user_' + data.toUser).emit('notify:push_msg', {
                from: me,
                avatar: msgObj.avatar,
                text: msgObj.text || '[Da gui tep dinh kem]',
                roomId: data.roomId,
                time: msgObj.time
            });
        }
    });

    socket.on('chat:clear_room', (roomId) => {
        if (roomId === 'room_world') {
            worldMessages = [];
        } else if (roomId.startsWith('private_')) {
            db.privateHistory[roomId] = [];
            saveDB();
        }
        io.to(roomId).emit('chat:room_cleared');
    });

    socket.on('call:request', (data) => {
        socket.to(data.roomId).emit('call:incoming_request', {
            fromSocketId: socket.id,
            fromUser: onlineUsers[socket.id],
            callType: data.callType
        });
    });

    socket.on('call:response', (data) => {
        io.to(data.toSocketId).emit('call:response_result', {
            fromSocketId: socket.id,
            fromUser: onlineUsers[socket.id],
            accepted: data.accepted
        });
    });

    socket.on('webrtc:signal', (data) => {
        if (data.toSocketId) {
            io.to(data.toSocketId).emit('webrtc:signal', {
                fromSocketId: socket.id,
                fromUser: onlineUsers[socket.id],
                signalData: data.signalData,
                type: data.type
            });
        } else if (data.roomId) {
            socket.to(data.roomId).emit('webrtc:signal', {
                fromSocketId: socket.id,
                fromUser: onlineUsers[socket.id],
                signalData: data.signalData,
                type: data.type
            });
        }
    });

    socket.on('auth:logout', () => {
        const me = onlineUsers[socket.id];
        if (me) {
            socket.leave('user_' + me);
            delete userSockets[me];
            delete onlineUsers[socket.id];
            broadcastOnlineList();
        }
    });

    socket.on('disconnect', () => {
        const me = onlineUsers[socket.id];
        if (me) {
            delete userSockets[me];
            delete onlineUsers[socket.id];
            broadcastOnlineList();
        }
    });
});

const PORT = process.env.PORT || 3000;
http.listen(PORT, () => console.log(`[Server] He thong dang chay tai cong ${PORT}`));