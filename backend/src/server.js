require('dotenv').config();
const http = require('http');
const express = require('express');
const cors = require('cors');
const compression = require('compression');
const path = require('path');
const mongoose = require('mongoose');
const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');

// Route imports
const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const postRoutes = require('./routes/posts');
const storyRoutes = require('./routes/stories');
const messageRoutes = require('./routes/messages');
const notificationRoutes = require('./routes/notifications');
const searchRoutes = require('./routes/search');

// Middleware imports
const errorHandler = require('./middleware/errorHandler');

const app = express();

// ─── CORS ─────────────────────────────────────────────────────────────────────
const corsOptions = {
  origin: true, // Allow all origins including Vercel
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
};

app.use(cors(corsOptions));
app.options('*', cors(corsOptions)); // Pre-flight for all routes
app.use(compression()); // Gzip compress JSON/Base64 responses for faster loading

// ─── Body Parsers ─────────────────────────────────────────────────────────────
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// ─── Static Files ─────────────────────────────────────────────────────────────
const fs = require('fs');
const uploadsPath = path.join(process.cwd(), 'uploads');
if (!fs.existsSync(uploadsPath)) {
  fs.mkdirSync(uploadsPath, { recursive: true });
}
app.use('/uploads', cors(corsOptions), express.static(uploadsPath));
app.use('/api/uploads', cors(corsOptions), express.static(uploadsPath));

// ─── Health Check ─────────────────────────────────────────────────────────────
app.get('/api/health', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'SocialWave API is running',
    data: {
      status: 'ok',
      environment: process.env.NODE_ENV || 'development',
      timestamp: new Date().toISOString(),
      dbStatus: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
    },
  });
});

// ─── API Routes ───────────────────────────────────────────────────────────────
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/posts', postRoutes);
app.use('/api/stories', storyRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/search', searchRoutes);

// ─── 404 Handler ─────────────────────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: `Route not found: ${req.method} ${req.originalUrl}`,
  });
});

// ─── Global Error Handler ─────────────────────────────────────────────────────
app.use(errorHandler);

// ─── Database Connection & Server Start ───────────────────────────────────────
const PORT = process.env.PORT || 5000;
const VERIFIED_ATLAS_URI = 'mongodb+srv://shovon155489_db_user:Shovon25443823%40@cluster0.8yjjcrb.mongodb.net/socialwave?retryWrites=true&w=majority';
let MONGODB_URI = (process.env.MONGODB_URI || VERIFIED_ATLAS_URI).trim().replace(/^["']|["']$/g, '');

const connectDB = async () => {
  try {
    const conn = await mongoose.connect(MONGODB_URI, {
      serverSelectionTimeoutMS: 5000,
    });
    console.log(`✅ MongoDB connected: ${conn.connection.host}`);
  } catch (error) {
    console.warn(`⚠️ Primary MongoDB connection warning: ${error.message}`);
    if (MONGODB_URI !== VERIFIED_ATLAS_URI) {
      console.log('⚡ Retrying with verified Atlas connection string...');
      try {
        const conn = await mongoose.connect(VERIFIED_ATLAS_URI, {
          serverSelectionTimeoutMS: 5000,
        });
        console.log(`✅ MongoDB connected via Atlas fallback: ${conn.connection.host}`);
        return;
      } catch (retryErr) {
        console.error(`❌ Fallback MongoDB connection failed: ${retryErr.message}`);
      }
    }
  }
};

const startServer = async () => {
  await connectDB();

  const httpServer = http.createServer(app);
  const io = new Server(httpServer, {
    cors: {
      origin: true,
      credentials: true,
      methods: ['GET', 'POST'],
    },
  });

  // Track online users: userId -> Set<socketId>
  const onlineUsers = new Map();

  const emitToUser = (userId, event, payload, excludeSocketId = null) => {
    const sockets = onlineUsers.get(userId?.toString());
    if (!sockets || sockets.size === 0) return false;
    let sent = false;
    for (const sid of sockets) {
      if (excludeSocketId && sid === excludeSocketId) continue;
      io.to(sid).emit(event, payload);
      sent = true;
    }
    return sent;
  };

  io.on('connection', (socket) => {
    let authedUserId = null;

    // Authenticate from handshake token if provided
    const token = socket.handshake.auth?.token;
    if (token && process.env.JWT_SECRET) {
      try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        authedUserId = decoded.id?.toString();
      } catch (_) {}
    }

    const registerSocket = (uid) => {
      if (!uid) return;
      const key = uid.toString();
      authedUserId = key;
      if (!onlineUsers.has(key)) onlineUsers.set(key, new Set());
      onlineUsers.get(key).add(socket.id);
      io.emit('online-users', Array.from(onlineUsers.keys()));
    };

    if (authedUserId) {
      registerSocket(authedUserId);
    }

    socket.on('register-user', (userId) => {
      registerSocket(userId);
    });

    // WebRTC Signaling: initiate call
    socket.on('call:initiate', ({ to, offer, callType, caller }) => {
      const targetId = to?.toString();
      if (!targetId || targetId === authedUserId) return;
      const delivered = emitToUser(targetId, 'call:incoming', {
        from: authedUserId || caller?._id,
        offer,
        callType: callType || 'video',
        caller,
      }, socket.id);
      if (!delivered) {
        socket.emit('call:unavailable', { to: targetId, reason: 'User is currently offline' });
      }
    });

    // WebRTC Signaling: answer call
    socket.on('call:answer', ({ to, answer }) => {
      emitToUser(to, 'call:answered', {
        from: authedUserId,
        answer,
      }, socket.id);
    });

    // WebRTC Signaling: ICE candidate exchange
    socket.on('call:ice-candidate', ({ to, candidate }) => {
      emitToUser(to, 'call:ice-candidate', {
        from: authedUserId,
        candidate,
      }, socket.id);
    });

    // WebRTC Signaling: reject / decline call
    socket.on('call:reject', ({ to }) => {
      emitToUser(to, 'call:rejected', { from: authedUserId });
    });

    // WebRTC Signaling: end call
    socket.on('call:end', ({ to }) => {
      emitToUser(to, 'call:ended', { from: authedUserId });
    });

    socket.on('disconnect', () => {
      if (authedUserId && onlineUsers.has(authedUserId)) {
        const set = onlineUsers.get(authedUserId);
        set.delete(socket.id);
        if (set.size === 0) {
          onlineUsers.delete(authedUserId);
        }
        io.emit('online-users', Array.from(onlineUsers.keys()));
      }
    });
  });

  const server = httpServer.listen(PORT, () => {
    console.log(`🚀 SocialWave API & Socket.io running on port ${PORT} [${process.env.NODE_ENV || 'development'}]`);
  });

  // Graceful shutdown
  process.on('SIGTERM', () => {
    console.log('SIGTERM received. Shutting down gracefully...');
    server.close(() => {
      mongoose.connection.close(false, () => {
        console.log('MongoDB connection closed.');
        process.exit(0);
      });
    });
  });

  process.on('SIGINT', () => {
    console.log('\nSIGINT received. Shutting down gracefully...');
    server.close(() => {
      mongoose.connection.close(false, () => {
        console.log('MongoDB connection closed.');
        process.exit(0);
      });
    });
  });

  // Handle unhandled promise rejections
  process.on('unhandledRejection', (err) => {
    console.error('Unhandled Promise Rejection:', err.message);
    server.close(() => {
      process.exit(1);
    });
  });
};

startServer();

module.exports = app; // For testing
