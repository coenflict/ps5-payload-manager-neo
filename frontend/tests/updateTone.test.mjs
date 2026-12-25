import test from 'node:test'
import assert from 'node:assert/strict'
import { summarizeUpdates } from '../src/utils/updateTone.js'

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
