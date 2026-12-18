
"use strict";

const express = require("express");
const http = require("http");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const ROOT = path.resolve(__dirname, "..");
const DATA_DIR = process.env.DATA_DIR || __dirname;
const DB_FILE = path.join(DATA_DIR, "database.json");
const UPLOAD_DIR = path.join(DATA_DIR, "uploads");

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

if (!fs.existsSync(DB_FILE)) {
  fs.writeFileSync(DB_FILE, JSON.stringify({
    users: [],
    groups: [],
    worldMessages: [],
    groupMessages: []
  }, null, 2));
}

// ==================== DATABASE ====================

function loadDB() {
  try {
    const data = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));

    return {
      users: Array.isArray(data.users) ? data.users : [],
      groups: Array.isArray(data.groups) ? data.groups : [],
      worldMessages: Array.isArray(data.worldMessages) ? data.worldMessages : [],
      groupMessages: Array.isArray(data.groupMessages) ? data.groupMessages : []
    };
  } catch (error) {
    console.error("Database read error:", error);
    throw new Error("Không thể đọc database.json");
  }
}

let db = loadDB();

function saveDB() {
  const tempFile = DB_FILE + ".tmp";

  fs.writeFileSync(tempFile, JSON.stringify(db, null, 2));
  fs.renameSync(tempFile, DB_FILE);
}

function makeId() {
  return crypto.randomUUID();
}

function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    avatar: user.avatar || "",
    isAdmin: !!user.isAdmin,
    disabled: !!user.disabled,
    online: onlineUsers.has(user.id),
    createdAt: user.createdAt
  };
}

const onlineUsers = new Map();

function findUser(id) {
  return db.users.find(user => user.id === id);
}

function findGroup(id) {
  return db.groups.find(group => group.id === id);
}

function isMember(group, userId) {
  return !!group && group.members.includes(userId);
}

function safeText(value, max = 5000) {
  return String(value || "").trim().slice(0, max);
}

// ==================== MIDDLEWARE ====================

app.disable("x-powered-by");
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));

if (process.env.NODE_ENV === "production" && !process.env.SESSION_SECRET) {
  throw new Error("Bạn phải thiết lập SESSION_SECRET trên Render.");
}

const sessionMiddleware = session({
  secret: process.env.SESSION_SECRET || "development-only-change-this-secret",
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

// Không cho truy cập mã nguồn và database server.
app.use("/sever", (req, res) => {
  res.sendStatus(404);
});

// Uploads
app.use("/uploads", express.static(UPLOAD_DIR, {
  fallthrough: false,
  dotfiles: "deny",
  index: false
}));

// Trang web
app.use(express.static(ROOT, {
  index: false,
  dotfiles: "deny"
}));

// ==================== AUTH ====================

function requireLogin(req, res, next) {
  const user = findUser(req.session.userId);

  if (!user || user.disabled) {
    return res.status(401).json({
      error: "Bạn chưa đăng nhập hoặc tài khoản đã bị khóa."
    });
  }

  req.user = user;
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user.isAdmin) {
    return res.status(403).json({
      error: "Bạn không có quyền quản trị."
    });
  }

  next();
}

function requireGroupMember(req, res, next) {
  const group = findGroup(req.params.id);

  if (!isMember(group, req.user.id)) {
    return res.status(403).json({
      error: "Bạn không thuộc group này."
    });
  }

  req.group = group;
  next();
}

// Trang đầu
app.get("/", (req, res) => {
  res.sendFile(path.join(ROOT, "acc.html"));
});

// Đăng ký
app.post("/api/register", async (req, res) => {
  try {
    const username = safeText(req.body.username, 24);
    const password = String(req.body.password || "");
    const avatar = String(req.body.avatar || "");

    if (username.length < 3) {
      return res.status(400).json({ error: "Tên tối thiểu 3 ký tự." });
    }

    if (password.length < 6 || password.length > 128) {
      return res.status(400).json({ error: "Mật khẩu phải từ 6 đến 128 ký tự." });
    }

    if (db.users.some(u => u.username.toLowerCase() === username.toLowerCase())) {
      return res.status(409).json({ error: "Tên tài khoản đã tồn tại." });
    }

    if (avatar && !avatar.startsWith("/uploads/")) {
      return res.status(400).json({ error: "Avatar không hợp lệ." });
    }

    const passwordHash = await bcrypt.hash(password, 12);

    const user = {
      id: makeId(),
      username,
      passwordHash,
      avatar,
      isAdmin: false,
      disabled: false,
      createdAt: new Date().toISOString()
    };

    db.users.push(user);
    saveDB();

    req.session.userId = user.id;

    res.json({
      success: true,
      user: publicUser(user)
    });
  } catch (error) {
    console.error("Register error:", error);
    res.status(500).json({ error: "Không thể tạo tài khoản." });
  }
});

// Đăng nhập
app.post("/api/login", async (req, res) => {
  try {
    const username = safeText(req.body.username, 24);
    const password = String(req.body.password || "");

    const user = db.users.find(
      u => u.username.toLowerCase() === username.toLowerCase()
    );

    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      return res.status(401).json({
        error: "Sai tên tài khoản hoặc mật khẩu."
      });
    }

    if (user.disabled) {
      return res.status(403).json({
        error: "Tài khoản đã bị khóa."
      });
    }

    req.session.regenerate(error => {
      if (error) {
        return res.status(500).json({ error: "Không thể tạo phiên đăng nhập." });
      }

      req.session.userId = user.id;

      req.session.save(saveError => {
        if (saveError) {
          return res.status(500).json({ error: "Không thể lưu phiên đăng nhập." });
        }

        res.json({
          success: true,
          user: publicUser(user)
        });
      });
    });
  } catch (error) {
    console.error("Login error:", error);
    res.status(500).json({ error: "Lỗi đăng nhập." });
  }
});

// Tài khoản hiện tại
app.get("/api/me", requireLogin, (req, res) => {
  res.json({ user: publicUser(req.user) });
});

// Đăng xuất
app.post("/api/logout", requireLogin, (req, res) => {
  req.session.destroy(error => {
    if (error) {
      return res.status(500).json({ error: "Không thể đăng xuất." });
    }

    res.clearCookie("connect.sid");
    res.json({ success: true });
  });
});

// Cập nhật tài khoản
app.patch("/api/account", requireLogin, async (req, res) => {
  try {
    if (req.body.username !== undefined) {
      const username = safeText(req.body.username, 24);

      if (username.length < 3) {
        return res.status(400).json({ error: "Tên tối thiểu 3 ký tự." });
      }

      const exists = db.users.some(
        u => u.id !== req.user.id &&
        u.username.toLowerCase() === username.toLowerCase()
      );

      if (exists) {
        return res.status(409).json({ error: "Tên đã được sử dụng." });
      }

      req.user.username = username;
    }

    if (req.body.password) {
      const password = String(req.body.password);

      if (password.length < 6 || password.length > 128) {
        return res.status(400).json({ error: "Mật khẩu phải từ 6 đến 128 ký tự." });
      }

      req.user.passwordHash = await bcrypt.hash(password, 12);
    }

    if (req.body.avatar !== undefined) {
      const avatar = String(req.body.avatar);

      if (avatar && !avatar.startsWith("/uploads/")) {
        return res.status(400).json({ error: "Avatar không hợp lệ." });
      }

      req.user.avatar = avatar;
    }

    saveDB();

    res.json({
      success: true,
      user: publicUser(req.user)
    });
  } catch (error) {
    console.error("Account error:", error);
    res.status(500).json({ error: "Không thể cập nhật tài khoản." });
  }
});

// ==================== UPLOAD ====================

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),

  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, makeId() + ext);
  }
});

const allowedTypes = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif"
]);

const upload = multer({
  storage,
  limits: {
    fileSize: 10 * 1024 * 1024
  },
  fileFilter: (req, file, cb) => {
    if (!allowedTypes.has(file.mimetype)) {
      return cb(new Error("Chỉ hỗ trợ PNG, JPG, WEBP và GIF."));
    }

    cb(null, true);
  }
});

app.post("/api/upload", requireLogin, (req, res) => {
  upload.single("file")(req, res, error => {
    if (error) {
      return res.status(400).json({
        error: error.message || "Upload thất bại."
      });
    }

    if (!req.file) {
      return res.status(400).json({ error: "Bạn chưa chọn file." });
    }

    res.json({
      success: true,
      url: "/uploads/" + req.file.filename
    });
  });
});

// ==================== WORLD CHAT ====================

app.get("/api/world/messages", requireLogin, (req, res) => {
  res.json({ messages: db.worldMessages });
});

// ==================== GROUP CHAT ====================

app.get("/api/groups", requireLogin, (req, res) => {
  const groups = db.groups
    .filter(g => g.members.includes(req.user.id))
    .map(g => ({
      id: g.id,
      name: g.name,
      image: g.image || "",
      ownerId: g.ownerId,
      memberCount: g.members.length,
      createdAt: g.createdAt
    }));

  res.json({ groups });
});

// Tạo group: mỗi người chỉ tạo một group
app.post("/api/groups", requireLogin, (req, res) => {
  if (db.groups.some(g => g.ownerId === req.user.id)) {
    return res.status(400).json({
      error: "Bạn chỉ được tạo tối đa một group."
    });
  }

  const name = safeText(req.body.name, 40);
  const image = String(req.body.image || "");

  if (name.length < 2) {
    return res.status(400).json({ error: "Tên group quá ngắn." });
  }

  if (image && !image.startsWith("/uploads/")) {
    return res.status(400).json({ error: "Ảnh group không hợp lệ." });
  }

  const group = {
    id: makeId(),
    name,
    image,
    ownerId: req.user.id,
    members: [req.user.id],
    createdAt: new Date().toISOString()
  };

  db.groups.push(group);
  saveDB();

  res.json({ success: true, group });
});

// Tham gia group bằng ID
app.post("/api/groups/:id/join", requireLogin, (req, res) => {
  const group = findGroup(req.params.id);

  if (!group) {
    return res.status(404).json({ error: "Không tìm thấy group." });
  }

  if (!group.members.includes(req.user.id)) {
    group.members.push(req.user.id);
    saveDB();
  }

  res.json({ success: true, group });
});

// Xóa group
app.delete("/api/groups/:id", requireLogin, (req, res) => {
  const group = findGroup(req.params.id);

  if (!group) {
    return res.status(404).json({ error: "Không tìm thấy group." });
  }

  if (group.ownerId !== req.user.id && !req.user.isAdmin) {
    return res.status(403).json({ error: "Bạn không có quyền xóa group." });
  }

  db.groups = db.groups.filter(g => g.id !== group.id);
  db.groupMessages = db.groupMessages.filter(m => m.groupId !== group.id);

  saveDB();

  io.to("group:" + group.id).emit("group:deleted", {
    groupId: group.id
  });

  res.json({ success: true });
});

// Lấy lịch sử chat group
app.get(
  "/api/groups/:id/messages",
  requireLogin,
  requireGroupMember,
  (req, res) => {
    const messages = db.groupMessages.filter(
      m => m.groupId === req.group.id
    );

    res.json({ messages });
  }
);

// Xóa tin nhắn group
app.delete(
  "/api/groups/:id/messages/:messageId",
  requireLogin,
  requireGroupMember,
  (req, res) => {
    const message = db.groupMessages.find(
      m => m.id === req.params.messageId &&
      m.groupId === req.group.id
    );

    if (!message) {
      return res.status(404).json({ error: "Không tìm thấy tin nhắn." });
    }

    if (
      message.userId !== req.user.id &&
      req.group.ownerId !== req.user.id &&
      !req.user.isAdmin
    ) {
      return res.status(403).json({ error: "Bạn không có quyền xóa." });
    }

    db.groupMessages = db.groupMessages.filter(
      m => m.id !== message.id
    );

    saveDB();

    io.to("group:" + req.group.id).emit("group:message-deleted", {
      groupId: req.group.id,
      messageId: message.id
    });

    res.json({ success: true });
  }
);

// ==================== ADMIN ====================

// Bootstrap admin một lần bằng token bí mật.
// Chỉ hoạt động khi chưa có admin nào.
app.post("/api/admin/bootstrap", requireLogin, (req, res) => {
  const token = process.env.ADMIN_SETUP_TOKEN;

  if (!token) {
    return res.status(404).json({ error: "Không bật chức năng thiết lập admin." });
  }

  if (db.users.some(u => u.isAdmin)) {
    return res.status(403).json({ error: "Admin đã được thiết lập." });
  }

  if (req.body.token !== token) {
    return res.status(403).json({ error: "Token không chính xác." });
  }

  req.user.isAdmin = true;
  saveDB();

  res.json({
    success: true,
    user: publicUser(req.user)
  });
});

// Danh sách tài khoản
app.get("/api/admin/users", requireLogin, requireAdmin, (req, res) => {
  res.json({
    users: db.users.map(publicUser)
  });
});

// Khóa / mở khóa
app.patch(
  "/api/admin/users/:id/moderate",
  requireLogin,
  requireAdmin,
  (req, res) => {
    const user = findUser(req.params.id);

    if (!user) {
      return res.status(404).json({ error: "Không tìm thấy người dùng." });
    }

    if (user.id === req.user.id) {
      return res.status(400).json({ error: "Không thể tự khóa tài khoản." });
    }

    user.disabled = !!req.body.disabled;
    saveDB();

    if (user.disabled) {
      const online = onlineUsers.get(user.id);

      if (online) {
        io.to(online.socketId).emit("account:disabled");
        io.sockets.sockets.get(online.socketId)?.disconnect(true);
      }
    }

    res.json({
      success: true,
      user: publicUser(user)
    });
  }
);

// Xóa tin nhắn bằng admin
app.delete("/api/admin/messages/:id", requireLogin, requireAdmin, (req, res) => {
  const id = req.params.id;

  const worldBefore = db.worldMessages.length;
  const groupBefore = db.groupMessages.length;

  db.worldMessages = db.worldMessages.filter(m => m.id !== id);
  db.groupMessages = db.groupMessages.filter(m => m.id !== id);

  if (
    worldBefore === db.worldMessages.length &&
    groupBefore === db.groupMessages.length
  ) {
    return res.status(404).json({ error: "Không tìm thấy tin nhắn." });
  }

  saveDB();

  io.emit("message:deleted", { messageId: id });

  res.json({ success: true });
});

// ==================== SOCKET.IO ====================

io.use((socket, next) => {
  const userId = socket.request.session?.userId;
  const user = findUser(userId);

  if (!user || user.disabled) {
    return next(new Error("Bạn chưa đăng nhập hoặc tài khoản bị khóa."));
  }

  socket.user = user;
  next();
});

function broadcastOnlineUsers() {
  const users = [...onlineUsers.values()].map(u => ({
    id: u.id,
    username: u.username,
    avatar: u.avatar
  }));

  io.emit("users:online", users);
}

io.on("connection", socket => {
  const user = socket.user;

  onlineUsers.set(user.id, {
    id: user.id,
    username: user.username,
    avatar: user.avatar || "",
    socketId: socket.id
  });

  broadcastOnlineUsers();

  // World Chat
  socket.on("world:join", () => {
    socket.join("world");
    socket.emit("world:history", db.worldMessages);
  });

  socket.on("world:message", data => {
    const text = safeText(data?.text);
    const attachment = data?.attachment || null;

    if (!text && !attachment) return;

    if (
      attachment &&
      (!attachment.url ||
       !String(attachment.url).startsWith("/uploads/"))
    ) {
      return;
    }

    const message = {
      id: makeId(),
      userId: user.id,
      username: user.username,
      avatar: user.avatar || "",
      text,
      attachment,
      createdAt: new Date().toISOString()
    };

    db.worldMessages.push(message);
    saveDB();

    io.to("world").emit("world:message", message);
  });

  // Group join
  socket.on("group:join", groupId => {
    const group = findGroup(String(groupId || ""));

    if (!isMember(group, user.id)) return;

    socket.join("group:" + group.id);

    socket.emit(
      "group:history",
      db.groupMessages.filter(m => m.groupId === group.id)
    );
  });

  // Group message
  socket.on("group:message", data => {
    const group = findGroup(String(data?.groupId || ""));

    if (!isMember(group, user.id)) return;

    const text = safeText(data?.text);
    const attachment = data?.attachment || null;

    if (!text && !attachment) return;

    if (
      attachment &&
      (!attachment.url ||
       !String(attachment.url).startsWith("/uploads/"))
    ) {
      return;
    }

    const message = {
      id: makeId(),
      groupId: group.id,
      userId: user.id,
      username: user.username,
      avatar: user.avatar || "",
      text,
      attachment,
      createdAt: new Date().toISOString()
    };

    db.groupMessages.push(message);
    saveDB();

    io.to("group:" + group.id).emit("group:message", message);
  });

  socket.on("disconnect", () => {
    const current = onlineUsers.get(user.id);

    // Không xóa trạng thái online của kết nối mới hơn.
    if (current?.socketId === socket.id) {
      onlineUsers.delete(user.id);
      broadcastOnlineUsers();
    }
  });
});

// ==================== WORLD RESET ====================

// World Chat tự xóa sau mỗi 5 phút.
setInterval(() => {
  try {
    db.worldMessages = [];
    saveDB();

    io.to("world").emit("world:reset");
    console.log("World Chat đã được làm mới.");
  } catch (error) {
    console.error("World reset error:", error);
  }
}, 5 * 60 * 1000);

// ==================== ERROR HANDLING ====================

app.use((req, res) => {
  res.status(404).json({
    error: "Không tìm thấy đường dẫn.",
    path: req.path
  });
});

app.use((error, req, res, next) => {
  console.error("Server error:", error);

  if (res.headersSent) return next(error);

  res.status(500).json({
    error: "Lỗi máy chủ."
  });
});

// ==================== START ====================

server.listen(PORT, "0.0.0.0", () => {
  console.log("--------------------------------");
  console.log("ChatX Server đang chạy");
  console.log("Port:", PORT);
  console.log("Environment:", process.env.NODE_ENV || "development");
  console.log("Database:", DB_FILE);
  console.log("--------------------------------");
});
