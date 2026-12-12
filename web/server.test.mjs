import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { createLobbyServer } from './server.mjs'
import { WebSocket } from 'ws'

test('two nicknames can share an invite and a third player cannot join', async () => {
  const server = createLobbyServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = `127.0.0.1:${server.address().port}`
  const clients = []

  async function connect() {
    const client = new WebSocket(`ws://${address}/room`, { origin: `http://${address}` })
    clients.push(client)
    await once(client, 'open')
    return client
  }

  async function receive(client) {
    const [raw] = await once(client, 'message')
    return JSON.parse(raw)
  }

  function send(client, request) {
    client.send(JSON.stringify(request))
  }

  try {
    const host = await connect()
    const guest = await connect()
    const third = await connect()
    const opened = receive(host)
    send(host, { type: 'create', nickname: 'Атом' })
    const { code } = await opened
    assert.match(code, /^[2-9A-HJ-NP-Z]{6}$/)

    const hostUpdate = receive(host)
    const joined = receive(guest)
    send(guest, { type: 'join', nickname: 'Нойзі', code: code.toLowerCase() })
    assert.deepEqual(await joined, { type: 'room', code, nickname: 'Нойзі', players: ['Атом', 'Нойзі'], ready: [] })
    assert.deepEqual(await hostUpdate, { type: 'room', code, nickname: 'Атом', players: ['Атом', 'Нойзі'], ready: [] })

    const premature = receive(host)
    send(host, { type: 'signal', kind: 'relay', data: '' })
    assert.equal((await premature).type, 'error')
    for (const [client, ready, expected] of [[host, true, ['Атом']], [guest, true, ['Атом', 'Нойзі']], [guest, false, ['Атом']]]) {
      const states = Promise.all([receive(host), receive(guest)])
      send(client, { type: 'ready', ready })
      for (const state of await states) assert.deepEqual(state.ready, expected)
      if (expected.length !== 2) continue
      const invalid = receive(guest)
      send(guest, { type: 'signal', kind: 'offer', data: 'invalid' })
      assert.equal((await invalid).type, 'error')
      for (const [sender, receiver, kind] of [[host, guest, 'offer'], [guest, host, 'answer'],
        [host, guest, 'ice'], [host, guest, 'stop'], [host, guest, 'relay']]) {
        const forwarded = receive(receiver)
        const packet = { type: 'signal', kind, data: kind === 'offer' ? 'x'.repeat(6000) : '' }
        send(sender, packet)
        assert.deepEqual(await forwarded, packet)
      }
      const image = Buffer.from([255, 216, 255, 217])
      const frame = once(guest, 'message')
      host.send(image)
      assert.deepEqual(await frame, [image, true])
      const state = receive(host)
      const pad = { type: 'pad', data: '[4096,0,0,0,0,0,0]' }
      send(guest, pad)
      assert.deepEqual(await state, pad)
    }

    const rejected = receive(third)
    send(third, { type: 'join', nickname: 'Третій', code })
    assert.equal((await rejected).type, 'error')

    const departed = receive(host)
    guest.close()
    const remaining = await departed
    assert.deepEqual(remaining.players, ['Атом'])
    assert.deepEqual(remaining.ready, [])

    const hostClosed = once(host, 'close')
    host.close()
    await hostClosed
    const fresh = await connect()
    const expired = receive(fresh)
    send(fresh, { type: 'join', nickname: 'Друг', code })
    assert.match((await expired).message, /не знайдено/)
  } finally {
    for (const client of clients) client.terminate()
    await new Promise(resolve => server.close(resolve))
  }
})

test('lobby page and assets are served with correct MIME types', async () => {
  const server = createLobbyServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = `http://127.0.0.1:${server.address().port}`
  try {
    const page = await fetch(`${origin}/?room=AAAAAA`)
    assert.match(page.headers.get('content-type'), /^text\/html/)
    assert.match(await page.text(), /Веблобі/)
    const script = await fetch(`${origin}/lobby.js`)
    assert.match(script.headers.get('content-type'), /^text\/javascript/)
    await script.arrayBuffer()
    const missing = await fetch(`${origin}/missing`)
    assert.equal(missing.status, 404)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})
