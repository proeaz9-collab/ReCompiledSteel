import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { BlobReader, BlobWriter, ZipReader, ZipWriter } from '@zip.js/zip.js'

const source = await readFile(new URL('./worker.mjs', import.meta.url), 'utf8')
const apply = vm.runInNewContext(source.slice(source.indexOf('async function applyMods')) + '\napplyMods',
  { BlobReader, BlobWriter, ZipReader })

async function archive(name, content = 'test') {
  const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false })
  await writer.add(name, new BlobReader(new Blob([content])))
  return writer.close()
}
const writes = new Map()
const fs = {
  readdir: path => path.endsWith('/game') ? ['Data', 'default.xex'] : ['Menu.pac'],
  stat: path => ({ mode: path.endsWith('/Data') }),
  isDir: Boolean,
  writeFile: (path, bytes) => writes.set(path, new TextDecoder().decode(bytes)),
}

test('ZIP overlays resolve original casing and the last archive wins', async () => {
  assert.equal(await apply(fs, [await archive('game/data/menu.pac'), await archive('Data/Menu.pac', 'last')]), 2)
  assert.equal(writes.get('/installed/game/Data/Menu.pac'), 'last')
})
test('reject traversal, unknown paths, executable overrides and empty data', async () => {
  for (const name of ['../Data/Menu.pac', 'default.xex', 'Data/new.pac', '/Data/Menu.pac']) {
    await assert.rejects(apply(fs, [await archive(name)]), /Непідтримуваний|Unsafe filename/)
  }
  await assert.rejects(apply(fs, [await archive('Data/Menu.pac', '')]), /Порожні/)
})
