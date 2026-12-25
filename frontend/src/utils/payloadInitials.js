import { parsePayloadName } from './helpers.js'

// Two letters that stand in for a missing icon: ShadowMountPlus -> SM, my_tool.elf -> MT, kstuff -> KS.
export function payloadInitials(name) {
  const bare = parsePayloadName(name).displayName || String(name || '')
  const all = bare.replace(/([a-z\d])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9\u00C0-\uFFFF]+/).filter(Boolean)
  // Nearly every payload could start with "ps5", so it tells nothing apart.
  const words = all.length > 1 ? all.filter(word => !/^ps[45]$/i.test(word)) : all
  const letters = words.length > 1 ? words[0].charAt(0) + words[1].charAt(0) : (words[0] || '').slice(0, 2)
  return (letters || '?').toUpperCase()
}
