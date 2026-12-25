import { cleanDisplayName, parsePayloadName } from './helpers.js'
import { isOfficialSource } from './payloadStatus.js'

// Name, version, icon and source of an installed payload, the same wherever it is shown.
// `foreign` marks a payload that came from a file instead of a repository.
export function payloadMeta(item, { getRepoEntry, findRepoEntryById } = {}, multiSources = false) {
  const parsed = parsePayloadName(item.filename)
  const named = (name, version, rest) => ({ name: cleanDisplayName(name, version) || name, version, author: null, icon: null, sourceName: null, foreign: false, ...rest })
  if (item.isUsb) return named(parsed.displayName, parsed.version)
  if (item.kind === 'local') return named(parsed.displayName, item.version || parsed.version, { foreign: true })
  const entry = getRepoEntry?.(item.source_url, item.id) || findRepoEntryById?.(item.id)
  const source = item.source_name || entry?.source_name || null
  const official = isOfficialSource(source, item.source_url || entry?.source_url)
  return named(entry?.name || item.name || item.id || item.filename, item.version || entry?.version || null, {
    author: entry?.author || item.author || null, icon: entry?.icon || null,
    sourceName: !official && (item.hasDuplicateId || multiSources) ? source : null,
  })
}
