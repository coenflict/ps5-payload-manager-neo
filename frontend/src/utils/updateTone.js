export const ATTENTION_STATES = ['available', 'approval', 'switch']

// A version the user chose to skip stays on offer until the next check, but asks nothing anymore.
export const isSkipped = item => Boolean(item?.skip && item.skip === item.latest)
// The updater's state is from its last check; a choice made since then already counts.
export const shownState = item => {
  if (item?.policy === 'off') return 'disabled'
  if (item?.state === 'disabled' || (item?.state === 'untracked' && item.pinned)) return 'idle'
  return isSkipped(item) && ['failed', ...ATTENTION_STATES].includes(item.state) ? 'skipped' : item?.state
}
export const needsAttention = item => ['failed', ...ATTENTION_STATES].includes(shownState(item))

// What the light between rail and page shows, and how many payloads wait for a decision.
export function summarizeUpdates(status) {
  const items = (Array.isArray(status?.items) ? status.items : []).filter(needsAttention)
  const failed = items.filter(item => item.state === 'failed').length
  const waiting = items.length - failed
  const channelFailed = ['error', 'failed'].includes(status?.channel?.state)
  const tone = !status ? 'idle' : status.running ? 'working' : failed ? 'fault' : waiting || channelFailed ? 'held' : 'ok'
  return { tone, waiting, failed }
}
