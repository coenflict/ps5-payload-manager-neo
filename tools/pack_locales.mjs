// Vite plugin: 19 translations repeat the same keys, which is over a third of their
// size. Bundle each as an array in en-US key order; src/i18n.js pairs them up again.
// 0 = same as English (i18next falls back to it), x = keys that English lacks (plurals).
import { readFileSync } from 'node:fs'

export default function packLocales() {
  return {
    name: 'pack-locales',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      const file = id.split('?')[0]
      if (!/\/locales\/[^/]+\.json$/.test(file) || file.endsWith('/en-US.json')) return null
      const english = JSON.parse(readFileSync(file.replace(/[^/]+$/, 'en-US.json'), 'utf8'))
      return { code: JSON.stringify(pack(english, JSON.parse(code))), map: null }
    },
  }
}

export function pack(english, locale) {
  const v = Object.keys(english).map(key => key in locale && locale[key] !== english[key] ? locale[key] : 0)
  const x = Object.fromEntries(Object.entries(locale).filter(([key]) => !(key in english)))
  return { v, x }
}
