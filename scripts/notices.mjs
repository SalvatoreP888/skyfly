import { readFileSync } from 'node:fs'
export const notices = [
  'three',
  '@fontsource/barlow-condensed',
  '@fontsource-variable/outfit',
  '@fontsource/ibm-plex-mono',
  '@dimforge/rapier3d-compat',
]
  .map((name) => name + '\n' + readFileSync('node_modules/' + name + '/LICENSE', 'utf8'))
  .join('\n\n')
