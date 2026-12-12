import {test} from 'node:test'
import assert from 'node:assert/strict'
import {locateContacts, stageMaterial} from './live.mjs'

test('only known spotlights and floor plates override the default BC3 material', () => {
  assert.equal(stageMaterial(3978339998964373524n), 3)
  assert.equal(stageMaterial(6878095941659196157n), 3)
  assert.equal(stageMaterial(3686097651022619993n), 4)
  assert.equal(stageMaterial(3686097651022619994n), 0)
})

test('contacts follow the two low meshes and clear when switching to previews', () => {
  const out = new Float32Array(8)
  const vertices = new Float32Array(6000*5)
  const passes = [[0,-25,0],[-10,-12,4],[-10,-12,5],[11,-13,4],[20,-12,80]]
    .map(([x,y,z],i) => {
      const start = i*6000
      for(let j=start; j<start+6000; j+=6) vertices.set([x,y-10,z],j)
      vertices.set([x-1,y,z],start)
      vertices.set([x+1,y,z],start+6)
      return {vb:start*4,matrix:(start+6000)*4}
    })
  locateContacts(passes,vertices,out)
  assert.deepEqual([...out],[-10,-12,4,1,11,-12,4,0.75])
  locateContacts([passes[4]],vertices,out)
  assert.deepEqual([...out],Array(8).fill(0))
})
