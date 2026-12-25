import { formatFirmwareRange } from './firmware.js'

export const isForOtherFirmware = payload => payload?.fw === 'incompatible'

const label = payload => payload?.name || payload?.filename || ''
const byName = (a, b) => label(a).localeCompare(label(b))

export function matchesSearch(payload, search) {
  const query = (search || '').trim().toLowerCase()
  if (!query) return true
  return [payload.name, payload.id, payload.filename, payload.author, payload.description]
    .some(text => typeof text === 'string' && text.toLowerCase().includes(query))
}

// `show`: all, updates, new (not installed) or firmware (leave out what is made for other firmwares).
// Search and the filters never drop a payload for its firmware silently: `hidden` counts those.
export function filterCatalog(payloads, { search = '', category = '', source = '', show = 'all' } = {}) {
  let hidden = 0
  const entries = payloads.filter(p => {
    if (!matchesSearch(p, search) || (category && (p.category || '') !== category) || (source && p.srcId !== source)) return false
    if (show === 'updates') return Boolean(p.isUpdate)
    if (show === 'new') return !p.isInstalled && !p.isUpdate
    if (show === 'firmware' && isForOtherFirmware(p)) { hidden++; return false }
    return true
  })
  return { entries, hidden }
}

// Sections for the list: usable updates first, payloads for other firmwares last, the rest
// by name, by date or per category. Every entry ends up in exactly one section.
export function groupCatalog(entries, { sort = 'name', categoryName = category => category } = {}) {
  const updates = [], other = [], rest = []
  for (const p of entries) (isForOtherFirmware(p) ? other : p.isUpdate ? updates : rest).push(p)
  const order = sort === 'update_time' ? (a, b) => (b.last_update || '').localeCompare(a.last_update || '') || byName(a, b) : byName
  const groups = [{ id: 'updates', entries: updates.sort(order) }]
  if (sort === 'category') {
    const named = new Map()
    for (const p of rest) {
      const name = categoryName(p.category || '')
      if (!named.has(name)) named.set(name, [])
      named.get(name).push(p)
    }
    for (const name of [...named.keys()].sort((a, b) => a.localeCompare(b)))
      groups.push({ id: `category:${name}`, title: name, entries: named.get(name).sort(byName) })
  } else groups.push({ id: 'rest', entries: rest.sort(order) })
  groups.push({ id: 'other-firmware', entries: other.sort(order) })
  return groups.filter(group => group.entries.length)
}

// Why this payload is not for this console, in words. Empty when nothing speaks against it.
export function firmwareMismatch(payload, firmware, t) {
  if (!isForOtherFirmware(payload)) return ''
  const range = formatFirmwareRange(payload.fw_min, payload.fw_max, t)
  if (range && firmware) return t('firmware.mismatch', 'For firmware {{range}}, this console runs {{firmware}}', { range, firmware })
  return range ? t('firmware.mismatch_range', 'For firmware {{range}}', { range }) : t('firmware.mismatch_unknown', "Not made for this console's firmware")
}
