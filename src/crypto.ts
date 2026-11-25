import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from 'node:crypto'

export const DOMAIN = {
  mandate: 'AMANAT-MANDATE-v1',
  attestation: 'AMANAT-ATTEST-v1',
  revocation: 'AMANAT-REVOKE-v1',
  receipt: 'AMANAT-RECEIPT-v1',
  disclosure: 'AMANAT-DISCLOSURE-v1',
  charge: 'AMANAT-CHARGE-v1',
  emandate: 'AMANAT-EMANDATE-v1',
  webhook: 'AMANAT-WEBHOOK-v1',
  dispute: 'AMANAT-DISPUTE-v1',
  reconciliation: 'AMANAT-RECON-v1',
  privacy: 'AMANAT-PRIVACY-v1',
  gateway: 'AMANAT-GATEWAY-v1',
} as const

/** Stable JSON: object keys sorted recursively, arrays left in order. */
export function canonical(value: any): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  const sorted: Record<string, any> = {}
  for (const key of Object.keys(value).sort()) {
    if (value[key] !== undefined) sorted[key] = value[key]
  }
  return (
    '{' +
    Object.keys(sorted)
      .map((key) => JSON.stringify(key) + ':' + canonical(sorted[key]))
      .join(',') +
    '}'
  )
}

export function sha256(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex')
}

export function signingPayload(domain: string, fields: any): string {
  return domain + ':' + canonical(fields)
}

export function hashId(domain: string, fields: any): string {
  return sha256(signingPayload(domain, fields))
}

export function generateKeypair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    publicKeyB64: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    privateKeyB64: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
  }
}

function privateKeyFrom(privateKeyB64: string) {
  return createPrivateKey({
    key: Buffer.from(privateKeyB64, 'base64'),
    format: 'der',
    type: 'pkcs8',
  })
}

function publicKeyFrom(publicKeyB64: string) {
  return createPublicKey({
    key: Buffer.from(publicKeyB64, 'base64'),
    format: 'der',
    type: 'spki',
  })
}

export function publicFromPrivate(privateKeyB64: string): string {
  return createPublicKey(privateKeyFrom(privateKeyB64))
    .export({ type: 'spki', format: 'der' })
    .toString('base64')
}

export function keyId(publicKeyB64: string): string {
  return sha256(publicKeyB64).slice(0, 16)
}

export function signFields(domain: string, fields: any, privateKeyB64: string): string {
  return sign(null, Buffer.from(signingPayload(domain, fields)), privateKeyFrom(privateKeyB64)).toString(
    'base64',
  )
}

export function verifyFields(
  domain: string,
  fields: any,
  signature: string,
  publicKeyB64: string,
): boolean {
  try {
    return verify(
      null,
      Buffer.from(signingPayload(domain, fields)),
      publicKeyFrom(publicKeyB64),
      Buffer.from(signature, 'base64'),
    )
  } catch {
    return false
  }
}
