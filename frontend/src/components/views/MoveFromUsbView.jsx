import { apiFetch, mutationFetch } from '../../utils/mutationRequest'
import React, { useState, useEffect, useCallback } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import Button from '../ui/Button'
import Status from '../ui/Status'
import Toggle from '../ui/Toggle'
import { PageHeader, SettingRow } from '../ui/Page'

const MoveFromUsbView = ({ path, onBack, onComplete, addToast }) => {
  const { t } = useTranslation()
  const [status, setStatus] = useState('loading') // loading, confirm, exists_same, exists_different, processing, error, success
  const [details, setDetails] = useState(null)
  const [errorMsg, setErrorMsg] = useState('')
  const [removeOriginal, setRemoveOriginal] = useState(false)

  const checkPayload = useCallback(async () => {
    setStatus('loading')
    try {
      const res = await apiFetch(`/usb_move_check?path=${encodeURIComponent(path)}`)
      const data = await res.json()
      if (data.error) {
        setErrorMsg(data.error)
        setStatus('error')
      } else {
        setDetails(data)
        if (data.status === 'exists_same' || data.status === 'exists_different' || data.folder_exists || data.existing) {
          setStatus('exists_different')
        } else {
          setStatus('confirm')
        }
      }
    } catch {
      setErrorMsg(t("move_usb.conn_failed", "Failed to connect to backend"))
      setStatus('error')
    }
  }, [path, t])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    checkPayload()
  }, [checkPayload])

  const performMove = async (mode = 'new', keepOriginal = false) => {
    setStatus('processing')
    try {
      const modeParam = (mode === true || mode === 'replace') ? 'replace' : (mode === 'keep_both' ? 'keep_both' : 'new')
      const res = await mutationFetch(`/usb_move_perform?path=${encodeURIComponent(path)}&mode=${encodeURIComponent(modeParam)}&keep_original=${keepOriginal}`)
      const data = await res.json()
      if (data.error) {
        setErrorMsg(data.error)
        setStatus('error')
      } else {
        setStatus('success')
        addToast(data.warning || (keepOriginal ? t("move_usb.copied", "Payload copied to internal memory") : t("move_usb.moved", "Payload moved to internal memory")))
        setTimeout(() => {
          onComplete()
        }, 2000)
      }
    } catch {
      setErrorMsg(t("move_usb.op_failed", "Operation failed"))
      setStatus('error')
    }
  }

  const existingName = details?.folder_name || details?.filename
  const removeRow = (
    <SettingRow title={t("move_usb.remove_title", "Remove the file from the USB drive afterwards")}
      description={t("move_usb.remove_desc", "Off: the USB drive keeps its copy.")}
      control={<Toggle value={removeOriginal} onChange={setRemoveOriginal} label={t("move_usb.remove_title", "Remove the file from the USB drive afterwards")} />} />
  )

  return (
    <div className="w-full max-w-4xl min-w-0">
      <PageHeader title={t("move_usb.title", "Import from USB")} onBack={onBack} backLabel={t("move_usb.back_btn", "Back to Get Payloads")}>
        <span className="break-all">{path}</span>
      </PageHeader>

      {(status === 'loading' || status === 'processing') && (
        <div className="panel px-6 py-16 flex flex-col items-center text-center" role="status">
          <div className="ps5-robust-spinner" />
          <p className="mt-5 text-xl text-fg">{status === 'loading' ? t("move_usb.checking_storage", "Checking internal storage...") : t("move_usb.importing", "Importing Payload...")}</p>
          {status === 'processing' && <p className="mt-1 text-lg text-dim">{t("move_usb.copying_desc", "Copying data and verifying integrity.")}</p>}
        </div>
      )}

      {status === 'error' && (
        <div className="panel p-6" role="alert">
          <Status tone="fault" className="text-xl">{t("move_usb.error_title", "Something went wrong")}</Status>
          <p className="mt-2 text-lg leading-snug text-dim break-words">{errorMsg}</p>
          <Button look="primary" className="mt-5" onClick={checkPayload}>{t("move_usb.retry_btn", "Retry")}</Button>
        </div>
      )}

      {status === 'exists_same' && (
        <div className="panel p-6">
          <h3 className="text-2xl leading-tight text-fg">{t("move_usb.same_exists_title", "Identical file already exists")}</h3>
          <p className="mt-2 text-lg leading-snug text-dim max-w-[65ch] break-words">
            {t("move_usb.same_exists_desc", "A payload with the same name and content (SHA256: {{sha}}...) is already in your internal library. No action is needed.", { sha: details?.sha256?.substring(0, 12) })}
          </p>
          <Button look="primary" className="mt-5" onClick={onBack}>{t("move_usb.back_btn", "Back to Get Payloads")}</Button>
        </div>
      )}

      {status === 'exists_different' && (
        <>
          <div className="panel mb-6">
            <div className="px-5 py-5 md:px-6">
              <h3 className="text-2xl leading-tight text-fg">{t("move_usb.prev_version_title", "You already have a version of this payload")}</h3>
              <p className="mt-2 text-lg leading-snug text-dim max-w-[65ch] break-words">
                <Trans i18nKey="move_usb.prev_version_desc" values={{ name: existingName }} components={{ 1: <strong className="text-fg" /> }}
                  defaults="<1>{{name}}</1> is already installed. Replace it with the file from the USB drive, or keep both?" />
              </p>
            </div>
            {removeRow}
          </div>
          <div className="flex flex-wrap -m-1.5">
            <Button look="primary" className="m-1.5" onClick={() => performMove('replace', !removeOriginal)}>{t("storage_hub.conflict_replace", "Replace")}</Button>
            <Button className="m-1.5" onClick={() => performMove('keep_both', !removeOriginal)}>{t("storage_hub.conflict_keep_both", "Keep both")}</Button>
            <Button look="quiet" className="m-1.5" onClick={onBack}>{t("move_usb.cancel_btn", "Cancel")}</Button>
          </div>
        </>
      )}

      {status === 'confirm' && (
        <>
          <div className="panel mb-6">
            <p className="px-5 py-5 md:px-6 text-lg leading-snug text-dim max-w-[65ch]">
              {t("move_usb.ready_desc", "The file is copied to the console, so you can launch it without the USB drive.")}
            </p>
            {removeRow}
          </div>
          <div className="flex flex-wrap -m-1.5">
            <Button look="primary" className="m-1.5" onClick={() => performMove('new', !removeOriginal)}>{t("storage_hub.import_btn", "Import")}</Button>
            <Button look="quiet" className="m-1.5" onClick={onBack}>{t("move_usb.cancel_btn", "Cancel")}</Button>
          </div>
        </>
      )}

      {status === 'success' && (
        <div className="panel p-6" role="status">
          <Status tone="ok" className="text-xl">{t("move_usb.success_title", "Imported")}</Status>
          <p className="mt-2 text-lg text-dim">{t("move_usb.success_desc", "The payload is on the console and ready to launch.")}</p>
        </div>
      )}
    </div>
  )
}

export default MoveFromUsbView
