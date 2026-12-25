import React, { useState } from 'react'
import { Package, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useUpdates } from '../../contexts/UpdatesContext'
import { isPS5 } from '../../utils/helpers'
import { formatFirmwareRange } from '../../utils/firmware'
import { mutationFetch } from '../../utils/mutationRequest'
import { formatSyncTime } from '../../utils/syncTime'
import { groupUpdates, placeUpdates, repoLabel } from '../../utils/updateGroups'
import { shownState } from '../../utils/updateTone'
import Button from '../ui/Button'
import Choice from '../ui/Choice'
import { EmptyState, PageHeader, Section, SettingRow } from '../ui/Page'
import Status from '../ui/Status'
import Toggle from '../ui/Toggle'
import { QuietItem, WaitingItem } from './UpdateItem'

const BUDGETS = [10, 20, 40, 60]
const CHANNEL_TONE = { current: 'ok', ready: 'ok', official: 'ok', error: 'held', failed: 'held' }

const UpdatesView = ({ onNavigate, addToast, showConfirm }) => {
  const { t, i18n } = useTranslation()
  const { status, error, reload, firmware } = useUpdates()
  const [busy, setBusy] = useState({})
  const [seen, setSeen] = useState({ status: null, place: {} })
  if (status && seen.status !== status) setSeen({ status, place: placeUpdates(status.items, seen.place) })

  const saveSettings = async (body, message) => {
    try {
      const res = await mutationFetch('/updates_settings', {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) throw new Error(String(res.status))
      if (message) addToast(message)
    } catch {
      addToast(t('updates.save_failed', 'Could not save update settings'), 'error')
    }
    await reload()
  }
  const savePayload = (item, changes, message) => saveSettings({ payloads: { [item.slot]: changes } }, message)

  const checkNow = async () => {
    try {
      const res = await mutationFetch('/updates_check')
      const data = await res.json()
      if (!data.ok) throw new Error('failed')
      if (!data.started) addToast(t('updates.check_running', 'A check is already running'))
    } catch {
      addToast(t('updates.check_failed', 'Could not start the update check'), 'error')
    }
    await reload()
  }

  const runAction = async (item, route, query = '') => {
    setBusy(prev => ({ ...prev, [item.slot]: true }))
    try {
      const res = await mutationFetch(`${route}?slot=${encodeURIComponent(item.slot)}${query}`)
      const data = await res.json()
      if (data.incompatible && !query) confirmForce(item, data.message)
      else addToast(data.message || (data.ok ? t('updates.done', 'Done') : t('updates.failed', 'Failed')), data.ok ? 'success' : 'error')
    } catch {
      addToast(t('updates.request_failed', 'Request failed'), 'error')
    } finally {
      setBusy(prev => ({ ...prev, [item.slot]: false }))
      await reload()
    }
  }

  const confirmForce = (item, message) => {
    const range = formatFirmwareRange(item.fw_min, item.fw_max, t)
    showConfirm(
      t('updates.force_title', 'Install a build for other firmware?'),
      <>
        <p>{range && firmware ? t('updates.force_message', '{{name}} {{version}} is made for firmware {{range}}. Your console runs {{firmware}}.', { name: item.name, version: item.latest, range, firmware })
          : message || item.message}</p>
        <p className="mt-3">{t('updates.force_warning', 'It may not start, and it can crash the console. You can restore the version you have now afterwards.')}</p>
      </>,
      () => runAction(item, '/updates_apply', '&force=1'),
      t('updates.install_anyway', 'Install {{version}} anyway', { version: item.latest }))
  }

  const actions = {
    save: savePayload,
    check: checkNow,
    apply: item => runAction(item, '/updates_apply'),
    force: item => confirmForce(item),
    rollback: item => showConfirm(
      t('updates.restore_title', 'Restore previous version'),
      t('updates.restore_message', 'Replace {{name}} {{current}} with {{previous}}? {{current}} will not be installed automatically again.',
        { name: item.name, current: item.installed || '?', previous: item.previous || '?' }),
      () => runAction(item, '/updates_rollback'),
      t('updates.restore_version', 'Restore {{version}}', { version: item.previous || t('updates.previous', 'previous') })),
    unpin: item => showConfirm(
      t('updates.unpin_title', 'Stop following {{repo}}?', { repo: repoLabel(item.repo) }),
      item.kind === 'repo'
        ? t('updates.unpin_message', '{{name}} gets its updates from the catalog again, which may offer a different build than the one you have.', { name: item.name })
        : t('updates.unpin_local', '{{name}} is not in the catalog, so it gets no more updates.', { name: item.name }),
      () => savePayload(item, { repo: '', asset: '' }, t('updates.unpinned', '{{name}} no longer follows a repository', { name: item.name })),
      t('updates.unpin', 'Stop following')),
  }

  const title = t('app.nav.updates', 'Updates')
  if (!status) {
    return (
      <div>
        <PageHeader title={title} />
        {error ? (
          <EmptyState title={t('updates.load_failed', 'Could not load update status')} action={<Button onClick={reload}>{t('updates.try_again', 'Try again')}</Button>}>
            {t('updates.load_failed_hint', 'Check that Payload Manager is still running on the console.')}
          </EmptyState>
        ) : <Status tone="working">{t('updates.loading', 'Loading…')}</Status>}
      </div>
    )
  }

  const { running } = status
  const channel = status.channel || {}
  const items = (status.items || []).map(item => ({ ...item, state: shownState(item) }))
  const groups = groupUpdates(items, seen.place)
  const budget = status.budget ?? 20
  const budgets = BUDGETS.includes(budget) ? BUDGETS : [...BUDGETS, budget].sort((a, b) => a - b)
  const rowProps = item => ({ item, firmware, busy: Boolean(busy[item.slot]), actions })
  const channelText = {
    current: t('updates.channel_current', 'Up to date'),
    idle: t('updates.state_idle', 'Not checked yet'),
    ready: t('updates.channel_ready', '{{version}} is ready and starts the next time you launch Payload Manager', { version: channel.pending }),
  }[channel.state]

  return (
    <div>
      <PageHeader title={title} actions={
        <Button icon={RefreshCw} busy={running} onClick={checkNow}>
          {running ? t('updates.checking', 'Checking…') : t('updates.check_now', 'Check now')}
        </Button>
      }>
        {error ? <Status tone="fault" className="text-lg">{t('updates.load_failed', 'Could not load update status')}</Status>
          : running ? <Status tone="working" className="text-lg">{t('updates.checking_long', 'Looking for new versions')}</Status>
          : status.network === 'offline' ? <Status tone="held" className="text-lg">{t('updates.offline', 'No network during the last check')}</Status>
          : status.last_run ? t('updates.last_check', 'Last check: {{time}}', { time: formatSyncTime(status.last_run, i18n.language, isPS5) })
          : t('updates.never_checked', 'Not checked since Payload Manager started')}
      </PageHeader>

      <div className="2xl:grid 2xl:grid-cols-[minmax(0,1fr)_25rem] 2xl:gap-x-10 2xl:items-start">
        <div className="min-w-0">
          {items.length === 0 ? (
            <div className="mb-10">
              <EmptyState icon={Package} title={t('updates.empty', 'No payloads installed yet')}
                action={<Button look="primary" onClick={() => onNavigate('storage')}>{t('app.nav.storage', 'Get Payloads')}</Button>}>
                {t('updates.empty_hint', 'Payloads you install show up here, with their updates.')}
              </EmptyState>
            </div>
          ) : <>
            <Section title={t('updates.group_waiting', 'Waiting for you')}>
              {groups.waiting.length > 0
                ? <ul data-group="waiting" className="panel">{groups.waiting.map(item => <WaitingItem key={item.slot} {...rowProps(item)} />)}</ul>
                : <p className="panel px-5 md:px-6 py-5"><Status tone="ok" className="text-lg">{t('updates.none_waiting', 'Nothing needs a decision')}</Status></p>}
            </Section>
            {groups.settled.length > 0 && (
              <Section title={t('updates.group_settled', 'No action needed')}>
                <ul data-group="settled" className="panel p-1.5">{groups.settled.map(item => <QuietItem key={item.slot} {...rowProps(item)} />)}</ul>
              </Section>
            )}
            {groups.held.length > 0 && (
              <Section title={t('updates.group_held', 'Not being updated')}>
                <ul data-group="held" className="panel p-1.5">{groups.held.map(item => <QuietItem key={item.slot} {...rowProps(item)} />)}</ul>
              </Section>
            )}
          </>}
        </div>

        <div className="min-w-0">
          <Section title={t('updates.startup_title', 'At startup')}>
            <div className="panel">
              <SettingRow title={t('updates.enabled_title', 'Update payloads at startup')}
                description={t('updates.enabled_desc', 'Autoload payloads are updated just before they start. Without network, or when something goes wrong, the installed version starts.')}
                control={<Toggle label={t('updates.enabled_title', 'Update payloads at startup')} value={status.enabled} onChange={value => saveSettings({ enabled: value })} />} />
              <SettingRow title={t('updates.budget_title', 'Longest wait')}
                description={t('updates.budget_desc', 'After this, autoload goes on with the installed versions.')}>
                <Choice label={t('updates.budget_title', 'Longest wait')} value={budget} onChange={value => saveSettings({ budget: value })}
                  options={budgets.map(value => ({ value, label: t('updates.seconds', '{{seconds}} s', { seconds: value }) }))} />
              </SettingRow>
            </div>
          </Section>

          <Section title={t('updates.manager_title', 'Neo itself')}>
            <div className="panel">
              <SettingRow title={t('updates.self_title', 'Update Neo automatically')}
                description={channel.official ? channel.message
                  : t('updates.manager_desc', 'Neo only accepts its own releases, so another Payload Manager can never replace it. A new version starts the next time you launch it.')}
                control={!channel.official && <Toggle label={t('updates.self_title', 'Update Neo automatically')} value={status.self_update} onChange={value => saveSettings({ self_update: value })} />}>
                {!channel.official && (channelText || channel.message) && <Status tone={CHANNEL_TONE[channel.state]}>{channelText || channel.message}</Status>}
                <dl className="mt-4 text-base">
                  {[
                    [t('updates.running', 'Running'), channel.running],
                    [t('updates.channel', 'Releases from'), channel.repo],
                    [t('updates.console_firmware', 'Console firmware'), firmware || t('updates.firmware_unknown', 'Could not be read')],
                  ].filter(row => row[1]).map(([label, value]) => (
                    <div key={label} className="mt-2">
                      <dt className="text-faint">{label}</dt>
                      <dd className="text-fg font-semibold break-words">{value}</dd>
                    </div>
                  ))}
                </dl>
              </SettingRow>
            </div>
          </Section>
        </div>
      </div>
    </div>
  )
}

export default UpdatesView
