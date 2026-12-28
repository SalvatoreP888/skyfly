import {Command,neutral} from '../simulation/flight'
import {clamp} from '../simulation/math'
import {$} from './layout'

const axis=(n:number)=>{
  const a=Math.abs(n)
  return a<.118?0:Math.sign(n)*Math.pow(clamp((a-.118)/.882),1.34)
}
type Drag={id:number;x:number;y:number;r:number;touch:boolean}
export class Controls{
  keys=new Set<string>()
  touch=matchMedia('(pointer:coarse)').matches||navigator.maxTouchPoints>1
  invert=false
  active=false
  mouseX=0;mouseY=0
  angle=0;elevation=0
  lookX=0;lookY=0
  throttle:number|undefined
  brake=false
  drag?:Drag
  look?:Drag
  powerId=-1
  lastButtons:boolean[]=[]
  pad:Gamepad|null=null
  stickRadius=64
  command:Command=neutral()
  constructor(readonly action:(act:string)=>void,readonly getThrottle:()=>number){
    document.body.classList.toggle('touch',this.touch)
    window.addEventListener('keydown',e=>{
      if(e.metaKey||e.ctrlKey||e.altKey)return
      const key=e.code
      if(key==='Tab')return
      const focused=e.target instanceof HTMLButtonElement
      if(focused&&(key==='Enter'||key==='Space'))return
      if(this.active&&['Space','ArrowLeft','ArrowRight','ArrowDown','ArrowUp','KeyW','KeyS','KeyD','KeyA','KeyQ','KeyE','KeyF'].includes(key)){
        e.preventDefault()
        if(key==='KeyF')this.throttle=1
        this.keys.add(key)
      }
      if(!e.repeat){
        const events:Record<string,string>={Escape:'back',KeyP:'pause',Enter:'enter',Space:'space',KeyC:'camera',KeyH:'hud',KeyR:'reset',KeyM:'map',KeyV:'sound',Slash:'controls',ArrowLeft:'left',ArrowRight:'right',ArrowUp:'up',ArrowDown:'down',KeyL:'light',KeyB:'retry'}
        if(events[key]){e.preventDefault();this.action(events[key])}
      }
    })
    window.addEventListener('keyup',e=>this.keys.delete(e.code))
    const world=$('world')
    world.addEventListener('contextmenu',e=>e.preventDefault())
    world.addEventListener('wheel',e=>{
      if(!this.active)return
      e.preventDefault()
      this.throttle=clamp((this.throttle??this.getThrottle())-Math.sign(e.deltaY)*.05)
    },{passive:false})
    const start=(e:PointerEvent,mode:string)=>{
      if(!this.active)return
      const el=e.currentTarget as HTMLElement
      e.preventDefault()
      if(e.pointerType==='touch'){
        this.touch=true;document.body.classList.add('touch')
      }
      const rect=el.getBoundingClientRect()
      el.setPointerCapture(e.pointerId)
      if(mode==='world'&&(e.button===2||e.shiftKey||e.pointerType==='touch')){
        this.look={id:e.pointerId,x:e.clientX,y:e.clientY,r:Math.max(125,innerWidth*.28),touch:e.pointerType==='touch'}
      }else if(mode==='brake'){
        this.brake=true;$('brake').classList.add('on')
      }else if(mode==='slider'){
        this.powerId=e.pointerId
      }else if(!this.drag){
        const fixed=mode==='stick'
        this.stickRadius=fixed?rect.width*.33:80
        this.drag={id:e.pointerId,x:fixed?rect.x+rect.width/2:e.clientX,y:fixed?rect.y+rect.height/2:e.clientY,r:this.stickRadius,touch:fixed}
        $('mouse').hidden=fixed;$('mouse').style.left=this.drag.x+'px';$('mouse').style.top=this.drag.y+'px'
      }
      move(e)
    }
    const move=(e:PointerEvent)=>{
      if(!this.active)return
      if(this.drag?.id===e.pointerId){
        const d=this.drag,dx=e.clientX-d.x,dy=d.y-e.clientY
        const r=Math.max(d.r,Math.hypot(dx,dy))
        this.mouseX=dx/r;this.mouseY=dy/r
        const stick=d.touch?$('stick').querySelector('b')!:$('mouse').querySelector('i')!
        stick.style.transform='translate('+this.mouseX*d.r+'px,'+(-this.mouseY*d.r)+'px)'
      }
      if(this.look?.id===e.pointerId){
        const d=this.look
        this.lookX=clamp((e.clientX-d.x)/d.r,-1,1)
        this.lookY=clamp((e.clientY-d.y)/d.r,-1,1)
      }
      if(this.powerId===e.pointerId){
        const r=$('slider').getBoundingClientRect()
        this.throttle=clamp((r.bottom-15-e.clientY)/(r.height-30))
      }
    }
    const end=(e:PointerEvent)=>{
      if(this.drag?.id===e.pointerId)this.clearStick()
      if(this.look?.id===e.pointerId){this.look=undefined;this.lookX=this.lookY=0}
      if(this.powerId===e.pointerId)this.powerId=-1
      if(e.currentTarget===$('brake')){this.brake=false;$('brake').classList.remove('on')}
    }
    for(const name of ['world','stick','slider','brake']){
      const el=$(name)
      el.addEventListener('pointerdown',e=>start(e,name))
      el.addEventListener('pointermove',move)
      for(const evt of ['pointerup','pointercancel','lostpointercapture'])el.addEventListener(evt,end as EventListener)
      el.addEventListener('contextmenu',e=>e.preventDefault())
    }
  }
  clearStick(){
    this.drag=undefined;this.mouseX=this.mouseY=0
    $('stick').querySelector('b')!.style.transform=''
    $('mouse').hidden=true
  }
  clear(){
    this.keys.clear();this.look=undefined;this.powerId=-1;this.angle=this.elevation=this.lookX=this.lookY=0
    this.clearStick();this.brake=false;this.throttle=undefined;$('brake').classList.remove('on')
  }
  poll(){
    let pad:Gamepad|null=null
    try{pad=Array.from(navigator.getGamepads?.()??[]).find(g=>g?.connected&&g.mapping==='standard')||null}catch{}
    if(!pad){
      if(this.pad&&this.active)this.action('pause')
      this.pad=null;this.lastButtons=[]
      return
    }
    this.pad=pad
    const mappings:Record<number,string>={0:'enter',1:'padBack',2:'reset',3:'camera',8:'retry',9:'pause',12:'padUp',13:'down',14:'left',15:'right'}
    for(let i=0;i<pad.buttons.length;i++){
      const down=pad.buttons[i]?.pressed||false
      if(down&&!this.lastButtons[i]&&mappings[i])this.action(mappings[i])
      this.lastButtons[i]=down
    }
  }
  sample(){
    const k=(n:string)=>+this.keys.has(n)
    const a=(n:number)=>axis(this.pad?.axes[n]??0)
    const b=(n:number)=>this.pad?.buttons[n]?.value||0
    const c=this.command
    c.roll=clamp(k('ArrowRight')-k('ArrowLeft')+k('KeyD')-k('KeyA')+a(0)+this.mouseX,-1,1)
    c.pitch=clamp(k('ArrowUp')-k('ArrowDown')-a(1)+this.mouseY,-1,1)*(this.invert?-1:1)
    c.yaw=clamp(k('KeyE')-k('KeyQ')+b(5)-b(4),-1,1)
    c.power=clamp(k('KeyW')-k('KeyS')+b(7)-b(6),-1,1)
    c.throttle=this.throttle;this.throttle=undefined
    c.brake=this.brake||!!k('Space')||b(0)>.5
    this.angle=this.lookX*2.31-a(2)*2.26
    this.elevation=this.lookY*.89-a(3)*.83
    return c
  }
}
