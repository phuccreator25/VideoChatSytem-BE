import jwt from 'jsonwebtoken';
import { DEVICE_SESSION_REPOSITORY } from '../repository/deviceSession.repository.js';
import env from '../config/env.js';
import { REDIS } from '../cache/redis.js';

const createAuthMiddleware = ({ cookieName, getSecret, requestKey, blockMessage }) => {
  return async (req, res, next) => {
    try {
      const token = req.cookies[cookieName];
      if (!token) {
        return res.status(401).json({ message: 'You are not logged in' });
      }

      const payload = jwt.verify(token, getSecret());
      if (!payload?.id || !payload?.sessionId) {
        return res.status(401).json({ message: 'Invalid login session' });
      }

      const cacheKeySession = `user_sessions:${payload.id.toString()}`;
      const cacheKeyBlock = `user_block:${payload.id.toString()}`;

      const [isBlocked, cachedSession] = await Promise.all([
        REDIS.redisGet(cacheKeyBlock),
        REDIS.redisHGet(cacheKeySession, payload.sessionId)
      ]);

      if (isBlocked) {
        return res.status(403).json({ message: blockMessage });
      }

      if (!cachedSession) {
        const session = await DEVICE_SESSION_REPOSITORY.findOne({ sessionId: payload.sessionId });

        if (!session || session.revokedAt !== null || new Date(session.expiredAt) <= new Date()) {
          return res.status(401).json({ message: 'Please log in again' });
        }

        const remainingTtl = payload.exp - Math.floor(Date.now() / 1000);
        if (remainingTtl > 0) {
          await REDIS.redisHSet({
            key: cacheKeySession,
            field: session.sessionId,
            value: JSON.stringify({ userId: session.userId.toString(), status: 'active' }),
            ttl: remainingTtl
          });
        }
      }

      req[requestKey] = payload;
      return next();
    } catch (error) {
      return res.status(401).json({ message: error.message || 'Unauthorized' });
    }
  };
};

export const authMiddleware = createAuthMiddleware({
  cookieName: 'accessToken',
  getSecret: () => env.JWT_SECRET,
  requestKey: 'user',
  blockMessage: 'Account has been banned',
});

export const authAdminMiddleware = createAuthMiddleware({
  cookieName: 'adminAccessToken',
  getSecret: () => env.JWT_SECRET_ADMIN,
  requestKey: 'admin',
  blockMessage: 'Your admin access has been revoked',
});