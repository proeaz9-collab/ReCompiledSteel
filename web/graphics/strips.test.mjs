import {test} from 'node:test'
import assert from 'node:assert/strict'
import {meshLayout, packStrips} from './live.mjs'

function snapshot() {
  const words = new Uint32Array(500000)
  const shorts = new Uint16Array(words.buffer)
  const batches = []
  let ib = 0
  function mesh(group, first=0, n=3, beam=false) {
    const strip = [first,first+1,first+n-1,65535,first]
    const layout = meshLayout(ib,12,n)
    shorts.set(strip,ib/2)
    words[layout.matrix/4] = 100 + batches.length
    words[layout.vb/4+5] = 3
    batches.push({...layout, group, beam, ib, indexCount:strip.length, baseVertex:-first})
    ib = layout.end
  }
  function pack() {
    const indices = new Uint16Array(100), transforms = new Uint32Array(28*batches.length)
    const output = packStrips(batches,words,shorts,indices,transforms)
    return {...output, indices, transforms, words}
  }
  return {mesh,pack,batches}
}

test('joined strips rebase indices, reset winding and retain both transforms', () => {
  const {mesh,pack} = snapshot()
  mesh(1,53)
  mesh(1,7)
  const {commands, indices, transforms, words, indexBytes, vertexBytes} = pack()
  assert.equal(commands.length,1)
  assert.equal(commands[0].indexCount,11)
  assert.deepEqual([...indices.slice(0,11)],[0,1,2,65535,0,65535,3,4,5,65535,3])
  assert.deepEqual([transforms[0],transforms[28]],[100,101])
  assert.deepEqual([words[5],words[23]],[3,259])
  assert.equal(indexBytes,24)
  assert.equal(vertexBytes,144)
})

test('do not merge across HUD, material, beam or 16-bit strip limits', () => {
  const {mesh,pack,batches} = snapshot()
  mesh(1,0,65534)
  mesh(1)
  mesh(2)
  batches.push({count:6,first:0})
  mesh(2)
  mesh(2,0,3,true)
  const {commands,draws,indices} = pack()
  assert.equal(draws,5)
  assert.equal(commands[3].count,6)
  assert.equal(commands[1].baseVertex,65534)
  assert.equal(indices[5],0)
})

test('opaque floor, armor and cutout scenery keep distinct pipelines with one binding', () => {
  const {mesh, pack, batches} = snapshot()
  for (const kind of ['floor','floor','armor','scenery','scenery','floor']) {
    mesh(1)
    const batch = batches.at(-1)
    batch.floor = kind === 'floor'
    batch.scenery = kind === 'scenery'
  }
  const {commands, draws} = pack()
  assert.equal(draws, 4)
  assert.deepEqual(commands.map(({floor, scenery, indexCount}) => [floor, scenery, indexCount]),
    [[true,false,11], [false,false,5], [false,true,11], [true,false,5]])
})
