import { connectDB } from "../config/database.js";
import "../config/env.js";

const startWorkers = async () => {
  try {
    await connectDB();

    console.log("Worker connected to database");

    await import("./shareMessageWorker.js");
    await import("./getLinkPeviewWorker.js");
    await import("./sendMessageWorker.js");
    await import("./sendMailWorker.js");
    await import("./speedToTextWorker.js");

    console.log("BullMQ workers started");
  } catch (error) {
    console.error("Failed to start workers:", error);
    process.exit(1);
  }
};

startWorkers();