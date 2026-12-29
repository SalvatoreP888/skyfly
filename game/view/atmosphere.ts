import * as T from 'three'
import map from '../assets/estuary.webp?url'
import field from '../assets/cloud-field.webp?url'
import { random } from '../sim/math'

// Cloud radiance, horizon haze and the suit's environment share this lighting rig.
// All authored colors in custom shaders are display RGB.
export const lighting = [
  {
    name: 'Golden hour',
    sun: [0.286, 0.115, -1],
    zenith: 0x13385e,
    sky: 0x699cc1,
    horizon: 0xffb487,
    light: 0xffaf62,
    shade: 0x7290b2,
    disk: 0xffba67,
    night: 0,
  },
  {
    name: 'Daylight',
    sun: [0.57, 0.74, -0.73],
    zenith: 0x174880,
    sky: 0x539bda,
    horizon: 0xc8e0ef,
    light: 0xfff5e4,
    shade: 0x8cabc7,
    disk: 0xfffaf0,
    night: 0,
  },
  {
    name: 'Blue hour',
    sun: [0.32, 0.038, -1],
    zenith: 0x061124,
    sky: 0x1c3960,
    horizon: 0xb27480,
    light: 0xb46057,
    shade: 0x364568,
    disk: 0xff8b46,
    night: 1,
  },
]
function rgb(v: number) {
  return new T.Color(v).convertLinearToSRGB()
}
function noise() {
  const data = new Uint8Array(256 * 256 * 4),
    r = random(72)
  for (let i = 0; i < data.length; i++) data[i] = Math.floor(r() * 256)
  const t = new T.DataTexture(data, 256, 256, T.RGBAFormat)
  t.minFilter = T.LinearMipmapLinearFilter
  t.magFilter = T.LinearFilter
  t.generateMipmaps = true
  t.wrapS = t.wrapT = T.RepeatWrapping
  t.needsUpdate = true
  return t
}
export function lightRig() {
  return {
    sun: { value: new T.Vector3() },
    zenith: { value: new T.Color() },
    skyTint: { value: new T.Color() },
    horizon: { value: new T.Color() },
    direct: { value: new T.Color() },
    shade: { value: new T.Color() },
    disk: { value: new T.Color() },
    night: { value: 0 },
    clock: { value: 0 },
    coast: { value: new T.Texture() },
    weather: { value: new T.Texture() },
    grain: { value: noise() },
    shadowMatrix: { value: new T.Matrix4() },
    shadowTex: { value: null as T.Texture | null },
    jet: { value: new T.Vector4() },
    dust: { value: new T.Vector4() },
    pilot: { value: new T.Vector3() },
    lightStep: { value: 1 / 2048 },
    quality: { value: 1 },
    bufferHeight: { value: 1 },
  }
}
export type Rig = ReturnType<typeof lightRig>
export function setLight(u: Rig, index: number) {
  const l = lighting[index] || lighting[0]
  u.sun.value.fromArray(l.sun).normalize()
  u.zenith.value.copy(rgb(l.zenith))
  u.skyTint.value.copy(rgb(l.sky))
  u.horizon.value.copy(rgb(l.horizon))
  u.direct.value.copy(rgb(l.light))
  u.shade.value.copy(rgb(l.shade))
  u.disk.value.copy(rgb(l.disk))
  u.night.value = l.night
}
export const common = `
uniform vec3 sun,zenith,skyTint,horizon,direct,shade,disk;
uniform float night,clock,lightStep,quality;
uniform sampler2D weather,grain,shadowTex,coast;
uniform mat4 shadowMatrix;
uniform vec4 jet,dust;
uniform vec3 pilot;
float sat(float v){return clamp(v,0.,1.);}
float sCurve(float v){return v*v*(3.-2.*v);}
float hash(vec2 p){
  vec3 p3=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));
  p3+=dot(p3,p3.yzx+33.33);
  return fract((p3.x+p3.y)*p3.z);
}
float noise2(vec2 uv){return texture2D(grain,uv*.00390625).r;}
float glow(vec3 dir){
  return max(0.,dot(sun,dir));
}
float altitude(){
  return smoothstep(9000.,65000.,cameraPosition.y);
}
vec2 panorama(vec3 dir){
  float a=asin(clamp(dir.y,0.,1.))*.63661977;
  return vec2(.5+atan(dir.x,-dir.z)*.15915494+.083+clock*.00014,.5*(sqrt(1.+8.*a)-1.));
}
vec3 horizonColor(vec3 dir){
  float f=glow(dir);
  return mix(horizon,skyTint,(1.-f)*.53)+disk*(pow(f,18.)*.12+pow(f,150.)*.08);
}
vec3 dome(vec3 dir){
  float y=max(0.,dir.y);
  return mix(mix(horizonColor(dir),skyTint,1.-exp(-y*5.19)),zenith,smoothstep(.12,.85,y));
}
vec3 cloudColor(vec3 base,vec3 detail,float g){
  vec3 diffuse=mix(shade*vec3(1.03,.97,1.),disk*.79,pow(g,3.7)*.83);
  vec3 col=diffuse*detail.r + (direct*.32+vec3(.16))*detail.g+
    (.07+.16*g)*detail.b*vec3(.88,.94,1.);
  col+=disk*detail.r*.11*pow(g,16.);
  return base*(1.-detail.r)+col;
}
const float earth=6371000.;
float shellDistance(vec3 d,float h,float radius){
  float q=h*(2.*radius+h);
  float b=-d.y*(radius+h);
  return b<sqrt(q)?-1.:q/(b+sqrt(max(0.,b*b-q)));
}
float cloudAmount(vec2 uv){
  mat2 rot=mat2(1.67,-1.35,1.35,1.67);
  float f=.33*noise2(uv);
  uv=rot*uv+11.3;f+=.238*noise2(uv);
  uv=rot*uv+27.1;f+=.163*noise2(uv);
  uv=rot*uv+7.;f+=.109*noise2(uv);
  uv=rot*uv;f+=.076*noise2(uv);
  uv=rot*uv;f+=.052*noise2(uv);
  return f+.032*noise2(rot*uv);
}
vec3 highView(vec3 dir,float dist){
  float h=cameraPosition.y+3.;
  vec2 p=cameraPosition.xz+dist*dir.xz;
  vec2 uv=.5+.5*p*vec2(1.,-1.)/(36000.+.985*abs(p));
  vec3 ground=texture2D(coast,uv).rgb;
  float land=smoothstep(-.058,.036,ground.r-ground.b);
  float cities=smoothstep(.28,.52,ground.r);
  vec3 dusk=ground*vec3(.33,.41,.54)+vec3(1.,.57,.23)*cities*cities*.93;
  ground=mix(ground,dusk,night);
  float light=max(0.,dot(reflect(dir,normalize(vec3(p.x,earth,p.y))),sun));
  ground+=disk*pow(light,76.)*.57*(1.-land)*(1.-night);
  float cloudD=shellDistance(dir,max(.001,h-2390.),earth+2390.);
  if(cloudD>0.&&h>2390.){
    vec2 point=cameraPosition.xz+dir.xz*cloudD;
    vec2 tex=point*.000106+vec2(.003*clock,0.);
    vec3 n=texture2D(grain,tex*.0013).rgb;
    tex+=(n.gb-.5)*.33;
    float f=cloudAmount(tex)+.112*(n.r-.5);
    float shadeCloud=cloudAmount((p-sun.xz*3800.)*.000106+vec2(.003*clock,0.));
    ground*=1.-.36*smoothstep(.49,.67,shadeCloud);
    float shadow=cloudAmount(tex+sun.xz*.105);
    float lit=smoothstep(.35,.76,.58+1.22*(f-shadow)+.51*(f-.53));
    vec3 top=mix(shade*.82,vec3(1.08,1.06,1.03)*(1.-.57*night),lit);
    float a=smoothstep(.50,.625,f)*smoothstep(2390.,3500.,h);
    a*=.36+.64*smoothstep(3600.,14900.,length(point));
    ground=mix(ground,top,a);
  }
  float haze=1.-exp(-.0000028*dist);
  vec3 blue=mix(vec3(.38,.63,.91),skyTint,.45+.55*night);
  return mix(ground,blue,.077+haze*.71);
}
vec3 localHaze(vec3 color,vec3 view,float distanceToEye,float height){
  float x=abs(cameraPosition.y-height)*.00055;
  float integrated=x<.005?1.-x*.5:(1.-exp(-x))/x;
  float density=.00042*exp(-max(0.,min(cameraPosition.y,height))*.00055)*integrated;
  float scatter=glow(view);
  float fog=1.-exp(-pow(max(0.,distanceToEye*density),1.17)*(.78+.48*scatter));
  vec3 groundHaze=mix(shade*.72,horizonColor(view),.12+.88*smoothstep(200.,6000.,distanceToEye));
  vec3 fogged=mix(color,groundHaze,fog);
  fogged+=disk*(pow(scatter,35.)*.17+pow(scatter,185.)*.28)*smoothstep(0.,820.,distanceToEye);
  return fogged;
}
vec3 aerial(vec3 color,vec3 view,float distanceToEye,float height){
  vec3 low=localHaze(color,view,distanceToEye,height);
  if(cameraPosition.y<1800.)return low;
  float dist=shellDistance(view,cameraPosition.y+3.,earth);
  if(dist<0.)return low;
  return mix(low,highView(view,dist),smoothstep(1800.,9600.,cameraPosition.y));
}
float lightAt(vec3 position){
  vec3 p=(shadowMatrix*vec4(position,1.)).xyz*.5+.5;
  if(any(greaterThan(abs(p-.5),vec3(.499))))return 1.;
  vec2 delta=vec2(1.,-1.)*.49*lightStep;
  float d=p.z-.00023;
  vec4 depth=vec4(texture2D(shadowTex,p.xy+delta.xx).r,texture2D(shadowTex,p.xy+delta.xy).r,
                 texture2D(shadowTex,p.xy+delta.yx).r,texture2D(shadowTex,p.xy+delta.yy).r);
  return dot(step(vec4(d),depth),vec4(.25));
}
`
const fragment =
  `
varying vec3 ray;
` +
  common +
  `
float stars(vec3 d) {
  vec2 c=vec2(atan(d.z,d.x)*340.,asin(d.y)*330.);
  float h=hash(floor(c));
  vec2 offset=fract(c)-vec2(.2+.6*fract(h*401.),.2+.6*fract(h*358.));
  return step(.982,h)*exp(-dot(offset,offset)*26.)*(.26+.7*fract(h*113.));
}
vec3 water(vec3 d,vec3 p,float dist) {
  vec2 tex=vec2(p.x*.9+p.z*.36,p.z*2.96-p.x*.78);
  float detail=1.-smoothstep(100.,5300.,dist);
  float h=noise2(tex*.045+clock*.45)*.47+noise2(tex*.16-clock*.9)*.29+
    noise2(tex*.72+clock*.65)*.18+noise2(tex*2.-clock*2.)*.06;
  float ripple=noise2(p.xz*2.2+clock*.45);
  vec3 n=normalize(vec3((noise2(tex*.42+vec2(clock*.43,0.))-.5)*detail*.19+.085*(ripple-.5),
    1.,(h-.5)*(.19+.29*detail)+.06*(ripple-.5)));
  vec3 r=reflect(d,n);
  float f=pow(1.-max(0.,dot(n,-d)),4.);
  vec3 deep=mix(vec3(.037,.135,.187),vec3(.063,.245,.286),h)*(1.-night*.72);
  float glint=pow(max(0.,dot(r,sun)),550.)*(.55+min(1.,h*2.));
  vec3 result=mix(deep,dome(r)*.78,.17+f*.74)+glint*disk*1.6;
  result+=disk*pow(max(0.,dot(r,sun)),20.)*.21*(h+.4);
  // Trace the reflected ray through the river banks and bridge spans.
  // The simplified silhouettes keep this to one rendering pass.
  if(quality>.45&&abs(p.x)<2900.&&dist<2600.){
    if(abs(r.x)>.006){
      float bank=abs(p.x)<1430.?1093.:2180.;
      float t=(sign(p.x)*bank-p.x)/r.x;
      if(t<0.)t=(sign(p.x)*(3273.-bank)-p.x)/r.x;
      float along=p.z+t*r.z;
      float skyline=34.+hash(vec2(floor(along*.025),5.))*103.;
      if(t>0.&&t<2200.&&t*r.y<skyline&&abs(along)<3470.)
        result=mix(result,shade*.29,.45*f*exp(-t*.00145));
    }
    float xx=abs(p.x);
    vec2 span=p.x>=0.?vec2(1584.,-2736.):vec2(-1008.,2832.);
    for(int i=0;i<2;i++){
      float t=(span[i]-p.z)/(r.z+.00001);
      float x=abs(p.x+r.x*t);
      float y=r.y*t;
      float distToTower=min(abs(x-1368.),abs(x-1970.));
      if(t>0.&&t<1850.&&x>936.&&x<2390.&&y>0.&&y<145.){
        float solid=max(1.-smoothstep(2.,4.,abs(y-44.)),1.-smoothstep(6.,11.,distToTower));
        result=mix(result,shade*.22,solid*.65*f*exp(-.001*t));
      }
      float base=length(vec2(min(abs(xx-1368.),abs(xx-1970.)),abs(p.z-span[i])-10.));
      result*=1.-.53*exp(-base*.047);
    }
  }
  float delta=length(p.xz-pilot.xz);
  float force=sat(1.-(pilot.y+3.)*.093)*jet.w;
  result+=vec3(.2,.74,.95)*force*exp(-.5*delta)*(.8+.6*ripple);
  result+=vec3(.82,.95,1.)*max(0.,h-.21)*dust.w*exp(-abs(length(p.xz-dust.xz)-dust.y)*1.54);
  return result;
}
vec3 planet(vec3 dir,float atm){
  float height=max(.1,cameraPosition.y+3.);
  float tangent=-sqrt(height*(2.*earth+height))/(earth+height);
  float limb=dir.y-tangent;
  float width=max(.0005,fwidth(limb));
  float g=glow(dir);
  vec3 horizonView=horizonColor(dir);
  vec3 rim=mix(horizonView,mix(vec3(.29,.66,1.13),disk,.38*pow(g,6.)),atm);
  float thickness=mix(.076,.013,atm);
  float blend=exp(-max(0.,abs(limb)-width)/thickness);
  if(limb<0.){
    float dist=max(height,shellDistance(dir,height,earth));
    float space=smoothstep(1800.,9600.,height);
    vec3 ground=vec3(0.);
    if(space<1.){
      vec3 ocean=water(dir,cameraPosition+dir*dist,dist);
      ground=localHaze(ocean,dir,dist,-3.);
      ground=mix(ground,horizonView,smoothstep(5000.,13500.,dist));
    }
    if(space>.0)ground=mix(ground,highView(dir,dist),space);
    return mix(ground,rim,blend*(.26+.74*space));
  }
  vec3 base=mix(dome(dir),vec3(.05,.26,.67),atm*.87);
  float dark=smoothstep(3200.,43500.,height)*smoothstep(.0,mix(.45,.127,atm),limb);
  if(height>3000.)base=mix(base,vec3(.003,.006,.017)+stars(dir)*.84,dark);
  if(night>.01)base+=night*stars(dir)*.65*smoothstep(.15,.5,dir.y)*(1.-dark);
  vec3 cloud=texture2D(weather,panorama(dir)).rgb;
  cloud*=(1.-smoothstep(900.,3100.,height))*smoothstep(.0,.023,limb);
  base=cloudColor(base,cloud,g);
  float ang=length(dir-sun);
  float diskSize=mix(.014,.008,smoothstep(.2,.5,sun.y));
  float cor=exp(-ang*9.)*.23+exp(-ang*37.)*.63;
  float disc=1.85*(1.-smoothstep(diskSize-.001,diskSize+.001,ang));
  base=mix(base,rim,blend);
  base+=disk*(disc+cor)*(1.-cloud.r*.79);
  return base;
}
void main(){
  vec3 dir=normalize(ray);
  vec3 color=planet(dir,altitude());
  color+=(hash(gl_FragCoord.xy)-.5)*.005;
  gl_FragColor=vec4(color,1.);
}
`
export async function makeSky(u: Rig) {
  const loader = new T.TextureLoader()
  const [t, coast] = await Promise.all([loader.loadAsync(field), loader.loadAsync(map)])
  u.coast.value = coast
  t.wrapS = T.RepeatWrapping
  u.weather.value = t
  const sky = new T.Mesh(
    new T.PlaneGeometry(2, 2),
    new T.ShaderMaterial({
      uniforms: u,
      depthWrite: false,
      vertexShader: `varying vec3 ray;
    void main(){
      vec3 dir=vec3(position.x/projectionMatrix[0][0],position.y/projectionMatrix[1][1],-1.);
      ray=dir*mat3(viewMatrix);
      gl_Position=vec4(position.xy,1.,1.);
    }`,
      fragmentShader: fragment,
    }),
  )
  sky.frustumCulled = false
  sky.renderOrder = 500
  return sky
}
