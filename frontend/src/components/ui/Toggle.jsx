import React from 'react'
import { cn } from '../../utils/helpers'

export const Switch = ({ on, className }) => (
  <span aria-hidden="true" className={cn('block w-16 h-9 p-1 rounded-full shrink-0 border', on ? 'bg-signal border-signal' : 'bg-fill border-[#66719A]', className)}>
    <span className={cn('block w-[1.625rem] h-[1.625rem] rounded-full transition-transform duration-150', on ? 'bg-white translate-x-7' : 'bg-[#A9B4D0]')} />
  </span>
)

const Toggle = ({ value, onChange, disabled, label }) => (
  <button type="button" role="switch" aria-checked={Boolean(value)} aria-label={label} onClick={() => onChange(!value)} disabled={disabled}
    className="shrink-0 rounded-full disabled:opacity-50">
    <Switch on={value} />
  </button>
)

export default Toggle
