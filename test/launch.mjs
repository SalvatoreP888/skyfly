import { chromium } from 'playwright'
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
export const url = pathToFileURL(resolve('releases/Sunward.html')).href
export async function launch() {
  mkdirSync('verification', { recursive: true })
  const local = resolve('.test-tools/tmp/chromium')
  const software = process.env.SWIFT_SHADER === '1' || Boolean(!process.env.CHROME_BIN && existsSync(local))
  return chromium.launch({
    headless: process.env.HEADED !== '1',
    executablePath: process.env.CHROME_BIN || (existsSync(local) ? local : undefined),
    args: software
      ? [
          '--use-gl=angle',
          '--use-angle=swiftshader',
          '--enable-unsafe-swiftshader',
          '--disable-dev-shm-usage',
        ]
      : [],
  })
}
export function monitor(page) {
  const errors = []
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') {
      console.log(m.type(), m.text().slice(0, 1300))
      if (m.type() === 'error') errors.push(m.text())
    }
  })
  page.on('pageerror', (err) => {
    errors.push(String(err))
    console.log(err)
  })
  return errors
}
