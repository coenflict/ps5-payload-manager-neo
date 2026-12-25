// "owner/repo" from what people type or paste: the plain name, or any address
// inside the repository. Empty string when it is neither.
export function parseGithubRepo(input) {
  const text = (typeof input === 'string' ? input : '').trim().replace(/^git@github\.com:/i, '')
    .replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, '')
  const match = /^([a-z\d](?:[a-z\d-]{0,38}))\/([\w.-]{1,100}?)(?:\.git)?(?:[/?#].*)?$/i.exec(text)
  return match && !/^\.+$/.test(match[2]) ? `${match[1]}/${match[2]}` : ''
}

export function formatFileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
}

// Puts a slot at the end of the saved autoload list. Two kstuff builds never run after
// each other, the same rule as in the Autoload editor.
export function appendToAutoload(csv, slot) {
  const list = (typeof csv === 'string' ? csv : '').split(',').filter(Boolean)
  if (list.includes(slot)) return { result: 'present' }
  const isKstuff = entry => entry.toLowerCase().includes('kstuff')
  if (isKstuff(slot) && list.some(isKstuff)) return { result: 'conflict' }
  return { result: 'added', list: [...list, slot].join(',') }
}
