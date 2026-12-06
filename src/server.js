require('dotenv').config();

const { validateEnv } = require('./config/env');
validateEnv();

const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const cors = require('cors');
const path = require('path');
const net = require('node:net');
const { corsOptions } = require('./config/cors');
const { errorHandler } = require('./middleware/errorHandler');
const { errorTranslator } = require('./middleware/errorTranslator');
const { requestLogger } = require('./middleware/requestLogger');
const jwt = require('jsonwebtoken');
const { validateSession } = require('./services/sessionService');
const { authorizeMaterialDownload } = require('./services/localStorageService');
const { pool } = require('./config/database');
const routes = require('./routes');

const app = express();
const server = http.createServer(app);

// Configure Socket.IO with CORS
const io = socketIo(server, {
  cors: corsOptions
});

// Make io available globally for other modules
global.io = io;

// Socket.IO connection handling
io.on('connection', (socket) => {
  console.log(`[socket] User connected: ${socket.id}`);

  let identity;
  async function getIdentity() {
    if (identity) return identity;
    const { token, sessionToken } = socket.handshake.auth;
    if (typeof token !== 'string' || typeof sessionToken !== 'string') return null;
    try {
      const claims = jwt.verify(token, process.env.JWT_SECRET);
      const session = await validateSession(sessionToken);
      identity = session && String(session.user_id) === String(claims.id) ? claims : null;
      return identity;
    } catch {
      return null;
    }
  }

  socket.on('join-user-room', async (userId) => {
    const user = await getIdentity();
    if (user && String(user.id) === String(userId)) await socket.join(`user-${user.id}`);
  });

  socket.on('join-admin-room', async () => {
    const user = await getIdentity();
    if (user?.role === 'admin') await socket.join('admin-room');
  });

  socket.on('disconnect', () => {
    console.log(`[socket] User disconnected: ${socket.id}`);
  });
});

if (process.env.TRUST_PROXY === 'true') {
  app.set('trust proxy', 1);
}

// Enable CORS before any other middleware
app.use(cors(corsOptions));

// Handle preflight requests explicitly
app.options('*', cors(corsOptions));

if (process.env.UNIFIED_PLAYFIT === '1') {
  const { portalProxy } = require('./portalProxy');
  const { legacyDestination } = require('../../deployment/routes.cjs');
  app.use((req, res, next) => {
    const destination = legacyDestination(req.get('host'), req.originalUrl, req.method);
    if (destination) return res.redirect(307, destination);
    if (/^\/(?:api|uploads|health)(?:\/|$)/.test(req.path)) return next();
    return portalProxy(req, res);
  });
}

app.use(express.json({ limit: process.env.JSON_BODY_LIMIT || '10mb' }));
app.use(express.urlencoded({ extended: true, limit: process.env.URLENCODED_LIMIT || '10mb' }));
app.use(requestLogger);

// Serve uploaded files publicly (no authentication required for images)
app.use('/uploads', authorizeMaterialDownload, express.static(process.env.UPLOADS_DIR || path.join(__dirname, '../uploads'), {
  setHeaders: (res, filePath) => {
    // Get file extension to determine content disposition
    const ext = path.extname(filePath).toLowerCase();
    
    // For documents and presentations, set inline to open in browser
    const inlineTypes = ['.pdf', '.doc', '.docx', '.ppt', '.pptx', '.txt'];
    const contentDisposition = inlineTypes.includes(ext) ? 'inline' : 'attachment';
    if (contentDisposition === 'attachment') res.set('Content-Security-Policy', 'sandbox');
    
    // Set security headers for uploaded files
    res.set({
      'Cache-Control': path.relative(process.env.UPLOADS_DIR || path.join(__dirname, '../uploads'), filePath).startsWith('course-materials' + path.sep)
        ? 'private, no-store' : 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN', // Allow iframe for document viewers
      'Content-Disposition': contentDisposition,
    });
  }
}));

app.use('/api', routes);

function checkPortal(port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.setTimeout(1500);
    socket.once('connect', () => {
      socket.destroy();
      resolve();
    });
    socket.once('timeout', () => socket.destroy(new Error('Portal readiness timeout')));
    socket.once('error', reject);
  });
}

app.get('/health', async (req, res) => {
  if (process.env.UNIFIED_PLAYFIT === '1') {
    const { portalPorts } = require('../../deployment/routes.cjs');
    try {
      await Promise.all([
        pool.query({ text: 'SELECT 1', query_timeout: 1500 }),
        ...Object.values(portalPorts).map(checkPortal),
      ]);
    } catch {
      return res.status(503).json({ status: 'unavailable' });
    }
  }
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    env: process.env.NODE_ENV || 'development',
  });
});

app.use((req, res) => {
  res.status(404).json({ error: 'The page you are looking for does not exist.' });
});

// Error translation middleware (converts technical errors to user-friendly messages)
app.use(errorTranslator);

// Error handler (sends the response)
app.use(errorHandler);

const PORT = Number(process.env.PORT || 5001);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`API listening on port ${PORT} (${process.env.NODE_ENV || 'development'})`);
  console.log(`Socket.IO server ready for real-time connections`);
});

function shutdown(signal) {
  console.log(`[server] ${signal} received, closing...`);
  io.close(() => {
    server.close(() => {
      pool.end(() => {
        console.log('[server] HTTP server, Socket.IO, and DB pool closed');
        process.exit(0);
      });
    });
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

module.exports = { app, server, io };
