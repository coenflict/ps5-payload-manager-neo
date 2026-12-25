import React from 'react'
import { cn } from '../../utils/helpers'

const TEXT = { working: 'text-light', held: 'text-held', fault: 'text-fault', ok: 'text-fg', idle: 'text-dim' }

// A short bar of light plus a word. Tones: working, ok, held, fault, idle.
const Status = ({ tone = 'idle', children, className }) => (
  <span className={cn('inline-flex items-center min-w-0 text-base font-semibold', TEXT[tone], className)}>
    <span className="status-light" data-tone={tone} />
    <span className="ml-2 min-w-0">{children}</span>
  </span>
)

// Plain data next to a name: a version, a source, a firmware range.
export const Chip = ({ children, className, ...props }) => (
  <span className={cn('inline-flex items-center max-w-full px-2 py-0.5 rounded-md bg-fill text-dim text-sm font-semibold', className)} {...props}>
    <span className="truncate">{children}</span>
  </span>
)

export default Status
