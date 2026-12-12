import { randomInt } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { WebSocketServer, WebSocket } from 'ws'

const codeAlphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
const roomCodeFormat = /^[2-9A-HJ-NP-Z]{6}$/
const files = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/controller.mjs': ['../setup/controller.mjs', 'text/javascript; charset=utf-8'],
  '/lobby.js': ['lobby.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
}
const assets = new Map(await Promise.all(Object.entries(files).map(async ([route, [name, type]]) => [
  route, { type, body: await readFile(new URL(`./public/${name}`, import.meta.url)) },
])))

export function createLobbyServer(allowedOrigins = []) {
  const rooms = new Map()
  const server = createServer((request, response) => {
    const asset = assets.get(request.url.split('?')[0])
    if (!asset || !['GET', 'HEAD'].includes(request.method)) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, {
      'Content-Type': asset.type,
      'Content-Length': asset.body.length,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    })
    response.end(request.method === 'HEAD' ? undefined : asset.body)
  })
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 196608 })

  server.on('upgrade', (request, socket, head) => {
    let origin
    try {
      origin = new URL(request.headers.origin)
    } catch {
      socket.destroy()
      return
    }
    if (request.url !== '/room' || !['http:', 'https:'].includes(origin.protocol) ||
        (origin.host !== request.headers.host && !allowedOrigins.includes(origin.origin)) || sockets.clients.size >= 512) {
      socket.destroy()
      return
    }
    sockets.handleUpgrade(request, socket, head, client => sockets.emit('connection', client))
  })

  function send(client, message) {
    if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(message))
  }

  function update(room) {
    for (const [client, player] of room.players) {
      send(client, {
        type: 'room',
        code: room.code,
        nickname: player,
        players: [...room.players.values()],
        ready: [...room.ready],
      })
    }
  }

  sockets.on('connection', client => {
    let room
    let nextAction = 0
    let signalWindow = 0, signals = 0
    client.alive = true
    client.on('pong', () => { client.alive = true })
    client.on('error', () => client.terminate())

    function leave() {
      if (!room) return
      room.relay = false
      room.ready.clear()
      room.players.delete(client)
      if (room.players.size) update(room)
      else rooms.delete(room.code)
      room = undefined
    }

    function fail(message) {
      send(client, { type: 'error', message })
    }

    client.on('close', leave)
    client.on('message', (raw, binary) => {
      if (binary) {
        if (!room?.relay || room.ready.size !== 2) return
        const [host, guest] = room.players.keys()
        if (client !== host || guest.bufferedAmount > 196608 || raw[0] !== 255 || raw[1] !== 216) return
        const now = Date.now()
        if (now < room.nextFrame) return
        room.nextFrame = now + 30
        guest.send(raw, { binary: true })
        return
      }
      if (raw.length > 32768) return client.close(1009)
      let request
      try {
        request = JSON.parse(raw.toString())
      } catch {
        return fail('Не вдалося прочитати запит.')
      }
      if (request?.type === 'leave') {
        leave()
        send(client, { type: 'left' })
        return
      }
      if (request?.type === 'pad') {
        if (!room?.relay || room.ready.size !== 2 || typeof request.data !== 'string' || request.data.length > 80) return
        const [host, guest] = room.players.keys()
        if (client === guest && host.bufferedAmount < 4096) send(host, { type: 'pad', data: request.data })
        return
      }
      if (request?.type === 'signal') {
        if (room?.ready.size !== 2) return fail('Потрібна готовність обох гравців.')
        const now = Date.now()
        if (now >= signalWindow) { signalWindow = now + 10000; signals = 0 }
        if (++signals > 96) return client.close(1008)
        const [host, guest] = room.players.keys()
        const { kind, data } = request
        if ((kind !== 'stop' && kind !== 'ice' && !(client === host ? ['offer', 'relay'].includes(kind) : kind === 'answer')) ||
            typeof data !== 'string' || (kind === 'ice' && data.length > 2048))
          return fail('Некоректний запит WebRTC.')
        if (kind === 'relay') { room.relay = true; room.nextFrame = 0 }
        if (kind === 'stop' || kind === 'offer') room.relay = false
        send(client === host ? guest : host, { type: 'signal', kind, data })
        return
      }
      if (request?.type === 'ready') {
        if (room?.players.size !== 2 || typeof request.ready !== 'boolean')
          return fail('Потрібні двоє гравців.')
        const name = room.players.get(client)
        if (request.ready) room.ready.add(name)
        else { room.ready.delete(name); room.relay = false }
        update(room)
        return
      }
      if (!['create', 'join'].includes(request?.type) || room) {
        return fail('Спочатку вийди з поточної кімнати або вибери дію.')
      }
      const now = Date.now()
      if (now < nextAction) return fail('Зачекай секунду й спробуй ще раз.')
      nextAction = now + 600

      const nickname = typeof request.nickname === 'string' ? request.nickname.trim().normalize('NFC') : ''
      if (!nickname || [...nickname].length > 24 || /[\p{C}]/u.test(nickname)) {
        return fail('Введи нік від 1 до 24 символів.')
      }
      if (request.type === 'create') {
        let code
        do {
          code = Array.from({ length: 6 }, () => codeAlphabet[randomInt(codeAlphabet.length)]).join('')
        } while (rooms.has(code))
        room = { code, players: new Map(), ready: new Set() }
        rooms.set(code, room)
      } else {
        const code = typeof request.code === 'string' ? request.code.trim().toUpperCase() : ''
        const target = roomCodeFormat.test(code) ? rooms.get(code) : undefined
        if (!target) return fail('Кімнату не знайдено. Перевір код.')
        if (target.players.size >= 2) return fail('У кімнаті вже двоє.')
        if ([...target.players.values()].some(name => name.toLowerCase() === nickname.toLowerCase())) {
          return fail('Цей нік уже зайнятий у кімнаті.')
        }
        room = target
      }
      room.players.set(client, nickname)
      update(room)
    })
  })

  const heartbeat = setInterval(() => {
    for (const client of sockets.clients) {
      if (!client.alive) {
        client.terminate()
        continue
      }
      client.alive = false
      client.ping()
    }
  }, 30_000).unref()

  server.on('close', () => {
    clearInterval(heartbeat)
    for (const client of sockets.clients) client.terminate()
    sockets.close()
  })
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 8080)
  createLobbyServer((process.env.LOBBY_ORIGINS ?? '').split(',')).listen(port, process.env.HOST ?? '0.0.0.0', () => {
    console.log(`Web lobby listening on port ${port}`)
  })
}
