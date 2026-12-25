import test from 'node:test'
import assert from 'node:assert/strict'
import { shownState, summarizeUpdates } from '../src/utils/updateTone.js'

const items = (...states) => ({ items: states.map(state => ({ state })) })

test('the light follows the most urgent update state', () => {
  assert.deepEqual(summarizeUpdates(null), { tone: 'idle', waiting: 0, failed: 0 })
  assert.equal(summarizeUpdates(items('current', 'offline', 'incompatible')).tone, 'ok')
  assert.deepEqual(summarizeUpdates(items('available', 'approval', 'switch', 'current')), { tone: 'held', waiting: 3, failed: 0 })
  assert.equal(summarizeUpdates(items('approval', 'failed')).tone, 'fault')
  assert.equal(summarizeUpdates({ ...items('failed'), running: true }).tone, 'working')
  assert.equal(summarizeUpdates({ ...items('current'), channel: { state: 'error' } }).tone, 'held')
  assert.equal(summarizeUpdates({ items: 'broken' }).tone, 'ok')
})

test('skipped versions and payloads with updates off ask for nothing', () => {
  const quiet = { items: [{ state: 'available', latest: 'v2', skip: 'v2' }, { state: 'failed', policy: 'off' }, { state: 'approval', latest: 'v2', skip: 'v2' }] }
  assert.deepEqual(summarizeUpdates(quiet), { tone: 'ok', waiting: 0, failed: 0 })
  assert.equal(summarizeUpdates({ items: [{ state: 'available', latest: 'v3', skip: 'v2' }] }).waiting, 1)
})

test('the shown state follows choices made since the last check', () => {
  assert.equal(shownState({ state: 'available', latest: 'v2', skip: 'v2' }), 'skipped')
  assert.equal(shownState({ state: 'updated', latest: '', skip: '' }), 'updated')
  assert.equal(shownState({ state: 'available', policy: 'off' }), 'disabled')
  assert.equal(shownState({ state: 'disabled', policy: 'notify' }), 'idle')
  assert.equal(shownState({ state: 'untracked', pinned: true }), 'idle')
  assert.equal(shownState({ state: 'untracked' }), 'untracked')
})
