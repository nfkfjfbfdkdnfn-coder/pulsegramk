const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 10 * 1024 * 1024 // 10MB for voice/images
});

const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const DEFAULT_DB = {
  users: [],
  chats: [
    {
      id: 'ch_general',
      type: 'channel',
      name: 'PulseGram Общий',
      username: '@pulse_general',
      avatar: '⚡',
      avatarBg: 'from-amber-500 to-orange-600',
      verified: true,
      bio: 'Общий канал для всех пользователей сервера PulseGram!',
      members: [],
      owner: 'system',
      messages: [
        {
          id: 'm_welcome',
          sender: 'system',
          senderName: 'PulseGram',
          type: 'text',
          text: 'Добро пожаловать в PulseGram! Пригласите друзей, найдите их по @username в поиске и общайтесь в реальном времени 🚀',
          time: '12:00',
          views: 1,
          reactions: { '🔥': 1 }
        }
      ]
    }
  ],
  reels: [
    {
      id: 'reel_welcome',
      author: 'PulseGram ⚡',
      authorUsername: '@pulse_general',
      avatar: '⚡',
      gradient: 'from-fuchsia-600 via-purple-600 to-indigo-700',
      caption: 'Добро пожаловать в Рилсы! Нажмите «Мой рилс +», чтобы поделиться моментом с друзьями 🎬',
      music: 'PulseGram Theme',
      likes: 1,
      likedBy: [],
      views: 1,
      time: 'Сегодня',
      comments: []
    }
  ]
};

let db = loadDB();

function loadDB() {
  try {
    if (fs.existsSync(DB_FILE)) {
      return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    }
  } catch (e) {
    console.error('DB load error:', e);
  }
  return JSON.parse(JSON.stringify(DEFAULT_DB));
}

function saveDB() {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
  } catch (e) {
    console.error('DB save error:', e);
  }
}

app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.static(__dirname));

app.get('/', (req, res) => {
  const pubIndex = path.join(__dirname, 'public', 'index.html');
  const rootIndex = path.join(__dirname, 'index.html');
  if (fs.existsSync(pubIndex)) return res.sendFile(pubIndex);
  if (fs.existsSync(rootIndex)) return res.sendFile(rootIndex);
  res.status(404).send('index.html не найден — загрузите index.html в корень или в папку public');
});

// Track online sockets: username -> Set<socketId>
const onlineUsers = new Map();

function isOnline(username) {
  const set = onlineUsers.get(username);
  return set && set.size > 0;
}

function sanitizeUser(u) {
  return {
    id: u.id,
    name: u.name,
    username: u.username,
    avatar: u.avatar || '😎',
    bio: u.bio || '',
    isPremium: !!u.isPremium,
    stars: u.stars ?? 1500,
    giftsReceived: u.giftsReceived || [],
    online: isOnline(u.username)
  };
}

function getTimeNow() {
  return new Date().toTimeString().slice(0, 5);
}

// REST Auth Endpoints
app.post('/api/register', async (req, res) => {
  try {
    let { name, username, password, avatar } = req.body;
    if (!name || !username || !password) {
      return res.status(400).json({ error: 'Заполните имя, @username и пароль' });
    }
    username = username.trim().toLowerCase();
    if (!username.startsWith('@')) username = '@' + username;
    if (db.users.find(u => u.username === username)) {
      return res.status(400).json({ error: 'Такой @username уже занят' });
    }
    const hash = await bcrypt.hash(password, 8);
    const user = {
      id: 'u_' + uuidv4().slice(0, 8),
      name: name.trim(),
      username,
      passwordHash: hash,
      avatar: avatar || '😎',
      bio: 'В сети в PulseGram',
      isPremium: false,
      stars: 1500,
      giftsReceived: [],
      archivedChats: [],
      mutedChats: [],
      pinnedChats: []
    };
    db.users.push(user);

    // Create Saved Messages for this user
    db.chats.push({
      id: 'saved_' + user.id,
      type: 'saved',
      name: 'Избранное',
      avatar: '🔖',
      avatarBg: 'from-sky-500 to-blue-600',
      members: [user.username],
      messages: [
        {
          id: 'm_' + uuidv4().slice(0, 8),
          sender: user.username,
          senderName: user.name,
          type: 'text',
          text: 'Это ваше личное облачное хранилище «Избранное» 🔖',
          time: getTimeNow(),
          reactions: {}
        }
      ]
    });

    // Subscribe to general channel
    const gen = db.chats.find(c => c.id === 'ch_general');
    if (gen && !gen.members.includes(user.username)) {
      gen.members.push(user.username);
    }

    saveDB();
    res.json({ user: sanitizeUser(user) });
  } catch (e) {
    res.status(500).json({ error: 'Ошибка регистрации' });
  }
});

app.post('/api/login', async (req, res) => {
  try {
    let { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: 'Введите @username и пароль' });
    }
    username = username.trim().toLowerCase();
    if (!username.startsWith('@')) username = '@' + username;
    const user = db.users.find(u => u.username === username);
    if (!user) return res.status(400).json({ error: 'Пользователь не найден' });
    const ok = await bcrypt.compare(password, user.passwordHash);
    if (!ok) return res.status(400).json({ error: 'Неверный пароль' });
    res.json({ user: sanitizeUser(user) });
  } catch (e) {
    res.status(500).json({ error: 'Ошибка входа' });
  }
});

// Helper: get all chats visible to user
function getUserChats(username) {
  const user = db.users.find(u => u.username === username);
  return db.chats
    .filter(c => c.type === 'channel' || (c.members && c.members.includes(username)))
    .map(c => {
      if (c.type === 'dm') {
        const peerUsername = c.members.find(m => m !== username) || username;
        const peer = db.users.find(u => u.username === peerUsername);
        return {
          ...c,
          name: peer ? peer.name : peerUsername,
          username: peerUsername,
          avatar: peer ? peer.avatar : '👤',
          online: isOnline(peerUsername),
          isPremium: peer ? peer.isPremium : false,
          bio: peer ? peer.bio : '',
          giftsReceived: peer ? (peer.giftsReceived || []) : [],
          status: isOnline(peerUsername) ? 'в сети' : 'был(а) недавно',
          archived: user?.archivedChats?.includes(c.id) || false,
          muted: user?.mutedChats?.includes(c.id) || false,
          pinned: user?.pinnedChats?.includes(c.id) || false
        };
      }
      return {
        ...c,
        status: c.type === 'channel' ? `${c.members?.length || 1} подписчиков` : 'Личное хранилище',
        archived: user?.archivedChats?.includes(c.id) || false,
        muted: user?.mutedChats?.includes(c.id) || false,
        pinned: user?.pinnedChats?.includes(c.id) || false
      };
    });
}

// Socket.IO Real-Time Engine
io.on('connection', (socket) => {
  let currentUsername = null;

  socket.on('auth', ({ username }) => {
    const user = db.users.find(u => u.username === username);
    if (!user) return;
    currentUsername = username;
    if (!onlineUsers.has(username)) onlineUsers.set(username, new Set());
    onlineUsers.get(username).add(socket.id);
    socket.join('user:' + username);

    const chats = getUserChats(username);
    chats.forEach(c => socket.join('chat:' + c.id));

    socket.emit('init_data', {
      user: sanitizeUser(user),
      chats,
      reels: db.reels
    });

    io.emit('presence_update', { username, online: true });
  });

  socket.on('search_global', ({ query }) => {
    if (!currentUsername) return;
    const q = (query || '').trim().toLowerCase();
    const matchedUsers = db.users
      .filter(u => u.username !== currentUsername && (u.username.includes(q) || u.name.toLowerCase().includes(q)))
      .slice(0, 15)
      .map(sanitizeUser);
    const matchedChannels = db.chats
      .filter(c => c.type === 'channel' && (c.name.toLowerCase().includes(q) || (c.username || '').toLowerCase().includes(q)))
      .slice(0, 10);
    socket.emit('search_results', { users: matchedUsers, channels: matchedChannels });
  });

  socket.on('start_dm', ({ targetUsername }) => {
    if (!currentUsername || targetUsername === currentUsername) return;
    const target = db.users.find(u => u.username === targetUsername);
    if (!target) return;

    let chat = db.chats.find(c =>
      c.type === 'dm' && c.members.includes(currentUsername) && c.members.includes(targetUsername)
    );

    if (!chat) {
      chat = {
        id: 'dm_' + uuidv4().slice(0, 8),
        type: 'dm',
        avatarBg: 'from-pink-500 to-rose-600',
        members: [currentUsername, targetUsername],
        messages: []
      };
      db.chats.push(chat);
      saveDB();
    }

    socket.join('chat:' + chat.id);
    io.to('user:' + targetUsername).socketsJoin('chat:' + chat.id);

    io.to('user:' + currentUsername).emit('chats_sync', getUserChats(currentUsername));
    io.to('user:' + targetUsername).emit('chats_sync', getUserChats(targetUsername));
    socket.emit('open_chat', chat.id);
  });

  socket.on('create_channel', ({ name, username, bio, avatar }) => {
    if (!currentUsername || !name) return;
    let chUser = (username || '@' + name.toLowerCase().replace(/\s+/g, '_')).trim();
    if (!chUser.startsWith('@')) chUser = '@' + chUser;

    const ch = {
      id: 'ch_' + uuidv4().slice(0, 8),
      type: 'channel',
      name: name.trim(),
      username: chUser,
      avatar: avatar || '📢',
      avatarBg: 'from-sky-500 to-indigo-600',
      verified: false,
      bio: bio || '',
      owner: currentUsername,
      members: [currentUsername],
      messages: [
        {
          id: 'm_' + uuidv4().slice(0, 8),
          sender: currentUsername,
          senderName: name.trim(),
          type: 'text',
          text: `Канал «${name.trim()}» создан! 🎉`,
          time: getTimeNow(),
          views: 1,
          reactions: {}
        }
      ]
    };
    db.chats.unshift(ch);
    saveDB();

    io.socketsJoin('chat:' + ch.id);
    db.users.forEach(u => {
      io.to('user:' + u.username).emit('chats_sync', getUserChats(u.username));
    });
    socket.emit('open_chat', ch.id);
  });

  socket.on('send_message', ({ chatId, msg }) => {
    if (!currentUsername) return;
    const chat = db.chats.find(c => c.id === chatId);
    const user = db.users.find(u => u.username === currentUsername);
    if (!chat || !user) return;

    const fullMsg = {
      id: 'm_' + uuidv4().slice(0, 8),
      sender: currentUsername,
      senderName: user.name,
      type: msg.type || 'text',
      text: msg.text || '',
      sticker: msg.sticker,
      label: msg.label,
      audioData: msg.audioData,
      duration: msg.duration,
      imageData: msg.imageData,
      caption: msg.caption,
      replyTo: msg.replyTo || null,
      time: getTimeNow(),
      views: chat.type === 'channel' ? 1 : undefined,
      reactions: {}
    };

    chat.messages.push(fullMsg);
    saveDB();
    io.to('chat:' + chat.id).emit('new_message', { chatId: chat.id, message: fullMsg });
  });

  socket.on('typing', ({ chatId }) => {
    if (!currentUsername) return;
    socket.to('chat:' + chatId).emit('user_typing', { chatId, username: currentUsername });
  });

  socket.on('react_message', ({ chatId, msgId, emoji }) => {
    if (!currentUsername) return;
    const chat = db.chats.find(c => c.id === chatId);
    const m = chat?.messages.find(x => x.id === msgId);
    if (!m) return;
    if (!m.reactions) m.reactions = {};
    m.reactions[emoji] = (m.reactions[emoji] || 0) + 1;
    saveDB();
    io.to('chat:' + chatId).emit('message_updated', { chatId, message: m });
  });

  socket.on('delete_message', ({ chatId, msgId }) => {
    if (!currentUsername) return;
    const chat = db.chats.find(c => c.id === chatId);
    if (!chat) return;
    chat.messages = chat.messages.filter(x => x.id !== msgId);
    saveDB();
    io.to('chat:' + chatId).emit('message_deleted', { chatId, msgId });
  });

  socket.on('pin_message', ({ chatId, msgId }) => {
    if (!currentUsername) return;
    const chat = db.chats.find(c => c.id === chatId);
    if (!chat) return;
    chat.messages.forEach(x => x.pinned = (x.id === msgId));
    saveDB();
    io.to('chat:' + chatId).emit('chats_sync_single', { chatId, messages: chat.messages });
  });

  socket.on('send_gift', ({ chatId, gift, note, anon }) => {
    if (!currentUsername) return;
    const sender = db.users.find(u => u.username === currentUsername);
    const chat = db.chats.find(c => c.id === chatId);
    if (!sender || !chat) return;
    if ((sender.stars ?? 0) < gift.stars) {
      socket.emit('toast_error', 'Недостаточно Звёзд ★');
      return;
    }

    sender.stars -= gift.stars;

    if (chat.type === 'dm') {
      const peerUsername = chat.members.find(m => m !== currentUsername);
      const peer = db.users.find(u => u.username === peerUsername);
      if (peer) {
        if (!peer.giftsReceived) peer.giftsReceived = [];
        peer.giftsReceived.push({
          giftId: gift.id,
          emoji: gift.emoji,
          name: gift.name,
          from: anon ? 'Аноним' : sender.name,
          note: note || ''
        });
      }
    }

    const giftMsg = {
      id: 'm_' + uuidv4().slice(0, 8),
      sender: currentUsername,
      senderName: anon ? 'Аноним' : sender.name,
      type: 'gift',
      giftEmoji: gift.emoji,
      giftName: gift.name,
      stars: gift.stars,
      note: note || '',
      time: getTimeNow(),
      reactions: {}
    };

    chat.messages.push(giftMsg);
    saveDB();
    socket.emit('user_updated', sanitizeUser(sender));
    io.to('chat:' + chat.id).emit('new_message', { chatId: chat.id, message: giftMsg });
  });

  socket.on('topup_stars', () => {
    const user = db.users.find(u => u.username === currentUsername);
    if (!user) return;
    user.stars = (user.stars ?? 0) + 1000;
    saveDB();
    socket.emit('user_updated', sanitizeUser(user));
  });

  socket.on('publish_reel', ({ caption, music, gradient }) => {
    const user = db.users.find(u => u.username === currentUsername);
    if (!user) return;
    const reel = {
      id: 'reel_' + uuidv4().slice(0, 8),
      author: user.name,
      authorUsername: user.username,
      avatar: user.avatar,
      gradient,
      caption,
      music,
      likes: 0,
      likedBy: [],
      views: 1,
      time: 'Только что',
      comments: []
    };
    db.reels.unshift(reel);
    saveDB();
    io.emit('reels_sync', db.reels);
  });

  socket.on('like_reel', ({ reelId }) => {
    if (!currentUsername) return;
    const r = db.reels.find(x => x.id === reelId);
    if (!r) return;
    if (!r.likedBy) r.likedBy = [];
    if (r.likedBy.includes(currentUsername)) {
      r.likedBy = r.likedBy.filter(u => u !== currentUsername);
      r.likes = Math.max(0, r.likes - 1);
    } else {
      r.likedBy.push(currentUsername);
      r.likes += 1;
    }
    saveDB();
    io.emit('reels_sync', db.reels);
  });

  socket.on('comment_reel', ({ reelId, text }) => {
    const user = db.users.find(u => u.username === currentUsername);
    const r = db.reels.find(x => x.id === reelId);
    if (!user || !r || !text) return;
    r.comments.push({ user: user.name, text });
    saveDB();
    io.emit('reels_sync', db.reels);
  });

  socket.on('chat_meta_action', ({ chatId, action }) => {
    const user = db.users.find(u => u.username === currentUsername);
    if (!user) return;
    const mapKey = { pin: 'pinnedChats', mute: 'mutedChats', archive: 'archivedChats' }[action];
    if (!mapKey) return;
    if (!user[mapKey]) user[mapKey] = [];
    if (user[mapKey].includes(chatId)) user[mapKey] = user[mapKey].filter(id => id !== chatId);
    else user[mapKey].push(chatId);
    saveDB();
    socket.emit('chats_sync', getUserChats(currentUsername));
  });

  socket.on('update_profile', ({ name, bio, avatar }) => {
    const user = db.users.find(u => u.username === currentUsername);
    if (!user) return;
    if (name) user.name = name.trim();
    if (bio !== undefined) user.bio = bio.trim();
    if (avatar) user.avatar = avatar;
    saveDB();
    socket.emit('user_updated', sanitizeUser(user));
  });

  socket.on('toggle_premium', () => {
    const user = db.users.find(u => u.username === currentUsername);
    if (!user) return;
    user.isPremium = !user.isPremium;
    saveDB();
    socket.emit('user_updated', sanitizeUser(user));
  });

  socket.on('call_offer', ({ targetUsername, offer, isVideo, chatId }) => {
    const caller = db.users.find(u => u.username === currentUsername);
    if (!caller) return;
    io.to('user:' + targetUsername).emit('incoming_call', {
      fromUsername: currentUsername,
      fromName: caller.name,
      fromAvatar: caller.avatar,
      offer,
      isVideo,
      chatId
    });
  });

  socket.on('call_answer', ({ targetUsername, answer }) => {
    io.to('user:' + targetUsername).emit('call_answered', { answer });
  });

  socket.on('ice_candidate', ({ targetUsername, candidate }) => {
    io.to('user:' + targetUsername).emit('ice_candidate', { candidate });
  });

  socket.on('call_end', ({ targetUsername }) => {
    io.to('user:' + targetUsername).emit('call_ended');
  });

  socket.on('disconnect', () => {
    if (currentUsername && onlineUsers.has(currentUsername)) {
      onlineUsers.get(currentUsername).delete(socket.id);
      if (onlineUsers.get(currentUsername).size === 0) {
        onlineUsers.delete(currentUsername);
        io.emit('presence_update', { username: currentUsername, online: false });
      }
    }
  });
});

server.listen(PORT, () => {
  console.log(`PulseGram server running on http://localhost:${PORT}`);
});

