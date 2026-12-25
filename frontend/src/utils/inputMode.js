import { isPS5 } from './helpers.js'

// Classes on <html> that the stylesheet keys its focus language on. Old WebKit has
// neither :focus-visible nor a trustworthy (hover: hover) on the console.
export function trackInputMode(root = document.documentElement) {
  if (isPS5) root.classList.add('ps5')
  if (isPS5 || !window.matchMedia || window.matchMedia('(hover: hover)').matches) root.classList.add('hoverable')
  window.addEventListener('keydown', e => {
    if (e.key === 'Tab' || String(e.key).startsWith('Arrow')) root.classList.add('keys')
  }, true)
  window.addEventListener('mousedown', () => root.classList.remove('keys'), true)
  window.addEventListener('touchstart', () => root.classList.remove('keys'), { capture: true, passive: true })
}
