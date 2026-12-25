import { createRequestScope } from '../../utils/requestScope'
import { apiFetch, mutationFetch } from '../../utils/mutationRequest'
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { Cpu, RefreshCw, Loader2 } from 'lucide-react'
import { useTranslation, Trans } from 'react-i18next'
import Button from '../ui/Button'
import { EmptyState, PageHeader } from '../ui/Page'
import Status from '../ui/Status'
import Toggle from '../ui/Toggle'

// Killing either of these takes the console's connection to this page down with it.
const CRITICAL = ['pldmgr.elf', 'elfldr.elf']

const ActiveProcessesView = ({ addToast, showConfirm }) => {
  const { t } = useTranslation()
  const [processes, setProcesses] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const [search, setSearch] = useState('')

  const requestRef = useRef(null)
  const killRef = useRef(null)
  const aliveRef = useRef(false)
  const refreshTimerRef = useRef(null)
  const fetchProcesses = useCallback(async () => {
    requestRef.current?.abort()
    const controller = createRequestScope()
    requestRef.current = controller
    try {
      const res = await apiFetch('/processes_list', { signal: controller.signal, cache: 'no-store' })
      if (!res.ok) throw new Error()
      const data = await res.json()
      if (controller.aborted) return
      if (!Array.isArray(data?.processes)) throw new Error()
      const entries = data.processes.filter(p => Number.isInteger(p.pid) && p.pid >= 0 &&
        typeof p.name === 'string' && Number.isFinite(p.memory) && p.memory >= 0)
      setProcesses(entries)
      setError(false)
    } catch {
      if (!controller.aborted) setError(true)
    } finally {
      if (!controller.aborted) setLoading(false)
    }
  }, [])
  const refresh = () => { setLoading(true); setError(false); void fetchProcesses() }
  useEffect(() => {
    aliveRef.current = true
    // StrictMode's setup/cleanup probe cancels this startup task before it can
    // issue a duplicate request; initial loading is already visible.
    const initialId = setTimeout(fetchProcesses, 0)
    const intervalId = setInterval(fetchProcesses, 15000)
    return () => {
      aliveRef.current = false
      clearTimeout(initialId)
      clearInterval(intervalId)
      clearTimeout(refreshTimerRef.current)
      requestRef.current?.abort()
      killRef.current?.abort()
    }
  }, [fetchProcesses])

  const filteredProcesses = useMemo(() => {
    let result = processes
    if (!showAll) {
      result = result.filter(p => p.is_daemon)
    }
    if (search.trim() !== '') {
      const q = search.toLowerCase()
      result = result.filter(p => p.name.toLowerCase().includes(q))
    }
    return result
  }, [processes, showAll, search])

  const handleKill = (proc) => {
    if (CRITICAL.includes(proc.name)) {
      addToast(t("active_processes.cannot_kill", "Cannot kill {{name}}", { name: proc.name }), "error")
      return
    }

    showConfirm(
      t("active_processes.kill_modal_title", "Stop process"),
      t("active_processes.kill_modal_message", "Stop {{name}} (process {{pid}})? It stays off until you launch it again.", { name: proc.name, pid: proc.pid }),
      async () => {
        if (!aliveRef.current) return
        const controller = createRequestScope()
        killRef.current = controller
        try {
          const res = await mutationFetch(`/process_kill?pid=${proc.pid}`, { signal: controller.signal })
          const data = await res.json()
          if (controller.aborted) return
          if (res.ok) {
            setProcesses(prev => prev.filter(p => p.pid !== proc.pid));
            addToast(t("active_processes.kill_success", "{{name}} stopped", { name: proc.name }))
            clearTimeout(refreshTimerRef.current);
            refreshTimerRef.current = setTimeout(fetchProcesses, 1000);
          } else {
            addToast(data.error || t("active_processes.kill_failed", "Could not stop {{name}}", { name: proc.name }), "error")
          }
        } catch {
          if (controller.aborted) return
          addToast(t("active_processes.kill_error", "Could not stop {{name}}", { name: proc.name }), "error")
        }
      },
      t("active_processes.kill_button", "Stop"), true
    )
  }

  return (
    <div>
      <PageHeader
        title={t("active_processes.title", "Active processes")}
        actions={<Button icon={RefreshCw} busy={loading} onClick={refresh}>{t("active_processes.refresh", "Refresh")}</Button>}
      >
        {t("active_processes.desc", "Payloads that are running on the console right now, and how much memory they use.")}
      </PageHeader>

      <div className="flex flex-wrap items-center mb-3 -mt-1">
        <input
          type="search"
          aria-label={t("active_processes.search_placeholder", "Search processes by name...")}
          placeholder={t("active_processes.search_placeholder", "Search processes by name...")}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="field text-lg w-full md:w-[28rem] md:mr-8 mb-3"
        />
        <div className="flex items-center mb-3">
          <Toggle value={showAll} onChange={setShowAll} label={t("active_processes.show_all", "Show system processes too")} />
          <span className="ml-3 text-lg text-dim" aria-hidden="true">{t("active_processes.show_all", "Show system processes too")}</span>
        </div>
      </div>

      {loading && processes.length === 0 ? (
        <div role="status" className="panel px-6 py-14 flex items-center justify-center text-lg text-dim">
          <Loader2 aria-hidden="true" className="w-6 h-6 mr-4 animate-spin text-light" />
          {t("active_processes.fetching", "Fetching process list...")}
        </div>
      ) : error ? (
        <div role="alert" className="panel px-5 py-5 md:px-6 flex flex-wrap items-center justify-between">
          <Status tone="fault" className="text-lg my-1 mr-4">{t("active_processes.error_loading", "The process list could not be loaded.")}</Status>
          <Button onClick={refresh}>{t("active_processes.retry", "Retry")}</Button>
        </div>
      ) : filteredProcesses.length === 0 ? (
        <EmptyState icon={Cpu} title={t("active_processes.no_processes", "No processes found")}>
          {search.trim() !== '' ? t("active_processes.no_match", "Nothing running matches this name.")
            : t("active_processes.none_running", "Payloads that keep running after you start them show up here.")}
        </EmptyState>
      ) : (
        <ul className="panel">
          {filteredProcesses.map((p) => {
            const critical = CRITICAL.includes(p.name)
            return (
              <li key={p.pid} className="flex items-center px-5 md:px-6 py-3 min-h-[5rem] border-t border-line first:border-t-0">
                <div className="flex-1 min-w-0">
                  <p className="font-display font-bold text-xl md:text-2xl leading-tight text-fg truncate" title={p.name}>{p.name}</p>
                  <p className="text-base leading-snug text-dim mt-0.5">
                    {critical ? t("active_processes.critical", "Payload Manager needs this one to keep working.")
                      : t("active_processes.pid", "Process {{pid}}", { pid: p.pid })}
                  </p>
                </div>
                <p className="shrink-0 ml-4 text-right font-display font-bold text-xl md:text-2xl tabular-nums text-fg whitespace-nowrap">
                  {p.memory.toFixed(1)}<span className="ml-1.5 text-lg text-dim">MiB</span>
                </p>
                <div className="shrink-0 ml-4 md:ml-8">
                  <Button
                    look="danger"
                    onClick={() => handleKill(p)}
                    disabled={critical}
                    className="disabled:opacity-30"
                    title={critical ? t("active_processes.cannot_kill_tooltip", "Cannot kill critical process") : t("active_processes.kill_button", "Stop")}
                  >
                    {t("active_processes.kill_button", "Stop")}
                  </Button>
                </div>
              </li>
            )
          })}
        </ul>
      )}

      <p className="mt-6 text-base leading-relaxed text-dim max-w-[70ch]">
        <Trans
          i18nKey="active_processes.note_message"
          defaults="Some payloads that inject threads into system processes (like <1>SceShellCore</1>) will persist inside those processes even after their main process is killed."
          components={{ 1: <strong className="text-fg font-semibold" /> }}
        />
      </p>
    </div>
  )
}

export default ActiveProcessesView
