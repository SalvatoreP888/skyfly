import { execFileSync } from 'node:child_process'
import { writeFileSync, mkdirSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
// Offline only. The normal TypeScript game build uses the checked-in results.
mkdirSync('verification', { recursive: true })
execFileSync('g++', [
  '-O3',
  '-ffp-contract=off',
  '-std=c++17',
  '-fopenmp',
  'scripts/relief.cpp',
  '-o',
  'verification/relief',
])
const n = 2048,
  m = n * n
const raw = execFileSync('verification/relief', [], { maxBuffer: m * 10 })
if (raw.length !== 8 * m) throw Error('Incomplete relief bake')
const height = new Int16Array(raw.buffer, raw.byteOffset, m)
const data = new Uint8Array(m * 3)
let at = 0,
  land = 0,
  peak = 0
for (let j = 0; j < n; j++)
  for (let i = 0; i < n; i++) {
    const k = i + j * n
    if (height[k] > 0) land++
    peak = Math.max(peak, height[k] / 4)
    const predicted = (i ? height[k - 1] : 0) + (j ? height[k - n] : 0) - (i && j ? height[k - n - 1] : 0)
    const delta = height[k] - predicted
    let code = (delta << 1) ^ (delta >> 31)
    while (code > 127) {
      data[at++] = 128 | (code & 127)
      code >>>= 7
    }
    data[at++] = code
  }
const packed = deflateSync(data.subarray(0, at), { level: 9 })
console.log({ heightBytes: packed.length, landVertices: land, peakMetres: peak })
writeFileSync('src/simulation/isles.bin', packed)
for (let t = 0; t < 2; t++) {
  const start = m * (2 + 3 * t)
  const target = 'src/render/' + (t ? 'dusk' : 'day') + '.webp'
  execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-f',
      'rawvideo',
      '-s',
      '2048x2048',
      '-pix_fmt',
      'rgb24',
      '-i',
      '-',
      '-c:v',
      'libwebp',
      '-quality',
      '95',
      '-compression_level',
      '6',
      '-frames:v',
      '1',
      '-y',
      target,
    ],
    { input: raw.subarray(start, start + 3 * m) },
  )
}
