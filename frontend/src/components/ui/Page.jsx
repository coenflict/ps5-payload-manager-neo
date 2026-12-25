import React from 'react'
import { ArrowLeft } from 'lucide-react'
import { cn } from '../../utils/helpers'
import { IconButton } from './Button'
import { Switch } from './Toggle'

export const PageHeader = ({ title, children, onBack, backLabel, actions }) => (
  <header className="flex flex-wrap items-start justify-between gap-4 mb-8">
    <div className="flex items-start min-w-0">
      {onBack && <IconButton icon={ArrowLeft} label={backLabel} onClick={onBack} className="mr-4" />}
      <div className="min-w-0">
        <h2 className="text-4xl md:text-5xl leading-none text-fg pt-1">{title}</h2>
        {children && <div className="mt-3 text-dim text-lg leading-snug max-w-[70ch]">{children}</div>}
      </div>
    </div>
    {actions && <div className="flex flex-wrap items-center gap-3">{actions}</div>}
  </header>
)

export const Section = ({ title, actions, children, className }) => (
  <section className={cn('mb-10', className)}>
    {(title || actions) && (
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <h3 className="text-2xl leading-tight text-fg">{title}</h3>
        {actions}
      </div>
    )}
    {children}
  </section>
)

const SettingText = ({ title, description }) => (
  <span className="block min-w-0">
    <span className="block font-semibold text-lg leading-snug text-fg">{title}</span>
    {description && <span className="block mt-1 text-base leading-snug text-dim max-w-[65ch]">{description}</span>}
  </span>
)

// One setting: what it does on the left, its control on the right. Stack rows inside a .panel.
// With `toggle={{ value, onChange }}` the whole row is the switch, which is easier to hit from the couch.
export const SettingRow = ({ title, description, toggle, control, children, className }) => toggle ? (
  <div className={cn('p-1.5 border-t border-line first:border-t-0', className)}>
    <button type="button" role="switch" aria-checked={Boolean(toggle.value)} aria-label={title} onClick={() => toggle.onChange(!toggle.value)}
      className="plate w-full flex items-center justify-between px-3.5 md:px-[1.125rem] py-3.5 rounded-control text-left">
      <SettingText title={title} description={description} />
      <Switch on={toggle.value} className="ml-5" />
    </button>
    {children && <div className="px-3.5 md:px-[1.125rem] pt-1 pb-3.5">{children}</div>}
  </div>
) : (
  <div className={cn('px-5 py-5 md:px-6 border-t border-line first:border-t-0', className)}>
    <div className="flex items-center justify-between gap-5">
      <SettingText title={title} description={description} />
      {control && <div className="shrink-0">{control}</div>}
    </div>
    {children && <div className="mt-4">{children}</div>}
  </div>
)

export const EmptyState = ({ icon: _Icon, title, children, action }) => (
  <div className="panel px-6 py-14 flex flex-col items-center text-center">
    {_Icon && <_Icon className="w-12 h-12 text-faint mb-5" strokeWidth={1.5} />}
    <p className="font-display font-bold text-2xl text-fg">{title}</p>
    {children && <div className="mt-2 text-lg text-dim max-w-[55ch]">{children}</div>}
    {action && <div className="mt-6">{action}</div>}
  </div>
)
