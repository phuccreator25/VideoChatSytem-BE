import { CALL_REPOSITORY } from '../../repository/call.repository.js';
import { callEndReasons, callStatuses, participantRoles, participantStatuses, TURN_CACHE_KEY, TURN_CACHE_TTL, vectorStatus } from '../../data/call.data.js';
import { ObjectId } from 'mongodb';
import { emitAcceptCall, emitCallEnd } from '../../sockets/emitters/call.emiter.js';
import { endCallSession, isUserOnline, removeSharingScreen, clearCallTimer, removePendingOffer } from '../../sockets/socketStore.js';
import { messageTypes } from '../../data/message.data.js';
import { MESSAGE_DELIVERY_REPOSITORY } from '../../repository/messageDeliveries.repository.js';
import { MESSAGE_REPOSITORY } from '../../repository/message.repository.js';
import { client } from '../../config/database.js';
import { emitNewMessages } from '../../sockets/emitters/messages.emitter.js';
import axios from 'axios';
import env from '../../config/env.js';
import { GEMINI_SERVICE } from './AI/gemini.service.js';
import { onIngestionDataCall } from '../../n8n/ingestionDataCall.js';
import { BLOCK_REPOSITORY } from '../../repository/block.repository.js';
import { REDIS } from '../../cache/redis.js';
import { CHATBOT_LOG_REPOSITORY } from '../../repository/chatbotLog.repository.js';

const onGetTurnCredentials = async () => {
    try {
        try {
            const cachedCredentials = await REDIS.redisGet(TURN_CACHE_KEY);
            if (cachedCredentials) {
                return {
                    success: true,
                    iceServers: JSON.parse(cachedCredentials)
                };
            }
        } catch (redisError) {
            console.warn("Redis cache read error for TURN credentials:", redisError);
        }

        const response = await axios.post(
            `https://rtc.live.cloudflare.com/v1/turn/keys/${env.CLOUDFLARE_TURN_KEY_ID}/credentials/generate`,
            { ttl: 86400 }, // 24 giờ
            {
                headers: {
                    Authorization: `Bearer ${env.CLOUDFLARE_TURN_API_TOKEN}`,
                    'Content-Type': 'application/json'
                },
                timeout: 5000
            }
        );
        const iceServers = response.data?.iceServers;

        console.log('iceServer: ', iceServers);


        if (iceServers && Array.isArray(iceServers) && iceServers.length > 0) {
            try {
                await REDIS.redisSet({
                    key: TURN_CACHE_KEY,
                    value: JSON.stringify(iceServers),
                    ttl: TURN_CACHE_TTL
                });
            } catch (redisSetError) {
                console.warn("Redis cache write error for TURN credentials:", redisSetError);
            }
        }

        return {
            success: true,
            iceServers
        };
    } catch (error) {
        console.error("Lỗi khi lấy thông tin TURN từ Metered:", error);
        return {
            success: true,
            iceServers: [{ urls: "stun:stun.l.google.com:19302" }] // stun free 
        };
    }
};

const onMakeCall = async ({ data }) => {
    const { conversationId, callerId, calleeId, offer, type } = data;

    const blockStatus = await BLOCK_REPOSITORY.findBlockStatusBetweenUsers(callerId, calleeId);

    if (blockStatus.isBlockedByMe || blockStatus.isBlockedMe) {
        throw new Error("You can't make a call to a blocked user");
    }

    if (!callerId || !calleeId || !offer) {
        return {
            success: false,
            message: "Missing callerId or calleeId or offer",
        };
    }

    //Nếu có cuộc gọi đang diễn ra thì không cho gọi
    const activeCall = await CALL_REPOSITORY.findOne({
        status: { $in: [callStatuses.ACTIVE, callStatuses.RINGING] },
        "participants.userId": calleeId.toString(),
    });

    if (activeCall) {
        throw new Error("User is already in a call");
    }

    //Triển khai sẽ nhận Array userid khi groupCall
    const newCallData = {
        conversationId,
        type,
        status: callStatuses.RINGING,
        startedAt: new Date(),
        endedAt: null,
        participants: [
            {
                userId: callerId,
                role: participantRoles.CALLER,
                joinStatus: participantStatuses.ACCEPTED,
                joinedAt: new Date(),
            },
            {
                userId: calleeId,
                role: participantRoles.CALLEE,
                joinStatus: participantStatuses.PENDING,
                joinedAt: null,
            },
        ],
    }

    const newCall = await CALL_REPOSITORY.createOne(newCallData)

    return newCall;
}

const ACTIVE_STATUSES = [callStatuses.RINGING, callStatuses.ACTIVE];
const ALLOWED_REASONS = new Set([
    callEndReasons.NORMAL,
    callEndReasons.NETWORK_LOST,
    callEndReasons.TIMEOUT,
    callStatuses.REJECTED,
    callStatuses.CANCELLED,
    callStatuses.MISSED,
]);

const isGone = (p) =>
    p.leftAt != null ||
    p.joinStatus === participantStatuses.REJECTED ||
    p.joinStatus === participantStatuses.MISSED;

export function resolveEnd({ call, currentUserId, reason, now }) {
    const participants = call.participants.map((p) => ({ ...p }));
    const currentUser = participants.find((p) => String(p.userId) === currentUserId);
    if (!currentUser) throw new Error('Current user is not a participant in this call');

    // check xem user đã rời call chưa
    if (isGone(currentUser)) return { finish: true };

    if (currentUser.joinStatus === participantStatuses.PENDING) {
        currentUser.joinStatus = participantStatuses.REJECTED;
    } else if (currentUser.joinStatus === participantStatuses.ACCEPTED) {
        currentUser.leftAt = now;
    }

    const remainUsers = participants.filter((p) => !isGone(p));
    if (remainUsers.length > 1) {
        return { finish: false, shouldClose: false, participants, status: call.status };
    }

    // tắt call
    const hasJoined = participants.some(
        (p) =>
            p.role === participantRoles.CALLEE &&
            (p.joinStatus === participantStatuses.ACCEPTED || p.joinedAt != null)
    );

    let logStatus;
    let dbEndReason;
    let socketReason;
    const caller = participants.find((p) => p.role === participantRoles.CALLER);
    const isCallerEnd = caller && String(caller.userId) === currentUserId;

    if (hasJoined) {
        logStatus = callStatuses.COMPLETED;
        dbEndReason =
            reason === callEndReasons.NETWORK_LOST
                ? callEndReasons.NETWORK_LOST
                : callEndReasons.NORMAL;
        socketReason = reason ?? null;
    } else {
        //0 ai join
        if (reason === callEndReasons.TIMEOUT || reason === callStatuses.MISSED) {
            logStatus = callStatuses.MISSED;
            dbEndReason = callEndReasons.TIMEOUT;
            socketReason = callEndReasons.TIMEOUT;
        } else if (reason === callEndReasons.NETWORK_LOST) {
            logStatus = callStatuses.CANCELLED;
            dbEndReason = callEndReasons.NETWORK_LOST;
            socketReason = callEndReasons.NETWORK_LOST;
        } else if (isCallerEnd) {
            logStatus = callStatuses.CANCELLED;
            dbEndReason = callEndReasons.NORMAL;
            socketReason = callStatuses.CANCELLED;
        } else if (currentUser.role === participantRoles.CALLEE) {
            logStatus = callStatuses.REJECTED;
            dbEndReason = callEndReasons.NORMAL;
            socketReason = callStatuses.REJECTED;
        } else {
            logStatus = callStatuses.MISSED;
            dbEndReason = callEndReasons.TIMEOUT;
            socketReason = callStatuses.MISSED;
        }
    }

    // cập nhật lại call cuối cùng
    participants.forEach((p) => {
        if (p.joinStatus === participantStatuses.ACCEPTED && p.leftAt == null) p.leftAt = now;
        if (p.joinStatus === participantStatuses.PENDING) p.joinStatus = participantStatuses.MISSED;
    });

    return {
        finish: false,
        shouldClose: true,
        participants,
        status: logStatus,
        callerId: caller ? caller.userId : participants[0]?.userId,
        isCallerEnd,
        dbEndReason,
        socketReason,
    };
}

const onEndCall = async ({ callId, currentUserId, reason = null }) => {
    if (!callId || typeof callId !== 'string') {
        throw new Error(`Invalid callId: ${JSON.stringify(callId)}`);
    }
    if (!currentUserId) throw new Error('Invalid user credentials');

    let finalReason = reason;
    if (finalReason != null && !ALLOWED_REASONS.has(finalReason)) { // Không đúng reason thì dừng 
        finalReason = null;
    }

    const _id = new ObjectId(callId);
    const session = client.startSession();

    try {
        const result = await session.withTransaction(
            async () => {
                const call = await CALL_REPOSITORY.findOne({ _id }, session);
                if (!call) throw new Error('Call not found');
                if (!ACTIVE_STATUSES.includes(call.status)) return { finish: true, call };

                const now = new Date();
                const dataResolves = resolveEnd({ call, currentUserId, reason: finalReason, now });
                if (dataResolves.finish) return { finish: true, call };

                const hasTranscript = Array.isArray(call.transcript) && call.transcript.length > 0;
                const isCompleted = dataResolves.status === callStatuses.COMPLETED;
                const isAlreadyVector = call.isVectorStatus === vectorStatus.COMPLETED || call.isVectorStatus === vectorStatus.PENDING;
                const shouldTriggerRagWebhook = dataResolves.shouldClose && isCompleted && hasTranscript && !isAlreadyVector;
                const durationSec =
                    dataResolves.shouldClose && isCompleted && call.startedAt
                        ? Math.max(0, Math.floor((now - call.startedAt) / 1000))
                        : 0;

                const $set = {
                    participants: dataResolves.participants,
                    status: dataResolves.status,
                    updatedAt: now,
                };

                if (dataResolves.shouldClose) {
                    $set.endedAt = now;
                    $set.duration = durationSec;
                    $set.endReason = dataResolves.dbEndReason;
                    $set.isVectorStatus = shouldTriggerRagWebhook ? vectorStatus.PENDING : vectorStatus.FAILED;
                }

                const updateCall = await CALL_REPOSITORY.updateOne(
                    { _id, status: { $in: ACTIVE_STATUSES } },
                    { $set },
                    session
                );
                if (updateCall.matchedCount === 0) return { finish: true, call };

                let createdCallMessage = null;
                if (dataResolves.shouldClose) {
                    createdCallMessage = await MESSAGE_REPOSITORY.createOne(
                        {
                            conversationId: call.conversationId,
                            senderId: dataResolves.callerId,
                            messageType: messageTypes.CALL,
                            type: 'call',
                            callInfo: {
                                callId,
                                callType: call.type,
                                status: dataResolves.status,
                                duration: durationSec,
                                hasTranscript,
                            },
                            content: `${call.type === 'video' ? 'Video call' : 'Voice call'} ${dataResolves.status}`,
                            status: 'sent',
                            createdAt: now,
                        },
                        session
                    );

                    const otherParticipants = dataResolves.participants.filter(
                        (p) => String(p.userId) !== String(dataResolves.callerId)
                    );

                    for (const recipient of otherParticipants) {
                        await MESSAGE_DELIVERY_REPOSITORY.createOne(
                            {
                                messageId: createdCallMessage._id.toString(),
                                userId: recipient.userId,
                                deliveredAt: isUserOnline(recipient.userId) ? now : null,
                                conversationId: call.conversationId,
                                readAt: null,
                                createdAt: now,
                                updatedAt: now,
                            },
                            session
                        );
                    }
                }

                return {
                    finish: false,
                    call,
                    createdCallMessage,
                    dataResolves,
                    shouldTriggerRagWebhook,
                    updatedCall: { ...call, ...$set },
                };
            },
            { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } }
        );

        if (result.finish) return result.call;

        const { call, dataResolves, createdCallMessage, shouldTriggerRagWebhook, updatedCall } = result;

        if (dataResolves.shouldClose) {
            endCallSession(call.conversationId);
            removeSharingScreen(callId);
            clearCallTimer(callId);
            dataResolves.participants.forEach((p) => removePendingOffer(p.userId));
        }

        // Phát tín hiệu kết thúc cuộc gọi ngay lập tức để phía còn lại không bị treo
        dataResolves.participants.forEach((p) => {
            try {
                emitCallEnd(p.userId, {
                    callId,
                    userIdWhoLeft: currentUserId,
                    shouldCloseUI: dataResolves.shouldClose,
                    updatedCall,
                    reason: dataResolves.shouldClose ? dataResolves.socketReason : null,
                });
            } catch (emitErr) {
                console.error('emitCallEnd failed for participant:', p.userId, emitErr);
            }
        });

        try {
            if (dataResolves.shouldClose && createdCallMessage) {
                const messageCreated = await MESSAGE_REPOSITORY.findMessageAfterSend(createdCallMessage._id);
                dataResolves.participants.forEach((p) => {
                    emitNewMessages(p.userId, messageCreated);
                });
            }
        } catch (msgErr) {
            console.error('onEndCall emitNewMessages failed:', msgErr);
        }

        try {
            if (shouldTriggerRagWebhook) {
                await onIngestionDataCall({ callId }); // update transcript lên DB
            }
        } catch (ragErr) {
            console.error('onEndCall onIngestionDataCall failed:', ragErr);
        }

        return updatedCall;
    } finally {
        await session.endSession();
    }
};

const onAcceptCall = async ({ callId, currentUserId }) => {
    try {
        if (!callId || typeof callId !== 'string' || !/^[0-9a-fA-F]{24}$/.test(callId)) {
            throw new Error(`Invalid callId: ${JSON.stringify(callId)}. Must be a 24-character hex string.`);
        }

        const call = await CALL_REPOSITORY.findOne({
            _id: new ObjectId(callId)
        });

        if (!call) {
            throw new Error("Call not found");
        }

        if (call.status !== callStatuses.RINGING) {
            throw new Error("Call is not ringing");
        }

        const currentParticipant = call.participants.find(
            (p) => p.userId.toString() === currentUserId.toString()
        );

        if (!currentParticipant) {
            throw new Error("Current user is not a participant in this call");
        }

        if (currentParticipant.joinStatus !== participantStatuses.PENDING) {
            throw new Error("Current user is not a participant in this call");
        }

        currentParticipant.joinStatus = participantStatuses.ACCEPTED;
        currentParticipant.joinedAt = new Date();

        const updateResult = await CALL_REPOSITORY.updateOne(
            { _id: new ObjectId(callId), status: callStatuses.RINGING },
            { $set: { participants: call.participants, status: callStatuses.ACTIVE, updatedAt: new Date() } }
        );

        if (updateResult.matchedCount === 0) {
            throw new Error("Call is end or status is not ringing");
        }

        const finalCallData = await CALL_REPOSITORY.findOne({ _id: new ObjectId(callId) });

        // Clear pending call timers & offers when call is accepted
        clearCallTimer(callId);
        removePendingOffer(currentUserId);

        // 6. Phát sự kiện socket cho tất cả các bên tham gia để đồng bộ UI
        call.participants.forEach((participant) => {
            emitAcceptCall(participant.userId, {
                callId: callId,
                updatedCall: finalCallData,
                userIdWhoAccepted: currentUserId,
            });
        });

        return finalCallData;
    } catch (error) {
        throw error;
    }
};

const onSpeedToTextCall = async ({ callId, transcript, currentUserId }) => {
    try {
        if (!callId || typeof callId !== 'string' || !/^[0-9a-fA-F]{24}$/.test(callId)) {
            throw new Error(`Invalid callId: ${JSON.stringify(callId)}`);
        }

        if (!transcript) return false;

        const transcriptArray = Array.isArray(transcript) ? transcript : [transcript];
        if (transcriptArray.length === 0) return false;

        const call = await CALL_REPOSITORY.findOne({ _id: new ObjectId(callId) });
        if (!call) {
            throw new Error(`Call not found with ID: ${callId}`);
        }

        let updateOperation;

        if (!Array.isArray(call.transcript)) {
            updateOperation = {
                $set: {
                    transcript: transcriptArray,
                    updatedAt: new Date()
                }
            };
        } else {
            updateOperation = {
                $push: { transcript: { $each: transcriptArray } },
                $set: { updatedAt: new Date() }
            };
        }

        const result = await CALL_REPOSITORY.updateOne(
            {
                _id: new ObjectId(callId),
                "participants.userId": currentUserId.toString()
            },
            updateOperation
        );

        if (result.matchedCount === 0) {
            throw new Error(`User ${currentUserId} is not a participant in call ${callId}`);
        }

        return true;

    } catch (error) {
        console.error("Error in onSpeedToTextCall:", error);
        throw error;
    }
};

const onGenerateCallAISummary = async ({ callId, currentUserId }) => {
    const session = client.startSession();

    try {
        if (!callId || typeof callId !== 'string' || !/^[0-9a-fA-F]{24}$/.test(callId)) {
            throw new Error(`Invalid callId: ${JSON.stringify(callId)}. Must be a 24-character hex string.`);
        }

        const call = await CALL_REPOSITORY.findOne({ _id: new ObjectId(callId) });
        if (!call) {
            throw new Error("Call not found");
        }

        if (
            !currentUserId ||
            !call.participants?.some((p) => String(p.userId) === String(currentUserId))
        ) {
            throw new Error("You are not a participant of this call");
        }

        if (!Array.isArray(call.transcript) || call.transcript.length === 0) {
            throw new Error("Call has no transcript data to summarize.");
        }

        // Call modularized independent AI service
        const aiSummary = await GEMINI_SERVICE.generateCallSummary(call.transcript);

        await session.startTransaction();
        // khong dùng promise vì mongo khong hỗ trợ run song song session
        await MESSAGE_REPOSITORY.updateOne(
            { 'callInfo.callId': callId },
            { $set: { 'callInfo.aiSummary': aiSummary } },
            session
        )

        await CALL_REPOSITORY.updateOne(
            { _id: new ObjectId(callId) },
            {
                $set: {
                    aiSummary: aiSummary,
                    updatedAt: new Date()
                }
            },
            session
        )

        await session.commitTransaction();
        return aiSummary;

    } catch (error) {
        if (session.inTransaction()) {
            await session.abortTransaction();
        }
        if (error?.response?.status === 429) {
            throw new Error("Gemini AI is temporarily rate-limited. Please try again later!");
        }
        console.error("Lỗi trong onGenerateCallAISummary:", error?.response?.data || error.message);
        throw error;
    } finally {
        if (session) {
            await session.endSession();
        }
    }
};

const onUpdateVectorStatus = async ({ callId, status }) => {
    try {
        const call = await CALL_REPOSITORY.findOne({ _id: new ObjectId(callId) });
        if (!call) {
            throw new Error("Call not found");
        }

        await CALL_REPOSITORY.updateOne(
            { _id: new ObjectId(callId) },
            {
                $set: {
                    isVectorStatus: status,
                    updatedAt: new Date()
                }
            },
        );

        return true;
    } catch (error) {
        console.error("Lỗi trong onUpdateVectorStatus:", error?.response?.data || error.message);
        throw error;
    }
}

const onGetPendingVectorCalls = async () => {
    try {
        const now = new Date();
        const fifteenMinsAgo = new Date(now.getTime() - 15 * 60 * 1000);

        await CALL_REPOSITORY.updateMany(
            {
                isVectorStatus: vectorStatus.PENDING,
                retryCount: { $gte: 3 }
            },
            {
                $set: { isVectorStatus: vectorStatus.FAILED }
            }
        );

        const calls = await CALL_REPOSITORY.findMany({
            isVectorStatus: vectorStatus.PENDING,
            updatedAt: { $lt: fifteenMinsAgo },
            retryCount: { $lt: 3 }
        });

        if (calls.length > 0) {
            const pendingCallIds = calls.map(call => call._id);

            await CALL_REPOSITORY.updateMany(
                { _id: { $in: pendingCallIds } },
                {
                    $inc: { retryCount: 1 },
                    $set: { updatedAt: now }
                }
            );
        }

        return calls
    } catch (error) {
        console.error("Lỗi trong onGetPendingVectorCalls:", error?.response?.data || error.message);
        throw error;
    }
};

const onQueryChat = async ({ question, userId }) => {
    try {
        if (!question || !userId) throw new Error("Missing question or userId");

        const response = await axios.post(env.URL_QUERY_CALL, { question, userId });
        const rawData = response.data;

        let outputText = "";
        if (typeof rawData === 'string') {
            outputText = rawData;
        } else if (Array.isArray(rawData) && rawData.length > 0) {
            outputText = rawData[0]?.output;
        } else if (typeof rawData === 'object' && rawData !== null) {
            outputText = rawData.output;
        }

        //Format 
        if (typeof outputText === 'string') {
            outputText = outputText
                .replace(/([^\n])\s*\*\s+\*\*/g, '$1\n* **')
                .replace(/([^\n])\s*-\s+\*\*/g, '$1\n- **');
        }

        CHATBOT_LOG_REPOSITORY.createOne({
            userId: String(userId),
            question: String(question),
            status: "success",
        }).catch((err) => console.error("Log chatbot query failed:", err));

        return outputText || "No response received from AI.";

    } catch (error) {
        if (question && userId) {
            CHATBOT_LOG_REPOSITORY.createOne({
                userId: String(userId),
                question: String(question),
                status: "failed",
            }).catch((err) => console.error("Log failed chatbot query failed:", err));
        }
        console.error("Lỗi trong onQueryChat Service:", error?.response?.data || error.message);
        throw error;
    }
}

export const CALL_SERVICE = {
    onGetTurnCredentials,
    onMakeCall,
    onEndCall,
    onAcceptCall,
    onSpeedToTextCall,
    onGenerateCallAISummary,
    onUpdateVectorStatus,
    onGetPendingVectorCalls,
    onQueryChat
};