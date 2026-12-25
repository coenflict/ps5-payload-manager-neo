import React, { useState } from 'react'
import { ChevronDown, Download, RotateCcw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '../../utils/helpers'
import { formatFirmwareRange } from '../../utils/firmware'
import { POLICIES, defaultPolicy, isRepoAddress, policyChange, repoLabel, statusTone } from '../../utils/updateGroups'
import { isSkipped } from '../../utils/updateTone'
import Button from '../ui/Button'
import Status, { Chip } from '../ui/Status'
import Toggle from '../ui/Toggle'

const stateLabel = (item, t) => ({
  idle: t('updates.state_idle', 'Not checked yet'),
  pending: t('updates.state_pending', 'Waiting'),
  checking: t('updates.state_checking', 'Checking'),
  downloading: t('updates.state_downloading', 'Installing'),
  current: t('updates.state_current', 'Up to date'),
  updated: t('updates.state_updated', 'Updated'),
  available: t('updates.state_available', 'Update available'),
  approval: t('updates.state_approval', 'Needs approval'),
  switch: t('updates.state_switch', 'Different source'),
  failed: t('updates.state_failed', 'Update failed'),
  offline: t('updates.state_offline', 'Offline'),
  incompatible: t('updates.state_incompatible', 'Not for your firmware'),
  disabled: t('updates.state_disabled', 'Updates off'),
  untracked: t('updates.state_untracked', 'No update source'),
  skipped: t('updates.state_skipped', 'Skipped'),
}[item.state] || item.state)

// Why the payload is in this state. Where only the updater knows, its own message is shown.
const reasonFor = (item, firmware, t) => {
  const range = formatFirmwareRange(item.fw_min, item.fw_max, t)
  if (isSkipped(item)) return item.skip // "Skipped v2"
  switch (item.state) {
    case 'available':
      return item.sensitive ? t('updates.reason_kernel', 'It patches the kernel, so it is only installed when you say so.')
        : item.policy === 'notify' ? t('updates.reason_notify', 'You chose to be told about new versions. Install it when you are ready.') : item.message
    case 'approval':
      if (item.sensitive && !firmware) return t('updates.reason_console', 'The firmware of this console is not known, so nothing that patches the kernel is installed by itself.')
      if (item.sensitive && !range) return t('updates.reason_range', '{{version}} does not say whether it supports firmware {{firmware}}. Install it only if you know that it does.', { version: item.latest, firmware })
      if (/has no file with/.test(item.message || '')) return item.message
      return t('updates.reason_major', '{{version}} is a new major version. Check what changed before you install it.', { version: item.latest })
    case 'switch':
      return t('updates.reason_switch', 'Your installed build came from elsewhere. Installing {{version}} switches this payload to {{repo}}.',
        { version: item.latest, repo: repoLabel(item.repo || item.upstream) })
    case 'incompatible':
      return range && firmware ? t('updates.reason_incompatible', '{{version}} is made for firmware {{range}}. This console runs {{firmware}}.', { version: item.latest, range, firmware }) : item.message
    case 'offline': return t('updates.reason_offline', 'Its source could not be reached. The installed version stays in use.')
    case 'untracked': return t('updates.reason_untracked', 'Neo does not know where this payload came from. Follow a repository to get updates.')
    case 'disabled': return t('updates.reason_disabled', 'Updates are turned off for this payload.')
    case 'updated': return item.previous ? t('updates.reason_updated', 'from {{version}}', { version: item.previous }) : ''
    default: return item.skip ? t('updates.skipping', 'Skipping {{version}}', { version: item.skip }) : item.message
  }
}

const firmwareText = (item, t) => {
  const range = formatFirmwareRange(item.fw_min, item.fw_max, t)
  if (item.fw === 'ok') return range && item.fw_min === item.fw_max ? t('updates.fw_same', '{{range}}, same as yours', { range }) : range ? t('updates.fw_ok_range', '{{range}}, includes yours', { range }) : t('updates.fw_ok', 'Works on yours')
  if (item.fw === 'incompatible') return range ? t('updates.fw_no_range', '{{range}}, not yours', { range }) : t('updates.fw_no', 'Not yours')
  return range || t('updates.fw_unknown', 'Not stated')
}

const sourceText = (item, t) => item.pinned ? repoLabel(item.repo)
  : item.source === 'catalog' ? t('updates.from_catalog', 'Catalog')
  : item.upstream ? repoLabel(item.upstream)
  : item.kind === 'repo' ? t('updates.from_catalog', 'Catalog') : t('updates.from_nowhere', 'Unknown')

// Long repository names wrap after the owner, not somewhere in a word.
const Repo = ({ children }) => String(children).split('/').map((part, i) => <React.Fragment key={i}>{i > 0 && <>/<wbr /></>}{part}</React.Fragment>)

const Facts = ({ item, className }) => {
  const { t } = useTranslation()
  const facts = [
    [t('updates.fact_installed', 'Installed'), item.installed || t('updates.unknown_version', 'Unknown version'), true],
    item.latest && item.latest !== item.installed && [t('updates.fact_offered', 'Offered'), item.latest, true],
    [t('updates.fact_from', 'From'), <Repo key="repo">{sourceText(item, t)}</Repo>],
    [t('app.nav.firmware', 'Firmware'), firmwareText(item, t)],
  ].filter(Boolean)
  return (
    <dl className={cn('grid grid-cols-2 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1.2fr)] gap-x-6 gap-y-4', className)}>
      {facts.map(([label, value, version]) => (
        <div key={label} className={cn('min-w-0', !version && 'col-span-2 lg:col-span-1')}>
          <dt className="text-base text-faint">{label}</dt>
          <dd className={cn('break-words text-fg', version ? 'font-display font-bold text-2xl leading-tight' : 'text-base leading-snug mt-1')}>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

const PolicyChoice = ({ item, onChange }) => {
  const { t } = useTranslation()
  const text = {
    safe: [t('updates.policy_name_safe', 'Safe'), t('updates.policy_text_safe', 'Installs new versions by itself, but asks before a new major version such as 1.x to 2.0.')],
    auto: [t('updates.policy_name_auto', 'Automatic'), t('updates.policy_text_auto', 'Installs every new version that passes the checks.')],
    notify: [t('updates.policy_name_notify', 'Notify only'), t('updates.policy_text_notify', 'Tells you about new versions. You install them.')],
    off: [t('updates.policy_name_off', 'Off'), t('updates.policy_text_off', 'Never looks for new versions.')],
  }
  return (
    <div>
      <h5 className="font-semibold text-lg text-fg">{t('updates.policy_title', 'When a new version appears')}</h5>
      {item.sensitive && <p className="mt-1 text-base leading-snug text-dim max-w-[65ch]">
        {t('updates.policy_kernel', 'This payload patches the kernel. A build that does not fit your console can crash it with a kernel panic, so by default Neo only tells you about new ones.')}
      </p>}
      <div role="group" aria-label={t('updates.policy_label', 'Update policy')} className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-3">
        {POLICIES.map(policy => {
          const chosen = item.policy === policy
          return (
            <button key={policy} type="button" aria-pressed={chosen} data-policy={policy} onClick={() => onChange(policyChange(item, policy))}
              className={cn('plate flex items-start text-left px-4 py-3 border rounded-control', chosen ? 'bg-fill border-ps-blue' : 'border-line')}>
              <span className="w-5 h-5 mt-1 shrink-0 rounded-full border-2 border-current flex items-center justify-center">
                {chosen && <span className="w-2 h-2 rounded-full bg-current" />}
              </span>
              <span className="ml-3 min-w-0">
                <span className="block font-semibold text-lg leading-snug text-fg">{text[policy][0]}
                  {policy === defaultPolicy(item) && <span className="font-normal text-dim"> {t('updates.policy_default', '(default)')}</span>}
                </span>
                <span className="block text-base leading-snug text-dim">{text[policy][1]}</span>
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

const Field = ({ label, hint, ...props }) => (
  <label className="block min-w-0">
    <span className="block font-semibold text-base text-fg">{label}</span>
    <input className="field w-full mt-1.5" autoCapitalize="none" autoCorrect="off" spellCheck={false} {...props} />
    {hint && <span className="block mt-1.5 text-base leading-snug text-dim">{hint}</span>}
  </label>
)

const SourceSwitch = ({ title, text, value, onChange }) => (
  <div className="flex items-center justify-between py-3">
    <div className="min-w-0 mr-5">
      <p className="text-base font-semibold text-fg">{title}</p>
      <p className="text-base leading-snug text-dim max-w-[65ch]">{text}</p>
    </div>
    <Toggle label={title} value={value} onChange={onChange} />
  </div>
)

const SourceChoice = ({ item, onSave, onUnpin }) => {
  const { t } = useTranslation()
  const [open, setOpen] = useState(item.state === 'untracked')
  const [repo, setRepo] = useState(item.repo || '')
  const [asset, setAsset] = useState(item.asset || '')
  const [wrong, setWrong] = useState(false)
  const submit = e => {
    e.preventDefault()
    const address = repo.trim()
    if (address ? !isRepoAddress(address) : item.pinned || !asset.trim()) { setWrong(true); return }
    onSave({ repo: address, asset: asset.trim() })
  }
  return (
    <div>
      <h5 className="font-semibold text-lg text-fg">{t('updates.source_title', 'Where new versions come from')}</h5>
      <p className="mt-1 text-base leading-snug text-dim max-w-[65ch] break-words">
        {item.pinned ? t('updates.source_pinned', 'Only from {{repo}}. The catalog is ignored for this payload, even when it lists a newer version.', { repo: repoLabel(item.repo) })
          : item.upstream && item.kind === 'repo' ? t('updates.source_both', 'From the releases of {{repo}} and from the catalog, whichever is newer.', { repo: repoLabel(item.upstream) })
          : item.upstream ? t('updates.source_repo', 'From the releases of {{repo}}.', { repo: repoLabel(item.upstream) })
          : item.kind === 'repo' ? t('updates.source_catalog_only', 'From the catalog.')
          : t('updates.source_none', 'No source yet, so this payload is never updated.')}
      </p>
      {!open && (
        <div className="flex flex-wrap -m-1.5 mt-1.5">
          <Button small className="m-1.5" onClick={() => setOpen(true)}>
            {item.pinned ? t('updates.change_repo', 'Change repository') : t('updates.follow_repo', 'Follow a repository')}
          </Button>
          {item.pinned && <Button small className="m-1.5" onClick={onUnpin}>{t('updates.unpin', 'Stop following')}</Button>}
        </div>
      )}
      {open && (
        <form onSubmit={submit} className="mt-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Field label={t('updates.repo_field', 'Repository')} value={repo} onChange={e => { setRepo(e.target.value); setWrong(false) }}
              placeholder={item.upstream || 'owner/repo'} aria-invalid={wrong}
              hint={t('updates.repo_hint', 'owner/repo, or the address of its page.')} />
            <Field label={t('updates.asset_field', 'File name')} value={asset} onChange={e => { setAsset(e.target.value); setWrong(false) }}
              placeholder={item.pattern || 'payload-*.elf'}
              hint={t('updates.asset_hint', 'Only needed when a release has several files. * stands for any text.')} />
          </div>
          {wrong && <p role="alert" className="mt-3 text-base font-semibold text-fault">{t('updates.repo_invalid', 'Enter a repository as owner/repo, or paste the address of its page.')}</p>}
          {!item.pinned && <p className="mt-3 text-base leading-snug text-dim max-w-[65ch]">
            {t('updates.pin_note', 'A payload that follows a repository gets updates only from there. The catalog is ignored for it.')}
          </p>}
          <div className="flex flex-wrap -m-1.5 mt-2.5">
            <Button small type="submit" className="m-1.5">
              {item.pinned || (asset.trim() && !repo.trim()) ? t('updates.save_source', 'Save update source') : t('updates.follow_this', 'Follow this repository')}
            </Button>
            {item.state !== 'untracked' && <Button small look="quiet" className="m-1.5" onClick={() => setOpen(false)}>{t('app.buttons.cancel', 'Cancel')}</Button>}
          </div>
        </form>
      )}
      {(item.upstream || item.pinned) && (
        <div className="mt-3">
          <SourceSwitch title={t('updates.prerelease_label', 'Include prereleases')} text={t('updates.prerelease_text', 'Also offers test versions the maker marked as unfinished.')}
            value={item.prerelease} onChange={value => onSave({ prerelease: value }, true)} />
          <SourceSwitch title={t('updates.unverified_label', 'Allow releases without a checksum')} text={t('updates.unverified_text', 'Neo cannot tell then whether the download is complete and unchanged.')}
            value={item.unverified} onChange={value => onSave({ unverified: value }, true)} />
        </div>
      )}
    </div>
  )
}

const Details = ({ id, item, busy, facts, actions }) => {
  const { t } = useTranslation()
  const buttons = [
    item.state === 'incompatible' && item.latest && <Button key="force" small look="danger" busy={busy} className="m-1.5" onClick={() => actions.force(item)}>
      {t('updates.install_anyway', 'Install {{version}} anyway', { version: item.latest })}</Button>,
    item.has_previous && <Button key="restore" small icon={RotateCcw} disabled={busy} className="m-1.5" onClick={() => actions.rollback(item)}>
      {t('updates.restore_version', 'Restore {{version}}', { version: item.previous || t('updates.previous', 'previous') })}</Button>,
    item.latest && !isSkipped(item) && item.state !== 'incompatible' && <Button key="skip" small className="m-1.5" onClick={() => actions.save(item, { skip: item.latest })}>
      {t('updates.skip_version', 'Skip {{version}}', { version: item.latest })}</Button>,
    item.skip && <Button key="allow" small className="m-1.5" onClick={() => actions.save(item, { skip: '' }, t('updates.allowed', '{{version}} is offered again at the next check', { version: item.skip }))}>
      {t('updates.allow_version', 'Allow {{version}} again', { version: item.skip })}</Button>,
  ].filter(Boolean)
  const policy = <PolicyChoice item={item} onChange={changes => actions.save(item, changes)} />
  const source = (
    <SourceChoice key={`${item.repo}:${item.asset}`} item={item} onUnpin={() => actions.unpin(item)}
      onSave={(changes, quiet) => actions.save(item, changes, quiet ? '' : t('updates.source_saved', 'Update source saved. The next check uses it.'))} />
  )
  return (
    <div id={id} className="space-y-7">
      {facts && <Facts item={item} />}
      {buttons.length > 0 && <div className="flex flex-wrap -m-1.5">{buttons}</div>}
      {item.state === 'untracked' ? <>{source}{policy}</> : <>{policy}{source}</>}
    </div>
  )
}

const Name = ({ item, className }) => {
  const { t } = useTranslation()
  return (
    <span className="flex flex-wrap items-center min-w-0">
      <span className={cn('font-display font-bold leading-tight text-fg min-w-0 break-words mr-3', className)}>{item.name}</span>
      {item.autoload && <Chip className="font-sans">{t('updates.autoload_badge', 'Autoload')}</Chip>}
    </span>
  )
}

// Something the user has to decide: everything needed for it is in view.
export const WaitingItem = ({ item, firmware, busy, actions }) => {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const id = `update-${item.slot}`
  return (
    <li data-update={item.slot} data-state={item.state} className="px-5 md:px-6 py-6 border-t border-line first:border-t-0">
      {/* The buttons sit beside the name on a wide screen and in the thumb's reach below on a phone. */}
      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_auto] lg:gap-x-6">
        <div className="min-w-0">
          <h4><Name item={item} className="text-3xl" /></h4>
          <Status tone={statusTone(item.state)} className="mt-2">{stateLabel(item, t)}</Status>
        </div>
        <div className="min-w-0 lg:col-span-2">
          <p className="mt-3 text-lg leading-snug text-dim max-w-[65ch] break-words">{reasonFor(item, firmware, t)}</p>
          <Facts item={item} className="mt-5" />
        </div>
        <div className="mt-5 lg:mt-0 lg:col-start-2 lg:row-start-1 flex items-start space-x-3">
          {item.latest ? (
            <Button look="primary" icon={Download} busy={busy} className="flex-1 min-w-0 lg:min-w-[10rem] lg:order-1 lg:ml-3" onClick={() => actions.apply(item)}>
              {t('payload_detail.install', 'Install')}
            </Button>
          ) : item.state === 'failed' && (
            <Button look="primary" className="flex-1 min-w-0 lg:min-w-[10rem] lg:order-1 lg:ml-3" onClick={actions.check}>{t('updates.check_again', 'Check again')}</Button>
          )}
          <Button aria-expanded={open} aria-controls={open ? id : undefined} className="shrink-0 lg:!ml-0" onClick={() => setOpen(!open)}>
            {open ? t('updates.fewer_options', 'Hide options') : t('updates.options', 'Options')}
          </Button>
        </div>
      </div>
      {open && <div className="mt-7"><Details id={id} item={item} busy={busy} actions={actions} /></div>}
    </li>
  )
}

// Nothing to decide: one line, the rest unfolds.
export const QuietItem = ({ item, firmware, busy, actions }) => {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const id = `update-${item.slot}`
  const reason = reasonFor(item, firmware, t)
  return (
    <li data-update={item.slot} data-state={item.state}>
      <button type="button" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}
        className="plate w-full flex items-center px-3.5 md:px-[1.125rem] py-3 rounded-control text-left">
        <span className="flex-1 min-w-0">
          <Name item={item} className="text-xl" />
          <span className="mt-1 flex flex-wrap items-center">
            <Status tone={statusTone(item.state)} className="mr-3">{stateLabel(item, t)}</Status>
            {reason && <span className="text-base leading-snug text-dim min-w-0 break-words">{reason}</span>}
          </span>
        </span>
        <span className="ml-4 shrink-0 max-w-[40%] truncate font-display font-bold text-xl text-fg">{item.installed}</span>
        <ChevronDown className={cn('ml-4 w-6 h-6 shrink-0 text-faint', open && 'rotate-180')} />
      </button>
      {open && <div className="px-3.5 md:px-[1.125rem] pt-4 pb-7"><Details id={id} item={item} busy={busy} facts actions={actions} /></div>}
    </li>
  )
}
