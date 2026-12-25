/* eslint-disable react-refresh/only-export-components */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { apiFetch } from '../utils/mutationRequest'
import { createRequestScope } from '../utils/requestScope'
import { summarizeUpdates } from '../utils/updateTone'

const EMPTY = { status: null, error: false, reload: () => Promise.resolve(), firmware: '', tone: 'idle', waiting: 0, failed: 0 }
const UpdatesContext = createContext(EMPTY)

// One copy of /updates_status for the light, the navigation badge, the dashboard and the Updates page.
export const UpdatesProvider = ({ children }) => {
  const [status, setStatus] = useState(null)
  const [error, setError] = useState(false)
  const scopeRef = useRef(null)

  const reload = useCallback(() => {
    scopeRef.current?.abort()
    const scope = createRequestScope()
    scopeRef.current = scope
    return apiFetch('/updates_status', { signal: scope.signal })
      .then(r => { if (!r.ok) throw new Error(String(r.status)); return r.json() })
      .then(data => { if (!scope.aborted) { setStatus(data); setError(false) } })
      .catch(() => { if (!scope.aborted) setError(true) })
  }, [])

  useEffect(() => {
    reload()
    return () => scopeRef.current?.abort()
  }, [reload])

  const running = Boolean(status?.running)
  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) reload() }, running ? 1500 : 60000)
    return () => clearInterval(timer)
  }, [running, reload])

  const value = useMemo(() => ({ status, error, reload, firmware: status?.firmware || '', ...summarizeUpdates(status) }), [status, error, reload])
  return <UpdatesContext.Provider value={value}>{children}</UpdatesContext.Provider>
}

export const useUpdates = () => useContext(UpdatesContext)
