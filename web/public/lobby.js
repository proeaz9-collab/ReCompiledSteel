import { attachController } from './controller.mjs'
const endpoint = document.querySelector('#endpoint')
const ready = document.querySelector('#ready')
let isReady = false
let paired = false
const form = document.querySelector('#entry')
const nickname = document.querySelector('#nickname')
const roomCode = document.querySelector('#room-code')
const room = document.querySelector('#room')
const invite = document.querySelector('#invite')
const players = document.querySelector('#players')
const status = document.querySelector('#status')
const join = document.querySelector('#join')
const create = document.querySelector('#create')
const leave = document.querySelector('#leave')
const codeFormat = /^[2-9A-HJ-NP-Z]{6}$/
let socket
let pending = false

function message(text) {
  status.textContent = text
}

function updateActions() {
  join.disabled = pending || !codeFormat.test(roomCode.value)
  create.disabled = pending
  leave.disabled = pending
  ready.disabled = pending || !paired
}

const invitedCode = new URL(location.href).searchParams.get('room')?.toUpperCase()
if (invitedCode && codeFormat.test(invitedCode)) {
  roomCode.value = invitedCode
  message('Введи нік і натисни «Приєднатися».')
}
roomCode.addEventListener('input', () => {
  roomCode.value = roomCode.value.toUpperCase()
  updateActions()
})
updateActions()

function showEntry() {
  resetMatch()
  form.hidden = false
  room.hidden = true
  paired = false
  if (endpoint) endpoint.disabled = false
  nickname.focus()
}

function showRoom(result) {
  updateMatch(result)
  form.hidden = true
  room.hidden = false
  roomCode.value = result.code
  document.querySelector('#display-code').textContent = result.code
  const link = new URL('/', socket.url)
  link.protocol = link.protocol === 'wss:' ? 'https:' : 'http:'
  paired = result.players.length === 2
  isReady = result.ready.includes(result.nickname)
  ready.textContent = isReady ? 'Скасувати готовність' : 'Я готовий'
  ready.setAttribute('aria-pressed', String(isReady))
  link.searchParams.set('room', result.code)
  invite.value = link.href
  document.querySelector('label[for=invite]').textContent =
    ['127.0.0.1', 'localhost', '[::1]'].includes(link.hostname)
      ? 'Локальне посилання діє лише на цьому пристрої' : 'Посилання для друга'
  players.replaceChildren(...result.players.map(name => {
    const item = document.createElement('li')
    item.textContent = name === result.nickname ? `${name} (ти)` : name
    item.append(result.ready.includes(name) ? ' · Готовий' : ' · Очікує')
    return item
  }))
  message(result.ready.length === 2 ? 'Обидва гравці готові.' : paired ? 'Підтвердьте готовність.' : 'Чекаємо на друга.')
}

function connect(request) {
  let client
  try {
    const url = new URL('/room', endpoint ? endpoint.value.trim() : location.href)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error()
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    client = new WebSocket(url)
  } catch {
    pending = false
    updateActions()
    message('Перевір адресу сервера лобі. Для HTTPS потрібне захищене з’єднання.')
    return
  }
  if (endpoint) endpoint.disabled = true
  const timer = setTimeout(() => client.close(), 12000)
  socket = client
  client.addEventListener('open', () => client.send(JSON.stringify(request)), { once: true })
  client.addEventListener('message', event => {
    clearTimeout(timer)
    if (socket !== client) return
    if (event.data instanceof Blob) return displayRelayFrame(event.data)
    let result
    try { result = JSON.parse(event.data) } catch { client.close(); return }
    if (result?.type === 'pad' && session?.relay && session.host) return session.channel.onmessage(result)
    if (result?.type === 'signal') return receiveSignal(result)
    if (!['room', 'left', 'error'].includes(result?.type)) { client.close(); return }
    if (result.type === 'room' && (!codeFormat.test(result.code) || !Array.isArray(result.players) || !Array.isArray(result.ready))) {
      client.close()
      return
    }
    pending = false
    if (result.type === 'room') showRoom(result)
    if (result.type === 'left') {
      showEntry()
      message('Ти вийшов із кімнати.')
    }
    if (result.type === 'error') message(result.message)
    if (room.hidden) {
      if (endpoint) endpoint.disabled = false
      socket = undefined
      client.close()
    }
    updateActions()
  })
  client.addEventListener('close', () => {
    clearTimeout(timer)
    if (socket !== client) return
    if (endpoint) endpoint.disabled = false
    socket = undefined
    pending = false
    if (!room.hidden) showEntry()
    updateActions()
    message('З’єднання перервано. Створи кімнату або приєднайся ще раз.')
  })
}

function send(request) {
  pending = true
  updateActions()
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(request))
  else connect(request)
}

form.addEventListener('submit', event => {
  event.preventDefault()
  if (pending) return
  const type = event.submitter?.value ?? (codeFormat.test(roomCode.value) ? 'join' : 'create')
  if (type === 'join' && !codeFormat.test(roomCode.value)) {
    message('Введи код із запрошення.')
    return
  }
  message('Підключаємося…')
  send({ type, nickname: nickname.value.trim(), code: roomCode.value })
})

ready.addEventListener('click', () => send({ type: 'ready', ready: !isReady }))
leave.addEventListener('click', () => send({ type: 'leave' }))
invite.addEventListener('focus', () => invite.select())
document.querySelector('#copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(invite.value)
    message('Посилання скопійовано.')
  } catch {
    invite.focus()
    message('Скопіюй виділене посилання.')
  }
})

const relay = document.querySelector('#relay')
const relayScreen = document.querySelector('#remote canvas')
const share = document.querySelector('#share-game')
const remotePanel = document.querySelector('#remote')
const video = remotePanel.querySelector('video')
let game, session, host = false, both = false
function refreshShare() {
  share.hidden = !(host && game && both)
  relay.parentElement.hidden = share.hidden || !!session
  share.textContent = session ? 'Зупинити передачу' : 'Почати спільну гру'
}
function updateMatch(result) {
  host = result.players[0] === result.nickname
  both = result.ready.length === 2
  if (!both) finish()
  refreshShare()
}
function resetMatch() {
  both = false
  finish()
}
window.addEventListener('game-start', event => { game = event.detail; refreshShare() })
window.addEventListener('game-stop', () => { finish(true); game = undefined; refreshShare() })
window.addEventListener('pagehide', () => finish(true))

function signal(kind, data = '') {
  if (both && socket?.readyState === WebSocket.OPEN)
    socket.send(JSON.stringify({ type: 'signal', kind, data }))
}
function finish(notify = false) {
  if (!session) return
  const old = session
  session = undefined
  if (notify) signal('stop')
  clearTimeout(old.timeout)
  clearInterval(old.heartbeat)
  old.detach?.()
  old.stream?.getTracks().forEach(track => track.stop())
  old.pc?.close()
  old.unsubscribe?.()
  if (old.host) game?.reserve(false)
  remotePanel.hidden = true
  video.srcObject = null
  refreshShare()
  message('Спільну гру завершено.')
}
function failed(current) {
  if (current !== session) return
  finish(true)
  message('Не вдалося з’єднатися через WebRTC. Перевір мережу й повтори спробу.')
}
function peer() {
  const pc = new RTCPeerConnection({ iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
  ] })
  const current = session = { pc, host, pending: [], chain: Promise.resolve() }
  current.timeout = setTimeout(() => failed(current), 25000)
  pc.onconnectionstatechange = () => {
    if (session !== current) return
    if (pc.connectionState === 'failed') failed(current)
  }
  pc.onicecandidate = ({ candidate }) => {
    if (session !== current || !candidate) return
    const data = JSON.stringify(candidate)
    if (current.pending) current.pending.push(data)
    else signal('ice', data)
  }
  message('З’єднання з другом…')
  refreshShare()
  return current
}
async function describe(current) {
  await current.pc.setLocalDescription()
  if (session !== current) return
  const { type, sdp } = current.pc.localDescription
  signal(type, sdp)
  for (const data of current.pending) signal('ice', data)
  current.pending = null
}
function wire(current, channel) {
  const live = () => session === current
  channel.onclose = () => { if (live()) finish(true) }
  channel.onopen = () => {
    if (!live()) return
    clearTimeout(current.timeout)
    message('З’єднано · Match Modes → Multiplayer → Start на P2')
    if (current.host) {
      game.reserve(true)
      let last = 0, previous
      channel.onmessage = ({ data }) => {
        if (!live() || typeof data !== 'string' || data.length > 80) return
        let pad
        try { pad = JSON.parse(data) } catch { return }
        if (!Array.isArray(pad) || pad.length !== 7 || !pad.every((v, i) =>
          Number.isInteger(v) && (i < 3 ? v >= 0 && v <= (i ? 255 : 65535) : v >= -32768 && v <= 32767))) return
        last = performance.now()
        if (previous !== data) game.write(...pad)
        previous = data
      }
      current.heartbeat = setInterval(() => {
        if (last && performance.now() - last > 1000) {
          game.write(0, 0, 0, 0, 0, 0, 0)
          previous = undefined
          last = 0
        }
      }, 250)
    } else {
      video.hidden = !!current.relay
      relayScreen.hidden = !current.relay
      remotePanel.hidden = false
      let state
      const sendPad = () => {
        if (state && channel.readyState === 'open' && channel.bufferedAmount < 4096) channel.send(state)
      }
      current.detach = attachController({ remote: true, _rs_update_pad(...pad) {
        state = JSON.stringify(pad)
        sendPad()
      } }, document.querySelector('#remote-pad'))
      current.heartbeat = setInterval(sendPad, 250)
      remotePanel.scrollIntoView()
    }
  }
}

share.addEventListener('click', async () => {
  if (session) return finish(true)
  if (!host || !both || !game) return
  if (relay.checked) return startRelay()
  if (!game.canvas.captureStream || !window.RTCPeerConnection) return message('Браузер не підтримує передачу гри.')
  let current
  try {
    current = peer()
    current.stream = game.canvas.captureStream(60)
    const [track] = current.stream.getVideoTracks()
    track.contentHint = 'motion'
    current.pc.addTrack(track, current.stream)
    wire(current, current.pc.createDataChannel('pad'))
    await describe(current)
  } catch { failed(current) }
})

function receiveSignal({ kind, data }) {
  if (!both) return
  if (kind === 'stop') return finish()
  if (kind === 'relay' && !host && !session) return startRelay()
  if (kind === 'offer' && !host && !session) {
    if (!window.RTCPeerConnection) return message('Потрібен браузер з WebRTC.')
    const current = peer()
    current.pc.ontrack = ({ track }) => {
      if (current === session && track.kind === 'video') video.srcObject = new MediaStream([track])
    }
    current.pc.ondatachannel = ({ channel }) => {
      if (current === session && !current.channel && channel.label === 'pad') {
        current.channel = channel
        wire(current, channel)
      } else channel.close()
    }
  }
  const current = session
  if (!current) return
  current.chain = current.chain.then(async () => {
    if (current !== session) return
    if (current.relay) return
    if (kind === 'ice') return current.pc.addIceCandidate(JSON.parse(data))
    if (kind !== (host ? 'answer' : 'offer')) return
    await current.pc.setRemoteDescription({ type: kind, sdp: data })
    if (!current.host && current === session) await describe(current)
  }).catch(() => failed(current))
}

// Reuse the same controller validation and release watchdog for both transports.
function startRelay() {
  const current = session = { host, relay: true }
  const channel = current.channel = {
    readyState: 'open',
    get bufferedAmount() { return socket?.bufferedAmount ?? Infinity },
    send(data) { socket.send(JSON.stringify({ type: 'pad', data })) },
  }
  if (host) {
    signal('relay')
    const ctx = relayScreen.getContext('2d', { alpha: false })
    let encoding = false, next = 0
    // Capture before WebGPU expires the current canvas texture. Skip frames
    // while busy rather than accumulating encode jobs on a slow device.
    current.unsubscribe = game.onFrame(() => {
      const now = performance.now()
      if (encoding || now < next || socket.bufferedAmount) return
      next = now + 1000 / 24
      const width = game.canvas.width === 640 ? 640 : 960
      if (relayScreen.width !== width) {
        relayScreen.width = width
        relayScreen.height = width * 9 / 16
      }
      ctx.drawImage(game.canvas, 0, 0, relayScreen.width, relayScreen.height)
      encoding = true
      relayScreen.toBlob(blob => {
        encoding = false
        if (session === current && blob && blob.size <= 196608 && socket?.readyState === WebSocket.OPEN)
          socket.send(blob)
      }, 'image/jpeg', 0.68)
    })
  }
  wire(current, channel)
  channel.onopen()
  refreshShare()
}

async function displayRelayFrame(blob) {
  const current = session
  if (!current?.relay || current.host || current.decoding) return
  current.decoding = true
  try {
    const bitmap = await createImageBitmap(blob)
    if (session === current) relayScreen.getContext('2d').drawImage(bitmap, 0, 0, relayScreen.width, relayScreen.height)
    bitmap.close()
  } catch { failed(current) }
  finally { current.decoding = false }
}
