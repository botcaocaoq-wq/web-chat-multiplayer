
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
const DB_FILE = path.join(__dirname, "database.json");
const UPLOAD_DIR = path.join(ROOT, "uploads");

if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

function loadDB() {
  try {
    const data = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
    return {
      users: data.users || [],
      groups: data.groups || [],
      worldMessages: data.worldMessages || [],
      groupMessages: data.groupMessages || []
    };
  } catch {
    return {
      users: [],
      groups: [],
      worldMessages: [],
      groupMessages: []
    };
  }
}

let db = loadDB();

function saveDB() {
  const temp = DB_FILE + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(db, null, 2));
  fs.renameSync(temp, DB_FILE);
}

const onlineUsers = new Map();

function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    avatar: user.avatar || "",
    isAdmin: !!user.isAdmin,
    online: onlineUsers.has(user.id)
  };
}

app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));

const sessionMiddleware = session({
  secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex"),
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

// Không công khai mã nguồn server hoặc database.
app.use("/sever", (req, res) => res.sendStatus(404));

app.use("/uploads", express.static(UPLOAD_DIR));
app.use(express.static(ROOT));

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, crypto.randomUUID() + ext);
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
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    cb(null, allowedTypes.has(file.mimetype));
  }
});

function requireLogin(req, res, next) {
  const user = db.users.find(u => u.id === req.session.userId);
  if (!user) return res.status(401).json({ error: "Bạn chưa đăng nhập." });
  req.user = user;
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user.isAdmin) {
    return res.status(403).json({ error: "Bạn không có quyền admin." });
  }
  next();
}

function findGroup(groupId) {
  return db.groups.find(g => g.id === groupId);
}

function isMember(group, userId) {
  return group && group.members.includes(userId);
}

function requireGroupMember(req, res, next) {
  const group = findGroup(req.params.id);
  if (!isMember(group, req.user.id)) {
    return res.status(403).json({ error: "Bạn không thuộc group này." });
  }
  req.group = group;
  next();
}

app.get("/", (req, res) => {
  res.sendFile(path.join(ROOT, "acc.html"));
});

// Đăng ký
app.post("/api/register", async (req, res) => {
  try {
    const username = String(req.body.username || "").trim();
    const password = String(req.body.password || "");
    const avatar = String(req.body.avatar || "");

    if (username.length < 3 || username.length > 24) {
      return res.status(400).json({ error: "Tên phải từ 3 đến 24 ký tự." });
    }

    if (password.length < 6 || password.length > 128) {
      return res.status(400).json({ error: "Mật khẩu phải từ 6 đến 128 ký tự." });
    }

    if (db.users.some(u => u.username.toLowerCase() === username.toLowerCase())) {
      return res.status(409).json({ error: "Tên tài khoản đã tồn tại." });
    }

    const passwordHash = await bcrypt.hash(password, 12);

    const user = {
      id: crypto.randomUUID(),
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

    res.json({ success: true, user: publicUser(user) });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Không thể tạo tài khoản." });
  }
});

// Đăng nhập
app.post("/api/login", async (req, res) => {
  try {
    const username = String(req.body.username || "").trim();
    const password = String(req.body.password || "");

    const user = db.users.find(
      u => u.username.toLowerCase() === username.toLowerCase()
    );

    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      return res.status(401).json({ error: "Sai tên tài khoản hoặc mật khẩu." });
    }

    if (user.disabled) {
      return res.status(403).json({ error: "Tài khoản đã bị khóa." });
    }

    req.session.userId = user.id;
    res.json({ success: true, user: publicUser(user) });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Lỗi đăng nhập." });
  }
});

// Kiểm tra tài khoản hiện tại
app.get("/api/me", requireLogin, (req, res) => {
  res.json({ user: publicUser(req.user) });
});

// Đăng xuất
app.post("/api/logout", requireLogin, (req, res) => {
  const id = req.user.id;
  req.session.destroy(() => {
    onlineUsers.delete(id);
    io.emit("users:online", [...onlineUsers.values()]);
    res.json({ success: true });
  });
});

// Sửa thông tin tài khoản
app.patch("/api/account", requireLogin, async (req, res) => {
  try {
    const { username, password, avatar } = req.body;

    if (username !== undefined) {
      const name = String(username).trim();

      if (name.length < 3 || name.length > 24) {
        return res.status(400).json({ error: "Tên phải từ 3 đến 24 ký tự." });
      }

      const exists = db.users.some(
        u => u.id !== req.user.id &&
        u.username.toLowerCase() === name.toLowerCase()
      );

      if (exists) return res.status(409).json({ error: "Tên đã được sử dụng." });
      req.user.username = name;
    }

    if (password !== undefined && password !== "") {
      if (String(password).length < 6) {
        return res.status(400).json({ error: "Mật khẩu tối thiểu 6 ký tự." });
      }
      req.user.passwordHash = await bcrypt.hash(String(password), 12);
    }

    if (avatar !== undefined) {
      req.user.avatar = String(avatar);
    }

    saveDB();
    res.json({ success: true, user: publicUser(req.user) });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Không thể cập nhật tài khoản." });
  }
});

// Upload ảnh
app.post("/api/upload", requireLogin, (req, res) => {
  upload.single("file")(req, res, error => {
    if (error) {
      return res.status(400).json({ error: "File không hợp lệ hoặc quá lớn." });
    }

    if (!req.file) {
      return res.status(400).json({ error: "Chưa chọn ảnh." });
    }

    res.json({
      success: true,
      url: "/uploads/" + req.file.filename
    });
  });
});

// World Chat
app.get("/api/world/messages", requireLogin, (req, res) => {
  res.json({ messages: db.worldMessages });
});

// Danh sách group của người dùng
app.get("/api/groups", requireLogin, (req, res) => {
  const groups = db.groups
    .filter(g => g.members.includes(req.user.id))
    .map(g => ({
      ...g,
      members: g.members.length
    }));

  res.json({ groups });
});

// Tạo group: mỗi tài khoản tối đa một group
app.post("/api/groups", requireLogin, (req, res) => {
  const alreadyCreated = db.groups.some(g => g.ownerId === req.user.id);

  if (alreadyCreated) {
    return res.status(400).json({ error: "Bạn đã tạo một group rồi." });
  }

  const name = String(req.body.name || "").trim();
  const image = String(req.body.image || "");

  if (name.length < 2 || name.length > 40) {
    return res.status(400).json({ error: "Tên group phải từ 2 đến 40 ký tự." });
  }

  const group = {
    id: crypto.randomUUID(),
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

  if (!group) return res.status(404).json({ error: "Không tìm thấy group." });

  if (!group.members.includes(req.user.id)) {
    group.members.push(req.user.id);
    saveDB();
  }

  res.json({ success: true, group });
});

// Xóa group: chỉ chủ group hoặc admin
app.delete("/api/groups/:id", requireLogin, (req, res) => {
  const group = findGroup(req.params.id);

  if (!group) return res.status(404).json({ error: "Không tìm thấy group." });

  if (group.ownerId !== req.user.id && !req.user.isAdmin) {
    return res.status(403).json({ error: "Bạn không có quyền xóa group." });
  }

  db.groups = db.groups.filter(g => g.id !== group.id);
  db.groupMessages = db.groupMessages.filter(m => m.groupId !== group.id);

  saveDB();
  io.to("group:" + group.id).emit("group:deleted", { groupId: group.id });

  res.json({ success: true });
});

// Tin nhắn group
app.get("/api/groups/:id/messages", requireLogin, requireGroupMember, (req, res) => {
  const messages = db.groupMessages.filter(m => m.groupId === req.group.id);
  res.json({ messages });
});

// Xóa tin nhắn group: chủ tin nhắn, chủ group hoặc admin
app.delete("/api/groups/:id/messages/:messageId", requireLogin, requireGroupMember, (req, res) => {
  const message = db.groupMessages.find(
    m => m.id === req.params.messageId && m.groupId === req.group.id
  );

  if (!message) return res.status(404).json({ error: "Không tìm thấy tin nhắn." });

  if (
    message.userId !== req.user.id &&
    req.group.ownerId !== req.user.id &&
    !req.user.isAdmin
  ) {
    return res.status(403).json({ error: "Bạn không có quyền xóa tin nhắn." });
  }

  db.groupMessages = db.groupMessages.filter(m => m.id !== message.id);
  saveDB();

  io.to("group:" + req.group.id).emit("group:message-deleted", {
    groupId: req.group.id,
    messageId: message.id
  });

  res.json({ success: true });
});

// Admin: danh sách người dùng
app.get("/api/admin/users", requireLogin, requireAdmin, (req, res) => {
  res.json({
    users: db.users.map(publicUser)
  });
});

// Admin: khóa/mở khóa tài khoản
app.patch("/api/admin/users/:id/moderate", requireLogin, requireAdmin, (req, res) => {
  const user = db.users.find(u => u.id === req.params.id);

  if (!user) return res.status(404).json({ error: "Không tìm thấy người dùng." });

  user.disabled = !!req.body.disabled;
  saveDB();

  if (user.disabled) {
    const socketId = onlineUsers.get(user.id)?.socketId;
    if (socketId) io.to(socketId).emit("account:disabled");
  }

  res.json({ success: true, user: publicUser(user) });
});

// Admin: xóa tin nhắn
app.delete("/api/admin/messages/:id", requireLogin, requireAdmin, (req, res) => {
  const id = req.params.id;
  const before = db.worldMessages.length + db.groupMessages.length;

  db.worldMessages = db.worldMessages.filter(m => m.id !== id);
  db.groupMessages = db.groupMessages.filter(m => m.id !== id);

  const after = db.worldMessages.length + db.groupMessages.length;

  if (before === after) {
    return res.status(404).json({ error: "Không tìm thấy tin nhắn." });
  }

  saveDB();
  io.emit("message:deleted", { messageId: id });

  res.json({ success: true });
});

// Socket.IO xác thực bằng session
io.use((socket, next) => {
  const userId = socket.request.session?.userId;
  const user = db.users.find(u => u.id === userId);

  if (!user || user.disabled) {
    return next(new Error("Bạn chưa đăng nhập hoặc tài khoản bị khóa."));
  }

  socket.user = user;
  next();
});

io.on("connection", socket => {
  const user = socket.user;

  onlineUsers.set(user.id, {
    id: user.id,
    username: user.username,
    avatar: user.avatar,
    socketId: socket.id
  });

  io.emit("users:online", [...onlineUsers.values()].map(u => ({
    id: u.id,
    username: u.username,
    avatar: u.avatar
  })));

  socket.on("world:join", () => {
    socket.join("world");
    socket.emit("world:history", db.worldMessages);
  });

  socket.on("world:message", data => {
    const text = String(data?.text || "").slice(0, 5000);
    const attachment = data?.attachment || null;

    if (!text.trim() && !attachment) return;

    const message = {
      id: crypto.randomUUID(),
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

  socket.on("group:join", groupId => {
    const group = findGroup(String(groupId));

    if (!isMember(group, user.id)) return;

    socket.join("group:" + group.id);

    socket.emit(
      "group:history",
      db.groupMessages.filter(m => m.groupId === group.id)
    );
  });

  socket.on("group:message", data => {
    const group = findGroup(String(data?.groupId || ""));

    if (!isMember(group, user.id)) return;

    const text = String(data?.text || "").slice(0, 5000);
    const attachment = data?.attachment || null;

    if (!text.trim() && !attachment) return;

    const message = {
      id: crypto.randomUUID(),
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
    if (onlineUsers.get(user.id)?.socketId === socket.id) {
      onlineUsers.delete(user.id);
    }

    io.emit("users:online", [...onlineUsers.values()].map(u => ({
      id: u.id,
      username: u.username,
      avatar: u.avatar
    })));
  });
});

// Xóa World Chat mỗi 5 phút
setInterval(() => {
  db.worldMessages = [];
  saveDB();
  io.to("world").emit("world:reset");
}, 5 * 60 * 1000);

server.listen(PORT, () => {
  console.log(`ChatX server đang chạy tại http://localhost:${PORT}`);
});
