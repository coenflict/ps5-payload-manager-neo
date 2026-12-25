import React from 'react'
import { useTranslation } from 'react-i18next'
import { useRepository } from '../../contexts/RepositoryContext'
import { useUpdates } from '../../contexts/UpdatesContext'
import { cn } from '../../utils/helpers'
import { nextStart, stepsToShow } from '../../utils/nextStart'
import { payloadMeta } from '../../utils/payloadMeta'
import Button from './Button'
import Status from './Status'

const PLACES = 7, PHONE_PLACES = 4
const NOTE_TONE = { held: 'text-held', fault: 'text-fault', working: 'text-light', ok: 'text-dim' }

// The autoload as it will run next time: one line of light, broken where it pauses.
// Upright along the left edge on a phone, across the page everywhere else.
const NextStart = ({ items, itemsLoading, config, onNavigate }) => {
  const { t } = useTranslation()
  const repository = useRepository()
  const { status, waiting, failed } = useUpdates()
  const plan = nextStart(config, items, status)

  const note = step => {
    if (!step.item) return itemsLoading ? null : { tone: 'fault', text: t("app.dashboard.not_installed", "Not installed") }
    if (step.kind === 'held') return { tone: 'held', text: t("app.dashboard.update_waits", "{{version}} waits for approval", { version: step.version }) }
    if (step.kind === 'coming') return { tone: 'working', text: t("app.dashboard.update_coming", "Installing {{version}}", { version: step.version }) }
    if (step.kind === 'failed') return { tone: 'fault', text: t("updates.state_failed", "Update failed") }
    if (step.kind === 'updated') return { tone: 'ok', text: t("updates.state_updated", "Updated") }
    return null
  }

  const steps = plan?.enabled ? plan.steps : []
  const shown = stepsToShow(steps.length, PLACES), phoneShown = stepsToShow(steps.length, PHONE_PLACES)
  const more = (count, className) => count > 0 && (
    <li className={cn('shrink-0 flex md:flex-col text-base text-dim', className)}>
      <span className="block shrink-0 w-1 md:w-full md:h-1 bg-line" aria-hidden="true" />
      <span className="block pl-3 py-1 md:pt-3.5 md:pb-0 md:pr-1">{t("app.dashboard.next_more", "{{total}} more", { total: count })}</span>
    </li>
  )

  return (
    <section data-next-start className="mb-8">
      <div className="flex flex-wrap items-center min-h-[3rem] -mt-2">
        <h3 className="text-2xl leading-tight text-fg mr-6 mt-2">{t("app.dashboard.next_start", "Next start")}</h3>
        {plan && steps.length === 0 && (
          <p className="text-lg leading-snug text-dim mr-6 mt-2">
            {plan.enabled ? t("app.dashboard.next_empty", "The autoload list is empty, so nothing starts by itself.")
              : t("app.dashboard.next_off", "Autoload is off, so nothing starts by itself.")}
          </p>
        )}
        {plan && (
          <Button small className="mt-2 ml-auto md:order-last md:ml-3" onClick={() => onNavigate('autoload')}>
            {steps.length ? t("app.dashboard.next_edit", "Edit autoload") : t("app.dashboard.next_setup", "Set up autoload")}
          </Button>
        )}
        <div className="w-full md:w-auto md:ml-auto flex items-center justify-between min-w-0">
          <div className="min-w-0 mr-3 md:mr-5">
            {failed > 0 && <Status tone="fault" className="mr-5 mt-2 text-sm md:text-base whitespace-nowrap">{t("app.dashboard.failed_total", "Failed updates: {{total}}", { total: failed })}</Status>}
            {waiting > 0 && <Status tone="held" className="mt-2 text-sm md:text-base whitespace-nowrap">{t("app.dashboard.waiting_total", "Waiting for approval: {{total}}", { total: waiting })}</Status>}
          </div>
          {failed + waiting > 0 && <Button small className="mt-2 shrink-0" onClick={() => onNavigate('updates')}>{t("app.dashboard.review_updates", "Review updates")}</Button>}
        </div>
      </div>
      {/* Holds the place of the sequence, so the tiles stay put when it arrives. */}
      {!plan && <div className="mt-4 h-[5.25rem] border-l-4 md:border-l-0 md:border-t-4 border-line" />}
      {steps.length > 0 && (
        <ol className="mt-4 flex flex-col md:flex-row">
          {steps.slice(0, shown).map((step, index) => {
            const meta = step.item && payloadMeta(step.item, repository)
            const name = meta?.name || step.fallbackName, info = note(step)
            const tone = info ? info.tone : 'ok'
            return (
              <React.Fragment key={`${index}:${step.token}`}>
                {step.pauseMs > 0 && (
                  <li data-pause className={cn('shrink-0 md:w-16 flex md:flex-col text-sm leading-tight text-faint md:text-center', index >= phoneShown && 'hidden md:flex')}>
                    <span className="block shrink-0 w-1 md:w-full md:h-1 bg-line" aria-hidden="true" />
                    <span className="block pl-3 py-1 md:p-0 md:pt-3.5 md:px-1">{t("app.dashboard.pause", "{{seconds}} s pause", { seconds: step.pauseMs / 1000 })}</span>
                  </li>
                )}
                <li data-step={step.token} className={cn('md:flex-1 min-w-0 flex md:flex-col', index >= phoneShown && 'hidden md:flex', index > 0 && !step.pauseMs && 'mt-1 md:mt-0 md:ml-1')}>
                  <span className="status-light !w-1 !h-auto md:!w-full md:!h-1" data-tone={tone} aria-hidden="true" />
                  <div className="min-w-0 flex-1 pl-3 py-0.5 md:p-0 md:pt-3 md:pr-3 flex items-baseline md:block">
                    <p className="shrink-0 max-w-[60%] md:max-w-full font-display font-bold text-xl leading-tight text-fg truncate" title={name}>{name}</p>
                    {/* One line per payload on a phone: what is about to change matters more there than the version. */}
                    {meta?.version && <p className={cn('ml-3 md:ml-0 text-base leading-snug text-dim truncate', info && 'hidden md:block')}>{meta.version}</p>}
                    {info && <p className={cn('ml-3 md:ml-0 min-w-0 text-sm leading-snug font-semibold truncate md:whitespace-normal', NOTE_TONE[info.tone])}>{info.text}</p>}
                  </div>
                </li>
              </React.Fragment>
            )
          })}
          {more(steps.length - phoneShown, 'md:hidden')}
          {more(steps.length - shown, 'hidden md:flex')}
        </ol>
      )}
    </section>
  )
}

export default NextStart
