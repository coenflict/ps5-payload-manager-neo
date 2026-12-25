import { createRequestScope } from './utils/requestScope'
import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import { Cpu, Database, Heart, LayoutDashboard, ListOrdered, Menu, RefreshCw, Settings, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import './App.css'
import { apiFetch, mutationFetch, saveConfigOnExit } from './utils/mutationRequest'

// Contexts
import { useRepository } from './contexts/RepositoryContext'
import { useUpdates } from './contexts/UpdatesContext'

// Utilities
import { cn, isPS5, isSystemPayload, formatSourceTag } from './utils/helpers'
import { slug } from './utils/versions'
import { resolveSourceDisplayName } from './utils/payloadStatus'
import { firmwareMismatch } from './utils/catalog'

// UI Components
import Toast from './components/ui/Toast'
import Modal from './components/ui/Modal'
import ShellEdge from './components/ui/ShellEdge'
import NavButton from './components/ui/NavButton'
import Button, { IconButton } from './components/ui/Button'
import Status, { Chip } from './components/ui/Status'
import PayloadIcon from './components/ui/PayloadIcon'
import PayloadName from './components/ui/PayloadName'
import LogoIcon from './components/ui/LogoIcon'
import ErrorBoundary from './components/ui/ErrorBoundary'

// Views
import DashboardView from './components/views/DashboardView'
import StorageHub from './components/views/StorageHub'
import AutoloadView from './components/views/AutoloadView'
import SettingsView from './components/views/SettingsView'
import DonateView from './components/views/DonateView'
import AutoloadOverlay from './components/views/AutoloadOverlay'
import MoveFromUsbView from './components/views/MoveFromUsbView'
import LogViewer from './components/views/LogViewer'
import ManageSourcesView from './components/views/ManageSourcesView'
import UpdatesView from './components/views/UpdatesView'
import ActiveProcessesView from './components/views/ActiveProcessesView'
import { useHistoryNavigation, getRouteFromHash } from './hooks/useHistoryNavigation'

let toastSeq = 0

function App() {
  const { t } = useTranslation();
  const { tone, waiting, failed, firmware: updateFirmware, reload: reloadUpdates } = useUpdates()
  const { fetchRemote, clearCache, sources } = useRepository()
  const [items, setItems] = useState([])
  const [selfUpdate, setSelfUpdate] = useState(null)
  const [usbPayloads, setUsbPayloads] = useState([])
  const [uploadConflictModal, setUploadConflictModal] = useState({ show: false, file: null, folderName: '' })
  const [conflictPrompt, setConflictPrompt] = useState(null)
  const [externalLinkUrl, setExternalLinkUrl] = useState(null)
  const [installingPayloadId, setInstallingPayloadId] = useState(null)
  const [view, setView] = useState(() => {
    if (typeof window !== 'undefined' && window.location?.hash) {
      const route = getRouteFromHash(window.location.hash)
      if (route.type === 'payload') return 'storage'
      if (route.type === 'move_from_usb' && !route.path) return 'storage'
      return route.type || 'dashboard'
    }
    return 'dashboard'
  })
  const [isFavoriteEditMode, setIsFavoriteEditMode] = useState(false)
  const [isManageMode, setIsManageMode] = useState(false)
  const [selectedPayload, setSelectedPayload] = useState(() => {
    if (typeof window !== 'undefined' && window.location?.hash) {
      const route = getRouteFromHash(window.location.hash)
      if (route.type === 'payload' && route.filename) {
        return { filename: route.filename, srcId: route.srcId }
      }
    }
    return null
  })
  const [autoloadDelayModal, setAutoloadDelayModal] = useState(false)
  const mainRef = useRef(null)

  useEffect(() => {
    if (mainRef.current) {
      mainRef.current.scrollTop = 0
    }
    window.scrollTo(0, 0)
  }, [view])

  const [sidebarExpanded, setSidebarExpanded] = useState(() => {
    const saved = localStorage.getItem('sidebarExpanded')
    return saved !== null ? JSON.parse(saved) : true
  })

  useEffect(() => {
    localStorage.setItem('sidebarExpanded', JSON.stringify(sidebarExpanded))
  }, [sidebarExpanded])
  const [autoloadStatus, setAutoloadStatus] = useState(null)
  const [logs, setLogs] = useState([])
  const [payloads, setPayloads] = useState([])
  const [config, setConfig] = useState({})
  const [ip, setIp] = useState('0.0.0.0')
  const [loading, setLoading] = useState(false)
  const [activeLoadingPayload, setActiveLoadingPayload] = useState(null)
  const [launchHistory, setLaunchHistory] = useState([])
  const [toasts, setToasts] = useState([])
  const [loadingPayloads, setLoadingPayloads] = useState(true)
  const [downloadModal, setDownloadModal] = useState({ show: false, name: '', progress: 0 })
  const [confirmModal, setConfirmModal] = useState({ show: false, title: '', message: '', onConfirm: null })
  const [moveFromUsbPath, setMoveFromUsbPath] = useState(() => {
    if (typeof window !== 'undefined' && window.location?.hash) {
      const route = getRouteFromHash(window.location.hash)
      if (route.type === 'move_from_usb') {
        return route.path || null
      }
    }
    return null
  })
  const [storageScrollTarget, setStorageScrollTarget] = useState(null)
  const [showLogs, setShowLogs] = useState(false)
  const payloadMeta = useMemo(() => ({}), [])

  const { navigate, handleSelectPayload, handleClosePayload } = useHistoryNavigation({
    view,
    setView,
    confirmModal,
    setConfirmModal,
    downloadModal,
    setDownloadModal,
    showLogs,
    setShowLogs,
    isManageMode,
    setIsManageMode,
    isFavoriteEditMode,
    setIsFavoriteEditMode,
    selectedPayload,
    setSelectedPayload,
    moveFromUsbPath,
    setMoveFromUsbPath,
    delayModal: autoloadDelayModal,
    setDelayModal: setAutoloadDelayModal,
    uploadConflictModal,
    setUploadConflictModal,
    conflictPrompt,
    setConflictPrompt,
    externalLinkUrl,
    setExternalLinkUrl,
  })
  const [favoritePayloads, setFavoritePayloads] = useState(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem('favoritePayloads') || '[]')
      return Array.isArray(parsed) ? parsed.filter(p => typeof p === 'string') : []
    } catch { return [] }
  })
  const favoritesRef = useRef(favoritePayloads)
  const favoritesRevisionRef = useRef(0)
  const replaceFavorites = useCallback(next => {
    favoritesRef.current = next
    setFavoritePayloads(next)
  }, [])
  const favoritesTimerRef = useRef(null)
  const pendingFavoritesRef = useRef(null)

  const favoritesInFlightRef = useRef(false)
  const favoritesExitKeyRef = useRef(null)
  const savePendingFavorites = useCallback(async () => {
    if (favoritesInFlightRef.current) return
    favoritesInFlightRef.current = true
    try {
      while (pendingFavoritesRef.current !== null) {
        const submitted = pendingFavoritesRef.current
        let success = false
        try {
          const response = await mutationFetch('/set_config', {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ FAVORITES: submitted.join(',') }), keepalive: true,
          })
          success = response.ok
        } catch (err) { console.warn('Failed to save favorites to backend:', err) }
        if (pendingFavoritesRef.current === submitted) {
          if (success) pendingFavoritesRef.current = null
          break
        }
      }
    } finally { favoritesInFlightRef.current = false }
  }, [])
  const persistFavorites = useCallback((newFavs) => {
    pendingFavoritesRef.current = newFavs
    favoritesExitKeyRef.current = null
    try { localStorage.setItem('favoritePayloads', JSON.stringify(newFavs)) } catch { /* storage may be unavailable */ }
    clearTimeout(favoritesTimerRef.current)
    favoritesTimerRef.current = setTimeout(savePendingFavorites, 250)
  }, [savePendingFavorites])

  useEffect(() => {
    const handleBeforeUnload = () => {
      if (pendingFavoritesRef.current !== null) {
        clearTimeout(favoritesTimerRef.current)
        const body = JSON.stringify({ FAVORITES: pendingFavoritesRef.current.join(',') })
        favoritesTimerRef.current = null
        if (body !== favoritesExitKeyRef.current) {
          saveConfigOnExit(body)
          favoritesExitKeyRef.current = body
        }
      }
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    window.addEventListener('pagehide', handleBeforeUnload)
    return () => {
      handleBeforeUnload()
      window.removeEventListener('beforeunload', handleBeforeUnload)
      window.removeEventListener('pagehide', handleBeforeUnload)
    }
  }, [])

  const toggleFavorite = (path) => {
    const prev = favoritesRef.current
    const next = prev.includes(path) ? prev.filter(p => p !== path) : [...prev, path]
    favoritesRevisionRef.current++
    replaceFavorites(next)
    persistFavorites(next)
  }
  const moveFavorite = (path, direction) => {
    const prev = favoritesRef.current, idx = prev.indexOf(path), target = idx + direction
    if (idx < 0 || target < 0 || target >= prev.length) return
    const next = [...prev]
    ;[next[idx], next[target]] = [next[target], next[idx]]
    favoritesRevisionRef.current++
    replaceFavorites(next)
    persistFavorites(next)
  }

  useEffect(() => {
    if (!showLogs) return
    const eventSource = new EventSource('/events')
    eventSource.onmessage = (e) => {
      setLogs(prev => [...prev, e.data].slice(-200))
    }
    eventSource.addEventListener('gap', eventSource.onmessage)
    return () => eventSource.close()
  }, [showLogs])
  const [isOffline, setIsOffline] = useState(false)

  const api = useCallback(async (endpoint, options = {}) => {
    try {
      const response = await (options.method === 'POST' ? mutationFetch(endpoint, options) : apiFetch(endpoint, options))
      if (!response.ok) return null
      if (options.method === 'POST') return response.text()
      try {
        const text = await response.text()
        if (text.toLowerCase().includes('<!doctype')) return null
        return JSON.parse(text)
      } catch { return null }
    } catch { return null }
  }, [])

  const showConfirm = (title, message, onConfirm, confirmLabel, danger) => {
    setConfirmModal({
      show: true,
      title,
      message,
      confirmLabel,
      danger,
      onConfirm: () => {
        setConfirmModal({ show: false })
        onConfirm()
      }
    })
  }

  const addToast = useCallback((message, type = 'success') => {
    toastSeq += 1
    const id = `${Date.now()}-${toastSeq}`
    setToasts(prev => [...prev, { id, message, type }])
  }, [])

  const removeToast = (id) => {
    setToasts(prev => prev.filter(t => t.id !== id))
  }

  const dashboardItems = useMemo(() => {
    const list = items
      .filter((it) => it && it.slot && !isSystemPayload(it.filename) && !isSystemPayload(it.name) && it.id !== 'pldmgr')
      .map((it) => ({
        key: it.slot,
        slot: it.slot,
        path: it.path,
        kind: it.kind,
        filename: it.filename,
        id: it.id,
        source_url: it.source_url,
        source_name: it.source_name,
        name: it.name,
        version: it.version,
        isUsb: false,
      }))

    const idCounts = {}
    for (const it of list) {
      if (it.kind === 'repo' && it.id) {
        idCounts[it.id] = (idCounts[it.id] || 0) + 1
      }
    }
    for (const it of list) {
      it.hasDuplicateId = Boolean(it.id && idCounts[it.id] > 1)
    }

    for (const usbPath of usbPayloads) {
      const fn = typeof usbPath === 'string' ? usbPath.split('/').pop() : ''
      list.push({
        key: usbPath,
        slot: null,
        path: usbPath,
        kind: 'usb',
        filename: fn,
        name: fn,
        id: null,
        isUsb: true,
      })
    }

    return list
  }, [items, usbPayloads])

  const payloadRetryRef = useRef(null)
  const appAliveRef = useRef(false)
  const refreshPayloads = useCallback(async function retryPayloads(retryCount = 0) {
    setLoadingPayloads(true)
    const data = await api('/list_payloads')
    if (!appAliveRef.current) return
    if (data?.items || data?.payloads) {
      const rawItems = data.items || []
      setItems(rawItems)
      setSelfUpdate(data.self || null)

      const rawUsb = data.usb || (data.payloads ? data.payloads.filter(p => p.startsWith('/mnt/usb')) : [])
      setUsbPayloads(rawUsb)

      const sorted = [...(data.payloads || [])].sort((a, b) => {
        const aIsUsb = a.startsWith('/mnt/usb')
        const bIsUsb = b.startsWith('/mnt/usb')
        if (aIsUsb && !bIsUsb) return 1
        if (!aIsUsb && bIsUsb) return -1
        return a.localeCompare(b)
      })
      setPayloads(sorted)

      // Handle legacy_paths migration for favorites
      if (data.legacy_paths && typeof data.legacy_paths === 'object') {
        const lMap = data.legacy_paths
        const prev = favoritesRef.current
        const mapped = prev.map(fav => typeof lMap[fav] === 'string' ? lMap[fav] :
          typeof lMap[fav.split('/').pop()] === 'string' ? lMap[fav.split('/').pop()] : fav)
        if (mapped.some((fav, i) => fav !== prev[i])) {
          favoritesRevisionRef.current++
          replaceFavorites(mapped)
          persistFavorites(mapped)
        }
      }

      setLoadingPayloads(false)
    } else if (retryCount < 5) {
      clearTimeout(payloadRetryRef.current)
      payloadRetryRef.current = setTimeout(() => retryPayloads(retryCount + 1), 1000)
    } else {
      setItems([])
      setUsbPayloads([])
      setPayloads([])
      setLoadingPayloads(false)
    }
  }, [api, persistFavorites, replaceFavorites])

  const refreshHistory = useCallback(async () => {
    const data = await api('/history_list')
    if (appAliveRef.current && data?.history) {
      setLaunchHistory(data.history)
    }
  }, [api])

  const refreshConfig = useCallback(async () => {
    const revision = favoritesRevisionRef.current
    const data = await api('/get_config')
    if (!appAliveRef.current) return
    if (data) {
      setConfig(data)
      if (revision !== favoritesRevisionRef.current || pendingFavoritesRef.current !== null) return
      if (data.FAVORITES_INITIALIZED === true && typeof data.FAVORITES === 'string') {
        const backendFavs = data.FAVORITES ? data.FAVORITES.split(',').filter(Boolean) : []
        replaceFavorites(backendFavs)
        try {
          localStorage.setItem('favoritePayloads', JSON.stringify(backendFavs))
        } catch {
          /* ignore storage errors */
        }
      } else if (data.FAVORITES_INITIALIZED === false) {
        try {
          const local = JSON.parse(localStorage.getItem('favoritePayloads') || '[]')
          if (Array.isArray(local) && local.length > 0) {
            persistFavorites(local)
          }
        } catch {
          /* ignore storage errors */
        }
      }
    }
  }, [api, persistFavorites, replaceFavorites])

  const handleAbort = async () => {
    await mutationFetch('/abort').catch(() => { })
    setAutoloadStatus(prev => prev ? { ...prev, remaining: -1 } : null)
    addToast(t("app.toasts.sequence_aborted", "Autoload aborted"), "error")
  }

  const handleFinish = useCallback(async () => {
    await mutationFetch('/autoload_clear').catch(() => { })
    setAutoloadStatus(null)
    navigate('dashboard')
  }, [navigate])

  const loadPayload = async (slotOrPath, presentation = {}) => {
    if (!slotOrPath) return
    const name = presentation.name || slotOrPath.split('/').pop().replace(/\.(elf|bin)$/i, '').replace(/_/g, ' ')
    setLoading(true)
    setActiveLoadingPayload({ ...presentation, key: slotOrPath, name, path: presentation.path || slotOrPath })
    try {
      const safeParam = encodeURI(slotOrPath)
      const res = await mutationFetch(`/loadpayload:${safeParam}`)
      if (!res.ok) throw new Error(`${t("app.toasts.launch_failed", "Launch failed")} (${res.status})`)
      addToast(t("app.toasts.payload_launched", "{{name}} launched", { name }))
      refreshHistory()
    } catch (e) {
      addToast(e.message || t("app.toasts.launch_failed", "Launch failed"), "error")
    }
    setTimeout(() => {
      setLoading(false)
      setActiveLoadingPayload(null)
    }, 1500)
  }

  const handleDelete = (slotOrFilename, customName) => {
    if (!slotOrFilename) return
    const name = customName || slotOrFilename
    showConfirm(
      t("app.modals.delete_payload.title", "Remove {{fileName}}?", { fileName: name }),
      t("app.modals.delete_payload.message", "Its file is deleted from the console."),
      async () => {
        const res = await mutationFetch(`/manage:delete?slot=${encodeURIComponent(slotOrFilename)}`)
        if (!res.ok) {
          addToast(`Delete failed (${res.status})`, 'error')
          return
        }
        refreshPayloads()
        addToast(t("app.toasts.payload_removed", "{{fileName}} removed", { fileName: name }))
      },
      t("app.dashboard.remove_action", "Remove"), true
    )
  }

  const handleUpload = async (e) => {
    const input = e.target
    const file = input.files?.[0]
    input.value = ''
    if (!file) return

    const ext = file.name.split('.').pop().toLowerCase()
    if (ext !== 'elf' && ext !== 'bin') {
      addToast(
        t("app.toasts.unsupported_file", "Unsupported file type. Only .elf and .bin files are allowed."),
        "error"
      )
      return
    }

    try {
      const res = await apiFetch(`/manage:check?filename=${encodeURIComponent(file.name)}`)
      const data = await res.json()
      if (data?.existing || data?.file_exists || data?.folder_exists) {
        setUploadConflictModal({
          show: true,
          file,
          folderName: data.key || data.folder_name || file.name,
        })
      } else {
        performUpload(file, 'new')
      }
    } catch {
      performUpload(file, 'new')
    }
  }

  const performUpload = async (file, mode = 'new') => {
    setUploadConflictModal({ show: false, file: null, folderName: '' })
    setDownloadModal({ show: true, name: file.name, progress: 20 })
    try {
      const res = await mutationFetch(
        `/manage:upload?filename=${encodeURIComponent(file.name)}&mode=${encodeURIComponent(mode)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: file,
        }
      )
      if (!res.ok) throw new Error(`${t("app.toasts.upload_failed", "Upload failed")} (${res.status})`)
      setDownloadModal((prev) => ({ ...prev, progress: 100 }))
      addToast(t("app.toasts.payload_uploaded", "{{fileName}} uploaded", { fileName: file.name }))
      refreshPayloads()
    } catch (e) {
      addToast(e.message || t("app.toasts.upload_failed", "Upload failed"), "error")
    }
    setTimeout(() => setDownloadModal({ show: false }), 800)
  }

  // Made for another firmware: say so, and only go on (force) after an explicit yes.
  const confirmOtherFirmware = (p, sourceId, repoUrl, options, reason) => showConfirm(
    t("storage_hub.other_firmware_title", "Install for another firmware?"),
    `${reason}${/[.!?]$/.test(reason) ? '' : '.'} ${t("storage_hub.other_firmware_message", "It may not work, and a kernel payload can crash the console.")}`,
    () => performInstall(p, sourceId, repoUrl, { ...options, force: true }),
    t("payload_detail.install_anyway", "Install anyway"), true
  )

  const handleInstall = async (p, sourceId, repoUrl, options = {}) => {
    const reason = !options.force && firmwareMismatch(p, updateFirmware || selfUpdate?.firmware, t)
    if (reason) confirmOtherFirmware(p, sourceId, repoUrl, options, reason)
    else performInstall(p, sourceId, repoUrl, options)
  }

  const performInstall = async (p, sourceId, repoUrl, options = {}) => {
    setConfirmModal({ show: false })
    const displayName = p.name || p.filename
    const payloadId = p.id || slug(p.name || p.filename)
    setInstallingPayloadId(payloadId)
    setDownloadModal({ show: true, name: displayName, progress: 10 })
    try {
      setDownloadModal((prev) => ({ ...prev, progress: 30 }))
      let url = `/repository_install?id=${encodeURIComponent(payloadId)}`
      if (repoUrl) url += `&source_url=${encodeURIComponent(repoUrl)}`
      if (options.mode) url += `&mode=${encodeURIComponent(options.mode)}`
      if (options.replaceSlot) url += `&replace_slot=${encodeURIComponent(options.replaceSlot)}`
      if (options.force) url += '&force=1'

      const res = await mutationFetch(url)
      setDownloadModal((prev) => ({ ...prev, progress: 80 }))

      const data = await res.json().catch(() => null)
      if (res.ok && data?.ok) {
        setDownloadModal((prev) => ({ ...prev, progress: 100 }))
        addToast(
          data.self_update ? t("app.toasts.self_update_downloaded", "Update downloaded. It is applied at the next start.") : t("app.toasts.payload_installed", "{{fileName}} installed", {
            fileName: displayName,
          })
        )
        await refreshPayloads()
        reloadUpdates()
        if (data.refreshed) {
          fetchRemote(true)
        }
      } else if (data?.conflict) {
        setDownloadModal({ show: false, name: '', progress: 0 })
        const conflict = data.conflict
        const thisRepoName = resolveSourceDisplayName({ source_url: repoUrl }, sources)
        setConfirmModal({
          show: true,
          title: t("storage_hub.conflict_title", "Payload Conflict"),
          message: t(
            "storage_hub.conflict_message",
            "\"{{name}}\" is already installed from {{otherSource}} ({{version}}). Install from {{thisSource}} too?",
            {
              name: displayName,
              otherSource: resolveSourceDisplayName(conflict, sources),
              version: conflict.version || "",
              thisSource: thisRepoName,
            }
          ),
          confirmLabel: t("storage_hub.conflict_replace", "Replace"),
          onConfirm: () =>
            performInstall(p, sourceId, repoUrl, {
              force: options.force,
              mode: 'replace',
              replaceSlot: conflict.slot,
            }),
        })
        return
      } else if (data?.blocked === 'pinned') {
        setDownloadModal({ show: false, name: '', progress: 0 })
        showConfirm(
          t("storage_hub.pinned_title", "This payload follows its own repository"),
          t("storage_hub.pinned_message", "{{name}} gets its updates from a repository you chose, so the catalog does not replace it. Install updates or change the repository on the Updates page.", { name: displayName }),
          () => navigate('updates'),
          t("storage_hub.open_updates", "Open updates")
        )
        return
      } else if (data?.blocked === 'incompatible' && !options.force) {
        setDownloadModal({ show: false, name: '', progress: 0 })
        confirmOtherFirmware(p, sourceId, repoUrl, options, data.message || t("firmware.mismatch_unknown", "Not made for this console's firmware"))
        return
      } else {
        throw new Error(data?.message || t("app.toasts.install_failed", "Installation failed"))
      }
    } catch (e) {
      addToast(e.message || t("app.toasts.install_failed", "Installation failed"), 'error')
    } finally {
      setInstallingPayloadId(null)
    }
    setTimeout(() => setDownloadModal({ show: false }), 800)
  }

  const handleImportFromUsb = (path) => {
    setMoveFromUsbPath(path)
    navigate('move_from_usb', { path })
  }

  const handleSaveConfig = async (newConfig) => {
    const success = await api('/set_config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(newConfig),
      keepalive: true,
    })
    if (success) {
      refreshConfig()
      return true
    } else {
      addToast(t("app.toasts.save_failed", "Save failed"), "error")
      return false
    }
  }

  useEffect(() => {
    appAliveRef.current = true
    const controller = createRequestScope()
    const init = async () => {
      let offline = false
      try {
        const ipRes = await apiFetch('/getip', { signal: controller.signal }).then(r => r.text())
        if (controller.aborted) return
        if (ipRes.toLowerCase().includes('<!doctype')) offline = true
        else setIp(ipRes)
      } catch {
        offline = true
      }

      try {
        const verRes = await apiFetch('/version', { signal: controller.signal }).then(r => r.text())
        if (verRes.toLowerCase().includes('<!doctype')) offline = true
      } catch {
        offline = true
      }

      if (controller.aborted) return
      if (offline) {
        setIsOffline(true)
      } else {
        refreshPayloads()
        refreshConfig()
        refreshHistory()
      }
    }
    void init()
    return () => {
      appAliveRef.current = false
      controller.abort()
      clearTimeout(payloadRetryRef.current)
    }
  }, [refreshConfig, refreshHistory, refreshPayloads])




  useEffect(() => {
    if (view === 'autoload' || view === 'storage') {
      const timer = setTimeout(() => {
        refreshConfig()
        refreshPayloads()
      }, 0)
      return () => clearTimeout(timer)
    }
  }, [view, refreshConfig, refreshPayloads])

  useEffect(() => {
    let statusTimeout
    const controller = createRequestScope()
    async function poll() {
      try {
        const res = await apiFetch('/autoload_status', { signal: controller.signal, cache: 'no-store' })
        if (res.ok) {
          const data = await res.json()
          if (controller.aborted) return
          setAutoloadStatus(data)

          // Poll as long as autoload is active (remaining >= 0), including DONE state
          // Only stop when remaining goes negative (after /autoload_clear is called)
          const isActive = data && Number.isFinite(data.remaining) && data.remaining >= 0
          if (isActive) {
            const delay = data.remaining > 0 ? 600 : 500
            statusTimeout = setTimeout(poll, delay)
          }
          return
        }
      } catch {
        // network or server transient error
      }
      if (!controller.aborted) statusTimeout = setTimeout(poll, 5000)
    }
    poll()
    return () => { controller.abort(); clearTimeout(statusTimeout) }
  }, [])



  if (isOffline) {
    return (
      <div className="room room-left min-h-screen text-fg flex" data-tone="fault">
        <div className="shell relative shrink-0 w-3 md:w-[14vw]"><ShellEdge tone="fault" className="md:!w-[7vw]" /></div>
        <div className="flex-1 min-w-0 flex items-center pl-16 pr-6 py-10 md:pl-[13vw] md:pr-16">
          <div className="max-w-3xl">
            <h1 className="text-4xl md:text-6xl leading-none mb-5">{t("app.offline.title", "Payload Manager is not running")}</h1>
            <p className="text-xl md:text-2xl text-dim leading-relaxed">{t("app.offline.message_1", "Load")} <strong className="text-fg font-semibold">pldmgr.elf</strong> {t("app.offline.message_2", "on your PS5 first, then open this app again.")}</p>
            <Button look="primary" className="mt-8 min-h-[3.5rem] px-8 text-xl" onClick={() => window.location.reload()}>{t("app.offline.retry", "Try again")}</Button>
          </div>
        </div>
      </div>
    )
  }

  // Keep overlay active while remaining >= 0, including DONE state.
  // The overlay is only dismissed when handleFinish() calls /autoload_clear,
  // which resets remaining to -1 on the backend.
  const isAutoloadActive = autoloadStatus && Number.isFinite(autoloadStatus.remaining) && autoloadStatus.remaining >= 0;

  if (isAutoloadActive) {
    return <AutoloadOverlay autoReturn={config.AUTOLOAD_RETURN_TO_DASHBOARD === true && !(isPS5 && config.AUTOLOAD_RETURN_HOME === true)} status={autoloadStatus} items={items} itemsLoading={loadingPayloads} onCancel={handleAbort} onFinish={handleFinish} isPS5={isPS5} />;
  }

  const attention = waiting + failed
  const navItems = [
    { id: 'dashboard', icon: LayoutDashboard, label: t("app.nav.dashboard", "Dashboard"), mobileLabel: t("app.nav.home_mobile", "Home") },
    { id: 'storage', icon: Database, label: t("app.nav.storage", "Get payloads"), mobileLabel: t("app.nav.manage_mobile", "Get") },
    { id: 'updates', icon: RefreshCw, label: t("app.nav.updates", "Updates"), mobileLabel: t("app.nav.updates", "Updates"), badge: attention, badgeLabel: t("app.nav.updates_waiting", "Payloads that need your attention: {{total}}", { total: attention }) },
    { id: 'autoload', icon: ListOrdered, label: t("app.nav.autoload", "Autoload"), mobileLabel: t("app.nav.auto_mobile", "Auto") },
    { id: 'processes', icon: Cpu, label: t("app.nav.processes", "Active processes") },
    { id: 'settings', icon: Settings, label: t("app.nav.settings", "Settings"), mobileLabel: t("app.nav.settings", "Settings") },
    { id: 'donate', icon: Heart, label: t("app.nav.donate", "Donate") },
  ]
  const activeNav = { sources: 'settings', move_from_usb: 'storage' }[view] || view
  const firmware = updateFirmware || selfUpdate?.firmware

  return (
    <div className={cn(
      "min-h-screen text-fg flex",
      isPS5 ? "flex-row overflow-hidden" : "flex-col md:flex-row md:overflow-hidden"
    )}>
      <div className="room fixed inset-0" data-tone={tone} aria-hidden="true" />
      {/* Toast Container */}
      <div data-toast-container className="fixed top-4 right-4 left-4 md:top-8 md:right-8 md:left-auto md:w-[420px] z-[2000] flex flex-col space-y-3 pointer-events-none max-h-[calc(100vh-2rem)] md:max-h-[calc(100vh-4rem)] overflow-y-auto hide-scrollbar">
        {toasts.map(t => (
          <Toast key={t.id} message={t.message} type={t.type} onClose={() => removeToast(t.id)} />
        ))}
      </div>

      {/* Modals */}
      <Modal show={downloadModal.show} title={t("app.modals.installing.title", "Installing payload")} onClose={() => { }}>
        <div className="flex justify-between items-baseline mb-3">
          <span className="font-display font-bold text-2xl text-fg min-w-0 truncate">{downloadModal.name}</span>
          <span className="text-fg font-semibold ml-4">{downloadModal.progress}%</span>
        </div>
        <div className="h-2 bg-fill rounded-full overflow-hidden">
          <div className="h-full bg-signal" style={{ width: `${downloadModal.progress}%` }} />
        </div>
      </Modal>

      <Modal
        show={confirmModal.show}
        title={confirmModal.title}
        onClose={() => setConfirmModal({ show: false })}
        footer={
          <>
            <Button onClick={() => setConfirmModal({ show: false })}>{t("app.buttons.cancel", "Cancel")}</Button>
            <Button look={confirmModal.danger ? 'destroy' : 'primary'} onClick={confirmModal.onConfirm}>{confirmModal.confirmLabel || t("app.buttons.confirm", "Confirm")}</Button>
          </>
        }
      >
        {confirmModal.message}
      </Modal>

      <Modal
        show={uploadConflictModal.show}
        title={t("app.modals.overwrite.title", "Upload payload")}
        onClose={() => setUploadConflictModal({ show: false, file: null, folderName: '' })}
        footer={
          <>
            <Button onClick={() => setUploadConflictModal({ show: false, file: null, folderName: '' })}>{t("app.buttons.cancel", "Cancel")}</Button>
            <Button onClick={() => performUpload(uploadConflictModal.file, 'keep_both')}>{t("storage_hub.conflict_keep_both", "Keep both")}</Button>
            <Button look="primary" onClick={() => performUpload(uploadConflictModal.file, 'replace')}>{t("storage_hub.conflict_replace", "Replace")}</Button>
          </>
        }
      >
        <p>
          {t(
            "app.modals.overwrite.folder_exists",
            "A version of this payload exists in internal storage ({{folderName}}). Replace the existing version or keep both?",
            { folderName: uploadConflictModal.folderName }
          )}
        </p>
      </Modal>

      {/* Side rail: the console's white plate, with the status light along its edge */}
      <aside className={cn("shell text-ink relative z-[90] flex-col h-screen shrink-0 px-4 py-5", isPS5 ? "flex" : "hidden md:flex", sidebarExpanded ? "w-64" : "w-20 px-3")}>
        <div className={cn("flex items-center h-12 mb-8", sidebarExpanded ? "justify-between" : "justify-center")}>
          {sidebarExpanded && (
            <div className="flex items-center min-w-0">
              <span className="p-2 neo-logo-tile rounded-control shrink-0"><LogoIcon className="w-6 h-6 text-white" /></span>
              <span className="ml-3 font-display font-bold text-2xl leading-none truncate">Neo</span>
            </div>
          )}
          <button
            onClick={() => setSidebarExpanded(!sidebarExpanded)}
            aria-expanded={sidebarExpanded}
            aria-label={t("app.nav.toggle_menu", "Show or hide menu labels")}
            className="w-12 h-12 flex items-center justify-center rounded-control hover:bg-white shrink-0"
          >
            <Menu className="w-6 h-6" />
          </button>
        </div>
        <nav className="relative flex-1 space-y-1.5 overflow-y-auto hide-scrollbar -m-1 p-1">
          <span aria-hidden="true" className="nav-pill absolute left-1 right-1 top-0 h-14 rounded-control bg-ink"
            style={{ transform: `translateY(${Math.max(0, navItems.findIndex(item => item.id === activeNav)) * 3.875}rem)` }} />
          {navItems.map(item => (
            <NavButton key={item.id} rail expanded={sidebarExpanded} active={activeNav === item.id} onClick={() => navigate(item.id)} {...item} />
          ))}
        </nav>
        {sidebarExpanded && (
          <dl className="mt-4 px-4 text-base leading-snug text-[#46506F] grid grid-cols-[auto_1fr] gap-x-3">
            {firmware && <><dt>{t("app.nav.firmware", "Firmware")}</dt><dd className="text-ink font-semibold text-right">{firmware}</dd></>}
            {selfUpdate?.running_version && <><dt>{t("app.nav.version", "Version")}</dt><dd className="text-ink font-semibold text-right truncate">{selfUpdate.running_version}</dd></>}
          </dl>
        )}
        <ShellEdge tone={tone} />
      </aside>

      {/* Phone: the same plate and light along the bottom */}
      {!isPS5 && (
        <div className="fixed bottom-0 inset-x-0 z-[100] md:hidden">
          <div aria-hidden="true" className="absolute bottom-full inset-x-0 h-16 pointer-events-none phone-fade" />
          <ShellEdge side="top" tone={tone} />
          <nav className="shell relative flex items-center px-1.5 pt-1.5 pb-[calc(0.375rem+env(safe-area-inset-bottom))]">
            {navItems.filter(item => item.mobileLabel).map(({ mobileLabel, ...item }) => (
              <NavButton key={item.id} active={activeNav === item.id || (item.id === 'settings' && ['processes', 'donate'].includes(activeNav))} onClick={() => navigate(item.id)} {...item} label={mobileLabel} />
            ))}
          </nav>
        </div>
      )}

      {/* MAIN CONTENT AREA */}
      <div className={cn(
        "flex flex-col relative min-w-0",
        isPS5 ? "h-screen flex-1 min-h-0" : "md:h-screen md:flex-1 md:min-h-0"
      )}>
        <main ref={mainRef} className={cn(
          "max-w-[1800px] mx-auto w-full min-w-0 flex flex-col",
          view === 'autoload'
            ? (isPS5
                ? "pt-12 px-16 pb-6 flex-1 min-h-0 overflow-hidden"
                : "pt-6 px-5 pb-28 md:pt-12 md:px-16 md:pb-6 md:flex-1 md:min-h-0 md:overflow-hidden")
            : (isPS5
                ? "pt-12 px-16 pb-12 flex-1 overflow-y-auto"
                : "pt-6 px-5 pb-32 md:pt-12 md:px-16 md:pb-12 md:flex-1 md:overflow-y-auto")
        )}>
          <ErrorBoundary title={t("app.error.view_error", "This page could not be shown")} canDismiss>
          {view === 'dashboard' && (
            <DashboardView
              items={dashboardItems}
              loading={loadingPayloads}
              config={config}
              favorites={favoritePayloads}
              onToggleFavorite={toggleFavorite}
              onMoveFavorite={moveFavorite}
              launchHistory={launchHistory}
              launchingKey={loading ? activeLoadingPayload?.key : null}
              onLaunch={loadPayload}
              onDelete={handleDelete}
              isFavoriteEditMode={isFavoriteEditMode}
              setIsFavoriteEditMode={setIsFavoriteEditMode}
              isManageMode={isManageMode}
              setIsManageMode={setIsManageMode}
              onNavigate={navigate}
              onOpenCatalog={() => { setStorageScrollTarget('cloud-repository'); navigate('storage') }}
            />
          )}

          {view === 'storage' && (
            <StorageHub
              items={items}
              self={selfUpdate}
              payloads={payloads}
              payloadMeta={payloadMeta}
              onInstall={handleInstall}
              onDelete={handleDelete}
              onUpload={handleUpload}
              onImportFromUsb={handleImportFromUsb}
              config={config}
              ip={ip}
              scrollTarget={storageScrollTarget}
              onClearScrollTarget={() => setStorageScrollTarget(null)}
              selectedPayload={selectedPayload}
              onSelectPayload={handleSelectPayload}
              onClosePayload={handleClosePayload}
              conflictPrompt={conflictPrompt}
              setConflictPrompt={setConflictPrompt}
              externalLinkUrl={externalLinkUrl}
              setExternalLinkUrl={setExternalLinkUrl}
              installingPayloadId={installingPayloadId}
              onLaunch={loadPayload}
              onNavigate={navigate}
              onRefresh={refreshPayloads}
              onSaveConfig={handleSaveConfig}
              showConfirm={showConfirm}
              addToast={addToast}
            />
          )}

          {view === 'move_from_usb' && moveFromUsbPath && (
            <MoveFromUsbView
              path={moveFromUsbPath}
              onBack={() => navigate('storage')}
              onComplete={() => {
                refreshPayloads()
                navigate('storage')
                setMoveFromUsbPath(null)
              }}
              addToast={addToast}
            />
          )}

          {view === 'autoload' && (
            <AutoloadView
              items={items}
              payloads={payloads}
              config={config}
              onSaveConfig={handleSaveConfig}
              onToast={addToast}
              onRedirect={(v, target) => {
                if (target) setStorageScrollTarget(target)
                navigate(v)
              }}
              delayModal={autoloadDelayModal}
              setDelayModal={setAutoloadDelayModal}
            />
          )}

          {view === 'settings' && (
            <SettingsView
              config={config}
              onSaveConfig={handleSaveConfig}
              isPS5={isPS5}
              logs={logs}
              setLogs={setLogs}
              showLogs={showLogs}
              setShowLogs={setShowLogs}
              onNavigate={(v) => navigate(v)}
              onClearCache={clearCache}
            />
          )}

          {view === 'sources' && (
            <ManageSourcesView
              onBack={() => navigate('settings')}
              ip={ip}
              addToast={addToast}
              showConfirm={showConfirm}
            />
          )}

          {view === 'updates' && (
            <UpdatesView
              onNavigate={navigate}
              addToast={addToast}
              showConfirm={showConfirm}
            />
          )}

          {view === 'processes' && (
            <ActiveProcessesView
              ip={ip}
              addToast={addToast}
              showConfirm={showConfirm}
            />
          )}

          {view === 'donate' && <DonateView />}
          </ErrorBoundary>
        </main>
      </div>

      {loading && (
        <div className="room room-left fixed inset-0 z-[9999] flex" data-tone="working" role="status" aria-live="polite">
          <div className="shell relative shrink-0 w-3 md:w-[14vw]"><ShellEdge tone="working" className="md:!w-[7vw]" /></div>
          <div className="flex-1 min-w-0 flex flex-col md:flex-row items-start md:items-center justify-center md:justify-start pl-16 pr-6 md:pl-[13vw] md:pr-16">
            <PayloadIcon
              icon={activeLoadingPayload?.icon}
              name={activeLoadingPayload?.path?.split('/').pop() || activeLoadingPayload?.name}
              className="lit w-32 h-32 md:w-[13vw] md:h-[13vw] !rounded-3xl"
            />
            <div className="mt-8 md:mt-0 md:ml-12 min-w-0 w-full md:flex-1">
              <Status tone="working" className="text-xl md:text-2xl">{t("app.loading.title", "Launching")}</Status>
              <PayloadName
                path={activeLoadingPayload?.path}
                displayName={activeLoadingPayload?.name || t("app.loading.title", "Launching")}
                version={activeLoadingPayload?.version}
                hideVersion hideIcon wrap
                className="mt-2 text-4xl md:text-6xl leading-tight"
              />
              <div className="flex flex-wrap -ml-2 mt-3">
                {activeLoadingPayload?.version && <Chip className="ml-2 mt-1 !text-lg">{activeLoadingPayload.version}</Chip>}
                {activeLoadingPayload?.sourceName && <Chip title={activeLoadingPayload.sourceName} className="ml-2 mt-1 !text-lg">{formatSourceTag(activeLoadingPayload.sourceName)}</Chip>}
              </div>
            </div>
          </div>
        </div>
      )}
      {showLogs && (
        <div className="room room-top fixed inset-0 z-[9999] flex flex-col" data-tone={tone}>
          <div className="shell on-plate relative z-10 flex items-center justify-between px-5 pt-4 pb-2 md:px-8 shrink-0">
            <h3 className="text-3xl leading-none">{t("app.logs.title", "Logs")}</h3>
            <IconButton icon={X} label={t("app.logs.close", "Close logs")} onClick={() => setShowLogs(false)} />
            <ShellEdge side="bottom" tone={tone} />
          </div>
          <div className="flex-1 min-h-0 overflow-hidden pt-5">
            <LogViewer logs={logs} />
          </div>
        </div>
      )}
    </div>
  )
}

export default App
