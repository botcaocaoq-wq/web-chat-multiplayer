const express = require('express');
const path = require('path');
const fs = require('fs');
const app = express();
const http = require('http').createServer(app);
const io = require('socket.io')(http, {
    maxHttpBufferSize: 15e6 // Cho phép gửi file/ảnh/video/audio tối đa 15MB
});

// Cấu trúc phẳng: Tất cả file nằm ngang hàng nhau ngoài cùng
const PUBLIC_DIR = __dirname;
const DB_FILE = path.join(__dirname, 'database.json');

app.use(express.json({ limit: '15mb' }));
app.use(express.static(PUBLIC_DIR));

// Mở cổng đầu tiên là wold.html
app.get('/', (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'wold.html'));
});

// Tự động chuyển hướng các đường dẫn /chatall/... về đúng file nằm ở ngoài cùng
app.get('/chatall/:file', (req, res) => {
    const filePath = path.join(PUBLIC_DIR, req.params.file);
    if (fs.existsSync(filePath)) {
        res.sendFile(filePath);
    } else {
        res.status(404).send('Không tìm thấy file: ' + req.params.file);
    }
});

// --- HỆ THỐNG LƯU TRỮ DỮ LIỆU VĨNH VIỄN (database.json) ---
let db = {
    users: {},   // { username: { password, avatar, friends: [], requests: [] } }
    groups: {}   // { groupId: { id, name, admin, members: [] } }
};

function loadDB() {
    try {
        if (fs.existsSync(DB_FILE)) {
            db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
        } else {
            saveDB();
        }
    } catch (e) { console.error('Lỗi đọc DB:', e); }
}

function saveDB() {
    try {
        fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf8');
    } catch (e) { console.error('Lỗi lưu DB:', e); }
}
loadDB();

// --- DỮ LIỆU TẠM TRÊN RAM ---
let worldMessages = [];          // Tin nhắn phòng chat tổng
let onlineUsers = {};            // { socketId: username }
let userSockets = {};            // { username: socketId }

// Tự động dọn dẹp tin nhắn phòng chat tổng sau mỗi 20 phút (1.200.000 ms)
setInterval(() => {
    worldMessages = [];
    io.to('room_world').emit('world:clear');
    console.log('Hệ thống: Đã dọn sạch tin nhắn Chat World sau 20 phút.');
}, 1200000);

function broadcastOnlineList() {
    const onlineList = Object.keys(userSockets);
    io.emit('system:online_update', {
        count: onlineList.length,
        users: onlineList
    });
}

// --- XỬ LÝ KẾT NỐI SOCKET.IO ---
io.on('connection', (socket) => {
    broadcastOnlineList();

    // 1. TẠO TÀI KHOẢN (Chống trùng tên)
    socket.on('auth:register', (data, cb) => {
        const username = (data.username || '').trim().toLowerCase();
        const password = data.password || '';
        const avatar = data.avatar || '';

        if (!username || !password) return cb({ success: false, msg: 'Vui lòng nhập đủ tên và mật khẩu!' });
        if (db.users[username]) return cb({ success: false, msg: 'Tên tài khoản này đã tồn tại!' });

        db.users[username] = {
            password: password,
            avatar: avatar,
            friends: [],
            requests: []
        };
        saveDB();
        dangNhapThanhCong(socket, username, cb);
    });

    // 2. ĐĂNG NHẬP
    socket.on('auth:login', (data, cb) => {
        const username = (data.username || '').trim().toLowerCase();
        const password = data.password || '';

        if (!db.users[username]) return cb({ success: false, msg: 'Tài khoản không tồn tại!' });
        if (db.users[username].password !== password) return cb({ success: false, msg: 'Sai mật khẩu!' });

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
                requests: db.users[username].requests
            }
        });
        broadcastOnlineList();
    }

    // 3. CẬP NHẬT TÀI KHOẢN (acc.html)
    socket.on('acc:update', (data, cb) => {
        const oldName = onlineUsers[socket.id];
        if (!oldName || !db.users[oldName]) return cb({ success: false, msg: 'Lỗi phiên đăng nhập!' });

        const newName = (data.newName || oldName).trim().toLowerCase();
        const newPass = data.newPass || db.users[oldName].password;
        const newAvatar = data.newAvatar !== undefined ? data.newAvatar : db.users[oldName].avatar;

        if (newName !== oldName && db.users[newName]) {
            return cb({ success: false, msg: 'Tên mới đã có người sử dụng!' });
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
        cb({ success: true, user: { username: newName, avatar: newAvatar, friends: userData.friends, requests: userData.requests } });
    });

    // 4. LẤY DANH SÁCH NGƯỜI CHƠI & BẠN BÈ
    socket.on('menu:get_data', (cb) => {
        const me = onlineUsers[socket.id];
        if (!me) return;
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
            groups: myGroups
        });
    });

    // 5. KẾT BẠN & CHUÔNG THÔNG BÁO
    socket.on('friend:send_request', (targetUser, cb) => {
        const me = onlineUsers[socket.id];
        if (!me || !db.users[targetUser] || me === targetUser) return;
        if (db.users[me].friends.includes(targetUser)) return cb && cb({ msg: 'Đã là bạn bè!' });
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

    // 6. QUẢN LÝ GROUP CHAT
    socket.on('group:create', (data, cb) => {
        const me = onlineUsers[socket.id];
        if (!me) return;
        const groupId = 'grp_' + Date.now();
        const members = Array.from(new Set([me, ...(data.members || [])]));

        db.groups[groupId] = {
            id: groupId,
            name: data.name || 'Nhóm của ' + me,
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
        if (!grp || grp.admin !== me) return cb({ success: false, msg: 'Bạn không phải Admin!' });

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

    // 7. THAM GIA PHÒNG & GỬI TIN NHẮN (World, Private 1-1, Group)
    socket.on('room:join', (roomId) => {
        socket.join(roomId);
        if (roomId === 'room_world') {
            socket.emit('world:history', worldMessages);
        }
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
        }

        io.to(data.roomId).emit('chat:receive_message', msgObj);

        if (data.roomId.startsWith('private_') && data.toUser) {
            io.to('user_' + data.toUser).emit('notify:push_msg', {
                from: me,
                avatar: msgObj.avatar,
                text: msgObj.text || '[Đã gửi tệp đính kèm]',
                roomId: data.roomId
            });
        }
    });

    socket.on('chat:clear_room', (roomId) => {
        if (roomId === 'room_world') worldMessages = [];
        io.to(roomId).emit('chat:room_cleared');
    });

    // 8. TRUNG CHUYỂN WEBRTC (Camera, Mic, Chia sẻ màn hình + âm thanh)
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

    // 9. ĐĂNG XUẤT & NGẮT KẾT NỐI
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
http.listen(PORT, () => console.log(`[Server] Hệ thống đang chạy tại cổng ${PORT}`));