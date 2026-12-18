import { randomBytes } from "crypto";
import { DEVICE_SESSION_REPOSITORY } from "../../../repository/deviceSession.repository.js";
import { USER_REPOSITORY } from "../../../repository/user.repository.js";
import { USER_MODEL } from "../../../models/user.model.js";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import env from "../../../config/env.js";
import { EXP_REFRESH_TOKEN, EXP_TOKEN } from "../../../config/auth.js";
import { disconnectUserSession } from "../../../sockets/socketStore.js";
import { emitBanSessionEvent, emitBanUserEvent } from "../../../sockets/emitters/auth.emitter.js";
import { handleDeviceSession } from "../../../helper/deviceSession.js";
import { client } from "../../../config/database.js";
import { role } from "../../../data/user.data.js";
import { REDIS } from "../../../cache/redis.js";
import { sendMailQueue } from "../../../queues/uploadFileQueue.js";

export const onRegister = async (payload) => {
  try {
    const existingUser = await USER_REPOSITORY.findByEmail(payload.email);

    if (existingUser && existingUser.isActive) {
      throw new Error("This email is already registered");
    }

    const hashedPassword = await bcrypt.hash(payload.password, 10);

    const expiredVerifyTokenAt = new Date(Date.now() + 15 * 60 * 1000);

    const verifyToken = jwt.sign(
      {
        email: payload.email,
        type: "active_account",
      },
      env.JWT_SECRET,
      { expiresIn: "15m" },
    );

    const activationLink = `${env.HOST_NAME}/active-account?token=${verifyToken}`;

    if (existingUser) {
      if (existingUser.isActive) {
        throw new Error("This email is already registered");
      }

      await USER_REPOSITORY.updateById(
        existingUser._id,
        {
          $set: {
            fullname: payload.fullname,
            password: hashedPassword,
            verifyToken,
            expiredVerifyTokenAt,
            updatedAt: new Date(),
          }
        },
      );

      await sendMailQueue.add("send-mail-queue", {
        to: existingUser.email,
        title: "Account Activation",
        view: "src/views/Mail/Register.viewMail.ejs",
        data: { link: activationLink },
      });

      return {
        ...existingUser,
        verifyToken,
        expiredVerifyTokenAt,
      };
    }

    const userData = {
      fullname: payload.fullname,
      username: payload.username,
      email: payload.email,
      password: hashedPassword,
      verifyToken,
      expiredVerifyTokenAt,
      isActive: false,
    };

    const dataCreated = await USER_REPOSITORY.createOne(userData);
    const data = await USER_REPOSITORY.findById(dataCreated.insertedId);

    await sendMailQueue.add("send-mail-queue", {
      to: data.email,
      title: "Account Activation",
      view: "src/views/Mail/Register.viewMail.ejs",
      data: { link: activationLink },
    });

    return data;
  } catch (error) {
    console.error("REGISTER ERROR:", error);
    throw error;
  }
};

export const onActiveAccount = async (payload) => {
  try {
    const updatedUser = await USER_REPOSITORY.activeAcount(payload);

    if (!updatedUser) {
      throw new Error(
        "This email is already activated or does not exist",
      );
    }

    return updatedUser;
  } catch (error) {
    console.error("ACTIVE ERROR:", error);
    throw error;
  }
};

export const onLogin = async (payload) => {
  try {
    const user = await USER_REPOSITORY.findByEmail(payload.email);

    if (!user) throw new Error("Account does not exist");

    if (!user.isActive) throw new Error("Account is not activated yet");

    if (user.isBanned) {
      if (user.unBannedAt && new Date(user.unBannedAt) <= new Date()) {
        await USER_REPOSITORY.updateById(
          user._id,
          {
            $set: {
              isBanned: false,
              banReason: "",
              unBannedAt: null,
              unBannedBy: "system_auto_unban",
              updatedAt: new Date(),
            }
          },
        );
        await REDIS.redisDel(`user_block:${user._id.toString()}`);
        user.isBanned = false;
      } else {
        const banError = new Error("This account has been banned");
        banError.statusCode = 403;
        banError.isBanned = true;
        banError.banDetails = {
          banReason: user.banReason || "Violation of Community Guidelines",
          bannedAt: user.bannedAt || null,
          unBannedAt: user.unBannedAt || null,
        };
        throw banError;
      }
    }

    const isPasswordValid = await bcrypt.compare(
      payload.password,
      user.password,
    );

    if (!isPasswordValid) {
      const error = new Error("Incorrect password");
      error.statusCode = 401;
      throw error;
    }

    const userFormat = {
      _id: user._id,
      fullname: user.fullname,
      username: user.username,
      email: user.email,
      role: user.role,
      avatar: user.avatar,
      isActive: user.isActive,
      warningAccount: user.warningAccount,
      warning: user.warning,
    }

    const data = {
      ...payload,
      ...userFormat,
    };

    return await handleDeviceSession(data);
  } catch (error) {
    console.error("LOGIN ERROR:", error);
    throw error;
  }
};

export const onLogOut = async (refreshToken) => {
  try {
    if (!refreshToken) {
      throw new Error("Session does not exist");
    }

    const session = await DEVICE_SESSION_REPOSITORY.findOne({
      refreshToken,
      revokedAt: null,
    });

    if (!session) {
      throw new Error(
        "Your session does not exist or has been logged out",
      );
    }

    const revokedAt = new Date();

    const dataLogOut = await DEVICE_SESSION_REPOSITORY.updateOne(
      { refreshToken },
      {
        revokedAt,
        updatedAt: revokedAt,
      },
    );

    disconnectUserSession(session.userId, session.sessionId);

    await REDIS.redisHDel(`user_sessions:${session.userId}`, session.sessionId);

    return dataLogOut;
  } catch (error) {
    console.error("LOGOUT: ", error);
    throw error;
  }
};

export const onForgotPassword = async (payload) => {
  try {
    const result = await USER_REPOSITORY.findByEmail(payload.email);

    if (!result) {
      throw new Error("Your account does not exist");
    }

    const expiredVerifyTokenAt = new Date(Date.now() + 15 * 60 * 1000);

    const verifyToken = jwt.sign(
      {
        id: result._id,
        email: result.email,
        type: "reset_password",
      },
      env.JWT_SECRET,
      { expiresIn: "15m" },
    );

    const link = `${process.env.HOST_NAME}/reset-password?token=${verifyToken}`;

    const dataEmail = {
      ...result,
      link,
    };

    await USER_REPOSITORY.updateById(
      result._id,
      {
        $set: {
          verifyToken,
          expiredVerifyTokenAt,
        }
      },
    );

    await sendMailQueue.add("send-mail-queue", {
      to: payload.email,
      title: "Password Reset Request",
      view: "src/views/Mail/RessetPassword.ejs",
      data: { dataEmail },
    });

    return true;
  } catch (error) {
    console.error("FORGOT: ", error);
    throw error;
  }
};

export const onResetPassword = async (payload) => {
  const isAccount = await USER_REPOSITORY.findByToken(payload.token);

  if (!isAccount) throw new Error("Your account does not exist");

  if (isAccount.expiredVerifyTokenAt < new Date())
    throw new Error("The password change deadline has passed.");

  USER_MODEL.validatePassword(payload.password);

  const saltRounds = 10;
  const hashedPassword = await bcrypt.hash(payload.password, saltRounds);

  const dataUpdate = {
    email: isAccount.email,
    password: hashedPassword,
    verifyToken: null,
    expiredVerifyTokenAt: null,
    updateAt: new Date()
  };

  const session = client.startSession()

  try {
    session.startTransaction()
    const data = await USER_REPOSITORY.updateById(
      isAccount._id,
      { $set: dataUpdate },
      { session }
    );

    await DEVICE_SESSION_REPOSITORY.updateMany(
      { userId: isAccount._id, revokedAt: null },
      { revokedAt: new Date() },
      { session }
    )

    await session.commitTransaction()

    await REDIS.redisDel(`user_sessions:${isAccount._id.toString()}`);

    emitBanUserEvent(isAccount._id.toString(), {
      message: "Your password has been changed. Please log in again!"
    });

    return data;
  } catch (error) {
    if (session.inTransaction()) {
      await session.abortTransaction();
    }
    throw error;
  } finally {
    await session.endSession();
  }
};

export const onRefreshToken = async (refreshToken) => {
  try {
    if (!refreshToken) throw new Error("Refresh token is required");

    const session = await DEVICE_SESSION_REPOSITORY.findOne({
      refreshToken,
      revokedAt: null,
    });

    if (!session) {
      // Hỗ trợ grace period ngắn (10s) khi nhiều tab gửi trùng refreshToken cũ cùng lúc
      try {
        const cachedGrace = await REDIS.redisGet(`refresh_grace:${refreshToken}`);
        if (cachedGrace) {
          const parsed = JSON.parse(cachedGrace);
          return {
            ...parsed,
            expiredAt: parsed.expiredAt ? new Date(parsed.expiredAt) : parsed.expiredAt,
          };
        }
      } catch (redisErr) {
        console.warn("Redis grace lookup error:", redisErr);
      }

      throw new Error("Login session does not exist");
    }

    if (new Date() > new Date(session.expiredAt)) {
      throw new Error("Login session has expired, please log in again");
    }

    const user = await USER_REPOSITORY.findById(session.userId);
    if (!user) throw new Error("Account does not exist");
    if (!user.isActive) throw new Error("Account is not activated yet");
    if (user.isBanned) throw new Error("Your account has been locked, please contact support");
    if (user.role !== role.CLIENT) throw new Error("Account not found. Please try again");

    const now = new Date();
    const expiredAt = new Date();
    expiredAt.setDate(expiredAt.getDate() + EXP_REFRESH_TOKEN);

    const newRefreshToken = randomBytes(64).toString("hex");
    const token = jwt.sign(
      { id: user._id, sessionId: session.sessionId },
      env.JWT_SECRET,
      { expiresIn: `${EXP_TOKEN}m` }
    );

    await DEVICE_SESSION_REPOSITORY.updateOne(
      { sessionId: session.sessionId },
      {
        refreshToken: newRefreshToken,
        expiredAt,
        lastSeenAt: now,
        updatedAt: now,
      }
    );

    try {
      await REDIS.redisHSet({
        key: `user_sessions:${session.userId.toString()}`,
        field: session.sessionId,
        value: JSON.stringify({ status: "active" }),
        ttl: EXP_TOKEN * 60,
      });

      await REDIS.redisSet({
        key: `refresh_grace:${refreshToken}`,
        value: JSON.stringify({
          token,
          refreshToken: newRefreshToken,
          expiredAt,
          sessionId: session.sessionId,
          data: user,
        }),
        ttl: 10,
      });
    } catch (redisErr) {
      console.warn("Redis refresh update warning:", redisErr);
    }

    return {
      token,
      refreshToken: newRefreshToken,
      expiredAt,
      sessionId: session.sessionId,
      data: user,
    };
  } catch (error) {
    console.log("REFRESH TOKEN ", error);
    throw error;
  }
};

export const onGetListSession = async ({ currentUserId, currentSessionId }) => {
  try {
    if (!currentUserId) return [];

    const sessions = await DEVICE_SESSION_REPOSITORY.findMany(
      {
        userId: currentUserId.toString(),
        revokedAt: null,
        expiredAt: { $gt: new Date() },
      },
      {
        sort: { lastSeenAt: -1 },
      }
    );

    const formattedSessions = sessions.map((session) => ({
      ...session,
      isCurrentSession: Boolean(currentSessionId && session.sessionId === currentSessionId),
    }));

    formattedSessions.sort((a, b) => (b.isCurrentSession ? 1 : 0) - (a.isCurrentSession ? 1 : 0));

    return formattedSessions;
  } catch (error) {
    throw error;
  }
};

export const onBanSession = async ({ sessionId, currentUserId, currentSessionId }) => {
  try {
    if (!sessionId) throw new Error("Session ID does not exist");

    if (currentSessionId && sessionId === currentSessionId) {
      throw new Error("Cannot revoke current login session!");
    }

    const session = await DEVICE_SESSION_REPOSITORY.findOne({
      sessionId,
      userId: currentUserId.toString(),
      revokedAt: null,
    });

    if (!session) {
      throw new Error("Your login session does not exist");
    }

    const dataUpdate = {
      revokedAt: new Date(),
      updatedAt: new Date(),
    };

    const data = await DEVICE_SESSION_REPOSITORY.updateOne(
      { sessionId },
      dataUpdate,
    );

    await REDIS.redisHDel(`user_sessions:${session.userId}`, session.sessionId);

    emitBanSessionEvent(currentUserId, sessionId, {
      message: "Your login session has been revoked",
    });

    return data;
  } catch (error) {
    console.error("BAN SESSION ERROR:", error);
    throw error;
  }
};

export const onBanAllOtherSessions = async ({ currentUserId, currentSessionId }) => {
  try {
    if (!currentUserId || !currentSessionId) {
      throw new Error("Invalid authentication info");
    }

    const otherSessions = await DEVICE_SESSION_REPOSITORY.findMany({
      userId: currentUserId.toString(),
      sessionId: { $ne: currentSessionId },
      revokedAt: null,
    });

    if (otherSessions.length === 0) {
      throw new Error('No other sessions to revoke');
    }

    await DEVICE_SESSION_REPOSITORY.updateMany(
      {
        userId: currentUserId.toString(),
        sessionId: { $ne: currentSessionId },
        revokedAt: null,
      },
      {
        revokedAt: new Date(),
        updatedAt: new Date(),
      }
    );

    const otherSessionIds = otherSessions.map((s) => s.sessionId);
    await REDIS.redisHDelMany(`user_sessions:${currentUserId}`, otherSessionIds);

    otherSessionIds.forEach((sid) => {
      emitBanSessionEvent(currentUserId, sid, {
        message: "All your other login sessions have been revoked",
      });
    });

    return otherSessions;
  } catch (error) {
    console.error("BAN ALL SESSIONS ERROR:", error);
    throw error;
  }
};
