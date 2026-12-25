import React, { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import Button from '../ui/Button'
import Status, { Chip } from '../ui/Status'
import Toggle from '../ui/Toggle'
import { cn } from '../../utils/helpers'
import { apiFetch, mutationFetch } from '../../utils/mutationRequest'
import { createRequestScope } from '../../utils/requestScope'
import { firmwareMismatch } from '../../utils/catalog'
import { formatFirmwareRange } from '../../utils/firmware'
import { appendToAutoload, formatFileSize, parseGithubRepo } from '../../utils/github'

// Repository in, newest release out, one file installed. The result follows that repository.
const AddFromGithub = ({ firmware, showConfirm, onInstalled, onLaunch, onSaveConfig, onNavigate, addToast }) => {
  const { t } = useTranslation()
  const [input, setInput] = useState('')
  const [prerelease, setPrerelease] = useState(false)
  const [busy, setBusy] = useState(null) // 'inspect' | 'install' | 'autoload'
  const [error, setError] = useState('')
  const [release, setRelease] = useState(null)
  const [asset, setAsset] = useState('')
  const [done, setDone] = useState(null) // { slot, version, repo, name }
  const [autoload, setAutoload] = useState(null) // 'added' | 'present' | 'conflict'
  const scopeRef = useRef(null)

  // A new request, or leaving the page, makes every older answer worthless.
  const beginRequest = () => {
    scopeRef.current?.abort()
    scopeRef.current = createRequestScope()
    return scopeRef.current
  }
  useEffect(() => () => scopeRef.current?.abort(), [])
  // The answer appears below the form, off screen on a console.
  const resultRef = useRef(null)
  useEffect(() => { if (release) resultRef.current?.scrollIntoView({ block: 'nearest' }) }, [release])

  // What is shown always belongs to what is in the form.
  const edit = change => {
    scopeRef.current?.abort()
    change()
    setBusy(null); setRelease(null); setError('')
  }
  const reset = () => { edit(() => setInput('')); setDone(null); setAutoload(null) }

  const inspect = async event => {
    event.preventDefault()
    const repo = parseGithubRepo(input)
    setRelease(null)
    if (!repo) {
      setError(t('github.invalid', 'This is not a GitHub repository. Type it as owner/repo, or paste the address of its page on github.com.'))
      return
    }
    const scope = beginRequest()
    setError(''); setBusy('inspect')
    try {
      const response = await apiFetch(`/github_inspect?repo=${encodeURIComponent(repo)}${prerelease ? '&prerelease=1' : ''}`, { signal: scope.signal })
      const data = await response.json()
      if (scope.aborted) return
      if (!data?.ok) setError(data?.message || t('github.not_found', 'No release was found in this repository.'))
      else if (!data.assets?.length) setError(t('github.no_files', 'The newest release of {{repo}} has no file that can be installed on a PS5.', { repo: data.repo }))
      else { setRelease(data); setAsset(data.assets[0].name) }
    } catch {
      if (!scope.aborted) setError(t('github.request_failed', 'Payload Manager gave no answer. Check the connection and try again.'))
    }
    if (!scope.aborted) setBusy(null)
  }

  const install = async (force = false) => {
    const scope = beginRequest()
    const { repo } = release
    setError(''); setBusy('install')
    try {
      const response = await mutationFetch('/github_install', {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repo, asset, prerelease, force }),
      })
      const data = await response.json()
      if (data?.ok) onInstalled()
      if (scope.aborted) return
      if (data?.ok) { setDone({ slot: data.slot, version: data.version, repo, name: asset.replace(/\.[^.]+$/, '') }); setRelease(null) }
      else if (data?.incompatible && !force) confirmFirmware(data.message)
      else setError(data?.message || t('app.toasts.install_failed', 'Installation failed'))
    } catch {
      if (!scope.aborted) setError(t('github.request_failed', 'Payload Manager gave no answer. Check the connection and try again.'))
    }
    if (!scope.aborted) setBusy(null)
  }

  const confirmFirmware = reason => showConfirm(
    t('storage_hub.other_firmware_title', 'Install for another firmware?'),
    `${reason}${/[.!?]$/.test(reason) ? '' : '.'} ${t('storage_hub.other_firmware_message', 'It may not work, and a kernel payload can crash the console.')}`,
    () => install(true),
    t('payload_detail.install_anyway', 'Install anyway'), true
  )

  const addToAutoload = async () => {
    const scope = beginRequest()
    setBusy('autoload')
    try {
      const response = await apiFetch('/get_config', { signal: scope.signal, cache: 'no-store' })
      if (!response.ok) throw new Error(String(response.status))
      const config = await response.json()
      if (scope.aborted) return
      const next = appendToAutoload(config.AUTOLOAD_LIST, done.slot)
      const saved = next.result !== 'added' || await onSaveConfig({ AUTOLOAD_LIST: next.list })
      if (!scope.aborted && saved) setAutoload(next.result)
    } catch {
      if (!scope.aborted) addToast(t('app.toasts.save_failed', 'Save failed'), 'error')
    }
    if (!scope.aborted) setBusy(null)
  }

  if (done) return (
    <div className="panel p-5 md:p-6" role="status">
      <p className="font-display font-bold text-2xl leading-tight text-fg break-words">
        {t('github.done_title', '{{name}} {{version}} is installed', { name: done.name, version: done.version })}
      </p>
      <p className="mt-2 text-lg leading-snug text-dim max-w-[65ch]">
        {t('github.done_tracking', 'From now on its updates come from {{repo}} only. You can change that on the Updates page.', { repo: done.repo })}
      </p>
      {autoload && (
        <Status tone={autoload === 'conflict' ? 'held' : 'ok'} className="mt-4">
          {autoload === 'added' ? t('github.autoload_added', 'Added to the end of Autoload')
            : autoload === 'present' ? t('github.autoload_present', 'Already in Autoload')
              : t('github.autoload_conflict', 'Autoload already starts another kstuff. Remove that one first.')}
        </Status>
      )}
      <div className="flex flex-wrap -m-1.5 mt-5">
        {autoload
          ? <Button look="primary" className="m-1.5" onClick={() => onNavigate('autoload')}>{t('github.open_autoload', 'Open Autoload')}</Button>
          : <Button look="primary" className="m-1.5" busy={busy === 'autoload'} onClick={addToAutoload}>{t('github.add_autoload', 'Add to Autoload')}</Button>}
        <Button className="m-1.5" onClick={() => onLaunch(done.slot, { name: done.name, version: done.version })}>{t('github.launch', 'Launch now')}</Button>
        <Button className="m-1.5" onClick={reset}>{t('github.another', 'Add another')}</Button>
      </div>
    </div>
  )

  const range = release && formatFirmwareRange(release.fw_min, release.fw_max, t)
  const mismatch = release && firmwareMismatch(release, firmware, t)
  const selected = release?.assets.find(file => file.name === asset)

  return (
    <div className="panel p-5 md:p-6 min-w-0">
      <form onSubmit={inspect}>
        <label htmlFor="github-repo" className="block text-lg leading-snug text-dim max-w-[65ch]">
          {t('github.intro', 'Type owner/repo, or paste the address of the project on github.com.')}
        </label>
        <input id="github-repo" type="text" inputMode="url" autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false}
          value={input} onChange={event => { const { value } = event.target; edit(() => setInput(value)) }} disabled={busy === 'install'}
          placeholder="owner/repo" className="field w-full mt-4 text-lg" />
        <div className="flex items-center justify-between mt-4">
          <span className="min-w-0 mr-5 text-lg leading-snug text-fg">{t('github.prerelease', 'Include test versions')}</span>
          <Toggle value={prerelease} disabled={busy === 'install'} onChange={value => edit(() => setPrerelease(value))} label={t('github.prerelease', 'Include test versions')} />
        </div>
        <Button type="submit" look={release ? 'secondary' : 'primary'} busy={busy === 'inspect'} disabled={busy === 'install'} className="mt-5 w-full sm:w-auto">
          {busy === 'inspect' ? t('github.searching', 'Looking for a release') : t('github.search', 'Find newest release')}
        </Button>
      </form>

      {error && <div role="alert" className="mt-5"><Status tone="fault" className="leading-snug break-words">{error}</Status></div>}

      {release && (
        <div ref={resultRef} className="mt-6 pt-6 border-t border-line" data-github-release={release.repo}>
          <p className="font-display font-bold text-2xl leading-tight text-fg break-words">{release.repo}</p>
          <div className="flex flex-wrap items-center -mx-1 mt-2">
            <Chip className="m-1">{release.version}</Chip>
            {release.prerelease && <Chip className="m-1">{t('github.test_version', 'Test version')}</Chip>}
            {release.published && <span className="m-1 text-base text-dim">{t('github.published', 'Published {{date}}', { date: release.published })}</span>}
          </div>
          <Status tone={mismatch ? 'held' : release.fw === 'ok' ? 'ok' : 'idle'} className="mt-4 leading-snug">
            {mismatch || (range ? t('firmware.mismatch_range', 'For firmware {{range}}', { range })
              : t('github.firmware_unknown', 'The release does not say which firmware it is for'))}
          </Status>

          <fieldset className="mt-5 min-w-0">
            <legend className="mb-2 text-base text-dim">{release.assets.length > 1 ? t('github.choose_file', 'File to install') : t('payload_detail.file', 'File')}</legend>
            {release.assets.map(file => (
              <button key={file.name} type="button" role="radio" aria-checked={file.name === asset} disabled={busy === 'install'} onClick={() => setAsset(file.name)}
                className="plate w-full flex items-center px-4 py-3 mb-2 text-left rounded-control border border-transparent bg-fill">
                <span className={cn('w-5 h-5 mr-4 shrink-0 rounded-full border-2 border-current', file.name === asset && 'border-[6px]')} />
                <span className="min-w-0 flex-1">
                  <span className="block text-lg leading-snug text-fg break-all">{file.name}</span>
                  {!file.verified && <span className="block text-base leading-snug text-held">{t('github.unverified', 'No published checksum, so the download cannot be verified')}</span>}
                </span>
                <span className="ml-4 shrink-0 text-base text-dim">{formatFileSize(file.size)}</span>
              </button>
            ))}
          </fieldset>

          <p className="mt-3 text-base leading-snug text-dim max-w-[65ch]">{t('github.tracking', 'Once installed, its updates come from this repository only.')}</p>
          <Button look={mismatch ? 'secondary' : 'primary'} busy={busy === 'install'} disabled={!selected} className="mt-4 w-full sm:w-auto"
            onClick={() => mismatch ? confirmFirmware(mismatch) : install()}>
            {busy === 'install' ? t('payload_detail.installing', 'Installing...') : mismatch ? t('payload_detail.install_anyway', 'Install anyway') : t('payload_detail.install', 'Install')}
          </Button>
        </div>
      )}
    </div>
  )
}

export default AddFromGithub
