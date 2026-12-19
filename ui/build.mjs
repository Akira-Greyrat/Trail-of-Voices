import {build} from 'esbuild'
import {readFileSync,writeFileSync,readdirSync} from 'node:fs'
import {dirname,resolve,relative} from 'node:path'

const result=await build({
  entryPoints:['controls.jsx'],bundle:true,minify:true,target:'es2020',format:'iife',
  globalName:'VoiceUI',outfile:'../web/controls.js',jsx:'automatic',metafile:true,
  define:{'process.env.NODE_ENV':'"production"'},
  banner:{js:'/* Built from ui/controls.jsx. Licenses in controls.NOTICE.txt */'}
})
// Include the licenses of the bundled runtime libraries in the offline app.
const owners=new Set()
for(const file of Object.keys(result.metafile.inputs)){
  let dir=dirname(resolve(file))
  while(relative('.',dir).startsWith('node_modules')){
    const files=readdirSync(dir)
    const license=files.find(n=>/^licen[sc]e(\.(md|txt))?$/i.test(n))
    if(license&&files.includes('package.json')){
      owners.add(resolve(dir,license));break
    }
    dir=dirname(dir)
  }
}
const notices=Array.from(owners).sort().map(file=>{
  const pkg=JSON.parse(readFileSync(resolve(dirname(file),'package.json'),'utf8'))
  return pkg.name+' '+pkg.version+'\n'+readFileSync(file,'utf8').trim()
})
writeFileSync('../web/controls.NOTICE.txt',notices.join('\n\n')+'\n')
