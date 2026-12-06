const jwt = require('jsonwebtoken');
const { validateSession } = require('./sessionService');

const domainsByResource = {
  users: 'users',
  courses: 'courses',
  categories: 'courses',
  enrollments: 'enrollments',
  payments: 'enrollments',
  'live-classes': 'live-classes',
  lessons: 'learning',
  progress: 'learning',
  assignments: 'learning',
  quizzes: 'learning',
  notifications: 'notifications',
  'trial-requests': 'leads',
  'instructor-registrations': 'leads',
  contact: 'leads',
  reviews: 'reviews',
  blogs: 'blogs',
  settings: 'users',
  storage: 'materials',
};

function getUpdateDomain(path) {
  const [, resource, item, action, subAction] = path.split('/');
  if (resource === 'admin') {
    if (subAction === 'enroll') return 'enrollments';
    if (item === 'instructors' || item === 'students') return 'users';
    return domainsByResource[item] || 'admin';
  }
  if ((resource === 'courses' && action === 'materials') || (resource === 'materials' && !action)) {
    return 'materials';
  }
  if (resource === 'auth' && item === 'register') return 'users';
  return domainsByResource[resource];
}

function createDataUpdates(io) {
  const updates = io.of('/data-updates');

  updates.use(async (socket, next) => {
    try {
      const { token, sessionToken } = socket.handshake.auth;
      const user = jwt.verify(token, process.env.JWT_SECRET);
      if (!user.id || !['student', 'instructor', 'admin'].includes(user.role)) {
        return next(new Error('Authentication required'));
      }
      if (sessionToken) {
        const session = await validateSession(sessionToken);
        if (!session || session.user_id !== user.id) return next(new Error('Authentication required'));
      }
      socket.data.userId = user.id;
      return next();
    } catch {
      return next(new Error('Authentication required'));
    }
  });

  updates.on('connection', (socket) => socket.join(`user-${socket.data.userId}`));

  return (req, res, next) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const domain = getUpdateDomain(req.path);
      if (domain) {
        res.once('finish', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            updates.emit('data-updated', domain);
          }
        });
      }
    }
    next();
  };
}

function publishNotificationUpdates(notifications) {
  if (!global.io || notifications.length === 0) return;
  const rooms = [...new Set(notifications.map(({ user_id }) => `user-${user_id}`))];
  global.io.of('/data-updates').to(rooms).emit('data-updated', 'notifications');
}

module.exports = { createDataUpdates, publishNotificationUpdates };
