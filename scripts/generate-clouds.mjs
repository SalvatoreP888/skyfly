import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
mkdirSync('verification', { recursive: true })
execFileSync('g++', ['-O3', '-fopenmp', '-std=c++17', 'scripts/clouds.cpp', '-o', 'verification/clouds'])
const raw = execFileSync('verification/clouds', [], { maxBuffer: 1536 * 768 * 5 })
if (raw.length !== 1536 * 768 * 4) throw Error('Invalid generated cloud dimensions')
execFileSync(
  'ffmpeg',
  [
    '-v',
    'error',
    '-f',
    'rawvideo',
    '-s',
    '1536x768',
    '-pix_fmt',
    'rgba',
    '-i',
    '-',
    '-c:v',
    'libwebp',
    '-quality',
    '94',
    '-frames:v',
    '1',
    '-y',
    'src/render/clouds.webp',
  ],
  { input: raw },
)
