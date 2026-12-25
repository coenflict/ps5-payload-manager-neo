import test from 'node:test'
import assert from 'node:assert/strict'
import { nextStart, stepUpdate, stepsToShow } from '../src/utils/nextStart.js'
import { payloadMeta } from '../src/utils/payloadMeta.js'
import { payloadInitials } from '../src/utils/payloadInitials.js'

const items = [
  { slot: 'repo/nanodns@46730479', path: '/p/nanoDNS_0.4.elf', filename: 'nanoDNS_0.4.elf', kind: 'repo', id: 'nanodns', name: 'nanoDNS', version: '0.4' },
  { slot: 'local/kstuff', path: '/p/kstuff.elf', filename: 'kstuff.elf', kind: 'local', version: 'v0.1.2' },
]

test('next start: steps carry the pauses before them, what is installed and what its update does', () => {
  const config = { AUTOLOAD_ENABLED: true, AUTOLOAD_LIST: 'repo/nanodns@46730479,!2000,!500,kstuff.elf,repo/gone-tool@0a1b2c3d,!9000' }
  const { enabled, steps } = nextStart(config, items, { items: [{ slot: 'local/kstuff', state: 'available', latest: 'v0.1.3' }] })
  assert.equal(enabled, true)
  assert.deepEqual(steps.map(s => [s.item?.slot, s.pauseMs, s.kind]), [['repo/nanodns@46730479', 0, null], ['local/kstuff', 2500, 'held'], [undefined, 0, null]])
  assert.equal(steps[1].version, 'v0.1.3')
  assert.equal(steps[2].fallbackName, 'gone tool')
})

test('next start: unknown until the config is there, off when disabled, never the manager itself', () => {
  assert.equal(nextStart({}, items), null)
  assert.equal(nextStart({ AUTOLOAD_ENABLED: 'false', AUTOLOAD_LIST: 'local/kstuff' }, items).enabled, false)
  assert.equal(nextStart({ AUTOLOAD_ENABLED: 'true', AUTOLOAD_LIST: '' }, items).enabled, true)
  assert.deepEqual(nextStart({ AUTOLOAD_ENABLED: true, AUTOLOAD_LIST: 'pldmgr.elf' }, items).steps, [])
})

test('every update state maps to one effect on the next start', () => {
  for (const state of ['available', 'approval', 'switch']) assert.equal(stepUpdate({ state }).kind, 'held')
  assert.deepEqual(stepUpdate({ state: 'failed', latest: '2' }), { kind: 'failed', tone: 'fault', version: '2' })
  assert.equal(stepUpdate({ state: 'downloading' }).kind, 'coming')
  assert.equal(stepUpdate({ state: 'updated' }).kind, 'updated')
  for (const state of ['current', 'incompatible', 'offline', 'disabled']) assert.equal(stepUpdate({ state }).kind, null)
  assert.equal(stepUpdate(undefined).kind, null)
})

test('a long sequence leaves its last place for the rest', () => {
  assert.equal(stepsToShow(7, 7), 7)
  assert.equal(stepsToShow(12, 7), 6)
})

test('payload metadata: repository entry first, file name for local and USB payloads', () => {
  const repository = { getRepoEntry: () => ({ name: 'NanoDNS', icon: 'data:image/png;base64,AA', source_name: 'Mirror' }) }
  assert.deepEqual(payloadMeta({ ...items[0], source_url: 'https://mirror.invalid/p.json' }, repository, true),
    { name: 'NanoDNS', version: '0.4', author: null, icon: 'data:image/png;base64,AA', sourceName: 'Mirror', foreign: false })
  assert.equal(payloadMeta({ ...items[0], source_url: 'https://mirror.invalid/p.json' }, repository).sourceName, null)
  assert.equal(payloadMeta({ ...items[0], source_name: 'Official Repository' }, undefined, true).sourceName, null)
  assert.equal(payloadMeta(items[1]).foreign, true)
  const usb = payloadMeta({ isUsb: true, filename: 'linux_loader_v2.5.elf' })
  assert.equal(usb.name, 'linux loader'); assert.equal(usb.version, 'v2.5')
})

test('initials are stable, two letters at most and never empty', () => {
  const expected = { 'ShadowMountPlus_1.7beta13.elf': 'SM', 'my_tool.elf': 'MT', kstuff: 'KS', 'ps5-homeassistant': 'HO', ps5upload: 'PS', etaHEN: 'EH', 'Пример': 'ПР', x: 'X', '': '?' }
  for (const [name, initials] of Object.entries(expected)) assert.equal(payloadInitials(name), initials, name)
  assert.equal(payloadInitials(undefined), '?')
})
