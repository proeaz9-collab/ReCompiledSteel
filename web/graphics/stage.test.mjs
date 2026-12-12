import {test} from 'node:test'
import assert from 'node:assert/strict'
import {outsideCamera, locateContacts, stageMaterial} from './live.mjs'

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

test('cull only if all vertices lie beyond one plane after world transform', () => {
  const v = new Float32Array(46)
  for (const i of [18,23,28,33,34,39,44]) v[i] = 1
  const outside = () => outsideCamera(v,0,18,18)
  v[0] = -2
  v[6] = 2
  v[13] = 3
  assert.equal(outside(), false)
  v[37] = 4
  assert.equal(outside(), true)
  v[37] = 0
  v[45] = -1
  assert.equal(outside(), true)
  v[45] = 0.5
  assert.equal(outside(), false)
})
