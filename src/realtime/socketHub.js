/**
 * Socket.IO hub scoped by business / branch rooms.
 */

import { Server } from 'socket.io'

/**
 * @param {import('http').Server} httpServer
 */
export function createSocketHub(httpServer) {
  const io = new Server(httpServer, {
    cors: { origin: true, credentials: true },
    path: '/socket.io',
  })

  io.on('connection', (socket) => {
    socket.on('whatsapp:subscribe', (payload = {}) => {
      const businessId = String(payload.businessId || '').trim()
      const branchId = String(payload.branchId || '').trim()
      // Lab auth is soft: require explicit businessId; never accept "all tenants".
      if (!businessId) {
        socket.emit('whatsapp:error', { error: 'businessId required' })
        return
      }
      socket.join(`business:${businessId}`)
      if (branchId) socket.join(`branch:${branchId}`)
      socket.data.businessId = businessId
      socket.data.branchId = branchId || null
      socket.emit('whatsapp:subscribed', { businessId, branchId: branchId || null })
    })
  })

  /**
   * @param {object} event
   */
  function publish(event) {
    const businessId = event?.businessId
    if (!businessId) return
    io.to(`business:${businessId}`).emit('whatsapp:event', event)
    if (event.branchId) {
      io.to(`branch:${event.branchId}`).emit('whatsapp:event', event)
    }
  }

  return { io, publish }
}
