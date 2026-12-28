import { readFileSync } from 'node:fs'
import { inflateSync } from 'node:zlib'
import { World } from '../src/simulation/world'

export const loadWorld = () =>
  new World(inflateSync(readFileSync(new URL('../src/simulation/isles.bin', import.meta.url))))
