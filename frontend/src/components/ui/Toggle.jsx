import React from 'react'
import { cn } from '../../utils/helpers'

const Toggle = ({ value, onChange, disabled, label }) => (
  <button
    type="button"
    role="switch"
    aria-checked={Boolean(value)}
    aria-label={label}
    onClick={() => onChange(!value)}
    disabled={disabled}
    className={cn('w-16 h-9 p-1 rounded-full shrink-0 border disabled:opacity-50', value ? 'bg-signal border-signal' : 'bg-fill border-line')}
  >
    <span className={cn('block w-6 h-6 rounded-full bg-white transition-transform duration-150', value ? 'translate-x-7' : 'opacity-70')} />
  </button>
)

export default Toggle
