import test from 'node:test'
import assert from 'node:assert/strict'
import { installedBuildUnsupported, isLoader, loaderNeedsDelay, parseDelay } from '../src/utils/autoloadAdvice.js'
import { isTroubleLine, splitLogLine } from '../src/utils/logTone.js'

test('elfldr is only a trap when a payload follows without a few seconds in between', () => {
  const loader = 'repo/elfldr@46730479'
  assert.equal(loaderNeedsDelay([loader, 'local/a'], 0), true)
  assert.equal(loaderNeedsDelay([loader, '!500', 'local/a'], 0), true)
  assert.equal(loaderNeedsDelay([loader, '!1000', '!1000', 'local/a'], 0), false)
  assert.equal(loaderNeedsDelay([loader, '!3000', 'local/a'], 0), false)
  assert.equal(loaderNeedsDelay(['local/a', loader], 1), false)
  assert.equal(loaderNeedsDelay(['local/a', loader, '!500'], 1), false)
  assert.equal(loaderNeedsDelay(['local/a', 'local/b'], 0), false)
})
test('elfldr is recognised by slot, id or file name, not inside another name', () => {
  assert.equal(isLoader('local/elfldr-ps5'), true)
  assert.equal(isLoader('local/loader', { filename: 'elfldr_v0.21.elf' }), true)
  assert.equal(isLoader('repo/x@1', { id: 'elfldr' }), true)
  assert.equal(isLoader('local/myelfldrtool'), false)
})
test('only delays the backend accepts can be added', () => {
  assert.equal(parseDelay('2500'), 2500)
  assert.equal(parseDelay('3600000'), 3600000)
  for (const text of ['', ' ', '0', '-5', '1.5', 'abc', '3600001', '1e9']) assert.equal(parseDelay(text), null, text)
})
test('an unsupported offer does not condemn the installed build', () => {
  assert.equal(installedBuildUnsupported({ latest: '', fw: 'incompatible' }), true)
  assert.equal(installedBuildUnsupported({ latest: 'v2', fw: 'incompatible' }), false)
  assert.equal(installedBuildUnsupported({ latest: '', fw: 'unknown' }), false)
  assert.equal(installedBuildUnsupported(undefined, { version: 'v1', fw: 'incompatible' }, 'v1'), true)
  assert.equal(installedBuildUnsupported(undefined, { version: 'v2', fw: 'incompatible' }, 'v1'), false)
  assert.equal(installedBuildUnsupported(undefined, undefined, undefined), false)
})
test('log lines about trouble stand out, reports of zero errors do not', () => {
  for (const line of ['[Autoload] Missing, failed or cancelled payload: a', 'Could not open file', 'ERROR: x', 'connection timed out'])
    assert.equal(isTroubleLine(line), true, line)
  for (const line of ['[PLDMGR] System ready', 'finished with 0 errors', 'failed: 0, ok: 3', 'No errors', 'terrorism.elf launched'])
    assert.equal(isTroubleLine(line), false, line)
  assert.deepEqual(splitLogLine('[PLDMGR] System ready'), ['[PLDMGR]', 'System ready'])
  assert.deepEqual(splitLogLine('plain'), ['', 'plain'])
  assert.deepEqual(splitLogLine('[only]'), ['', '[only]'])
})
