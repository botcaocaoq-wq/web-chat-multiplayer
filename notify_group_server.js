const express = require('express');
const path = require('path');
const fs = require('fs');
const app = express();
const http = require('http').createServer(app);
const io = require('socket.io')(http, {
    cors: { origin: "*", methods: ["GET", "POST"] },
    pingTimeout: 60000,
    pingInterval: 25000
});

const DB_FILE = path.join(__dirname, 'notify_group_db.json');
app.get('/', (req, res) => res.send('Server 3 (Notify & Group Manager) dang hoat dong!'));

let ngData = {
    groups: {},
    unread: {}
};

function loadNGDB() {
    try {
        if (fs.existsSync(DB_FILE)) {
            const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
            ngData.groups = parsed.groups || {};
            ngData.unread = parsed.unread || {};
        } else {
            fs.writeFileSync(DB_FILE, JSON.stringify(ngData), 'utf8');
        }
    } catch (e) { console.error(e); }
}

let saveTimer = null;
function saveNGDB() {
    if (saveTimer) return;
    saveTimer = setTimeout(async () => {
        saveTimer = null;
        try {
            await fs.promises.writeFile(DB_FILE, JSON.stringify(ngData), 'utf8');
        } catch (e) { console.error(e); }
    }, 1000);
}
loadNGDB();

let onlineUsers = {};
let userSockets = {};

io.on('connection', (socket) => {
    socket.on('register_identity', (username, cb) => {
        if (!username) return;
        onlineUsers[socket.id] = username;
        userSockets[username] = socket.id;
        socket.join('user_' + username);
        if (cb) cb({ unread: ngData.unread[username] || [] });
    });

    socket.on('notify:new_private_msg', (data) => {
        const target = data.toUser;
        if (!target) return;
        if (!ngData.unread[target]) ngData.unread[target] = [];
        ngData.unread[target].push({
            from: data.from,
            avatar: data.avatar || '',
            text: data.text || '[Tệp đính kèm]',
            time: new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
        });
        if (ngData.unread[target].length > 20) ngData.unread[target].shift();
        saveNGDB();

        io.to('user_' + target).emit('notify:push_msg', {
            from: data.from,
            avatar: data.avatar || '',
            text: data.text || '[Đã gửi tệp đính kèm]',
            roomId: data.roomId
        });
    });

    socket.on('notify:clear_unread', (fromUser) => {
        const me = onlineUsers[socket.id];
        if (!me || !ngData.unread[me]) return;
        if (fromUser) {
            ngData.unread[me] = ngData.unread[me].filter(item => item.from !== fromUser);
        } else {
            ngData.unread[me] = [];
        }
        saveNGDB();
    });

    socket.on('group:get_my_groups', (username, cb) => {
        const myGroups = Object.values(ngData.groups)
            .filter(g => g.members.includes(username))
            .map(g => ({
                ...g,
                onlineCount: g.members.filter(m => !!userSockets[m]).length
            }));
        if (cb) cb(myGroups);
    });

    socket.on('group:create', (data, cb) => {
        const me = data.admin || onlineUsers[socket.id];
        if (!me) return;
        const groupId = 'grp_' + Date.now();
        const members = Array.from(new Set([me, ...(data.members || [])]));

        ngData.groups[groupId] = {
            id: groupId,
            name: data.name || 'Nhóm của ' + me,
            admin: me,
            members: members
        };
        saveNGDB();

        members.forEach(m => io.to('user_' + m).emit('group:updated'));
        if (cb) cb({ success: true, group: ngData.groups[groupId] });
    });

    socket.on('group:admin_action', (data, cb) => {
        const me = data.admin || onlineUsers[socket.id];
        const grp = ngData.groups[data.groupId];
        if (!grp || grp.admin !== me) return cb && cb({ success: false, msg: 'Bạn không phải Admin!' });

        if (data.action === 'kick') {
            grp.members = grp.members.filter(m => m !== data.targetUser);
            io.to('user_' + data.targetUser).emit('group:kicked', { groupId: grp.id, groupName: grp.name });
        } else if (data.action === 'invite') {
            if (!grp.members.includes(data.targetUser)) grp.members.push(data.targetUser);
            io.to('user_' + data.targetUser).emit('group:updated');
        } else if (data.action === 'delete') {
            const oldMembers = [...grp.members];
            delete ngData.groups[data.groupId];
            saveNGDB();
            oldMembers.forEach(m => io.to('user_' + m).emit('group:kicked', { groupId: data.groupId, groupName: grp.name }));
            return cb && cb({ success: true });
        }

        saveNGDB();
        grp.members.forEach(m => io.to('user_' + m).emit('group:room_info', grp));
        if (cb) cb({ success: true, group: grp });
    });

    socket.on('disconnect', () => {
        const me = onlineUsers[socket.id];
        if (me) {
            delete userSockets[me];
            delete onlineUsers[socket.id];
        }
    });
});

const PORT = process.env.PORT || 3000;
http.listen(PORT, () => console.log('Server 3 (Notify & Group) running on port ' + PORT));
