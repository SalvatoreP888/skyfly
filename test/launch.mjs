import { chromium } from 'playwright'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
export const url=pathToFileURL(resolve('releases/Sunward.html')).href
export async function launch(){
  const local=resolve('.test-tools/tmp/chromium')
  return chromium.launch({
    headless:true,
    executablePath:process.env.CHROME_BIN||(existsSync(local)?local:undefined),
    args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage']
  })
}
export function monitor(page){
  const errors=[]
  page.on('console',m=>{if(m.type()==='error'||m.type()==='warning'){console.log(m.type(),m.text().slice(0,1300));if(m.type()==='error')errors.push(m.text())}})
  page.on('pageerror',err=>{errors.push(String(err));console.log(err)})
  return errors
}
