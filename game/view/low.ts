import { common } from './atmosphere'
// Reduced texture and reflection cost for integrated GPUs and the software fallback.
export const low =
  common +
  `
uniform highp sampler2DArray walls;
uniform sampler2D streets;
varying vec2 tile;
varying vec3 wp,norm,local,dimensions;
flat varying vec4 info;
void main(){
  if(wp.y< -3.)discard;
  vec3 eye=wp-cameraPosition;
  float dist=length(eye);
  vec3 view=eye/dist;
  float light=max(0.,dot(norm,sun));
  float height=smoothstep(0.,145.,wp.y);
  vec3 base=vec3(.375,.38,.412);
  vec3 add=vec3(0.);
  if(info.x<12.5) {
    if(abs(norm.y)<.5){
      vec3 a=texture(walls,vec3(tile,info.x)).rgb;
      vec3 r=reflect(view,norm);
      base=mix(vec3(.96,.82,.69),vec3(.51,.67,.73),step(.55,fract(info.x*.72+.2)))*a.r*info.y;
      add=mix(shade*.49,horizon,smoothstep(-.17,.37,r.y))*.61*a.g*(.59+.41*height);
      add+=vec3(1.,.72,.41)*a.b*(.06+night*1.2);
    }else{
      vec2 margin=.5*dimensions.xz-abs(local.xz);
      float border=min(margin.x,margin.y);
      base+=.22*step(border,.41);
      if(info.w==2.){
        vec2 anchor=wp.xz-vec2(-21.,930.);
        base*=.66;
        base+=vec3(.55,.23,.04)*step(abs(border-.6),.105);
        base+=vec3(.26)*step(abs(length(anchor)-4.85),.09);
      }
    }
  }else if(info.x<13.5)base=texture2D(streets,wp.xz/vec2(156.,96.)+vec2(0.,.5)).rgb;
  else if(info.x<14.5)base=vec3(.17,.33,.18);
  else if(info.x>15.5){
    base=info.yzw;
    if(info.x>16.5)add+=base;
  }
  vec3 col=base*(shade*(.46+.28*height)+direct*sqrt(light))+add;
  #ifdef LOCAL_CITY
  col=localHaze(col,view,dist,wp.y);
  #else
  col=aerial(col,view,dist,wp.y);
  #endif
  vec3 delta=wp-jet.xyz;
  col+=vec3(.07,.51,.79)*jet.w/(1.+dot(delta,delta));
  gl_FragColor=vec4(col,1.);
}`
