// Counterpart of tools/pack_locales.mjs. The dev server serves plain key/value files.
export function unpackLocale(keys, locale) {
  if (!Array.isArray(locale.v)) return locale
  const out = { ...locale.x }
  keys.forEach((key, i) => { if (locale.v[i] !== 0) out[key] = locale.v[i] })
  return out
}
