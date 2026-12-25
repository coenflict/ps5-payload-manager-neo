import React, { useState, useEffect, useMemo, useLayoutEffect, useCallback } from 'react'
import { CloudDownload, HardDrive, Package, RefreshCw, Trash2, Upload } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { QRCodeSVG } from 'qrcode.react'
import { cn, isPS5, isIOS, isSystemPayload } from '../../utils/helpers'
import { getPayloadStatus, isOfficialSource, resolveSourceDisplayName, isRepositoryPayloadVisible } from '../../utils/payloadStatus'
import { filterCatalog, groupCatalog } from '../../utils/catalog'
import { ATTENTION_STATES } from '../../utils/updateTone'
import { slug } from '../../utils/versions'
import { formatSyncTime } from '../../utils/syncTime'
import PayloadName from '../ui/PayloadName'
import Modal from '../ui/Modal'
import Button, { IconButton } from '../ui/Button'
import Status from '../ui/Status'
import PayloadIcon from '../ui/PayloadIcon'
import { EmptyState, Section } from '../ui/Page'
import { useRepository } from '../../contexts/RepositoryContext'
import { useUpdates } from '../../contexts/UpdatesContext'
import PayloadCard from '../ui/PayloadCard'
import PayloadDetailPanel from '../ui/PayloadDetailPanel'
import AddFromGithub from './AddFromGithub'

const DEFAULT_FILTERS = { search: '', category: '', source: '', show: 'all' }
const LIST = 'grid grid-cols-1 xl:grid-cols-2 gap-2'
// The USB import is a page of its own; coming back from it returns to the tab it was opened from.
let returnTab = null

const Select = ({ label, value, onChange, children }) => (
  <select aria-label={label} title={label} value={value} onChange={event => onChange(event.target.value)}
    className="field w-full min-w-0 text-base">{children}</select>
)

const StorageHub = ({
  items = [],
  self = null,
  payloads = [],
  onInstall,
  onDelete,
  onUpload,
  onImportFromUsb,
  config,
  ip,
  scrollTarget,
  onClearScrollTarget,
  selectedPayload: selectedPayloadProp,
  onSelectPayload,
  onClosePayload,
  conflictPrompt: externalConflictPrompt,
  setConflictPrompt: externalSetConflictPrompt,
  externalLinkUrl,
  setExternalLinkUrl,
  installingPayloadId = null,
  onLaunch,
  onNavigate,
  onRefresh,
  onSaveConfig,
  showConfirm,
  addToast,
}) => {
  const { t, i18n } = useTranslation()
  const multiSources = config?.MULTI_SOURCES_ENABLED === true

  const { sources, repoData, loading, error, fetchRemote, findRepoEntryById } = useRepository()
  const { status: updates, firmware: updateFirmware, reload: reloadUpdates } = useUpdates()
  const firmware = updateFirmware || self?.firmware || ''

  const [tab, setTab] = useState(() => returnTab || 'catalog') // catalog, installed, add
  useEffect(() => { returnTab = null }, [])
  const [filters, setFilters] = useState(DEFAULT_FILTERS)
  const setFilter = (name, value) => setFilters(previous => ({ ...previous, [name]: value }))
  const [sortMode, setSortMode] = useState(() => {
    return localStorage.getItem('repoSortMode') || 'name'
  })

  const [localConflictPrompt, setLocalConflictPrompt] = useState(null)
  const conflictPrompt = externalConflictPrompt !== undefined ? externalConflictPrompt : localConflictPrompt
  const setConflictPrompt = externalSetConflictPrompt || setLocalConflictPrompt

  const [localSelectedPayload, setLocalSelectedPayload] = useState(null)
  const selectedPayload = selectedPayloadProp !== undefined ? selectedPayloadProp : localSelectedPayload
  const setSelectedPayload = onSelectPayload || setLocalSelectedPayload
  const [savedScroll, setSavedScroll] = useState(0)

  const handlePayloadSelect = (payloadData) => {
    const mainEl = document.querySelector('main')
    if (mainEl) setSavedScroll(mainEl.scrollTop)
    if (onSelectPayload) {
      onSelectPayload(payloadData)
    } else {
      setSelectedPayload(payloadData)
    }
  }

  const handleCloseDetail = useCallback(() => {
    if (onClosePayload) {
      onClosePayload()
    } else {
      setSelectedPayload(null)
    }
  }, [onClosePayload, setSelectedPayload])

  const handleSortChange = (mode) => {
    setSortMode(mode)
    localStorage.setItem('repoSortMode', mode)
  }

  useEffect(() => {
    if (scrollTarget) {
      const timer = setTimeout(() => {
        setTab(scrollTarget === 'usb-storage' ? 'add' : 'catalog')
        if (onClearScrollTarget) onClearScrollTarget()
      }, 0)
      return () => clearTimeout(timer)
    }
  }, [scrollTarget, onClearScrollTarget])

  /* ---- Source-grouped data with statusInfo ---- */
  const enrichedSources = useMemo(() => {
    return (sources || []).map((src) => {
      const rawPayloads = src.payloads || []
      const filteredPayloads = rawPayloads.filter((p) => isRepositoryPayloadVisible(p, src.url))
      const enrichedPayloads = filteredPayloads.map((p) => {
        const statusInfo = getPayloadStatus({
          payload: p,
          srcUrl: src.url,
          items,
          self,
          sources,
          multiSources,
        })
        return {
          ...p,
          statusInfo,
          isInstalled: statusInfo.isInstalled,
          isUpdate: statusInfo.isUpdate,
        }
      })

      return {
        ...src,
        payloads: enrichedPayloads,
      }
    })
  }, [sources, items, multiSources, self])

  // eslint-disable-next-line react-hooks/preserve-manual-memoization
  const resolvedPayloadData = useMemo(() => {
    if (!selectedPayload) return null

    // A deep link only names a payload. Until the catalog has it there is nothing to show or install.
    const targetPayload = selectedPayload.payload || null

    const targetIdentifier =
      selectedPayload.payload?.id ||
      selectedPayload.id ||
      selectedPayload.payload?.filename ||
      selectedPayload.filename ||
      (typeof selectedPayload === 'string' ? selectedPayload : null)

    const targetSrcId = selectedPayload.srcId || null
    const targetSrcUrl = selectedPayload.srcUrl || null

    // Check candidate sources from enrichedSources first so that fresh status is always picked up
    const candidateSources = targetSrcId
      ? [
          enrichedSources.find((s) => s.id === targetSrcId),
          ...enrichedSources.filter((s) => s.id !== targetSrcId),
        ].filter(Boolean)
      : (targetSrcUrl
          ? [
              enrichedSources.find((s) => s.url === targetSrcUrl),
              ...enrichedSources.filter((s) => s.url !== targetSrcUrl),
            ].filter(Boolean)
          : enrichedSources)

    for (const src of candidateSources) {
      const match = src.payloads?.find(
        (candidate) =>
          (targetIdentifier && candidate.id === targetIdentifier) ||
          (targetIdentifier && candidate.filename === targetIdentifier) ||
          (targetIdentifier && candidate.filename?.toLowerCase() === targetIdentifier.toLowerCase()) ||
          (targetPayload && (candidate.id === targetPayload.id || candidate.filename === targetPayload.filename))
      )
      if (match) {
        return {
          payload: match,
          srcId: src.id,
          srcUrl: src.url,
          statusInfo: match.statusInfo,
          isInstalled: match.isInstalled,
          isUpdate: match.isUpdate,
        }
      }
    }

    if (targetPayload && (targetPayload.name || targetPayload.id || targetPayload.filename)) {
      const srcUrl =
        targetSrcUrl ||
        (targetSrcId ? enrichedSources.find((s) => s.id === targetSrcId)?.url : enrichedSources[0]?.url) ||
        ''
      const statusInfo = getPayloadStatus({
        payload: targetPayload,
        srcUrl,
        items,
        self,
        sources,
        multiSources,
      })
      return {
        ...selectedPayload,
        payload: targetPayload,
        srcId: targetSrcId || enrichedSources[0]?.id || '',
        srcUrl,
        statusInfo,
        isInstalled: statusInfo.isInstalled,
        isUpdate: statusInfo.isUpdate,
      }
    }

    return null
  }, [selectedPayload, enrichedSources, items, sources, multiSources, self])

  const currentDetailId =
    resolvedPayloadData?.payload?.id ||
    (resolvedPayloadData?.payload
      ? slug(resolvedPayloadData.payload.name || resolvedPayloadData.payload.filename)
      : null)
  const isDetailInstalling = Boolean(installingPayloadId && currentDetailId === installingPayloadId)

  useLayoutEffect(() => {
    const mainEl = document.querySelector('main')
    if (!mainEl) return

    if (resolvedPayloadData) {
      mainEl.scrollTop = 0
    } else {
      mainEl.scrollTop = savedScroll
    }
  }, [resolvedPayloadData, savedScroll])

  useEffect(() => {
    if (selectedPayload && !resolvedPayloadData && !loading && repoData) {
      handleCloseDetail()
    }
  }, [selectedPayload, resolvedPayloadData, loading, repoData, handleCloseDetail])

  const handleInstallClick = (payload, srcId, srcUrl, statusInfo) => {
    // If there is an install conflict across repositories
    if (statusInfo?.hasConflict && statusInfo?.conflictSlot) {
      const srcObj = enrichedSources.find((s) => s.id === srcId || s.url === srcUrl)
      setConflictPrompt({
        payload,
        srcId,
        srcUrl,
        conflictSlot: statusInfo.conflictSlot,
        thisSourceName: srcObj?.name || 'this repository',
      })
      return
    }

    onInstall(payload, srcId, srcUrl)
  }

  const conflictModal = (
    <Modal
      show={Boolean(conflictPrompt)}
      title={t("storage_hub.conflict_title", "Payload Conflict")}
      onClose={() => setConflictPrompt(null)}
      footer={
        <>
          <Button onClick={() => setConflictPrompt(null)}>{t("common.cancel", "Cancel")}</Button>
          <Button
            onClick={() => {
              const cp = conflictPrompt
              setConflictPrompt(null)
              onInstall(cp.payload, cp.srcId, cp.srcUrl, {
                mode: 'replace',
                replaceSlot: cp.conflictSlot.slot,
              })
            }}
          >
            {t("storage_hub.conflict_replace", "Replace")}
          </Button>
          <Button
            look="primary"
            onClick={() => {
              const cp = conflictPrompt
              setConflictPrompt(null)
              onInstall(cp.payload, cp.srcId, cp.srcUrl, {
                mode: 'keep_both',
              })
            }}
          >
            {t("storage_hub.conflict_keep_both", "Keep both")}
          </Button>
        </>
      }
    >
      <p>
        {conflictPrompt &&
          t(
            "storage_hub.conflict_message",
            "\"{{name}}\" is already installed from {{otherSource}} ({{version}}). Install from {{thisSource}} too?",
            {
              name: conflictPrompt.payload.name || conflictPrompt.payload.id,
              otherSource: resolveSourceDisplayName(conflictPrompt.conflictSlot, sources),
              version: conflictPrompt.conflictSlot.version || "",
              thisSource: conflictPrompt.thisSourceName,
            }
          )}
      </p>
    </Modal>
  )

  if (selectedPayload && !resolvedPayloadData && (loading || !repoData)) {
    return (
      <div className="py-24 flex flex-col items-center">
        <div className="ps5-robust-spinner" />
        <p className="mt-5 text-lg text-dim" role="status">{t("storage_hub.loading", "Loading repository...")}</p>
      </div>
    )
  }

  if (resolvedPayloadData) {
    return (
      <div className="w-full min-w-0 max-w-full">
        <PayloadDetailPanel
          payload={resolvedPayloadData.payload}
          srcId={resolvedPayloadData.srcId}
          srcUrl={resolvedPayloadData.srcUrl}
          statusInfo={resolvedPayloadData.statusInfo}
          isInstalled={resolvedPayloadData.isInstalled}
          isUpdate={resolvedPayloadData.isUpdate}
          isInstalling={isDetailInstalling}
          firmware={firmware}
          onDelete={onDelete}
          onLaunch={slot => {
            const p = resolvedPayloadData.payload, installed = resolvedPayloadData.statusInfo?.installedSlot
            onLaunch(slot, { name: p.name, path: installed?.path || p.filename, version: installed?.version || p.version, icon: p.icon })
          }}
          externalLinkUrl={externalLinkUrl}
          setExternalLinkUrl={setExternalLinkUrl}
          onClose={handleCloseDetail}
          onInstall={(p, sid, surl, sInfo) => {
            handleInstallClick(p, sid, surl, sInfo || resolvedPayloadData.statusInfo)
          }}
        />
        {conflictModal}
      </div>
    )
  }

  /* ---- Catalog ---- */
  const allPayloads = enrichedSources.flatMap(src => src.payloads.map(p => ({ ...p, srcId: src.id, srcUrl: src.url, srcName: src.name })))
  const categoryName = category => category ? t(`category.${category}`, category) : t("storage_hub.uncategorized", "Uncategorized")
  const categories = [...new Set(allPayloads.map(p => p.category || ''))].sort((a, b) => categoryName(a).localeCompare(categoryName(b)))
  const { entries, hidden } = filterCatalog(allPayloads, filters)
  const groups = groupCatalog(entries, { sort: sortMode, categoryName })
  const lastSync = Math.max(0, ...enrichedSources.map(src => src.last_update || 0))
  const groupTitle = group => group.title || {
    updates: t("storage_hub.group_updates", "Updates available"),
    rest: t("storage_hub.group_rest", "Payloads"),
    'other-firmware': firmware
      ? t("storage_hub.group_other_firmware", "Not for firmware {{firmware}}", { firmware })
      : t("storage_hub.group_other_firmware_unknown", "For other firmwares"),
  }[group.id]
  const failedSources = enrichedSources.filter(src => src.error)

  const catalog = (
    <section id="cloud-repository" className="min-w-0">
      <div className={cn('grid gap-3 mb-6 grid-cols-2', enrichedSources.length > 1
        ? 'lg:grid-cols-4 min-[1700px]:grid-cols-[minmax(0,1fr)_repeat(4,12.5rem)]' : 'lg:grid-cols-3 min-[1700px]:grid-cols-[minmax(0,1fr)_repeat(3,12.5rem)]')}>
        <input type="search" value={filters.search} onChange={event => setFilter('search', event.target.value)}
          onKeyDown={event => { if (event.key === 'Escape') setFilter('search', '') }}
          aria-label={t("storage_hub.search_placeholder", "Search by name, maker or description")}
          placeholder={t("storage_hub.search_short", "Search payloads")}
          className="field w-full col-span-2 lg:col-span-full min-[1700px]:col-span-1 text-lg" />
        <Select label={t("storage_hub.filter_show", "Show")} value={filters.show} onChange={value => setFilter('show', value)}>
          <option value="all">{t("storage_hub.show_all", "Everything")}</option>
          <option value="updates">{t("storage_hub.group_updates", "Updates available")}</option>
          <option value="new">{t("storage_hub.show_new", "Not installed")}</option>
          <option value="firmware">{t("storage_hub.show_firmware", "Hide other firmwares")}</option>
        </Select>
        <Select label={t("storage_hub.sort_category", "Category")} value={filters.category} onChange={value => setFilter('category', value)}>
          <option value="">{t("storage_hub.all_categories", "All categories")}</option>
          {categories.filter(Boolean).map(category => <option key={category} value={category}>{categoryName(category)}</option>)}
        </Select>
        {enrichedSources.length > 1 && (
          <Select label={t("storage_hub.filter_source", "Source")} value={filters.source} onChange={value => setFilter('source', value)}>
            <option value="">{t("storage_hub.all_sources", "All sources")}</option>
            {enrichedSources.map(src => <option key={src.id} value={src.id}>{src.name}</option>)}
          </Select>
        )}
        <Select label={t("storage_hub.sort_by", "Sort by:")} value={sortMode} onChange={handleSortChange}>
          <option value="name">{t("storage_hub.sorted_name", "By name")}</option>
          <option value="category">{t("storage_hub.sorted_category", "By category")}</option>
          <option value="update_time">{t("storage_hub.sorted_time", "Newest first")}</option>
        </Select>
      </div>

      {error && allPayloads.length > 0 && (
        <Status tone="fault" className="mb-6 leading-snug">{t("storage_hub.saved_list", "The catalog could not be refreshed. This is the list from last time.")}</Status>
      )}
      {failedSources.map(src => (
        <div key={src.id} className="mb-6">
          <Status tone="fault" className="leading-snug">{t("storage_hub.source_failed", "{{name}} could not be refreshed", { name: src.name })}</Status>
        </div>
      ))}

      {loading && !repoData ? (
        <div className="panel py-20 flex flex-col items-center">
          <div className="ps5-robust-spinner" />
          <p className="mt-5 text-lg text-dim" role="status">{t("storage_hub.syncing", "Syncing with Repository...")}</p>
        </div>
      ) : allPayloads.length === 0 ? (
        error ? (
          <EmptyState icon={CloudDownload} title={t("storage_hub.repo_unavailable", "Repository Unavailable")}
            action={<Button look="primary" busy={loading} onClick={() => fetchRemote(true)}>{t("storage_hub.retry_btn", "Retry Connection")}</Button>}>
            {t("storage_hub.repo_unavailable_desc", "Check your internet connection and try again.")}
          </EmptyState>
        ) : <EmptyState icon={CloudDownload} title={t("storage_hub.repo_empty", "Repository is empty")} />
      ) : groups.length === 0 ? (
        <EmptyState icon={Package} title={t("storage_hub.no_match", "No payload matches")}
          action={<Button look="primary" onClick={() => setFilters(DEFAULT_FILTERS)}>{t("storage_hub.show_everything", "Show everything")}</Button>} />
      ) : groups.map((group, index) => (
        <Section key={group.id} className="mb-8" title={index === 0 && group.id === 'rest' ? '' : groupTitle(group)}
          actions={(index > 0 || group.id !== 'rest') && <span className="text-base text-dim">{t("storage_hub.payload_count", "{{count}} payloads", { count: group.entries.length })}</span>}>
          <div className={LIST}>
            {group.entries.map(({ srcId, srcUrl, srcName, ...p }) => (
              <PayloadCard
                key={`${srcId}/${p.id || p.filename}`}
                payload={p}
                statusInfo={p.statusInfo}
                firmware={firmware}
                sourceName={filters.source || isOfficialSource(srcName, srcUrl) ? '' : srcName}
                onClick={() =>
                  handlePayloadSelect({
                    payload: p,
                    srcId,
                    srcUrl,
                    statusInfo: p.statusInfo,
                    isInstalled: p.isInstalled,
                    isUpdate: p.isUpdate,
                  })
                }
              />
            ))}
          </div>
        </Section>
      ))}

      {hidden > 0 && (
        <div className="flex flex-wrap items-center -m-1.5">
          <span className="m-1.5 text-lg text-dim">{t("storage_hub.hidden_firmware", "Hidden because they are for other firmwares: {{total}}", { total: hidden })}</span>
          <Button small className="m-1.5" onClick={() => setFilter('show', 'all')}>{t("storage_hub.show_them", "Show them")}</Button>
        </div>
      )}
    </section>
  )

  /* ---- Installed ---- */
  const installedItems = items
    .filter(item => item?.slot && item.id !== 'pldmgr' && !isSystemPayload(item.filename) && !isSystemPayload(item.name))
    .map(item => {
      const entry = item.kind === 'repo' ? findRepoEntryById(item.id, item.source_url) : null
      const update = updates?.items?.find(row => row.slot === item.slot)
      return { item, entry, update, name: item.name || entry?.name || update?.name || item.filename }
    })
    .sort((a, b) => a.name.localeCompare(b.name))

  const originOf = ({ item, update }) => update?.pinned && update.repo
    ? t("storage_hub.origin_repo", "Follows {{repo}}", { repo: update.repo })
    : item.kind === 'repo' ? resolveSourceDisplayName(item, sources)
      : item.origin === 'usb' ? t("storage_hub.origin_usb", "Added from USB") : t("storage_hub.origin_upload", "Uploaded by you")

  const installed = installedItems.length === 0 ? (
    <EmptyState icon={Package} title={t("storage_hub.none_installed", "Nothing installed yet")}
      action={<Button look="primary" onClick={() => setTab('catalog')}>{t("storage_hub.browse", "Browse the catalog")}</Button>} />
  ) : (
    <div className={cn(LIST, 'xl:gap-x-10')}>
      {installedItems.map(row => {
        const { item, entry, update, name } = row
        const version = item.version || t("updates.unknown_version", "unknown version")
        const waiting = ATTENTION_STATES.includes(update?.state)
        const content = (
          <>
            <PayloadIcon icon={entry?.icon} name={item.filename} className="w-12 h-12 sm:w-14 sm:h-14 rounded-control" />
            <span className="block ml-3 sm:ml-4 flex-1 min-w-0">
              <PayloadName path={item.filename} hideVersion hideIcon displayName={name} className="font-display text-xl text-fg" />
              <span className="sm:hidden block truncate text-base leading-snug text-dim">{version}</span>
              <span className="block truncate text-base leading-snug text-dim">{originOf(row)}</span>
            </span>
            <span className="ml-4 shrink-0 flex flex-col items-end text-right">
              {waiting && <Status tone="held">{t("storage_hub.update_badge", "Update")}</Status>}
              <span className="hidden sm:block max-w-[10rem] truncate text-base text-dim">{version}</span>
            </span>
          </>
        )
        const rowClass = 'group flex-1 min-w-0 flex items-center p-3 pr-4 text-left bg-bay border border-transparent rounded-tile'
        // A waiting update is decided on the Updates page; everything else opens its catalog entry, if it has one.
        const open = waiting ? () => onNavigate('updates') : entry && (() => handlePayloadSelect({ payload: entry, srcId: entry.source_id, srcUrl: entry.source_url }))
        return (
          <div key={item.slot} className="flex items-stretch min-w-0" data-installed={item.slot}>
            {open ? <button type="button" className={cn('plate tile', rowClass)} onClick={open}>{content}</button> : <div className={rowClass}>{content}</div>}
            <IconButton icon={Trash2} look="quiet" label={t("storage_hub.remove_name", "Remove {{name}}", { name })} className="ml-2 h-auto rounded-tile"
              onClick={() => onDelete(item.slot, name)} />
          </div>
        )
      })}
    </div>
  )

  /* ---- Add your own ---- */
  const usbFiles = payloads.filter(p => p.includes('/mnt/usb'))
  const add = (
    <div className="xl:flex xl:items-start">
      <Section title={t("github.title", "From GitHub")} className="xl:flex-1 min-w-0">
        <AddFromGithub firmware={firmware} showConfirm={showConfirm} onLaunch={onLaunch} onSaveConfig={onSaveConfig} onNavigate={onNavigate} addToast={addToast}
          onInstalled={() => { onRefresh(); reloadUpdates() }} />
      </Section>
      <div className="xl:flex-1 xl:ml-8 min-w-0">
        <section id="usb-storage">
          <Section title={t("storage_hub.from_usb", "From a USB drive")}>
            {usbFiles.length === 0 ? (
              <div className="panel p-5 md:p-6 flex items-start">
                <HardDrive className="w-8 h-8 mr-5 shrink-0 text-faint" strokeWidth={1.5} />
                <div className="min-w-0 text-lg leading-snug text-dim max-w-[60ch]">
                  <p className="text-fg">{t("storage_hub.no_usb_payloads", "No USB Payloads Found")}</p>
                  {config?.SCAN_USB_PAYLOADS ? (
                    <p className="mt-1">{t("storage_hub.usb_hint", "Put an .elf or .bin file on a USB drive and plug it into the console.")}</p>
                  ) : (
                    <p className="mt-1">
                      {t("storage_hub.usb_scan_disabled_1", "Extended USB scanning is currently disabled.")}{' '}
                      <span
                        dangerouslySetInnerHTML={{
                          __html: t(
                            "storage_hub.usb_scan_disabled_2",
                            "Enable <strong>\"Scan USB Payloads\"</strong> in settings to search for payloads on connected drives."
                          ),
                        }}
                      />
                    </p>
                  )}
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2">
                {usbFiles.map(path => (
                  <div key={path} className="panel flex flex-wrap items-center p-4 pl-5">
                    <div className="flex-1 min-w-[12rem] mr-4 my-1">
                      <PayloadName path={path} hideIcon className="font-display text-xl text-fg" hideVersion />
                      <p className="text-base leading-snug text-dim break-all">{path}</p>
                    </div>
                    <Button className="my-1" onClick={() => { returnTab = 'add'; onImportFromUsb(path) }}>{t("storage_hub.import_btn", "Import")}</Button>
                  </div>
                ))}
              </div>
            )}
          </Section>
        </section>

        <Section title={t("storage_hub.from_device", "From a phone or computer")}>
          <div className="panel p-5 md:p-6 flex items-center">
            {isPS5 ? (
              <>
                <div className="p-3 mr-6 shrink-0 bg-white rounded-control"><QRCodeSVG value={`http://${ip}:8084`} size={140} level="M" /></div>
                <div className="min-w-0">
                  <p className="text-lg leading-snug text-dim">{t("storage_hub.device_hint", "Open this address on a phone or computer in the same network and upload the file there.")}</p>
                  <p className="mt-2 font-display font-bold text-2xl text-fg break-all">{ip}:8084</p>
                </div>
              </>
            ) : (
              <div className="min-w-0">
                <p className="text-lg leading-snug text-dim">{t("storage_hub.upload_hint", "Choose an .elf or .bin file on this device. It is stored on the console.")}</p>
                <label data-upload className="plate relative mt-4 inline-flex items-center justify-center min-h-[3rem] px-5 border border-transparent rounded-control bg-fill text-fg font-display font-bold text-lg cursor-pointer overflow-hidden">
                  <Upload className="w-5 h-5 mr-2.5 shrink-0" />
                  <span>{t("storage_hub.upload_btn", "Upload a file")}</span>
                  <input type="file" aria-label={t("storage_hub.upload_btn", "Upload a file")} className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                    onChange={onUpload} accept={isIOS ? undefined : ".elf,.bin"} />
                </label>
              </div>
            )}
          </div>
        </Section>
      </div>
    </div>
  )

  const tabs = [
    { id: 'catalog', label: t("storage_hub.tab_catalog", "Catalog"), count: allPayloads.length },
    { id: 'installed', label: t("storage_hub.installed_badge", "Installed"), count: installedItems.length },
    { id: 'add', label: t("storage_hub.tab_add", "Add your own") },
  ]
  return (
    <div className="min-w-0">
      {conflictModal}
      <div className="flex items-start justify-between mb-6">
        <h2 className="min-w-0 text-4xl md:text-5xl leading-none text-fg pt-1">{t("storage_hub.title", "Get payloads")}</h2>
        <div className="ml-4 flex items-center">
          {lastSync > 0 && <span className="hidden sm:block mr-4 text-base text-dim text-right">
            {t("storage_hub.last_sync", "Last sync: {{date}}", { date: formatSyncTime(lastSync, i18n.resolvedLanguage, isPS5) })}
          </span>}
          <IconButton icon={RefreshCw} label={t("storage_hub.refresh", "Refresh the catalog")} iconClassName={cn(loading && 'animate-spin')}
            disabled={loading} onClick={() => fetchRemote(true)} />
        </div>
      </div>
      <div className="flex -m-1 mb-6">
        {tabs.map(({ id, label, count }) => (
          <Button key={id} data-tab={id} aria-pressed={tab === id} className={cn('m-1 px-1 sm:px-5 flex-1 sm:flex-none sm:text-xl whitespace-nowrap', tab === id && 'is-on')} onClick={() => setTab(id)}>
            {label}{count > 0 && <span className="ml-1.5 sm:ml-2 text-dim">{count}</span>}
          </Button>
        ))}
      </div>
      {tab === 'catalog' ? catalog : tab === 'installed' ? installed : add}
    </div>
  )
}

export default StorageHub
