import { Server } from "socket.io";
import http from "http";
import express from "express";
import { socketMiddleware } from "../middleware/socketMiddleware.js";
import { registerAuthSocket } from "./handlers/auth.socket.js";
import { registerMessageSocket, registerTypingMessageSocket } from "./handlers/messages.socket.js";
import { registerCallSocket } from "./handlers/call.socket.js";

const app = express();
app.use(express.json());

const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: [
      'http://localhost:5173',
      'http://127.0.0.1:5173',
      'https://visionnary.site',
      'http://chat-app.test',
    ],
    credentials: true,
  },
  transports: ["polling", "websocket"],
  pingInterval: 10000,
  pingTimeout: 10000,
});

io.engine.on("connection_error", (err) => {
  console.error("Socket connection failed:", {
    code: err.code,
    message: err.message,
    context: err.context,
  });
});

io.use(socketMiddleware);

io.on("connection", async (socket) => {
  console.log(
    `User connected: ${socket.user?.fullname} (session: ${socket.sessionId})`
  )

  socket.on("error", (err) => {
    console.error(`Socket runtime error (session: ${socket.sessionId}):`, err);
  });

  await registerAuthSocket(io, socket);
  registerMessageSocket(io, socket);
  registerTypingMessageSocket(io, socket);
  registerCallSocket(io, socket);
});

export { io, app, server };