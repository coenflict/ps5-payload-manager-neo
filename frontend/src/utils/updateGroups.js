import { needsAttention, shownState } from './updateTone.js'

const RANK = ['failed', 'switch', 'approval', 'available', 'incompatible', 'offline', 'untracked', 'disabled']
const HELD = ['incompatible', 'offline', 'untracked', 'disabled']
// States a payload only passes through while a check runs.
export const PASSING_STATES = ['idle', 'pending', 'checking', 'downloading']

export const POLICIES = ['safe', 'auto', 'notify', 'off']

const groupOf = (item, before) => needsAttention(item) ? 'waiting'
  : HELD.includes(shownState(item)) ? 'held'
  : PASSING_STATES.includes(shownState(item)) && before ? before : 'settled'

// slot -> group. Payloads keep their place while they are being checked, so rows
// don't jump away from under the pointer.
export function placeUpdates(items, before = {}) {
  const place = {}
  for (const item of Array.isArray(items) ? items : []) if (item?.slot) place[item.slot] = groupOf(item, before[item.slot])
  return place
}

const rank = item => { const i = RANK.indexOf(shownState(item)); return i < 0 ? RANK.length : i }

// By what the user has to do; inside a group the autoload list first, then the most urgent.
export function groupUpdates(items, place = placeUpdates(items)) {
  const groups = { waiting: [], settled: [], held: [] }
  for (const item of Array.isArray(items) ? items : []) if (item?.slot) groups[place[item.slot] || 'settled'].push(item)
  for (const [name, list] of Object.entries(groups)) list.sort((a, b) => Number(Boolean(b.autoload)) - Number(Boolean(a.autoload))
    || (name === 'settled' ? 0 : rank(a) - rank(b)) || String(a.name).localeCompare(String(b.name)))
  return groups
}

export const statusTone = state => state === 'failed' ? 'fault'
  : ['available', 'approval', 'switch'].includes(state) ? 'held'
  : ['current', 'updated'].includes(state) ? 'ok'
  : ['checking', 'downloading'].includes(state) ? 'working' : 'idle'

export const defaultPolicy = item => item.policy_default || (item.sensitive ? 'notify' : 'safe')
// The default is stored as "no choice", so a later Neo can still improve it.
export const policyChange = (item, policy) => ({ policy: policy === defaultPolicy(item) ? '' : policy })

// "https://github.com/owner/repo/releases/tag/v1" -> "owner/repo"; other hosts keep their address.
export const repoLabel = repo => String(repo || '').trim().replace(/^https?:\/\/(www\.)?github\.com\//i, '').replace(/^https?:\/\//i, '')
  .replace(/\/(releases|tree|blob)(\/.*)?$/, '').replace(/(\.git)?\/*$/, '')

export const isRepoAddress = text => /^((github\.com\/)?[\w.-]+\/[\w.-]+|https?:\/\/[^\s/]+\/[\w.-]+\/[\w.-]+(\/\S*)?)$/i.test(String(text || '').trim())
