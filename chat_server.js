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

const DB_FILE = path.join(__dirname, 'chat_database.json');
app.get('/', (req, res) => res.send('Server 2 (Chat & Media Realtime) dang hoat dong!'));

let roomHistory = {};
let ramMediaHistory = {};
let worldMessages = [];
let onlineUsers = {};

function loadChatDB() {
    try {
        if (fs.existsSync(DB_FILE)) {
            roomHistory = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) || {};
        } else {
            fs.writeFileSync(DB_FILE, JSON.stringify({}), 'utf8');
        }
    } catch (e) { console.error(e); }
}

let saveTimer = null;
function saveChatDB() {
    if (saveTimer) return;
    saveTimer = setTimeout(async () => {
        saveTimer = null;
        try {
            await fs.promises.writeFile(DB_FILE, JSON.stringify(roomHistory), 'utf8');
        } catch (e) { console.error(e); }
    }, 1500);
}
loadChatDB();

// Tự động dọn dẹp tin nhắn Chat World sau mỗi 30 phút (1.800.000 ms)
setInterval(() => {
    worldMessages = [];
    io.to('room_world').emit('world:clear');
}, 1800000);

io.on('connection', (socket) => {
    socket.on('register_identity', (username) => {
        if (!username) return;
        onlineUsers[socket.id] = username;
        socket.join('user_' + username);
    });

    socket.on('room:join', (roomId) => {
        socket.join(roomId);
        if (roomId === 'room_world') {
            socket.emit('world:history', worldMessages);
        } else {
            const history = ramMediaHistory[roomId] || roomHistory[roomId] || [];
            socket.emit('room:history', { roomId: roomId, messages: history });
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
        const sender = data.sender || onlineUsers[socket.id];
        if (!sender) return;

        const msgObj = {
            id: Date.now() + '_' + Math.random().toString(36).substr(2, 5),
            roomId: data.roomId,
            sender: sender,
            avatar: data.avatar || '',
            text: data.text || '',
            mediaType: data.mediaType || null,
            mediaData: data.mediaData || null,
            time: new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
        };

        if (data.roomId === 'room_world') {
            worldMessages.push(msgObj);
            if (worldMessages.length > 40) worldMessages.shift();
        } else {
            if (!ramMediaHistory[data.roomId]) {
                ramMediaHistory[data.roomId] = [...(roomHistory[data.roomId] || [])];
            }
            ramMediaHistory[data.roomId].push(msgObj);
            if (ramMediaHistory[data.roomId].length > 30) ramMediaHistory[data.roomId].shift();

            const isHeavy = msgObj.mediaData && msgObj.mediaData.length > 300000;
            const diskMsg = isHeavy ? { ...msgObj, mediaData: null, text: msgObj.text + ' [Tệp đa phương tiện]' } : msgObj;

            if (!roomHistory[data.roomId]) roomHistory[data.roomId] = [];
            roomHistory[data.roomId].push(diskMsg);
            if (roomHistory[data.roomId].length > 30) roomHistory[data.roomId].shift();
            saveChatDB();
        }

        io.to(data.roomId).emit('chat:receive_message', msgObj);
    });

    socket.on('chat:clear_room', (roomId) => {
        if (roomId === 'room_world') {
            worldMessages = [];
        } else {
            roomHistory[roomId] = [];
            ramMediaHistory[roomId] = [];
            saveChatDB();
        }
        io.to(roomId).emit('chat:room_cleared');
    });

    socket.on('call:request', (data) => {
        const me = data.fromUser || onlineUsers[socket.id];
        const payload = {
            fromSocketId: socket.id,
            fromUser: me,
            callType: data.callType,
            roomId: data.roomId
        };
        if (data.toUser) io.to('user_' + data.toUser).emit('call:incoming_request', payload);
        if (data.roomId) socket.to(data.roomId).emit('call:incoming_request', payload);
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

    socket.on('disconnect', () => {
        delete onlineUsers[socket.id];
    });
});

const PORT = process.env.PORT || 3000;
http.listen(PORT, () => console.log('Server 2 (Chat) running on port ' + PORT));
