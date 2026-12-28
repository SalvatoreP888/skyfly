import {softwareRasterizer} from './pacing'
import {Cockpit} from './cockpit'
import {Scenery} from './scenery'
import {Course} from '../simulation/course'
import * as T from 'three'
import { Sky } from './sky'
import { Terrain } from './terrain'
import { Aircraft } from './aircraft'
import { World } from '../simulation/world'
import { Flight } from '../simulation/flight'
import { damp, DEG, mix, wrapAngle, clamp } from '../simulation/math'

const trailing=new T.Euler(),p=new T.Vector3(),q=new T.Quaternion(),v=new T.Vector3()
export class View{
  scene=new T.Scene()
  camera=new T.PerspectiveCamera(56,1,.48,36000)
  sky:Sky
  scenery:Scenery
  course=new Course()
  terrain:Terrain
  cockpit=new Cockpit()
  fleet:Aircraft[]
  renderer:T.WebGLRenderer
  software=softwareRasterizer()
  detail=2
  resolution=1
  width=0;height=0
  yaw=0;pitch=0;bank=0;orbit=0;elevation=0
  constructor(el:HTMLCanvasElement,world:World,clouds:T.Texture){
    this.renderer=new T.WebGLRenderer({canvas:el,alpha:false,antialias:!this.software,powerPreference:'high-performance',stencil:false})
    this.renderer.info.autoReset=false
    this.sky=new Sky(this.scene,clouds)
    this.terrain=new Terrain(world,this.scene,this.sky)
    this.scenery=new Scenery(this.scene,world,this.sky)
    const rim=new T.DirectionalLight(0xffedcd,.89)
    rim.position.set(-21,.9,30);this.scene.add(rim)
    this.fleet=[new Aircraft(0,this.sky),new Aircraft(1,this.sky)]
    this.scene.add(...this.fleet.map(a=>a.root))
  }
  resize(w=innerWidth,h=innerHeight){
    this.width=w;this.height=h
    this.camera.aspect=w/h
    this.renderer.setPixelRatio(this.resolution)
    this.renderer.setSize(w,h,false);this.camera.updateProjectionMatrix()
  }
  reset(f:Flight){
    this.yaw=f.course;this.pitch=f.gamma;this.bank=f.bank
    this.orbit=this.elevation=0
  }
  render(f:Flight,blend:number,dt:number,time:number,menu:boolean,cockpit:boolean,craft=f.craft){
    const cam=this.camera,aspect=cam.aspect,plane=this.fleet[craft],body=plane.root
    this.sky.uniforms.uTime.value=time
    for(const a of this.fleet)a.root.visible=a===plane
    body.visible=menu||!cockpit
    plane.update(time,menu?.65:f.engine,f.rollInput)
    if(menu){
      const portrait=aspect<.93
      cam.fov=portrait?61:46
      cam.position.set(1064+Math.sin(time*.04)*95,438+Math.sin(time*.15)*10,1845+Math.cos(time*.025)*116)
      cam.rotation.set(-.197, .073,0,'YXZ')
      const halfHeight=Math.tan(cam.fov*DEG/2)
      const distance=Math.max(9.7,(craft?5.8:5.32)/(halfHeight*aspect*(portrait?.83:.53)))
      const x=portrait?-.008:.16
      const y=portrait?.337:.494
      body.position.set(2*x*distance*halfHeight*aspect,(1-2*y)*distance*halfHeight,-distance)
      body.position.applyQuaternion(cam.quaternion).add(cam.position)
      body.rotation.set(.025+Math.sin(.48*time)*.022,2.019+.062*Math.sin(time*.19),.17+.052*Math.sin(.39*time),'YXZ')
    }else{
      p.lerpVectors(f.previous,f.pos,blend)
      q.slerpQuaternions(f.prevOrientation,f.orientation,blend).normalize()
      body.position.copy(p);body.quaternion.copy(q)
      if(cockpit){
        cam.fov=aspect>1?72:85
        cam.position.set(0,.812,-.138).applyQuaternion(q).add(p)
        cam.quaternion.copy(q);cam.rotateY(this.orbit);cam.rotateX(-.049+this.elevation)
      }else{
        this.yaw+=wrapAngle(f.course-this.yaw)*(1-Math.exp(-dt*6.3))
        this.pitch=damp(this.pitch,f.gamma,4.4,dt)
        this.bank=damp(this.bank,f.bank,4.5,dt)
        const stretch=clamp((f.speed-37)/65)
        cam.fov=56+stretch*6
        const length=Math.max(12.3,(craft?5.7:5.05)/(Math.tan(cam.fov*DEG/2)*aspect*clamp(.44/Math.pow(aspect/1.55,.53),.35,.74)))
        const pitch=this.pitch-.297-this.elevation, yaw=this.yaw-this.orbit
        v.set(0,0,length).applyEuler(trailing.set(pitch,-yaw,0,'YXZ'))
        cam.position.copy(p).add(v)
        const ground=Math.max(0,f.world.height(cam.position.x,cam.position.z))
        cam.position.y=Math.max(ground+1.23,cam.position.y)
        cam.lookAt(p)
        cam.rotateX(.117);cam.rotateZ(-this.bank*.19)
      }
    }
    cam.near=.56
    cam.updateProjectionMatrix()
    cam.updateMatrixWorld()
    this.terrain.update(cam,this.detail)
    this.sky.uniforms.uFar.value=this.terrain.drawRadius
    this.scenery.update(cam,time,f,this.course,menu,this.detail)
    this.renderer.info.reset()
    this.renderer.render(this.scene,cam)
    if(!menu&&cockpit)this.cockpit.render(this.renderer,f,aspect,this.orbit,this.elevation,time)
  }
}
