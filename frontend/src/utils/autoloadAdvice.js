// The rest of the sequence needs about this long after elfldr replaced the running loader.
export const LOADER_SETTLE_MS = 2000
export const MAX_DELAY_MS = 3600000

export const isDelayToken = token => /^!\d+$/.test(token)
export const isLoader = (token, item) => [token, item?.id, item?.filename]
  .some(name => typeof name === 'string' && /(^|[/_-])elfldr/i.test(name))

// elfldr is safe as the last payload, or with a few seconds of delay before the next one.
export function loaderNeedsDelay(list, index, item) {
  if (isDelayToken(list[index]) || !isLoader(list[index], item)) return false
  let settled = 0
  for (const token of list.slice(index + 1)) {
    if (!isDelayToken(token)) return settled < LOADER_SETTLE_MS
    settled += Number(token.slice(1))
  }
  return false
}

// The backend refuses the whole sequence over one bad delay, so an invalid number never gets in.
export function parseDelay(text) {
  const ms = Number(text)
  return String(text).trim() !== '' && Number.isInteger(ms) && ms >= 1 && ms <= MAX_DELAY_MS ? ms : null
}

// `fw` describes the offered release when there is one, and the installed build otherwise.
export const installedBuildUnsupported = (update, catalogEntry, installedVersion) =>
  Boolean((update && !update.latest && update.fw === 'incompatible') ||
    (catalogEntry?.fw === 'incompatible' && installedVersion && catalogEntry.version === installedVersion))
