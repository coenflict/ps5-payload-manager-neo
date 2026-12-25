import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { pack } from '../../tools/pack_locales.mjs'
import { unpackLocale } from '../src/utils/unpackLocale.js'

const dir = new URL('../src/locales/', import.meta.url)
const load = file => JSON.parse(readFileSync(new URL(file, dir), 'utf8'))

test('packed locales read back the same, apart from strings that equal English', () => {
  const english = load('en-US.json')
  for (const file of readdirSync(dir)) {
    const locale = load(file)
    const unpacked = unpackLocale(Object.keys(english), pack(english, locale))
    assert.deepEqual({ ...english, ...unpacked }, { ...english, ...locale }, file)
  }
  assert.equal(unpackLocale([], english), english)
})
