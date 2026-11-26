import { spawnSync } from 'node:child_process'

/**
 * QR rendering for hosted payment links. The payload is generated and signed
 * by Amanat; rendering is local only (no third-party QR service), and the SVG
 * is cached per link because a signed link payload is immutable.
 */

const QR_SCRIPT = `
import sys
import qrcode
import qrcode.image.svg
payload = sys.stdin.read()
if not payload or len(payload) > 900:
    sys.exit(2)
qr = qrcode.QRCode(version=None, error_correction=qrcode.constants.ERROR_CORRECT_M, box_size=10, border=4)
qr.add_data(payload)
qr.make(fit=True)
image = qr.make_image(image_factory=qrcode.image.svg.SvgPathImage)
sys.stdout.buffer.write(image.to_string())
`

const cache = new Map<string, { svg: string; at: number }>()
const CACHE_MS = 6 * 3_600_000

export function renderQrSvg(cacheKey: string, payload: string): string {
  if (!/^AMANATPAY1\.[A-Za-z0-9_-]+$/.test(payload)) {
    throw new Error('invalid Amanat QR payload')
  }
  const hit = cache.get(cacheKey)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.svg
  const result = spawnSync('python3', ['-c', QR_SCRIPT], {
    input: payload,
    encoding: 'utf8',
    maxBuffer: 2 * 1024 * 1024,
    timeout: 4000,
  })
  if (result.error || result.status !== 0) {
    throw new Error('local QR renderer is unavailable')
  }
  const svg = String(result.stdout || '')
  if (!svg.startsWith('<svg') || !svg.includes('<path')) throw new Error('local QR renderer returned invalid output')
  cache.set(cacheKey, { svg, at: Date.now() })
  return svg
}
