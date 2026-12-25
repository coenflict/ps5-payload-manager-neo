import { saveConfigOnExit } from '../../utils/mutationRequest'
import React, { useState, useEffect, useMemo, useCallback, useRef, useSyncExternalStore } from 'react'
import { ArrowDown, ArrowLeft, ArrowUp, ListOrdered, Loader2, Plus, Timer, Trash2 } from 'lucide-react'
import { cn, cleanDisplayName, isSystemPayload, parsePayloadName, formatSourceTag } from '../../utils/helpers'
import { useTranslation } from 'react-i18next'
import Button, { IconButton } from '../ui/Button'
import LightTrack from '../ui/LightTrack'
import Modal from '../ui/Modal'
import { EmptyState, PageHeader } from '../ui/Page'
import PayloadIcon from '../ui/PayloadIcon'
import Status, { Chip } from '../ui/Status'
import Toggle from '../ui/Toggle'
import { createAutoloadEditorSession } from '../../utils/autoloadEditorSession'
import { installedBuildUnsupported, isDelayToken, loaderNeedsDelay, parseDelay } from '../../utils/autoloadAdvice'
import { useRepository } from '../../contexts/RepositoryContext'
import { useUpdates } from '../../contexts/UpdatesContext'
import { isOfficialSource } from '../../utils/payloadStatus'
import { ATTENTION_STATES } from '../../utils/updateTone'

const START_DELAYS = [0, 3, 5, 10, 20, 30]
const isKstuff = name => String(name || '').toLowerCase().includes('kstuff')

const PayloadText = ({ meta, className }) => (
  <span className="block min-w-0 flex-1">
    <span className={cn('block font-display font-bold text-xl md:text-2xl leading-tight truncate text-fg', className)}>{meta.displayName}</span>
    {(meta.version || meta.sourceName || meta.author) && (
      <span className="flex items-center mt-1 min-w-0">
        {meta.version && <Chip className="shrink-0 mr-2 max-w-[75%]">{meta.version}</Chip>}
        {meta.sourceName && <Chip className={cn('mr-2 min-w-0', meta.version && 'hidden lg:inline-flex')} title={meta.sourceName}>{formatSourceTag(meta.sourceName)}</Chip>}
        {meta.author && <span className="text-base leading-snug text-faint truncate">{meta.author}</span>}
      </span>
    )}
  </span>
)

const AutoloadView = ({
  items = [],
  payloads = [],
  config,
  onSaveConfig,
  onToast,
  delayModal: delayModalProp,
  setDelayModal: setDelayModalProp,
}) => {
  const { t } = useTranslation()
  const repoContext = useRepository()
  const getRepoEntry = repoContext?.getRepoEntry
  const findRepoEntryById = repoContext?.findRepoEntryById
  const { status: updateStatus, firmware } = useUpdates()
  const [subView, setSubView] = useState('list')
  const [localDelayModal, setLocalDelayModal] = useState(false)
  const showDelayModal = delayModalProp !== undefined ? delayModalProp : localDelayModal
  const setShowDelayModal = setDelayModalProp || setLocalDelayModal
  const [customDelay, setCustomDelay] = useState('')
  const customDelayMs = parseDelay(customDelay)
  const [startDraft, setStartDraft] = useState(null) // shown until the saved settings come back
  const [session] = useState(createAutoloadEditorSession)
  const { initialized: isInitialized, enabled, list: autoloadList, saving, error: saveError } =
    useSyncExternalStore(session.subscribe, session.getSnapshot)

  useEffect(() => { session.setSave(onSaveConfig) }, [session, onSaveConfig])
  useEffect(() => { session.initialize(config) }, [session, config])
  useEffect(() => {
    const flush = () => session.flush(saveConfigOnExit)
    window.addEventListener('beforeunload', flush)
    window.addEventListener('pagehide', flush)
    return () => {
      flush()
      window.removeEventListener('beforeunload', flush)
      window.removeEventListener('pagehide', flush)
    }
  }, [session])

  const availableSlots = useMemo(() => {
    if (items && items.length > 0) {
      return items.filter(
        (it) => it.slot && !isSystemPayload(it.filename) && !isSystemPayload(it.name) && it.id !== 'pldmgr' && !autoloadList.includes(it.slot)
      )
    }
    // Fallback if items not loaded yet
    return payloads
      .filter((p) => !p.includes('/mnt/usb') && !isSystemPayload(p))
      .map((p) => {
        const fn = p.split('/').pop()
        return { slot: fn, filename: fn, name: fn }
      })
      .filter((it) => !autoloadList.includes(it.slot))
  }, [items, payloads, autoloadList])

  const getItemInfo = useCallback(
    (key) => (key && items?.find((it) => it.slot === key || it.filename === key || it.path === key)) || null,
    [items]
  )

  const idCounts = useMemo(() => {
    const counts = {}
    if (items) {
      for (const it of items) {
        if (it?.kind === 'repo' && it?.id) {
          counts[it.id] = (counts[it.id] || 0) + 1
        }
      }
    }
    return counts
  }, [items])

  const updateBySlot = useMemo(() => {
    const map = {}
    for (const it of updateStatus?.items || []) if (it?.slot) map[it.slot] = it
    return map
  }, [updateStatus])

  const resolveMeta = useCallback(
    (keyOrItem) => {
      const item = typeof keyOrItem === 'object' ? keyOrItem : getItemInfo(keyOrItem)
      const rawKey = typeof keyOrItem === 'string' ? keyOrItem : (keyOrItem.slot || keyOrItem.filename || '')
      const parsed = parsePayloadName(item?.filename || rawKey)
      const itemObj = item || {
        slot: rawKey,
        filename: rawKey.split('/').pop(),
        name: rawKey.split('/').pop(),
        kind: 'local',
      }

      let displayName, version, author = null, icon = null, sourceName = null, repoMeta = null

      if (itemObj.kind === 'local') {
        displayName = itemObj.name || parsed.displayName
        version = itemObj.version || parsed.version
        sourceName = t("app.dashboard.other_source_badge", "Other source")
      } else {
        repoMeta = (getRepoEntry && itemObj.source_url && itemObj.id)
          ? getRepoEntry(itemObj.source_url, itemObj.id)
          : (findRepoEntryById && itemObj.id ? findRepoEntryById(itemObj.id) : null)
        displayName = repoMeta?.name || itemObj.name || itemObj.id || itemObj.filename
        version = itemObj.version || repoMeta?.version || null
        author = repoMeta?.author || itemObj.author || null
        icon = repoMeta?.icon || null
        const hasDup = Boolean(itemObj.id && idCounts[itemObj.id] > 1)
        const repName = itemObj.source_name || repoMeta?.source_name || null
        const isOfficial = isOfficialSource(repName, itemObj.source_url || repoMeta?.source_url)
        if (!isOfficial && (hasDup || config?.MULTI_SOURCES_ENABLED)) {
          sourceName = repName
        }
      }

      return {
        item,
        repoMeta,
        displayName: cleanDisplayName(displayName || rawKey, version),
        version,
        author,
        icon,
        sourceName,
        iconName: itemObj.filename || displayName || 'Payload',
      }
    },
    [getItemInfo, getRepoEntry, findRepoEntryById, idCounts, config, t]
  )

  const addPayload = (slotKey) => {
    const latest = session.getSnapshot().list
    if (isKstuff(slotKey) && latest.some(isKstuff)) {
      onToast(t("autoload.conflict_kstuff", "The sequence already has a kstuff. Remove that one first."), 'error')
      return
    }
    session.edit(state => ({ list: [...state.list, slotKey] }))
    setSubView('list')
  }
  const addDelay = (ms) => {
    session.edit(state => ({ list: [...state.list, `!${ms}`] }))
    setCustomDelay('')
    setShowDelayModal(false)
    setSubView('list')
  }
  const saveStartDelay = async seconds => {
    setStartDraft(seconds)
    let saved = false
    try { saved = await onSaveConfig({ AUTOLOAD_DELAY: seconds }) === true } catch { /* falls back below */ }
    if (!saved) setStartDraft(null)
  }
  // Rows are rebuilt when the order changes. Focus goes along with the entry, so pressing the same button again keeps moving it.
  const listRef = useRef(null), focusRef = useRef(null)
  useEffect(() => {
    const target = focusRef.current
    focusRef.current = null
    if (!target) return
    const row = listRef.current?.querySelector(`[data-entry="${Math.min(target.index, autoloadList.length - 1)}"]`)
    const buttons = row ? [row.querySelector(`[data-control="${target.control}"]`), ...row.querySelectorAll('[data-control]')] : []
    buttons.find(button => button && !button.disabled)?.focus()
  }, [autoloadList])
  const removePayload = index => {
    focusRef.current = { index, control: 'remove' }
    session.edit(state => ({ list: state.list.filter((_, i) => i !== index) }))
  }
  const insertDelayAfter = (index, token) => session.edit(state => {
    if (state.list[index] !== token) return {}
    focusRef.current = { index: index + 1, control: 'down' }
    return { list: [...state.list.slice(0, index + 1), '!3000', ...state.list.slice(index + 1)] }
  })
  const move = (index, direction) => session.edit(state => {
    const list = [...state.list], target = index + direction
    if (index < 0 || index >= list.length || target < 0 || target >= list.length) return {}
    ;[list[index], list[target]] = [list[target], list[index]]
    focusRef.current = { index: target, control: direction < 0 ? 'up' : 'down' }
    return { list }
  })

  // What the reader should know about one entry, worst first. The entry's stretch of the line takes its colour.
  const noticesFor = (token, index, meta) => {
    const notices = [], update = updateBySlot[meta.item?.slot]
    if (!meta.item && items.length > 0 && !token.startsWith('/mnt/')) {
      notices.push({ tone: 'fault', text: t('autoload.notice_missing', 'No longer on the console, so this entry will fail. Install it again or remove it here.') })
    } else if (installedBuildUnsupported(update, meta.repoMeta, meta.item?.version)) {
      notices.push({ tone: 'fault', text: firmware
        ? t('autoload.notice_firmware', 'The installed build does not support firmware {{firmware}}.', { firmware })
        : t('autoload.notice_firmware_unknown', "The installed build does not support this console's firmware.") })
    }
    if (loaderNeedsDelay(autoloadList, index, meta.item)) {
      notices.push({ tone: 'held', fix: true, text: t('autoload.notice_elfldr', 'elfldr needs a few seconds before the next payload, or it can fail. Add a delay after it, or move it to the end.') })
    }
    if (update && ATTENTION_STATES.includes(update.state)) {
      notices.push({ tone: 'held', quiet: true, text: update.latest
        ? t('autoload.notice_update', 'Version {{version}} waits for you on the Updates page.', { version: update.latest })
        : t('autoload.notice_update_open', 'An update waits for you on the Updates page.') })
    }
    return notices
  }

  if (!isInitialized) {
    return (
      <div role="status" className="flex-1 flex flex-col items-center justify-center p-6 text-lg text-dim">
        <Loader2 aria-hidden="true" className="w-8 h-8 animate-spin text-light mb-4" />
        <span>{t("autoload.loading_config", "Loading autoload settings...")}</span>
      </div>
    )
  }

  const lit = enabled ? 'ok' : 'idle'
  const startDelay = startDraft ?? (Number.isFinite(config?.AUTOLOAD_DELAY) ? config.AUTOLOAD_DELAY : 5)
  const startDelays = START_DELAYS.includes(startDelay) ? START_DELAYS : [...START_DELAYS, startDelay].sort((a, b) => a - b)
  const hasKstuff = autoloadList.some(isKstuff)
  let position = 0

  const controls = (index, name) => (
    <div className="flex shrink-0 self-center ml-3 space-x-1.5 md:space-x-2" role="group" aria-label={name}>
      <IconButton data-control="up" icon={ArrowUp} label={t("autoload.move_up", "Move up")} onClick={() => move(index, -1)} disabled={index === 0} className="w-10 lg:w-12 disabled:opacity-25" />
      <IconButton data-control="down" icon={ArrowDown} label={t("autoload.move_down", "Move down")} onClick={() => move(index, 1)} disabled={index === autoloadList.length - 1} className="w-10 lg:w-12 disabled:opacity-25" />
      <IconButton data-control="remove" icon={Trash2} label={t("autoload.remove", "Remove")} onClick={() => removePayload(index)} look="danger" className="w-10 lg:w-12" />
    </div>
  )

  return (
    <div className="md:h-full flex flex-col min-h-0">
      <PageHeader
        title={t("autoload.title", "Autoload")}
        actions={
          <div className="flex items-center min-h-[3rem]">
            {saving && <Status tone="working" className="hidden sm:inline-flex mr-6">{t("autoload.saving", "Saving")}</Status>}
            <span className="hidden sm:inline mr-3 text-lg text-dim" aria-hidden="true">{enabled ? t("autoload.state_on", "On") : t("autoload.state_off", "Off")}</span>
            <Toggle value={enabled} onChange={value => session.edit({ enabled: value })} label={t("autoload.title", "Autoload")} />
          </div>
        }
      />
      {/* Outside the header, so the switch stays next to the title on a phone. */}
      <p className="shrink-0 -mt-5 mb-8 text-lg leading-snug text-dim max-w-[70ch]">
        {enabled
          ? t("autoload.enable_desc", "These payloads load one after another every time Payload Manager starts.")
          : t("autoload.off_desc", "Autoload is off. Your sequence is kept, but nothing loads when Payload Manager starts.")}
      </p>

      {saveError && (
        <div role="alert" className="panel shrink-0 -mt-3 mb-6 px-5 py-3 flex flex-wrap items-center justify-between">
          <Status tone="fault" className="mr-4 my-1">{t("autoload.save_failed", "Your last change is not saved yet.")}</Status>
          <Button small onClick={() => session.retry()}>{t("active_processes.retry", "Retry")}</Button>
        </div>
      )}

      <div className="md:flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[minmax(0,6fr)_minmax(0,5fr)] lg:gap-x-12">
        <section className={cn('flex-col min-h-0 min-w-0', subView === 'add' ? 'hidden lg:flex' : 'flex')}>
          <div className="flex items-center justify-between shrink-0 min-h-[3rem] mb-3 md:pr-3">
            <h3 className="text-2xl leading-tight">{t("autoload.sequence_title", "Sequence")}</h3>
            <Button small icon={Plus} className="lg:hidden" onClick={() => setSubView('add')}>{t("autoload.add_item_btn", "Add to sequence")}</Button>
          </div>
          <div ref={listRef} className="flex-1 min-h-0 md:overflow-y-auto md:pr-3">
            <div className="flex min-h-[4rem]">
              <LightTrack className="ml-8 md:ml-12" tone={lit} fill={enabled ? 1 : 0} />
              <label className="flex flex-wrap items-center flex-1 min-w-0 pl-4 md:pl-6 pb-3">
                <span className="text-lg text-dim mr-3">{t("autoload.start_delay", "Start delay")}</span>
                <select data-start-delay className="field text-lg" value={startDelay} onChange={e => saveStartDelay(Number(e.target.value))}>
                  {startDelays.map(s => <option key={s} value={s}>{s ? t("autoload.seconds", "{{seconds}} s", { seconds: s }) : t("autoload.no_delay", "None")}</option>)}
                </select>
              </label>
            </div>
            {autoloadList.map((token, i) => {
              if (isDelayToken(token)) {
                const label = t("autoload.delay_item", "{{seconds}} s delay", { seconds: Number(token.slice(1)) / 1000 })
                return (
                  <div key={`${token}-${i}`} data-entry={i} className="flex min-h-[3.75rem]">
                    <LightTrack className="ml-8 md:ml-12" tone={lit} fill={enabled ? 1 : 0} />
                    <div className="flex items-center flex-1 min-w-0 py-1.5 pl-4 md:pl-6">
                      <Timer className="w-6 h-6 text-faint shrink-0 hidden lg:block mx-3" strokeWidth={1.75} />
                      <span className="flex-1 min-w-0 lg:ml-4 text-lg text-dim truncate">{label}</span>
                      {controls(i, label)}
                    </div>
                  </div>
                )
              }
              position++
              const meta = resolveMeta(token), notices = noticesFor(token, i, meta)
              return (
                <div key={`${token}-${i}`} data-entry={i} className="flex min-h-[4.75rem]">
                  <span className={cn('w-8 md:w-12 h-14 mt-2.5 pr-2 md:pr-4 shrink-0 flex items-center justify-end font-display font-bold tabular-nums text-xl md:text-2xl', enabled ? 'text-fg' : 'text-faint')}>{position}</span>
                  <LightTrack tone={enabled ? notices[0]?.tone || 'ok' : 'idle'} fill={enabled ? 1 : 0} />
                  <div className="flex-1 min-w-0 py-2.5 pl-4 md:pl-6">
                    <div className="flex items-center min-h-[3.5rem]">
                      <PayloadIcon icon={meta.icon} name={meta.iconName} className="hidden lg:flex w-12 h-12 !rounded-control mr-4" />
                      <PayloadText meta={meta} />
                      {controls(i, meta.displayName)}
                    </div>
                    {notices.map(notice => (
                      <div key={notice.text} data-notice={notice.tone} className="mt-2 lg:ml-16 flex flex-wrap items-center">
                        <p className={cn('text-base leading-snug max-w-[58ch] mr-4', notice.quiet ? 'text-dim' : notice.tone === 'fault' ? 'text-fault' : 'text-held')}>{notice.text}</p>
                        {notice.fix && <Button small className="mt-1.5 mb-1" onClick={() => insertDelayAfter(i, token)}>{t("autoload.add_delay_after", "Add 3 s delay")}</Button>}
                      </div>
                    ))}
                  </div>
                </div>
              )
            })}
            {autoloadList.length === 0 && (
              <div className="pt-4">
                <EmptyState icon={ListOrdered} title={t("autoload.sequence_empty", "Nothing loads yet")}>
                  {t("autoload.sequence_empty_desc", "Add the payloads you want after every start, in the order they should load.")}
                </EmptyState>
              </div>
            )}
          </div>
        </section>

        <section className={cn('flex-col min-h-0 min-w-0', subView === 'add' ? 'flex' : 'hidden lg:flex')}>
          <div className="flex items-center justify-between shrink-0 min-h-[3rem] mb-3">
            <div className="flex items-center min-w-0">
              <IconButton icon={ArrowLeft} label={t("autoload.back_to_sequence", "Back to sequence")} onClick={() => setSubView('list')} className="mr-4 lg:hidden" />
              <h3 className="text-2xl leading-tight min-w-0">{t("autoload.available_title", "Available payloads")}</h3>
            </div>
            <Button small icon={Timer} className="ml-3 shrink-0" onClick={() => setShowDelayModal(true)}>{t("autoload.add_delay_btn", "Add delay")}</Button>
          </div>
          <div className="flex-1 min-h-0 md:overflow-y-auto md:-mx-4 md:px-4 md:-mt-2 md:pt-2 md:pb-4 space-y-2">
            {availableSlots.map((item) => {
              const meta = resolveMeta(item)
              const blocked = hasKstuff && isKstuff(item.id || item.filename || item.slot)
              return (
                <button
                  key={item.slot}
                  type="button"
                  onClick={() => addPayload(item.slot)}
                  disabled={blocked}
                  className="plate tile bg-bay border border-transparent rounded-tile w-full min-h-[4.5rem] px-4 py-2.5 flex items-center text-left"
                >
                  <PayloadIcon icon={meta.icon} name={meta.iconName} className={cn('w-11 h-11 md:w-12 md:h-12 !rounded-control mr-4', blocked && 'opacity-40')} />
                  <span className="block flex-1 min-w-0">
                    <PayloadText meta={meta} className={blocked ? 'text-dim' : ''} />
                    {blocked && <span className="block mt-1 text-base leading-snug text-dim">{t("autoload.conflict_kstuff", "The sequence already has a kstuff. Remove that one first.")}</span>}
                  </span>
                  {!blocked && <Plus aria-hidden="true" className="w-6 h-6 ml-4 text-dim shrink-0" />}
                </button>
              )
            })}
            {availableSlots.length === 0 && (
              <p className="panel px-5 py-6 text-lg text-dim">{t("autoload.available_empty", "Every installed payload is in the sequence.")}</p>
            )}
          </div>
        </section>
      </div>

      <Modal
        show={showDelayModal}
        title={t("autoload.delay_modal.title", "Add a delay")}
        onClose={() => setShowDelayModal(false)}
        footer={<Button onClick={() => setShowDelayModal(false)}>{t("autoload.delay_modal.cancel", "Cancel")}</Button>}
      >
        <p className="mb-5">{t("autoload.delay_modal.desc", "The next payload waits this long. The delay goes to the end of the sequence.")}</p>
        <div className="grid grid-cols-3 gap-3">
          {[1, 3, 5].map(s => (
            <Button key={s} onClick={() => addDelay(s * 1000)} className="min-h-[4.5rem] text-3xl">
              {t("autoload.seconds", "{{seconds}} s", { seconds: s })}
            </Button>
          ))}
        </div>
        <form className="mt-6" onSubmit={e => { e.preventDefault(); if (customDelayMs) addDelay(customDelayMs) }}>
          <label className="block text-base font-semibold text-fg mb-2" htmlFor="autoload-custom-delay">{t("autoload.delay_modal.custom_delay_label", "Other delay in milliseconds")}</label>
          <div className="flex">
            <input
              id="autoload-custom-delay"
              type="number"
              min="1"
              max="3600000"
              placeholder={t("autoload.delay_modal.placeholder", "e.g. 2500")}
              value={customDelay}
              onChange={(e) => setCustomDelay(e.target.value)}
              className="field flex-1 min-w-0 text-xl"
            />
            <Button type="submit" look="primary" className="ml-3" disabled={!customDelayMs}>{t("autoload.delay_modal.add_btn", "Add")}</Button>
          </div>
        </form>
      </Modal>
    </div>
  )
}

export default AutoloadView
