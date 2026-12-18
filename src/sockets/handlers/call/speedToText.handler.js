import { speedToTextQueue } from "../../../queues/uploadFileQueue.js";

export const handleSpeedToText = async (io, socket, data) => {
    try {
        const { callId, speakerName, text, timestamp } = data;
        const currentUserId = socket.userId;

        if (!callId || !text || !timestamp) {
            console.warn('[Speech-to-Text] Dữ liệu không đủ:', data);
            return;
        }

        const transcriptItem = {
            speakerName: speakerName || 'User', // Fallback nếu không có tên người nói
            text: text.trim(),
            timestamp
        };

        await speedToTextQueue.add('process-speed-to-text', {
            callId,
            transcript: transcriptItem,
            currentUserId
        });

    } catch (error) {
        console.error('[Speech-to-Text] Unexpected Error:', error);
        socket.emit("call:speed-to-text:error", {
            message: error.message || "Speech-to-text failed",
        });
    }
};