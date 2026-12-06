const crypto = require('crypto');
const { query, pool } = require('../config/database');

const TOKEN_BYTES = 32;
// Token expiry time: 10 minutes (configurable via env)
const EXPIRY_MINUTES = Number(process.env.PASSWORD_RESET_EXPIRY_MINUTES || 10);

const createResetToken = async (userId) => {
  await query('DELETE FROM password_reset_tokens WHERE user_id = $1', [userId]);
  const token = crypto.randomBytes(TOKEN_BYTES).toString('hex');
  const expiresAt = new Date(Date.now() + EXPIRY_MINUTES * 60 * 1000);
  await query(
    'INSERT INTO password_reset_tokens (user_id, token, expires_at) VALUES ($1, $2, $3)',
    [userId, token, expiresAt.toISOString()]
  );
  return token;
};

const applyPasswordReset = async (token, hashedPassword, expectedUserId = null) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const claimed = await client.query(
      'DELETE FROM password_reset_tokens WHERE token = $1 AND expires_at > NOW() AND ($2::integer IS NULL OR user_id = $2) RETURNING user_id',
      [token, expectedUserId],
    );
    const userId = claimed.rows[0]?.user_id;
    if (userId) {
      await client.query('UPDATE users SET password = $1, updated_at = NOW() WHERE id = $2', [hashedPassword, userId]);
      await client.query('DELETE FROM password_reset_tokens WHERE user_id = $1', [userId]);
      await client.query('DELETE FROM password_reset_otps WHERE user_id = $1', [userId]);
      await client.query('UPDATE user_sessions SET is_active = FALSE, revoked_at = NOW() WHERE user_id = $1 AND is_active', [userId]);
    }
    await client.query('COMMIT');
    return Boolean(userId);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

module.exports = { createResetToken, applyPasswordReset };
