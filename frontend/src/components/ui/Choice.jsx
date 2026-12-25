import React from 'react'
import { cn } from '../../utils/helpers'

// A few values side by side, one of them chosen: [{ value, label }].
const Choice = ({ label, options, value, onChange, disabled }) => (
  <div role="group" aria-label={label} className="flex -mx-1">
    {options.map(option => (
      <button key={option.value} type="button" aria-pressed={option.value === value} disabled={disabled} onClick={() => onChange(option.value)}
        className={cn('plate flex-1 min-w-0 min-h-[3rem] mx-1 px-2 border rounded-control font-display font-bold text-lg whitespace-nowrap disabled:opacity-50',
          option.value === value ? 'bg-signal border-signal text-white' : 'bg-fill border-transparent text-fg')}>
        {option.label}
      </button>
    ))}
  </div>
)

export default Choice
