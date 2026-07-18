import { Buffer } from 'buffer'

// Compact Runtime still uses Node's Buffer API in browser transaction paths.
if (!('Buffer' in globalThis)) {
  Object.assign(globalThis, { Buffer })
}
