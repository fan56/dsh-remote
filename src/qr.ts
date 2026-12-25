/**
 * QR code generator backed by `qrcode.create()`:
 * - compact SVG path data for crisp inline React `<svg>` rendering (no innerHTML)
 * - Unicode half-block rendering for compact terminal startup banners
 */

import QRCode from 'qrcode'

export interface QrSvgData {
  readonly size: number
  readonly quietZone: number
  readonly viewBoxSize: number
  readonly path: string
}

/** Generate compact SVG path data (one subpath per dark module) for `text`. */
export function buildQrSvgData(text: string, quietZone = 2): QrSvgData {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' })
  const size = qr.modules.size
  const data = qr.modules.data
  const parts: string[] = []
  for (let row = 0; row < size; row++) {
    let runStart = -1
    for (let col = 0; col <= size; col++) {
      const dark = col < size && data[row * size + col] === 1
      if (dark && runStart === -1) {
        runStart = col
      } else if (!dark && runStart !== -1) {
        const len = col - runStart
        parts.push(`M${String(runStart + quietZone)} ${String(row + quietZone)}h${String(len)}v1h-${String(len)}z`)
        runStart = -1
      }
    }
  }
  return {
    size,
    quietZone,
    viewBoxSize: size + quietZone * 2,
    path: parts.join(''),
  }
}

/** Render a compact terminal QR code using Unicode half-blocks (`▀`, `▄`, `█`, ` `). */
export function renderTerminalQr(text: string, quietZone = 1): string {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' })
  const size = qr.modules.size
  const data = qr.modules.data
  const isDark = (r: number, c: number): boolean => {
    if (r < 0 || c < 0 || r >= size || c >= size) return false
    return data[r * size + c] === 1
  }
  const lines: string[] = []
  for (let row = -quietZone; row < size + quietZone; row += 2) {
    let line = ''
    for (let col = -quietZone; col < size + quietZone; col++) {
      const top = isDark(row, col)
      const bottom = isDark(row + 1, col)
      if (top && bottom) line += '█'
      else if (top) line += '▀'
      else if (bottom) line += '▄'
      else line += ' '
    }
    lines.push(line)
  }
  return lines.join('\n')
}
