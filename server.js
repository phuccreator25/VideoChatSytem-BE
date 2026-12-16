import { connectDB } from './src/config/database.js'
import cors from 'cors'
import dotenv from 'dotenv'
import cookieParser from 'cookie-parser'

import userRouter from './src/routes/client/user.route.js'
import invitationRouter from './src/routes/client/invitation.route.js'
import contactRouter from './src/routes/client/contacts.route.js'
import blockRouter from './src/routes/client/block.route.js'
import conversationRouter from './src/routes/client/conversation.route.js'

import { arjectProtection } from './src/middleware/arject.middleware.js'
import { app, server } from './src/sockets/socket.js'
import chatRouter from './src/routes/client/chat.route.js'
import { USER_REPOSITORY } from './src/repository/user.repository.js'
import callRouter from './src/routes/client/call.route.js'
import env from './src/config/env.js'
import uploadRouter from './src/routes/client/upload.route.js'
import backgroundRouter from './src/routes/client/background.route.js'
import userAdminRoutes from './src/routes/admin/userAdmin.route.js'
import adminAuthRoutes from './src/routes/admin/adminAuth.route.js'
import profileAdminRoutes from './src/routes/admin/profileAdmin.route.js'
import callAdminRoutes from './src/routes/admin/callAdmin.route.js'
import ticketRoutes from './src/routes/client/ticket.route.js'
import reportAdminRoutes from './src/routes/admin/reportAdmin.route.js'
import dashboardAdminRoutes from './src/routes/admin/dashboardAdmin.route.js'
import backgroundAdminRoutes from './src/routes/admin/backgroundAdmin.route.js'
import { createDatabaseIndexes } from './src/config/initIndexes.js'

dotenv.config()

const SERVER = async () => {
  await connectDB()
  await createDatabaseIndexes()

  //server restart thì chuyển toàn bộ sang offline tránh online ảo
  await USER_REPOSITORY.updateMany(
    { isOnline: true },
    {
      isOnline: false,
      lastSeenAt: new Date(),
      updatedAt: new Date(),
    }
  );

  app.use(cors({
    origin: [
      'http://localhost:5173',
      'http://127.0.0.1:5173',
      'http://localhost:30081',
      'http://127.0.0.1:30081',
      'https://visionnary.site',
      'http://chat-app.test'
    ],
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    credentials: true
  }));

  app.use(cookieParser());

  //check health of server
  app.get('/health', (req, res) => {
    res.status(200).send('OK');
  });

  app.use(arjectProtection);


  app.use('/api', userRouter)
  app.use('/api', invitationRouter)
  app.use('/api', contactRouter)
  app.use('/api', blockRouter)
  app.use('/api', conversationRouter)
  app.use('/api', chatRouter)
  app.use('/api', callRouter)
  app.use('/api', uploadRouter)
  app.use('/api', backgroundRouter)
  app.use('/api', ticketRoutes)

  //admin routes
  app.use('/api', userAdminRoutes)
  app.use('/api', adminAuthRoutes)
  app.use('/api', profileAdminRoutes)
  app.use('/api', callAdminRoutes)
  app.use('/api', reportAdminRoutes)
  app.use('/api', dashboardAdminRoutes)
  app.use('/api', backgroundAdminRoutes)

  app.use((err, req, res, next) => {
    const statusCode = err.statusCode || 500

    return res.status(statusCode).json({
      message: err.message || 'An error occurred please try again',
      ...(err.isBanned && {
        isBanned: true,
        banDetails: err.banDetails || null
      }),
      ...(err.data && { data: err.data })
    })
  })

  try {
    await import('./src/workers/shareMessageWorker.js')
    await import('./src/workers/getLinkPeviewWorker.js')
    await import('./src/workers/sendMessageWorker.js')
    await import('./src/workers/speedToTextWorker.js')
    await import('./src/workers/sendMailWorker.js')
    console.log('Worker run successfully')
  } catch (error) {
    console.error('Failed worker:', error)
  }

  const Port = Number(env.PORT) || 5000 || 8080

  server.listen(Port, () => {
    console.log(`Server is running on port ${Port}`)
  })
}

SERVER()
