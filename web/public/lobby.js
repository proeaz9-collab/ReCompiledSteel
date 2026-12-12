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
  form.hidden = false
  room.hidden = true
  paired = false
  if (endpoint) endpoint.disabled = false
  nickname.focus()
}

function showRoom(result) {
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
    let result
    try { result = JSON.parse(event.data) } catch { client.close(); return }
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
