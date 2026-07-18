import { cp, mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const uiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sourceRoot = path.resolve(
  uiRoot,
  '..',
  'contracts',
  'managed',
  'confidential-payment',
)
const targetRoot = path.resolve(
  uiRoot,
  'public',
  'contract',
  'confidential-payment',
)

await rm(targetRoot, { recursive: true, force: true })
await mkdir(targetRoot, { recursive: true })
await Promise.all(
  ['keys', 'zkir'].map((directory) =>
    cp(path.join(sourceRoot, directory), path.join(targetRoot, directory), {
      recursive: true,
    }),
  ),
)
