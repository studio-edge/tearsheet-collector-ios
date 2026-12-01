// 0.87.0 (B77) the bytes of the inbox fixtures: the SHA-256 of the text `tearsheet-fixture-<name>`, repeated up to `size` bytes (contract section 13). No file system code: the server tests run in the Worker runtime.
import { createHash } from 'node:crypto'

export function fixtureBytes(name, size) {
  const seed = createHash('sha256').update(`tearsheet-fixture-${name}`).digest()
  const out = Buffer.allocUnsafe(size)
  for (let i = 0; i < size; i += seed.length) seed.copy(out, i, 0, Math.min(seed.length, size - i))
  return out
}
export function fixtureSha(name, size) {
  const seed = createHash('sha256').update(`tearsheet-fixture-${name}`).digest()
  const h = createHash('sha256')
  let left = size
  const block = Buffer.concat(Array(8192).fill(seed))
  while (left > 0) { const n = Math.min(left, block.length); h.update(n === block.length ? block : block.subarray(0, n)); left -= n }
  return h.digest('hex')
}

