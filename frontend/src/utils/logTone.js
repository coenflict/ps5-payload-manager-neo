// Lines come from many payloads and have no level, so failures are recognised by their words.
const TROUBLE = /\b(error|errors|fail|fails|failed|failure|fatal|panic|crash|crashed|invalid|unreadable|denied|refused|cannot|can't|unable|timed out|timeout|corrupt|mismatch)\b|\bcould not\b/i
const CLEAN = /\b(?:no|0|without)\s+(?:errors?|fail(?:ed|ures?)|crash(?:es)?)\b|\b(?:errors?|failed|failures)\s*[:=]\s*0\b/gi

export const isTroubleLine = line => TROUBLE.test(String(line).replace(CLEAN, ''))

// "[PLDMGR] text" -> ["[PLDMGR]", "text"], so the sender can step back behind the message.
export function splitLogLine(line) {
  const match = /^(\s*(?:\[[^\]\n]{1,40}\]\s*)+)([\s\S]*)$/.exec(String(line))
  return match && match[2] ? [match[1].trim(), match[2]] : ['', String(line)]
}
