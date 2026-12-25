import { apiFetch, mutationFetch } from '../../utils/mutationRequest'
import React, { useState, useEffect } from 'react'
import { ChevronDown, ChevronUp, Plus, Trash2 } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { useTranslation } from 'react-i18next'
import { isPS5 } from '../../utils/helpers'
import Button, { IconButton } from '../ui/Button'
import Status, { Chip } from '../ui/Status'
import { PageHeader, Section } from '../ui/Page'

const ManageSourcesView = ({ onBack, ip, addToast, showConfirm }) => {
  const { t } = useTranslation()
  const [sources, setSources] = useState([])
  const [loading, setLoading] = useState(true)
  const [newUrl, setNewUrl] = useState('')
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState('')
  const [showAddForm, setShowAddForm] = useState(false)

  useEffect(() => {
    apiFetch('/sources_list')
      .then(r => r.json())
      .then(d => {
        if (d?.sources) setSources(d.sources)
      })
      .catch(() => { })
      .finally(() => setLoading(false))
  }, [])

  const saveSources = async (updated) => {
    try {
      const res = await mutationFetch('/sources_set', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sources: updated })
      })
      if (res.ok) {
        addToast(t("manage_sources.saved", "Sources saved"))
      } else {
        addToast(t("manage_sources.save_failed", "Failed to save sources"), 'error')
      }
    } catch {
      addToast(t("manage_sources.save_failed", "Failed to save sources"), 'error')
    }
  }

  const move = (idx, dir) => {
    if (idx + dir < 1 || idx + dir >= sources.length) return
    const updated = [...sources]
      ;[updated[idx], updated[idx + dir]] = [updated[idx + dir], updated[idx]]
    setSources(updated)
    saveSources(updated)
  }

  const remove = (idx) => {
    if (idx === 0) return
    const src = sources[idx]
    showConfirm(
      t("manage_sources.remove_title", "Remove source"),
      t("manage_sources.remove_message", "Remove \"{{name}}\"? Payloads you installed from it stay.", { name: src.name }),
      () => {
        const updated = sources.filter((_, i) => i !== idx)
        setSources(updated)
        saveSources(updated)
      },
      t("app.dashboard.remove_action", "Remove"), true
    )
  }

  const handleAdd = async (e) => {
    e.preventDefault()
    setAddError('')
    if (!newUrl.trim()) return
    setAdding(true)
    try {
      const res = await mutationFetch(`/sources_add?url=${encodeURIComponent(newUrl.trim())}`)
      const data = await res.json()
      if (data.ok) {
        // Reload sources list
        const listRes = await apiFetch('/sources_list')
        const listData = await listRes.json()
        if (listData?.sources) setSources(listData.sources)
        setNewUrl('')
        setShowAddForm(false)
        addToast(t("manage_sources.added", "\"{{name}}\" added", { name: data.name }))
      } else {
        setAddError(data.message || t("manage_sources.add_failed", "Failed to add source"))
      }
    } catch {
      setAddError(t("manage_sources.add_request_failed", "Request failed. Check the URL and try again."))
    }
    setAdding(false)
  }

  return (
    <div className="w-full min-w-0">
      <PageHeader title={t("manage_sources.title", "Payload sources")} onBack={onBack} backLabel={t("app.buttons.back", "Back")}>
        {t("manage_sources.intro", "A source is a list of payloads on the internet. Get payloads shows the payloads of every source below, in this order.")}
      </PageHeader>

      {loading ? (
        <div className="py-16 flex justify-center"><div className="ps5-robust-spinner" /></div>
      ) : (
        <div className="panel mb-10">
          {sources.map((src, idx) => (
            <div key={src.id} className="flex flex-wrap items-center px-5 py-4 md:px-6 border-t border-line first:border-t-0">
              <div className="flex-1 min-w-[12rem] mr-4 my-1">
                <p className="font-display font-bold text-xl leading-tight text-fg break-words">{src.name}</p>
                <p className="mt-1 text-base leading-snug text-dim break-all">{src.url}</p>
              </div>
              {src.removable ? (
                <div className="flex items-center space-x-2 my-1">
                  <IconButton icon={ChevronUp} label={t("manage_sources.move_up_btn", "Move up")} disabled={idx <= 1} onClick={() => move(idx, -1)} />
                  <IconButton icon={ChevronDown} label={t("manage_sources.move_down_btn", "Move down")} disabled={idx === sources.length - 1} onClick={() => move(idx, 1)} />
                  <IconButton icon={Trash2} look="danger" label={t("manage_sources.remove_btn", "Remove source")} onClick={() => remove(idx)} />
                </div>
              ) : <Chip>{t("manage_sources.default_badge", "Default")}</Chip>}
            </div>
          ))}
        </div>
      )}

      {!showAddForm ? (
        <Button look="primary" icon={Plus} onClick={() => { setShowAddForm(true); setAddError('') }}>
          {t("manage_sources.add_source_btn", "Add a source")}
        </Button>
      ) : (
        <Section title={t("manage_sources.add_source_btn", "Add a source")}>
          <form onSubmit={handleAdd} className="panel p-5 md:p-6">
            <label htmlFor="source-url" className="block text-lg leading-snug text-dim">
              {t("manage_sources.add_new_desc", "Paste the address of the source's JSON file.")}
            </label>
            <input
              id="source-url"
              type="url"
              value={newUrl}
              onChange={e => setNewUrl(e.target.value)}
              placeholder="https://example.com/payloads.json"
              className="field w-full mt-4 text-lg"
              autoFocus
              disabled={adding}
            />
            {addError && <div role="alert" className="mt-4"><Status tone="fault" className="leading-snug break-words">{addError}</Status></div>}
            <div className="flex flex-wrap -m-1.5 mt-5">
              <Button type="submit" look="primary" busy={adding} disabled={!newUrl.trim()} className="m-1.5">
                {adding ? t("manage_sources.validating", "Validating...") : t("manage_sources.add_btn", "Add")}
              </Button>
              <Button disabled={adding} className="m-1.5" onClick={() => { setShowAddForm(false); setNewUrl(''); setAddError('') }}>
                {t("manage_sources.cancel_btn", "Cancel")}
              </Button>
            </div>
          </form>
        </Section>
      )}

      {isPS5 && (
        <div className="panel mt-10 p-6 flex items-center">
          <div className="p-3 mr-6 shrink-0 bg-white rounded-control"><QRCodeSVG value={`http://${ip}:8084`} size={140} level="M" /></div>
          <div className="min-w-0">
            <p className="text-lg leading-snug text-dim max-w-[60ch]">{t("manage_sources.ps5_description", "Pasting an address is easier on a phone or computer. Open this one there to manage your sources.")}</p>
            <p className="mt-2 font-display font-bold text-2xl text-fg break-all">{ip}:8084</p>
          </div>
        </div>
      )}
    </div>
  )
}

export default ManageSourcesView
