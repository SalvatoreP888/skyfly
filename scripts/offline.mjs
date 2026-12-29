// Vite has already resolved and inlined the fonts and textures. Turn its sole
// ES module into a classic script so a file:// launch needs zero CORS grants.
import { notices } from './notices.mjs'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
const read = (file) => readFileSync(file, 'utf8')
const legacy = process.argv.includes('--sunward')
const folder = legacy ? 'verification/sunward' : 'dist'
const page = legacy ? 'sunward.html' : 'index.html'
let html = read(folder + '/' + page),
  js = ''
html = html
  .replace(/<script\b[^>]*src="\.\/([^"]+)"[^>]*><\/script>/g, (_, src) => {
    js = read(folder + '/' + src)
    return ''
  })
  .replace(
    /<link\b[^>]*href="\.\/([^"]+\.css)"[^>]*>/g,
    (_, src) => '<style>' + read(folder + '/' + src) + '</style>',
  )
if (!js || !html.includes('<style>') || /import\.meta/.test(js)) throw Error('Unexpected Vite output')
html = html.replace(
  '</body>',
  () =>
    '<script>(()=>{\n' +
    js.replace(/<\/script/gi, '<\\/script') +
    '\n})()</script>\n<!--\n' +
    notices.replace(/--/g, '- -') +
    '\n-->\n</body>',
)
mkdirSync('releases', { recursive: true })
writeFileSync(folder + '/' + page, html)
writeFileSync(legacy ? 'releases/Sunward.html' : 'releases/Skyfly.html', html)
console.log('Standalone build', Buffer.byteLength(html), 'bytes')
