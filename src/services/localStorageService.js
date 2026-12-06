const fs = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');

// Create uploads directory if it doesn't exist
const storageRoot = path.resolve(process.env.UPLOADS_DIR || path.join(__dirname, '../../uploads'));
const UPLOADS_DIR = path.join(storageRoot, 'course-materials');

const ensureUploadDir = async () => {
  try {
    await fs.access(UPLOADS_DIR);
  } catch (error) {
    // Directory doesn't exist, create it
    await fs.mkdir(UPLOADS_DIR, { recursive: true });
  }
};

/**
 * Upload file to local storage as fallback
 */
const uploadToLocal = async (file, courseId, fileType) => {
  await ensureUploadDir();
  
  const ext = path.extname(file.originalname);
  const secureFileName = `${crypto.randomUUID()}${ext}`;
  const courseDir = path.join(UPLOADS_DIR, courseId.toString(), fileType);
  
  // Create course directory
  await fs.mkdir(courseDir, { recursive: true });
  
  const filePath = path.join(courseDir, secureFileName);
  const relativePath = path.posix.join('uploads', path.relative(storageRoot, filePath).split(path.sep).join('/'));
  
  // Write file to disk
  await fs.writeFile(filePath, file.buffer);
  
  return { path: relativePath };
};

/**
 * Delete file from local storage
 */
const deleteFromLocal = async (filePath) => {
  try {
    const relativePath = filePath.replace(/^uploads\//, '');
    const fullPath = path.resolve(storageRoot, relativePath);
    if (!fullPath.startsWith(UPLOADS_DIR + path.sep)) throw new Error('Invalid course material path');
    await fs.unlink(fullPath);
  } catch (error) {
    console.error('Failed to delete local file:', error);
  }
};

/**
 * Generate secure URL for local file
 */
const materialAudience = 'playfit-local-course-material';

const getLocalFileUrl = (filePath, expiresIn) => {
  const relativePath = filePath.replace(/^uploads\//, '').replace(/\\/g, '/');
  const token = jwt.sign({ path: relativePath }, process.env.JWT_SECRET, {
    audience: materialAudience,
    expiresIn,
  });
  const origin = process.env.UNIFIED_PLAYFIT === '1'
    ? process.env.APP_ORIGIN || ''
    : process.env.BACKEND_URL || 'http://localhost:5001';
  const encodedPath = relativePath.split('/').map(encodeURIComponent).join('/');
  return `${origin}/uploads/${encodedPath}?access=${token}`;
};

function authorizeMaterialDownload(req, res, next) {
  let relativePath;
  try {
    relativePath = path.posix.normalize('/' + decodeURIComponent(req.path)).slice(1);
  } catch {
    return res.sendStatus(400);
  }
  if (!relativePath.startsWith('course-materials/')) return next();

  try {
    const claims = jwt.verify(req.query.access, process.env.JWT_SECRET, {
      audience: materialAudience,
      algorithms: ['HS256'],
    });
    if (claims.path === relativePath) return next();
  } catch {
    // A missing, expired, or malformed token is denied below.
  }
  return res.sendStatus(403);
}

module.exports = { uploadToLocal, deleteFromLocal, getLocalFileUrl, authorizeMaterialDownload };
