export const ATTENTION_STATES = ['available', 'approval', 'switch']

// What the light between rail and page shows, and how many payloads wait for a decision.
export function summarizeUpdates(status) {
  const items = Array.isArray(status?.items) ? status.items : []
  const waiting = items.filter(item => ATTENTION_STATES.includes(item?.state)).length
  const failed = items.filter(item => item?.state === 'failed').length
  const channelFailed = ['error', 'failed'].includes(status?.channel?.state)
  const tone = !status ? 'idle' : status.running ? 'working' : failed ? 'fault' : waiting || channelFailed ? 'held' : 'ok'
  return { tone, waiting, failed }
}
