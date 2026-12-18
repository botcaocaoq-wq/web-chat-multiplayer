
const express = require("express");
const http = require("http");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const multer = require("multer");
const fs = require("fs");
const path = require("path");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const ROOT = path.resolve(__dirname, "..");
const DB_FILE = path.join(__dirname, "database.json");
const UPLOAD_DIR = path.join(ROOT, "uploads");

if (!fs.existsSync(UPLOAD_DIR)) {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify({
        users: [],
        groups: [],
        worldMessages: [],
        groupMessages: []
    }, null, 2));
}

function readDB() {
    try {
        const data = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
        return {
            users: data.users || [],
            groups: data.groups || [],
            worldMessages: data.worldMessages || [],
            groupMessages: data.groupMessages || []
        };
    } catch {
        throw new Error("Không đọc được database.json");
    }
}

let db = readDB();
let saveQueue = Promise.resolve();

function saveDB() {
    const snapshot = JSON.stringify(db, null, 2);
    saveQueue = saveQueue.then(() =>
        fs.promises.writeFile(DB_FILE, snapshot, "utf8")
    );
    return saveQueue;
}

app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));

const sessionMiddleware = session({
    secret: process.env.SESSION_SECRET || "CHANGE_THIS_TO_A_LONG_RANDOM_SECRET",
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        maxAge: 7 * 24 * 60 * 60 * 1000
    }
});

app.use(sessionMiddleware);

io.engine.use(sessionMiddleware);

app.use("/uploads", express.static(UPLOAD_DIR));
app.use(express.static(ROOT));

const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOAD_DIR),
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        cb(null, `${Date.now()}-${require("crypto").randomUUID()}${ext}`);
    }
});

const allowedExtensions = new Set([
    ".png", ".jpg", ".jpeg", ".webp", ".gif",
    ".mp4", ".webm", ".mp3", ".wav", ".ogg",
    ".pdf", ".txt", ".zip"
]);

const upload = multer({
    storage,
    limits: { fileSize: 20 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        if (!allowedExtensions.has(ext)) {
            return cb(new Error("Định dạng file không được hỗ trợ."));
        }
        cb(null, true);
    }
});

function currentUser(req) {
    if (!req.session.userId) return null;
    return db.users.find(u => u.id === req.session.userId) || null;
}

function publicUser(user) {
    return {
        id: user.id,
        username: user.username,
        avatar: user.avatar || "",
        online: onlineUsers.has(user.id)
    };
}

function requireLogin(req, res, next) {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: "Bạn chưa đăng nhập." });
    req.user = user;
    next();
}

function requireAdmin(req, res, next) {
    if (!req.user.isAdmin) {
        return res.status(403).json({ error: "Bạn không có quyền Admin." });
    }
    next();
}

function makeId() {
    return require("crypto").randomUUID();
}

const onlineUsers = new Map();
const userSockets = new Map();

function groupForUser(groupId, userId) {
    return db.groups.find(g =>
        g.id === groupId && g.members.includes(userId)
    );
}

// ---------------- AUTH ----------------

app.post("/api/register", async (req, res) => {
    try {
        const username = String(req.body.username || "").trim();
        const password = String(req.body.password || "");
        const avatar = String(req.body.avatar || "");

        if (username.length < 3 || username.length > 24) {
            return res.status(400).json({
                error: "Tên tài khoản phải từ 3 đến 24 ký tự."
            });
        }

        if (password.length < 8 || password.length > 128) {
            return res.status(400).json({
                error: "Mật khẩu phải từ 8 đến 128 ký tự."
            });
        }

        if (db.users.some(u =>
            u.username.toLowerCase() === username.toLowerCase()
        )) {
            return res.status(409).json({
                error: "Tên tài khoản đã tồn tại."
            });
        }

        const passwordHash = await bcrypt.hash(password, 12);

        const user = {
            id: makeId(),
            username,
            passwordHash,
            avatar,
            isAdmin: false,
            createdAt: Date.now()
        };

        db.users.push(user);
        await saveDB();

        req.session.userId = user.id;

        res.json({
            success: true,
            user: publicUser(user)
        });
    } catch (error) {
        res.status(500).json({ error: "Không thể tạo tài khoản." });
    }
});

app.post("/api/login", async (req, res) => {
    try {
        const username = String(req.body.username || "").trim();
        const password = String(req.body.password || "");

        const user = db.users.find(u =>
            u.username.toLowerCase() === username.toLowerCase()
        );

        if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
            return res.status(401).json({
                error: "Tên đăng nhập hoặc mật khẩu không đúng."
            });
        }

        req.session.userId = user.id;

        res.json({
            success: true,
            user: publicUser(user)
        });
    } catch {
        res.status(500).json({ error: "Lỗi đăng nhập." });
    }
});

app.post("/api/logout", requireLogin, (req, res) => {
    req.session.destroy(() => {
        res.json({ success: true });
    });
});

app.get("/api/me", requireLogin, (req, res) => {
    res.json({ user: publicUser(req.user) });
});

// ---------------- ACCOUNT SETTINGS ----------------

app.patch("/api/account", requireLogin, async (req, res) => {
    const username = String(req.body.username || "").trim();
    const avatar = req.body.avatar;

    if (username) {
        if (username.length < 3 || username.length > 24) {
            return res.status(400).json({ error: "Tên không hợp lệ." });
        }

        const exists = db.users.some(u =>
            u.id !== req.user.id &&
            u.username.toLowerCase() === username.toLowerCase()
        );

        if (exists) {
            return res.status(409).json({ error: "Tên đã được sử dụng." });
        }

        req.user.username = username;
    }

    if (typeof avatar === "string") {
        req.user.avatar = avatar.slice(0, 500);
    }

    if (req.body.password) {
        if (String(req.body.password).length < 8) {
            return res.status(400).json({
                error: "Mật khẩu mới cần ít nhất 8 ký tự."
            });
        }

        req.user.passwordHash = await bcrypt.hash(
            String(req.body.password), 12
        );
    }

    await saveDB();
    res.json({ success: true, user: publicUser(req.user) });
});

// ---------------- UPLOAD ----------------

app.post("/api/upload", requireLogin, upload.single("file"), (req, res) => {
    if (!req.file) {
        return res.status(400).json({ error: "Chưa chọn file." });
    }

    res.json({
        success: true,
        url: "/uploads/" + req.file.filename,
        filename: req.file.originalname,
        size: req.file.size
    });
});

// ---------------- WORLD CHAT ----------------

app.get("/api/world/messages", requireLogin, (req, res) => {
    res.json({ messages: db.worldMessages });
});

// ---------------- GROUPS ----------------

app.get("/api/groups", requireLogin, (req, res) => {
    const groups = db.groups
        .filter(g => g.members.includes(req.user.id))
        .map(g => ({
            id: g.id,
            name: g.name,
            image: g.image,
            ownerId: g.ownerId,
            members: g.members.length
        }));

    res.json({ groups });
});

app.post("/api/groups", requireLogin, async (req, res) => {
    const name = String(req.body.name || "").trim();
    const image = String(req.body.image || "");

    if (name.length < 2 || name.length > 40) {
        return res.status(400).json({
            error: "Tên nhóm phải từ 2 đến 40 ký tự."
        });
    }

    const group = {
        id: makeId(),
        name,
        image: image.slice(0, 500),
        ownerId: req.user.id,
        members: [req.user.id],
        createdAt: Date.now()
    };

    db.groups.push(group);
    await saveDB();

    res.json({ success: true, group });
});

app.post("/api/groups/:id/join", requireLogin, async (req, res) => {
    const group = db.groups.find(g => g.id === req.params.id);

    if (!group) {
        return res.status(404).json({ error: "Không tìm thấy nhóm." });
    }

    if (!group.members.includes(req.user.id)) {
        group.members.push(req.user.id);
        await saveDB();
    }

    res.json({ success: true });
});

app.delete("/api/groups/:id", requireLogin, async (req, res) => {
    const group = db.groups.find(g => g.id === req.params.id);

    if (!group) {
        return res.status(404).json({ error: "Không tìm thấy nhóm." });
    }

    if (group.ownerId !== req.user.id && !req.user.isAdmin) {
        return res.status(403).json({
            error: "Chỉ chủ nhóm hoặc Admin được xóa nhóm."
        });
    }

    db.groups = db.groups.filter(g => g.id !== group.id);
    db.groupMessages = db.groupMessages.filter(
        m => m.groupId !== group.id
    );

    io.to(`group:${group.id}`).emit("group:deleted", {
        groupId: group.id
    });

    await saveDB();
    res.json({ success: true });
});

app.get("/api/groups/:id/messages", requireLogin, (req, res) => {
    const group = groupForUser(req.params.id, req.user.id);

    if (!group) {
        return res.status(403).json({ error: "Bạn chưa tham gia nhóm." });
    }

    const messages = db.groupMessages.filter(
        m => m.groupId === group.id
    );

    res.json({ messages });
});

// ---------------- ADMIN ----------------

app.get("/api/admin/users", requireLogin, requireAdmin, (req, res) => {
    res.json({
        users: db.users.map(publicUser)
    });
});

app.post("/api/admin/users/:id/moderate", requireLogin, requireAdmin,
    (req, res) => {
        const target = db.users.find(u => u.id === req.params.id);

        if (!target) {
            return res.status(404).json({ error: "Không tìm thấy người dùng." });
        }

        const action = req.body.action;

        if (!["mute", "camera-off", "unmute"].includes(action)) {
            return res.status(400).json({ error: "Lệnh không hợp lệ." });
        }

        io.to(`user:${target.id}`).emit("admin:moderate", { action });

        res.json({ success: true });
    }
);

app.delete("/api/admin/messages/:id", requireLogin, requireAdmin,
    async (req, res) => {
        const id = req.params.id;
        const before = db.groupMessages.length;

        db.groupMessages = db.groupMessages.filter(m => m.id !== id);

        if (before === db.groupMessages.length) {
            return res.status(404).json({ error: "Không tìm thấy tin nhắn." });
        }

        io.emit("message:deleted", { id });
        await saveDB();

        res.json({ success: true });
    }
);

// ---------------- SOCKET.IO ----------------

io.use((socket, next) => {
    const userId = socket.request.session?.userId;
    const user = db.users.find(u => u.id === userId);

    if (!user) return next(new Error("Bạn cần đăng nhập."));
    socket.user = user;
    next();
});

io.on("connection", socket => {
    const user = socket.user;
    const userId = user.id;

    socket.join(`user:${userId}`);

    onlineUsers.set(userId, {
        username: user.username,
        lastSeen: Date.now()
    });

    if (!userSockets.has(userId)) userSockets.set(userId, new Set());
    userSockets.get(userId).add(socket.id);

    io.emit("users:online", Array.from(onlineUsers.entries()).map(
        ([id, info]) => ({ id, username: info.username })
    ));

    socket.on("world:join", () => {
        socket.join("world");
    });

    socket.on("world:message", async data => {
        const text = String(data?.text || "").slice(0, 3000);
        const attachment = data?.attachment || null;

        if (!text.trim() && !attachment) return;

        const message = {
            id: makeId(),
            userId,
            username: user.username,
            avatar: user.avatar,
            text,
            attachment,
            createdAt: Date.now()
        };

        db.worldMessages.push(message);
        await saveDB();

        io.to("world").emit("world:message", message);
    });

    socket.on("group:join", groupId => {
        if (typeof groupId !== "string") return;
        if (!groupForUser(groupId, userId)) return;
        socket.join(`group:${groupId}`);
    });

    socket.on("group:message", async data => {
        const groupId = String(data?.groupId || "");
        const group = groupForUser(groupId, userId);

        if (!group) return;

        const text = String(data?.text || "").slice(0, 3000);
        const attachment = data?.attachment || null;

        if (!text.trim() && !attachment) return;

        const message = {
            id: makeId(),
            groupId,
            userId,
            username: user.username,
            avatar: user.avatar,
            text,
            attachment,
            createdAt: Date.now()
        };

        db.groupMessages.push(message);
        await saveDB();

        io.to(`group:${groupId}`).emit("group:message", message);
    });

    socket.on("group:delete-message", async data => {
        const groupId = String(data?.groupId || "");
        const messageId = String(data?.messageId || "");
        const group = groupForUser(groupId, userId);

        if (!group) return;

        const message = db.groupMessages.find(m =>
            m.id === messageId && m.groupId === groupId
        );

        if (!message) return;

        if (message.userId !== userId && group.ownerId !== userId &&
            !user.isAdmin) return;

        db.groupMessages = db.groupMessages.filter(
            m => m.id !== messageId
        );

        await saveDB();

        io.to(`group:${groupId}`).emit("message:deleted", {
            id: messageId
        });
    });

    socket.on("disconnect", () => {
        const sockets = userSockets.get(userId);

        if (sockets) {
            sockets.delete(socket.id);

            if (sockets.size === 0) {
                userSockets.delete(userId);
                onlineUsers.delete(userId);
            }
        }

        io.emit("users:online", Array.from(onlineUsers.entries()).map(
            ([id, info]) => ({ id, username: info.username })
        ));
    });
});

// World Chat: xóa tin nhắn cũ hơn 5 phút.
// Group Chat không bị xóa theo bộ đếm này.
setInterval(async () => {
    const cutoff = Date.now() - 5 * 60 * 1000;
    const oldLength = db.worldMessages.length;

    db.worldMessages = db.worldMessages.filter(
        message => message.createdAt >= cutoff
    );

    if (oldLength !== db.worldMessages.length) {
        await saveDB();
        io.to("world").emit("world:reset");
    }
}, 30 * 1000);

app.get("/", (req, res) => {
    res.sendFile(path.join(ROOT, "acc.html"));
});

app.use((err, req, res, next) => {
    console.error(err.message);
    res.status(400).json({ error: err.message || "Có lỗi xảy ra." });
});

server.listen(PORT, () => {
    console.log(`ChatX đang chạy tại http://localhost:${PORT}`);
});
