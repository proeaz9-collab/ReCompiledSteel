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
  nickname.focus()
}

function showRoom(result) {
  form.hidden = true
  room.hidden = false
  roomCode.value = result.code
  document.querySelector('#display-code').textContent = result.code
  const link = new URL(location.pathname, location.origin)
  link.searchParams.set('room', result.code)
  invite.value = link.href
  players.replaceChildren(...result.players.map(name => {
    const item = document.createElement('li')
    item.textContent = name === result.nickname ? `${name} (ти)` : name
    return item
  }))
  message(result.players.length === 2 ? 'Ви обоє в кімнаті.' : 'Чекаємо на друга.')
}

function connect(request) {
  const url = new URL('/room', location.href)
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const client = new WebSocket(url)
  socket = client
  client.addEventListener('open', () => client.send(JSON.stringify(request)), { once: true })
  client.addEventListener('message', event => {
    const result = JSON.parse(event.data)
    pending = false
    if (result.type === 'room') showRoom(result)
    if (result.type === 'left') {
      showEntry()
      message('Ти вийшов із кімнати.')
    }
    if (result.type === 'error') message(result.message)
    updateActions()
  })
  client.addEventListener('close', () => {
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
