import test from 'node:test'
import assert from 'node:assert/strict'
import { defaultPolicy, groupUpdates, isRepoAddress, placeUpdates, policyChange, repoLabel, statusTone } from '../src/utils/updateGroups.js'

const item = (slot, state, extra) => ({ slot, name: slot, state, latest: '', skip: '', policy: 'safe', ...extra })
const slots = list => list.map(entry => entry.slot)

test('payloads are grouped by what the user has to do', () => {
  const groups = groupUpdates(['available', 'approval', 'switch', 'failed', 'current', 'updated', 'idle', 'pending', 'checking', 'downloading', 'skipped',
    'incompatible', 'disabled', 'untracked', 'offline'].map(state => item(state, state, state === 'disabled' ? { policy: 'off' } : {})))
  assert.deepEqual(slots(groups.waiting), ['failed', 'switch', 'approval', 'available'])
  assert.deepEqual(slots(groups.held), ['incompatible', 'offline', 'untracked', 'disabled'])
  assert.deepEqual(slots(groups.settled), ['checking', 'current', 'downloading', 'idle', 'pending', 'skipped', 'updated'])
})

test('the autoload list comes first in every group, then urgency, then the name', () => {
  const auto = { autoload: true }
  const groups = groupUpdates([item('b', 'available'), item('a', 'available'), item('z', 'failed'), item('m', 'available', auto),
    item('d', 'current'), item('c', 'updated'), item('n', 'current', auto)])
  assert.deepEqual(slots(groups.waiting), ['m', 'z', 'a', 'b'])
  assert.deepEqual(slots(groups.settled), ['n', 'c', 'd'])
})

test('a running check does not move payloads until their result is in', () => {
  const before = placeUpdates([item('a', 'available'), item('b', 'offline'), item('c', 'current')])
  const during = placeUpdates([item('a', 'checking'), item('b', 'pending'), item('c', 'idle'), item('new', 'pending')], before)
  assert.deepEqual(during, { a: 'waiting', b: 'held', c: 'settled', new: 'settled' })
  assert.deepEqual(placeUpdates([item('a', 'updated'), item('b', 'available')], during), { a: 'settled', b: 'waiting' })
})

test('choices made after the last check count right away', () => {
  assert.equal(placeUpdates([item('a', 'available', { latest: 'v2', skip: 'v2' })]).a, 'settled')
  assert.equal(placeUpdates([item('a', 'available', { latest: 'v3', skip: 'v2' })]).a, 'waiting')
  assert.equal(placeUpdates([item('a', 'available', { policy: 'off' })]).a, 'held')
  assert.equal(placeUpdates([item('a', 'untracked', { pinned: true })]).a, 'settled')
  assert.equal(placeUpdates([item('a', 'disabled')]).a, 'settled')
  assert.equal(placeUpdates([item('a', 'disabled', { policy: 'off' })]).a, 'held')
})

test('broken input gives empty groups', () => {
  for (const input of [undefined, null, 'x', [null, {}]]) assert.deepEqual(groupUpdates(input), { waiting: [], settled: [], held: [] })
})

test('choosing the default policy is saved as no choice', () => {
  const kernel = { policy_default: 'notify', sensitive: true }
  assert.deepEqual(policyChange(kernel, 'notify'), { policy: '' })
  assert.deepEqual(policyChange(kernel, 'safe'), { policy: 'safe' })
  assert.deepEqual(policyChange({ policy_default: 'safe' }, 'safe'), { policy: '' })
  assert.equal(defaultPolicy({ sensitive: true }), 'notify')
  assert.equal(defaultPolicy({}), 'safe')
})

test('repositories: accepted addresses and short names', () => {
  for (const good of ['drakmor/ftpsrv', ' Fenix46/kstuff-ng-14.23 ', 'github.com/a/b', 'https://github.com/a/b/releases/tag/v1', 'http://git.example.org:3000/a/b'])
    assert.ok(isRepoAddress(good), good)
  for (const bad of ['', 'ftpsrv', 'a/b/c', 'https://github.com/a', 'a b/c', 'ftp://x/a/b', undefined]) assert.ok(!isRepoAddress(bad), String(bad))
  assert.equal(repoLabel('https://github.com/a/b/releases/tag/v1'), 'a/b')
  assert.equal(repoLabel('https://github.com/a/b.git'), 'a/b')
  assert.equal(repoLabel('https://git.example.org/a/b/'), 'git.example.org/a/b')
  assert.equal(repoLabel('a/b'), 'a/b')
  assert.equal(repoLabel(undefined), '')
})

test('status lights: orange waits for the user, red failed, white is fine', () => {
  assert.deepEqual(['failed', 'switch', 'approval', 'available', 'current', 'updated', 'checking', 'downloading', 'offline', 'incompatible', 'disabled'].map(statusTone),
    ['fault', 'held', 'held', 'held', 'ok', 'ok', 'working', 'working', 'idle', 'idle', 'idle'])
})
