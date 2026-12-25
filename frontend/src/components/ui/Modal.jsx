import React, { useEffect, useRef } from 'react'

// Dialogs are white plates: put token colours (text-fg, text-dim, bg-fill) inside, not text-white.
const Modal = ({ show, title, children, onClose, footer }) => {
  const boxRef = useRef(null)
  const closeRef = useRef(onClose)
  useEffect(() => { closeRef.current = onClose }, [onClose])
  useEffect(() => {
    if (!show) return
    const before = document.activeElement
    boxRef.current?.focus()
    const onKey = e => { if (e.key === 'Escape') closeRef.current?.() }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      if (before && before.focus) before.focus()
    }
  }, [show])
  if (!show) return null
  return (
    <div className="fixed inset-0 z-[1000] flex items-center justify-center p-4 md:p-8">
      <div className="absolute inset-0 bg-[#04070F]/80" onClick={onClose} />
      <div ref={boxRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined}
        className="on-plate shell modal relative w-full max-w-xl max-h-full overflow-y-auto p-6 md:p-8 rounded-tile !outline-none">
        <h3 className="text-3xl leading-tight mb-4">{title}</h3>
        <div className="text-dim text-lg leading-relaxed">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-3 mt-8">{footer}</div>}
      </div>
    </div>
  )
}

export default Modal
