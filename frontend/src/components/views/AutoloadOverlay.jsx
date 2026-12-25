import React, { useState, useEffect, useMemo, useRef } from 'react'
import { CheckCircle2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn, cleanDisplayName, parsePayloadName } from '../../utils/helpers'
import { useRepository } from '../../contexts/RepositoryContext'
import { useUpdates } from '../../contexts/UpdatesContext'
import Button from '../ui/Button'
import LightTrack from '../ui/LightTrack'
import ShellEdge from '../ui/ShellEdge'
import PayloadIcon from '../ui/PayloadIcon'
import Status, { Chip } from '../ui/Status'
import { autoloadPhase, autoloadSequenceItems, autoloadDisplay, autoloadDelayDisplay } from '../../utils/autoloadProgress'

function useRemainingTime(sampleMs, key, running) {
  const [clock, setClock] = useState({ key, ms: sampleMs })
  if (clock.key !== key) setClock({ key, ms: sampleMs })
  const remaining = clock.key === key ? Math.min(clock.ms, sampleMs) : sampleMs
  useEffect(() => {
    if (!running) return
    let previous = performance.now(), frame, active = true
    const animate = time => {
      if (!active) return
      const delta = Math.max(0, time - previous)
      previous = time
      setClock(value => ({ key, ms: Math.max(0, Math.min(value.ms, sampleMs) - delta) }))
      frame = requestAnimationFrame(animate)
    }
    frame = requestAnimationFrame(animate)
    return () => { active = false; cancelAnimationFrame(frame) }
  }, [sampleMs, key, running])
  return remaining
}

function payloadMetadata(token, items, repository) {
  const item = items.find(item => item.slot === token || item.path === token || item.filename === token)
  const filename = item?.filename || token
  const parsed = parsePayloadName(item?.filename || token.replace(/^repo\/(.+)@[a-f0-9]{8}$/i, '$1'))
  const repo = item?.source_url && item?.id
    ? repository?.getRepoEntry(item.source_url, item.id) || repository?.findRepoEntryById(item.id)
    : repository?.findRepoEntryByFilename(filename)
  // A slot name is no version: "local/kstuff-14.23" only carries one once the item behind it is known.
  const version = item?.version || repo?.version || (item ? parsed.version : null)
  return {
    installed: Boolean(item),
    name: cleanDisplayName(repo?.name || item?.name || parsed.displayName, version || parsed.version),
    version,
    author: repo?.author || item?.author,
    icon: repo?.icon,
    filename,
  }
}

// The first thing on screen after every jailbreak. The plate says where the start stands and
// how to stop it. Beside it one thread of light runs through the sequence, from the start delay to the last payload.
const AutoloadOverlay = ({ status, items = [], itemsLoading = false, onCancel, onFinish, autoReturn = false }) => {
  const { t } = useTranslation()
  const repository = useRepository()
  const budget = useUpdates().status?.budget
  const metadataLoading = itemsLoading || repository?.repoData === null || repository?.loading
  const phase = autoloadPhase(status)
  const isCountdown = phase === 'waiting' || phase === 'countdown'
  const isExecuting = phase === 'executing'
  const isDone = phase === 'done'
  const isUpdating = isExecuting && status.updating === true
  const entries = autoloadSequenceItems(status)
  const { entry_index: entryIndex, current, done: completed, list } = status
  const listRef = useRef(null)
  const { total, done, delayMs, remainingMs } = autoloadDisplay(status, entries.filter(entry => !entry.isDelay).length)
  const displayedMs = useRemainingTime(remainingMs, phase, phase === 'countdown')
  const entryDelay = autoloadDelayDisplay(status)
  const delayRemaining = useRemainingTime(entryDelay.remainingMs, `${phase}:${status.entry_index}`, isExecuting && status.current === 'DELAY')
  const delayProgress = entryDelay.durationMs ? Math.max(0, Math.min(1, 1 - delayRemaining / entryDelay.durationMs)) : 1
  // The updater's budget started before this screen did, so counting from here is always the latest moment.
  const budgetMs = Number.isFinite(budget) && budget > 0 ? budget * 1000 : 0
  const updateRemaining = useRemainingTime(budgetMs, `updates:${budgetMs}`, isUpdating && budgetMs > 0)
  const hasIssues = status.failed > 0 || status.skipped > 0

  useEffect(() => {
    if (!autoReturn || !isDone || hasIssues) return
    const timer = setTimeout(onFinish, 3000)
    return () => clearTimeout(timer)
  }, [autoReturn, isDone, hasIssues, onFinish])

  useEffect(() => {
    const scroller = listRef.current
    if (!scroller || (phase !== 'executing' && phase !== 'done')) return
    const rows = scroller.querySelectorAll('[data-sequence-index]')
    const processedRows = scroller.querySelectorAll('[data-processed="true"]')
    const row = phase === 'done' ? scroller.querySelector('[data-failed="true"]') || rows[rows.length - 1]
      : scroller.querySelector('[data-active="true"]')
        || (Number.isInteger(entryIndex) && entryIndex >= 0 ? scroller.querySelector(`[data-sequence-index="${entryIndex}"]`) : null)
        || processedRows[processedRows.length - 1]
    if (!row) return
    const containerRect = scroller.getBoundingClientRect(), rowRect = row.getBoundingClientRect()
    scroller.scrollTop += rowRect.top - containerRect.top - (scroller.clientHeight - rowRect.height) / 2
  }, [entryIndex, current, completed, phase, list, metadataLoading, items])

  const metadata = useMemo(() => {
    const byToken = {}
    for (const { token, isDelay } of autoloadSequenceItems({ list })) if (!isDelay) byToken[token] = payloadMetadata(token, items, repository)
    return byToken
  }, [list, items, repository])

  const activeIndex = entries.findIndex(entry => entry.active)
  const activeEntry = entries[activeIndex]
  // During a delay the title already names the payload that follows it.
  const subject = activeEntry && (activeEntry.isDelay ? entries.slice(activeIndex + 1).find(entry => !entry.isDelay) : activeEntry)
  const name = subject && metadata[subject.token]?.name

  let title, detail = null
  if (isDone) {
    title = hasIssues ? t('autoload_overlay.done_issues', 'Not everything loaded') : t('autoload_overlay.all_loaded', 'All payloads loaded')
    if (!hasIssues && autoReturn) detail = t('autoload_overlay.returning', 'The dashboard opens in a moment.')
  } else if (isCountdown) {
    title = t('autoload_overlay.starts_in', 'Autoload starts in')
    detail = t('autoload_overlay.abort_hint', "Abort now if you don't want these payloads to load.")
  } else if (isUpdating) {
    title = t('autoload_overlay.updating', 'Checking for updates')
    detail = updateRemaining > 0 && name
      ? t('autoload_overlay.updating_limit', '{{name}} starts in at most {{seconds}} s.', { name, seconds: Math.ceil(updateRemaining / 1000) })
      : t('autoload_overlay.updating_open', 'The installed payload starts as soon as this is done.')
  } else if (activeEntry?.isDelay) {
    title = name ? t('autoload_overlay.delay_before', 'Waiting before {{name}}', { name }) : t('autoload_overlay.delay', 'Waiting')
  } else {
    title = name ? t('autoload_overlay.loading_name', 'Loading {{name}}', { name }) : t('autoload_overlay.loading', 'Loading payloads')
  }

  const failureReason = (token, meta) => !itemsLoading && items.length > 0 && !meta.installed && !token.startsWith('/mnt/')
    ? t('autoload_overlay.reason_missing', 'It is no longer on the console. Install it again or remove it from the sequence.')
    : t('autoload_overlay.reason_launch', 'The console could not start it. The logs in Settings say more.')

  const tone = !isDone ? 'working' : status.failed > 0 ? 'fault' : hasIssues ? 'held' : 'ok'
  let position = 0
  return (
    <div data-autoload-overlay data-tone={tone} className="room room-under fixed inset-0 text-fg z-[9999] overflow-y-auto">
      <div className="relative h-full min-h-[20rem] flex flex-col md:flex-row">
        {/* The console's plate, wide open. Its light says how the whole sequence is doing. */}
        <div className="shell on-plate relative z-10 shrink-0 md:w-[42%] flex flex-col md:justify-center px-5 pt-6 pb-5 md:py-0 md:pl-[5vw] md:pr-6">
          <h2 role="status" className="text-3xl md:text-[3.4vw] leading-tight md:leading-[1.05] md:min-h-[2.1em] flex items-end">
            <span className="min-w-0 break-words line-clamp-2">{title}</span>
          </h2>
          <p data-overlay-figure className="font-display font-bold tabular-nums leading-none mt-1 md:mt-4 -ml-[0.07em] text-8xl md:text-[16vw]">
            {isCountdown ? Math.ceil(displayedMs / 1000) : <>{isDone && hasIssues ? Math.min(total, status.successful || 0) : done}<span className="text-[0.42em] text-faint">/{total}</span></>}
          </p>
          <div className="mt-2 md:mt-5 text-lg md:text-2xl leading-snug text-dim md:min-h-[2.75em] max-w-[34rem]">
            {detail}
            {isDone && hasIssues && (
              <p className="flex flex-wrap -mt-1">
                {status.failed > 0 && <Status tone="fault" className="mt-1 mr-6 md:text-2xl">{t('autoload_overlay.failed', 'Failed')}: {status.failed}</Status>}
                {status.skipped > 0 && <Status tone="idle" className="mt-1 md:text-2xl">{t('autoload_overlay.skipped', 'Skipped')}: {status.skipped}</Status>}
              </p>
            )}
          </div>
          <Button look={isDone ? 'primary' : 'secondary'} onClick={isDone ? onFinish : onCancel} autoFocus={!isDone}
            className="mt-4 md:mt-6 md:self-start md:min-w-[18rem] min-h-[3.5rem] md:min-h-[4rem] md:px-8 text-xl md:text-2xl">
            {isDone ? t('autoload_overlay.return_btn', 'Return to dashboard') : t('autoload_overlay.abort_btn', 'Abort autoload')}
          </Button>
          <ShellEdge tone={tone} className="hidden md:block !w-[7vw]" />
          <ShellEdge side="bottom" tone={tone} className="md:hidden" />
        </div>

        <div ref={listRef} className="relative flex-1 min-w-0 min-h-0 overflow-y-auto flex flex-col pr-5 md:pl-[5vw] md:pr-[4vw]">
          <div className="mt-auto pt-6 shrink-0 h-14 md:h-24 flex">
            <LightTrack className="ml-12 md:ml-20 rounded-t-full overflow-hidden" data-start-fill tone={isCountdown ? 'working' : 'ok'}
              fill={isCountdown ? (delayMs ? 1 - displayedMs / delayMs : 1) : 1} />
          </div>
          {entries.map(entry => {
            const { token, index, isDelay, active, processed, failed, skipped } = entry
            if (isDelay) {
              return <div key={`${index}:${token}`} data-active={active} data-processed={processed} data-sequence-index={index} data-delay-index={index}
                className="flex shrink-0 min-h-[2.5rem] md:min-h-[3.25rem]">
                <LightTrack data-delay-fill className="ml-12 md:ml-20" tone={active ? 'working' : 'ok'} fill={processed ? 1 : active ? delayProgress : 0} />
                <div className={cn('relative flex items-center min-w-0 flex-1 pl-5 md:pl-8 text-base md:text-lg', active ? 'text-light font-semibold' : processed ? 'text-dim' : 'text-faint')}>
                  <span className="truncate">{t('autoload.delay_item', '{{seconds}} s delay', { seconds: entry.durationMs / 1000 })}</span>
                  {active && <span className="ml-auto pl-4 shrink-0 font-display font-bold tabular-nums text-2xl md:text-3xl">{(Math.ceil(delayRemaining / 100) / 10).toFixed(1)}</span>}
                </div>
              </div>
            }
            position++
            const meta = metadata[token]
            return <div key={`${index}:${token}`} data-active={active} data-processed={processed} data-failed={failed} data-sequence-index={index} data-payload-index={index}
              className="flex shrink-0 min-h-[4.5rem] md:min-h-[5.5rem]">
              <span className={cn('w-12 md:w-20 pr-3 md:pr-6 shrink-0 self-center text-right font-display font-bold tabular-nums text-xl md:text-3xl', active || processed ? 'text-fg' : 'text-faint')}>{position}</span>
              <LightTrack tone={failed ? 'fault' : active ? 'working' : skipped ? 'idle' : 'ok'} fill={active || processed ? 1 : 0} />
              <div className="relative flex items-center min-w-0 flex-1 py-2 pl-5 md:pl-8">
                {metadataLoading && !meta.icon
                  ? <div data-icon-pending className="w-11 h-11 md:w-14 md:h-14 rounded-control bg-fill shrink-0" />
                  : <div data-icon-fallback={meta.icon ? undefined : true} className={cn('shrink-0', !active && !processed && 'opacity-50')}>
                    <PayloadIcon icon={meta.icon} name={meta.filename.split('/').pop()} className="w-11 h-11 md:w-14 md:h-14 !rounded-control" />
                  </div>}
                <div className="min-w-0 flex-1 ml-4 md:ml-5">
                  <p className={cn('font-display font-bold text-2xl md:text-3xl leading-tight truncate', active || processed ? 'text-fg' : 'text-faint')}>{meta.name}</p>
                  {failed ? <p className="text-base leading-snug text-fault max-w-[60ch]">{failureReason(token, meta)}</p>
                    : skipped ? <p className="text-base leading-snug text-dim">{t('autoload_overlay.reason_self', 'Payload Manager does not load itself.')}</p>
                      : (meta.version || meta.author) && <p className="flex items-center mt-1 min-w-0">
                        {meta.version && <Chip className="shrink-0 mr-2.5 max-w-[75%]">{meta.version}</Chip>}
                        {meta.author && <span className="text-base leading-snug text-faint truncate">{meta.author}</span>}
                      </p>}
                </div>
                <div className="shrink-0 ml-4">
                  {active ? <Status tone="working" className="md:text-xl"><span className="sr-only lg:not-sr-only">{isUpdating ? t('autoload_overlay.checking_row', 'Checking') : t('autoload_overlay.executing', 'Loading')}</span></Status>
                    : failed ? <Status tone="fault" className="hidden lg:inline-flex text-xl">{t('autoload_overlay.failed', 'Failed')}</Status>
                      : skipped ? <Status tone="idle" className="hidden lg:inline-flex text-xl">{t('autoload_overlay.skipped', 'Skipped')}</Status>
                        : processed && <CheckCircle2 className="w-6 h-6 md:w-7 md:h-7 text-fg" strokeWidth={1.75} />}
                </div>
              </div>
            </div>
          })}
          <div className="mb-auto pb-6 shrink-0 h-14 md:h-24 flex">
            <LightTrack className="ml-12 md:ml-20 rounded-b-full overflow-hidden" fill={isDone ? 1 : 0} fillClassName="transition-[height] duration-700 ease-out motion-reduce:transition-none" />
          </div>
        </div>
      </div>
    </div>
  )
}

export default AutoloadOverlay
