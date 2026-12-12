import { test } from 'node:test'
import assert from 'node:assert/strict'
import { robotLights } from './live.mjs'

// Synthetic archive with a black diffuse atlas and one red BC3 block.
function archive() {
  const bytes = new Uint8Array(0x4000 + 32 + 352 + 2048*1024 + 1024*512)
  const view = new DataView(bytes.buffer)
  const put = (p,v) => view.setUint32(p,v,true)
  put(0x4000,0x48434150)
  put(0x4004,2)
  let offset = 0
  for (const [i,id,width,name] of [[0,10,1024,'glowmask'],[1,12,2048,'color']]) {
    const entry = 0x4008+i*12
    const pos = 0x4020+offset
    const size = width*width/2+176
    put(entry,id)
    put(entry+4,offset)
    put(entry+8,size)
    put(pos,1)
    bytes.set(new TextEncoder().encode(name),pos+16)
    put(pos+40,48)
    put(pos+48,0x20534444)
    put(pos+60,width/2)
    put(pos+64,width)
    put(pos+132,0x35545844)
    if (!i) view.setUint16(pos+184,0xf800,true)
    offset += size
  }
  return {path:'/installed/game/pac/ch/ch100.pac',bytes}
}

test('emission follows the matching color atlas and stays local to the marked block', () => {
  const lookup = robotLights([archive()])
  const pic = {width:2048,height:1024,rgba:new Uint8Array(2048*1024*4)}
  const map = lookup(pic)
  assert.equal(map[0],255)
  assert.equal(map[4*1024*4],0)
  assert.ok(map[3] > map[403])
  pic.rgba.fill(255)
  assert.equal(lookup(pic),undefined)
})

test('missing or invalid BPE masks leave material rendering available', () => {
  const bad = archive()
  bad.bytes.set([66,80,69,32,0,0,0,0,255,255,255,255],0x4020)
  const lookup = robotLights([bad,{...bad,bytes:bad.bytes.subarray(0,8)}])
  assert.equal(lookup({width:2048,height:1024,rgba:new Uint8Array(2048*1024*4)}),undefined)
})
