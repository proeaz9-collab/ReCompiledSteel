import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createOpponent } from './opponent.mjs'

const font = 13097174416651619881n
const heading = [font,464,46]
const start = [font,716,546]
const name = [font,808,534]
const color = [11031380216262910683n,716,530]
const ready = [5433142624396194818n,828,508]

function fixture() {
  const pad = []
  const bot = createOpponent((...args) => pad.push(args))
  const view = new DataView(new ArrayBuffer(20))
  let now = 0
  function frame(...markers) {
    bot.begin()
    for (const [hash,x,y] of markers) {
      view.setFloat32(0,x)
      view.setFloat32(4,y)
      bot.hud(Number(hash & 0xffffffffn),view,0)
    }
    bot.tick(null, now += 400)
  }
  return {bot, pad, frame}
}

test('TU3 bot joins only Multiplayer, confirms the robot and color, stops at READY', () => {
  const {pad, frame} = fixture()
  frame(name)
  frame(start)
  for (const marker of [start,name,color]) {
    frame(heading,marker)
    frame(heading,marker)
  }
  frame(heading,name,ready)
  assert.deepEqual(pad.map(p => p[0]), [16,0,4096,0,4096,0])
})

test('remote session takes exclusive control and can hand back to the bot', () => {
  const {pad, frame, bot} = fixture()
  frame(heading,start)
  bot.reserve(true)
  frame(heading,name)
  frame(heading,color)
  assert.deepEqual(pad.map(p => p[0]), [16,0])
  bot.reserve(false)
  frame(heading,color)
  assert.equal(pad.at(-1)[0],4096)
})

test('fight HUD activates the opponent only after Multiplayer selection', () => {
  const {pad,frame} = fixture()
  const life = [18309493559775031805n,1036,556]
  frame(life)
  assert.equal(pad.length,0)
  frame(heading,ready)
  frame(life)
  assert.ok(pad[0].some(Boolean))
  frame()
  assert.ok(pad[1].every(n => n === 0))
})

test('changing damage textures do not stall the bot', () => {
  const {pad,frame} = fixture()
  frame(heading,ready)
  frame([753628198391121191n,1036,556])
  assert.ok(pad[0].some(Boolean))
  frame()
  assert.deepEqual(pad.at(-1),[0,0,0,0,0,0,0])
})
