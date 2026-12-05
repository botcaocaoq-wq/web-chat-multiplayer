const express = require('express');
const path = require('path');
const fs = require('fs');
const app = express();
const http = require('http').createServer(app);
const io = require('socket.io')(http, {
    maxHttpBufferSize: 15e6 // Cho phép gửi tệp đính kèm (Ảnh, GIF, Nhạc, Video) tối đa 15MB
});

// Trỏ đường dẫn tĩnh sang thư mục chứa toàn bộ giao diện (chat/all)
const PUBLIC_DIR = path.join(__dirname, '..', 'chat', 'all');
const DB_FILE = path.join(__dirname, 'database.json');

app.use(express.json({ limit: '15mb' }));
app.use(express.static(PUBLIC_DIR));

// Cổng mặc định mở trang wold.html (Quản lý 1 tab duy nhất)
app.get('/', (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'wold.html'));
});

// =========================================================================
// 1. HỆ THỐNG LƯU TRỮ DỮ LIỆU VĨNH VIỄN (database.json)
// Tránh mất tài khoản, avatar, bạn bè và group khi Render ngủ đông (Sleep)
// =========================================================================
let db = {
    users: {},   // { username: { password, avatar, friends: [], requests: [] } }
    groups: {}   // { groupId: { id, name, admin, members: [] } }
};

function loadDB() {
    try {
        if (fs.existsSync(DB_FILE)) {
            const raw = fs.readFileSync(DB_FILE, 'utf8');
            db = JSON.parse(raw);
            if (!db.users) db.users = {};
            if (!db.groups) db.groups = {};
        } else {
            saveDB();
        }
    } catch (e) {
        console.error('Lỗi đọc database.json:', e);
    }
}

function saveDB() {
    try {
        fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf8');
    } catch (e) {
        console.error('Lỗi lưu database.json:', e);
    }
}
loadDB();

// =========================================================================
// 2. DỮ LIỆU THỜI GIAN THỰC TRÊN RAM
// =========================================================================
let worldMessages = [];      // Lưu tạm tin nhắn phòng Chat World
let onlineUsers = {};        // { socketId: username }
let userSockets = {};        // { username: socketId }

// Tự động dọn sạch rác tin nhắn phòng Chat World sau mỗi 20 phút (1.200.000 ms)
setInterval(() => {
    worldMessages = [];
    io.to('room_world').emit('chat:room_cleared');
    console.log('[Hệ thống] Đã tự động dọn sạch tin nhắn Chat World sau 20 phút.');
}, 1200000);

function broadcastOnlineStatus() {
    const onlineList = Object.keys(userSockets);
    io.emit('system:online_update', {
        count: onlineList.length,
        users: onlineList
    });
}

// =========================================================================
// 3. ĐIỀU PHỐI TOÀN BỘ KẾT NỐI SOCKET.IO
// =========================================================================
io.on('connection', (socket) => {
    broadcastOnlineStatus();

    // --- A. TẠO TÀI KHOẢN (Chống trùng tên) ---
    socket.on('auth:register', (data, cb) => {
        const username = (data.username || '').trim().toLowerCase();
        const password = data.password || '';
        const avatar = data.avatar || '';

        if (!username || !password) {
            return cb({ success: false, msg: 'Vui lòng nhập đầy đủ tên và mật khẩu!' });
        }
        if (username === 'ẩn danh' || username === 'admin') {
            return cb({ success: false, msg: 'Tên tài khoản này không được phép dùng!' });
        }
        if (db.users[username]) {
            return cb({ success: false, msg: 'Tên tài khoản này đã có người tạo!' });
        }

        db.users[username] = {
            password: password,
            avatar: avatar,
            friends: [],
            requests: []
        };
        saveDB();
        handleLoginSuccess(socket, username, cb);
    });

    // --- B. ĐĂNG NHẬP ---
    socket.on('auth:login', (data, cb) => {
        const username = (data.username || '').trim().toLowerCase();
        const password = data.password || '';

        if (!db.users[username]) {
            return cb({ success: false, msg: 'Tài khoản không tồn tại!' });
        }
        if (db.users[username].password !== password) {
            return cb({ success: false, msg: 'Sai mật khẩu!' });
        }

        handleLoginSuccess(socket, username, cb);
    });

    function handleLoginSuccess(socket, username, cb) {
        onlineUsers[socket.id] = username;
        userSockets[username] = socket.id;
        socket.join('user_' + username); // Kênh riêng nhận thông báo xuyên mọi màn hình

        cb({
            success: true,
            user: {
                username: username,
                avatar: db.users[username].avatar,
                friends: db.users[username].friends,
                requests: db.users[username].requests
            }
        });
        broadcastOnlineStatus();
    }

    // --- C. CẬP NHẬT TÀI KHOẢN (acc.html) ---
    socket.on('acc:update', (data, cb) => {
        const oldName = onlineUsers[socket.id];
        if (!oldName || !db.users[oldName]) {
            return cb({ success: false, msg: 'Phiên đăng nhập không hợp lệ!' });
        }

        const newName = (data.newName || oldName).trim().toLowerCase();
        const newPass = data.newPass ? data.newPass : db.users[oldName].password;
        const newAvatar = data.newAvatar !== undefined ? data.newAvatar : db.users[oldName].avatar;

        if (!newName) return cb({ success: false, msg: 'Tên không được để trống!' });
        if (newName !== oldName && db.users[newName]) {
            return cb({ success: false, msg: 'Tên mới đã có người sử dụng!' });
        }

        const updatedData = {
            ...db.users[oldName],
            password: newPass,
            avatar: newAvatar
        };

        if (newName !== oldName) {
            delete db.users[oldName];
            db.users[newName] = updatedData;
            onlineUsers[socket.id] = newName;
            delete userSockets[oldName];
            userSockets[newName] = socket.id;

            socket.leave('user_' + oldName);
            socket.join('user_' + newName);

            // Đồng bộ tên mới sang danh sách bạn bè & các group
            for (let u in db.users) {
                db.users[u].friends = db.users[u].friends.map(f => f === oldName ? newName : f);
                db.users[u].requests = db.users[u].requests.map(r => r === oldName ? newName : r);
            }
            for (let gId in db.groups) {
                if (db.groups[gId].admin === oldName) db.groups[gId].admin = newName;
                db.groups[gId].members = db.groups[gId].members.map(m => m === oldName ? newName : m);
            }
        } else {
            db.users[oldName] = updatedData;
        }

        saveDB();
        broadcastOnlineStatus();
        cb({
            success: true,
            user: {
                username: newName,
                avatar: newAvatar,
                friends: updatedData.friends,
                requests: updatedData.requests
            }
        });
    });

    // --- D. LẤY DỮ LIỆU SẢNH MENU & GROUP ---
    socket.on('menu:get_data', (cb) => {
        const me = onlineUsers[socket.id];
        if (!me || !db.users[me]) return;

        const allPlayers = Object.keys(db.users).map(u => ({
            username: u,
            avatar: db.users[u].avatar,
            online: !!userSockets[u]
        }));

        const myGroups = Object.values(db.groups)
            .filter(g => g.members.includes(me))
            .map(g => ({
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

    // --- E. KẾT BẠN & CHUÔNG THÔNG BÁO ROBLOX ---
    socket.on('friend:send_request', (targetUser, cb) => {
        const me = onlineUsers[socket.id];
        if (!me || !db.users[targetUser] || me === targetUser) return;
        if (db.users[me].friends.includes(targetUser)) {
            return cb && cb({ success: false, msg: 'Hai bạn đã là bạn bè!' });
        }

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
        if (cb) {
            cb({
                success: true,
                friends: db.users[me].friends,
                requests: db.users[me].requests
            });
        }
    });

    // --- F. QUẢN LÝ GROUP CHAT & ADMIN SERVER ---
    socket.on('group:create', (data, cb) => {
        const me = onlineUsers[socket.id];
        if (!me) return;

        const groupId = 'grp_' + Date.now();
        const members = Array.from(new Set([me, ...(data.members || [])]));

        db.groups[groupId] = {
            id: groupId,
            name: (data.name || '').trim() || ('Nhóm của ' + me),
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
        if (!grp || grp.admin !== me) {
            return cb({ success: false, msg: 'Chỉ người tạo nhóm (Admin) mới có quyền này!' });
        }

        if (data.action === 'kick') {
            if (data.targetUser === me) return cb({ success: false, msg: 'Không thể tự kick chính mình!' });
            grp.members = grp.members.filter(m => m !== data.targetUser);
            io.to('user_' + data.targetUser).emit('group:kicked', { groupId: grp.id, groupName: grp.name });
        } else if (data.action === 'invite') {
            if (!grp.members.includes(data.targetUser)) {
                grp.members.push(data.targetUser);
                io.to('user_' + data.targetUser).emit('group:updated');
            }
        } else if (data.action === 'delete') {
            const oldMembers = [...grp.members];
            delete db.groups[data.groupId];
            saveDB();
            oldMembers.forEach(m => {
                io.to('user_' + m).emit('group:kicked', { groupId: data.groupId, groupName: grp.name });
            });
            return cb({ success: true });
        }

        saveDB();
        const updatedGroup = {
            ...grp,
            onlineCount: grp.members.filter(m => !!userSockets[m]).length
        };
        io.to(grp.id).emit('group:room_info', updatedGroup);
        cb({ success: true, group: updatedGroup });
    });

    // --- G. PHÒNG CHAT & TIN NHẮN ĐA PHƯƠNG TIỆN ---
    socket.on('room:join', (roomId) => {
        socket.join(roomId);
        if (roomId === 'room_world') {
            socket.emit('world:history', worldMessages);
        } else if (db.groups[roomId]) {
            const grp = db.groups[roomId];
            socket.emit('group:room_info', {
                ...grp,
                onlineCount: grp.members.filter(m => !!userSockets[m]).length
            });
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
            mediaType: data.mediaType || null, // 'image', 'audio', 'video'
            mediaData: data.mediaData || null,
            time: new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
        };

        if (data.roomId === 'room_world') {
            worldMessages.push(msgObj);
        }

        // Gửi tới tất cả mọi người đang ở trong phòng chat đó
        io.to(data.roomId).emit('chat:receive_message', msgObj);

        // Nếu là chat riêng 1-1: Bắn thông báo đẩy xuyên màn hình cho người nhận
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

    // --- H. TRUNG CHUYỂN TÍN HIỆU WEBRTC (Camera, Mic, Chia sẻ màn hình) ---
    socket.on('webrtc:signal', (data) => {
        const payload = {
            fromSocketId: socket.id,
            fromUser: onlineUsers[socket.id],
            signalData: data.signalData,
            type: data.type
        };

        if (data.toSocketId) {
            io.to(data.toSocketId).emit('webrtc:signal', payload);
        } else if (data.roomId) {
            socket.to(data.roomId).emit('webrtc:signal', payload);
        }
    });

    // --- I. ĐĂNG XUẤT & NGẮT KẾT NỐI ---
    socket.on('auth:logout', () => {
        const me = onlineUsers[socket.id];
        if (me) {
            socket.leave('user_' + me);
            delete userSockets[me];
            delete onlineUsers[socket.id];
            broadcastOnlineStatus();
        }
    });

    socket.on('disconnect', () => {
        const me = onlineUsers[socket.id];
        if (me) {
            delete userSockets[me];
            delete onlineUsers[socket.id];
            broadcastOnlineStatus();
        }
    });
});

const PORT = process.env.PORT || 3000;
http.listen(PORT, () => {
    console.log(`[Server] Hệ thống đang chạy tại cổng ${PORT}`);
});
