import React, { useEffect, useRef } from 'react'
import { CheckCircle2, AlertTriangle } from 'lucide-react'

const Toast = ({ message, type = 'success', onClose }) => {
  const closeRef = useRef(onClose)
  useEffect(() => {
    closeRef.current = onClose
  }, [onClose])
  useEffect(() => {
    const timer = setTimeout(() => closeRef.current(), type === 'success' ? 5000 : 8000)
    return () => clearTimeout(timer)
  }, [type])

  return (
    <div role={type === 'success' ? 'status' : 'alert'} className="on-plate shell modal relative shrink-0 flex items-start p-4 rounded-tile pointer-events-auto">
      {type === 'success' ? <CheckCircle2 className="w-6 h-6 shrink-0" /> : <AlertTriangle className="w-6 h-6 shrink-0 text-fault" />}
      <span className="ml-3 min-w-0 break-words text-lg font-semibold leading-snug">{message}</span>
    </div>
  )
}

export default Toast
