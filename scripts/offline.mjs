// Vite has already resolved and inlined the fonts and textures. Turn its sole
// ES module into a classic script so a file:// launch needs zero CORS grants.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
const read = file => readFileSync(file, 'utf8')
let html=read('dist/index.html'), js=''
html=html.replace(/<script\b[^>]*src="\.\/([^"]+)"[^>]*><\/script>/g,(_,src)=>{js=read('dist/'+src);return ''})
  .replace(/<link\b[^>]*href="\.\/([^"]+\.css)"[^>]*>/g,(_,src)=>'<style>'+read('dist/'+src)+'</style>')
if(!js || !html.includes('<style>') || /import\.meta/.test(js)) throw Error('Unexpected Vite output')
const notices=['three','@fontsource/barlow-condensed','@fontsource-variable/outfit','@fontsource/ibm-plex-mono']
  .map(name=> name+'\n'+read('node_modules/'+name+'/LICENSE')).join('\n\n')
html=html.replace('</body>',()=>'<script>(()=>{\n'+js.replace(/<\/script/gi,'<\\/script')+'\n})()</script>\n<!--\n'+notices.replace(/--/g,'- -')+'\n-->\n</body>')
mkdirSync('releases',{recursive:true})
writeFileSync('dist/index.html',html)
writeFileSync('releases/Sunward.html',html)
console.log('Standalone build',Buffer.byteLength(html),'bytes')
