import { autoloadSequenceItems } from './autoloadProgress.js'
import { isSystemPayload, parsePayloadName } from './helpers.js'
import { ATTENTION_STATES } from './updateTone.js'

// What an update does to one payload at the next start: `held` waits for a click,
// `coming` is being installed now, `updated` is already in place.
export function stepUpdate(update) {
  const state = update?.state
  if (ATTENTION_STATES.includes(state)) return { kind: 'held', tone: 'held', version: update.latest || '' }
  if (state === 'failed') return { kind: 'failed', tone: 'fault', version: update.latest || '' }
  if (state === 'downloading') return { kind: 'coming', tone: 'working', version: update.latest || '' }
  if (state === 'updated') return { kind: 'updated', tone: 'ok', version: update.previous || '' }
  return { kind: null, tone: 'ok', version: '' }
}

// The saved autoload as steps, each with the pause before it. null: config not loaded yet.
export function nextStart(config, items = [], updates = null) {
  if (typeof config?.AUTOLOAD_LIST !== 'string') return null
  const enabled = config.AUTOLOAD_ENABLED === true || config.AUTOLOAD_ENABLED === 'true'
  const rows = Array.isArray(updates?.items) ? updates.items : []
  const steps = []
  let pauseMs = 0
  for (const entry of autoloadSequenceItems({ state: 'disabled', list: config.AUTOLOAD_LIST })) {
    if (entry.isDelay) { pauseMs += entry.durationMs; continue }
    const { token } = entry
    if (isSystemPayload(token)) continue // autoload never starts the manager from itself
    const item = items.find(it => it.slot === token || it.path === token || it.filename === token) || null
    const update = item && rows.find(row => row?.slot && row.slot === item.slot)
    steps.push({ token, item, pauseMs, ...stepUpdate(update),
      // A slot name ends in a hash of its source, which means nothing to a reader.
      fallbackName: parsePayloadName(token.replace(/^repo\/(.+)@[a-f0-9]{8}$/i, '$1')).displayName || token })
    pauseMs = 0
  }
  return { enabled, steps }
}

// Shows everything that fits, otherwise leaves the last place for "n more".
export const stepsToShow = (count, places) => count <= places ? count : places - 1
