import { Worker } from "bullmq";
import { CHAT_SERVICE } from "../service/client/chat.service.js";
import { redisQueueConnection } from "../config/redis.js";
import { createKeyedMutex } from "../helper/keyMutex.js";

const conversationMutex = createKeyedMutex();

export const sendMessageWorker = new Worker(
  "send-message-queue",
  async (job) => {
    const { message, files, conversationId, currentUserId } = job.data;

    try {
      //mutex kết hợp withTransaction (tránh retry khi fail) ép chạy tuần tự tránh conflict transaction
      return await conversationMutex.runExclusive(conversationId, () =>
        CHAT_SERVICE.processSendMessage({
          message,
          files: files || [],
          conversationId,
          currentUserId,
        })
      );
    } catch (error) {
      console.error("Error processing send message in worker:", error);
      throw error;
    }
  },
  {
    connection: redisQueueConnection,
    /// tăng concurency lên và xử lý lỗi conflict transaction
    concurrency: 1, // Concurrency 1 guarantees sequential execution to avoid MongoDB write conflicts on conversation updates
    stalledInterval: 300000, // Check for stalled jobs every 5 minutes (reduces Upstash requests)
    drainDelay: 60,          // Wait 60 seconds when queue is empty before polling again
  }
);

sendMessageWorker.on("completed", (job) => {
  console.log(`Send message job completed: ${job.id}`);
});

sendMessageWorker.on("failed", (job, error) => {
  console.error(`Send message job failed: ${job?.id}`, error.message);
});
