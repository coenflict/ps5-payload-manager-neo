import React from 'react'
import { ArrowLeft } from 'lucide-react'
import { cn } from '../../utils/helpers'
import { IconButton } from './Button'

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

// One setting: what it does on the left, its control on the right. Stack rows inside a .panel.
export const SettingRow = ({ title, description, control, children, className }) => (
  <div className={cn('px-5 py-5 md:px-6 border-t border-line first:border-t-0', className)}>
    <div className="flex items-center justify-between gap-5">
      <div className="min-w-0">
        <p className="font-semibold text-lg leading-snug text-fg">{title}</p>
        {description && <p className="mt-1 text-base leading-snug text-dim max-w-[65ch]">{description}</p>}
      </div>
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
