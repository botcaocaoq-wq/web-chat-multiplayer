const express = require('express');
const path = require('path');
const fs = require('fs');
const app = express();
const http = require('http').createServer(app);
const io = require('socket.io')(http, {
    cors: { origin: "*", methods: ["GET", "POST"] }
});

const possibleDirs = [
    __dirname,
    path.join(__dirname, 'chat', 'all'),
    path.join(__dirname, '..', 'chat', 'all')
];
const PUBLIC_DIR = possibleDirs.find(d => fs.existsSync(path.join(d, 'wold.html'))) || __dirname;
const DB_FILE = path.join(__dirname, 'database.json');

app.use(express.json({ limit: '5mb' }));
app.use(express.static(PUBLIC_DIR));

app.get('/', (req, res) => {
    const file = path.join(PUBLIC_DIR, 'wold.html');
    if (fs.existsSync(file)) return res.sendFile(file);
    res.status(404).send('Khong tim thay wold.html tren GitHub!');
});

app.get('/chatall/:file', (req, res) => {
    const subFile = path.join(PUBLIC_DIR, 'chatall', req.params.file);
    const flatFile = path.join(PUBLIC_DIR, req.params.file);
    if (fs.existsSync(subFile)) return res.sendFile(subFile);
    if (fs.existsSync(flatFile)) return res.sendFile(flatFile);
    res.status(404).send('Khong tim thay file: ' + req.params.file);
});

let db = { users: {} };

function loadDB() {
    try {
        if (fs.existsSync(DB_FILE)) {
            const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
            db.users = parsed.users || {};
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
        try {
            await fs.promises.writeFile(DB_FILE, JSON.stringify(db), 'utf8');
        } catch (e) { console.error(e); }
    }, 1000);
}
loadDB();

let onlineUsers = {};
let userSockets = {};

function broadcastOnlineList() {
    const onlineList = Object.keys(userSockets);
    io.emit('system:online_update', { count: onlineList.length, users: onlineList });
}
io.on('connection', (socket) => {
    broadcastOnlineList();

    socket.on('auth:register', (data, cb) => {
        const username = (data.username || '').trim().toLowerCase();
        const password = data.password || '';
        const avatar = data.avatar || '';

        if (!username || !password) return cb({ success: false, msg: 'Vui lòng nhập đủ tên và mật khẩu!' });
        if (db.users[username]) return cb({ success: false, msg: 'Tên tài khoản này đã tồn tại!' });

        db.users[username] = { password: password, avatar: avatar, friends: [], requests: [] };
        saveDB();
        dangNhapThanhCong(socket, username, cb);
    });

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
        } else {
            db.users[oldName] = userData;
        }

        saveDB();
        broadcastOnlineList();
        cb({ success: true, user: { username: newName, avatar: newAvatar, friends: userData.friends, requests: userData.requests } });
    });

    socket.on('menu:get_data', (cb) => {
        const me = onlineUsers[socket.id];
        if (!me || !db.users[me]) return;
        const allPlayers = Object.keys(db.users).map(u => ({
            username: u,
            avatar: db.users[u].avatar,
            online: !!userSockets[u]
        }));
        cb({
            players: allPlayers,
            friends: db.users[me].friends,
            requests: db.users[me].requests
        });
    });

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
http.listen(PORT, () => console.log('Server 1 (Core) running on port ' + PORT));
