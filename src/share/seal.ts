/**
 * A link's encryption, the same on the Mac and in a browser: AES-128-GCM, laid out as nonce ‖ ciphertext ‖ tag.
 * The key is only in the link, after the #, which a browser does not send. `name` binds the bytes to the link and
 * the file, so the server cannot serve one in place of another.
 */
const NONCE_BYTES = 12
export const KEY_BYTES = 16

export function toBase64Url(bytes: Uint8Array): string {
  let text = ''
  for (const byte of bytes) text += String.fromCharCode(byte)
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null
  try {
    return Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0))
  } catch {
    return null
  }
}

export function randomText(bytes: number): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)))
}

export const bundleName = (share: string): string => `karto-share:1:${share}:bundle`
export const fileName = (share: string, file: string): string => `karto-share:1:${share}:file:${file}`

export const editName = (share: string): string => `karto-share:1:${share}:edit`

async function keyOf(raw: Uint8Array<ArrayBuffer>, use: 'encrypt' | 'decrypt') {
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [use])
}

export async function sealBytes(key: Uint8Array<ArrayBuffer>, name: string, plain: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const iv = crypto.getRandomValues(new Uint8Array(NONCE_BYTES))
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(name) }, await keyOf(key, 'encrypt'), plain))
  const all = new Uint8Array(iv.length + sealed.length)
  all.set(iv)
  all.set(sealed, iv.length)
  return all
}

/** Throws when the key is wrong or the bytes were changed. */
export async function openBytes(key: Uint8Array<ArrayBuffer>, name: string, sealed: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.slice(0, NONCE_BYTES), additionalData: new TextEncoder().encode(name) }, await keyOf(key, 'decrypt'), sealed.slice(NONCE_BYTES)))
}
