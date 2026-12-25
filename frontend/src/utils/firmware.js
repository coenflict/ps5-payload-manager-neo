// Firmware numbers are major*100+minor, like include/firmware.h; 0 means unknown or an open end.
const known = value => Number.isInteger(value) && value > 0

export function formatFirmware(value) {
  return known(value) ? `${Math.floor(value / 100)}.${String(value % 100).padStart(2, '0')}` : ''
}

// A phrase to put after "firmware": "14.00 to 14.23", "14.00 and newer", "up to 13.60". Empty when nothing is declared.
export function formatFirmwareRange(min, max, t) {
  const from = formatFirmware(min), to = formatFirmware(max)
  if (from && to) return from === to ? from : t('firmware.range', '{{from}} to {{to}}', { from, to })
  if (from) return t('firmware.from', '{{from}} and newer', { from })
  return to ? t('firmware.until', 'up to {{to}}', { to }) : ''
}
