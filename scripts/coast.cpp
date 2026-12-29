// Generate the distant aerial view of the fictional estuary. Coordinates in km.
// A rational projection gives the island ~23 m texels and covers the horizon.
// Build with the commands in README. No third-party maps are used.
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <vector>
using namespace std;
static float lut[1024*1024];
float n(int x,int y){return lut[(x&1023)+1024*(y&1023)];}
float sat(float v){return max(0.f,min(1.f,v));}
float s(float v){v=sat(v);return v*v*(3-2*v);}
float ramp(float a,float b,float v){return s((v-a)/(b-a));}
float mix(float a,float b,float t){return a+(b-a)*t;}
float noise(float x,float z){
  int i=floorf(x),j=floorf(z);
  float a=s(x-i),b=s(z-j);
  return mix(mix(n(i,j),n(i+1,j),a),mix(n(i,j+1),n(i+1,j+1),a),b);
}
float height(float x,float z,int layers=6){
  float sum=0,a=.49;
  while(layers-->0){
    sum+=a*noise(x,z);
    float w=x*1.53+z*1.45;
    z=z*1.53-x*1.45;x=w;a*=.538;
  }
  return sum;
}
struct Color{
  float r,g,b;
  Color operator*(float t)const{return {r*t,g*t,b*t};}
  Color operator+(Color t)const{return {r+t.r,g+t.g,b+t.b};}
};
Color blend(Color a,Color b,float t){return a*(1-t)+b*t;}
float aerialLand(float x,float z,float detail){
  float range=hypot(x,z);
  float offset=ramp(4,18,range);
  float uplift=ramp(3.7,8.f,fabs(z));
  float river=detail*(.06+1.62*uplift);
  float south=5.1f+detail*2.43+.38*sin(x*.75);
  float west=min(-x-2.18f+river+.55f*uplift*sin(z*.54f)+.7f*uplift,
    south-z+max(0.f,-x-4.1f)*1.85f+offset*2);
  float east=min(x-2.18f+river,south-z+max(0.f,x-3.1f)*.27f+.39f*uplift);
  float north=-z-4.21f+river+.18*sin(x*3);
  // One main river bends into the north, a second channel runs northeast to a sound.
  float hudson=fabs(x+1.4f+1.65f*uplift*sin(.29*z)+.037f*max(0.f,-z-12.f))
    -.38f-river*.37f;
  float land=max(north,max(east,west));
  land=min(land,max(hudson,z+3.66f));
  float fork=abs(x-1.5f-.21f*sin(z*2.3f)+river*.44f)-.46f;
  land=min(land,max(fork,max(z+3.8f,-z-6.5f)));
  float channel=fabs(z+5.5f+.26f*x+.65f*sin(x*.46f)+detail*1.84f)
    -.45f-max(0.f,x-3.f)*.17f;
  land=min(land,max(1.25f-x,channel));
  float island=-100;
  if(fabs(z)<3.888){
    int row=round(z/.096f);
    float span=min(7.f,roundf(7.65f-.0019f*row*row)-max(0,row-34)*.4f);
    float shift=row<-22?1:row>28?-1:0;
    island=roundf(span)*.156f+.016f-fabs(x-shift*.156f);
  }
  float coast=height(.014*x+17.2,.014*z-17.6,8)-.5;
  float shore=(.58*coast+.32*(height(.082*x,.082*z,6)-.46)+.09*detail)*64;
  float bigLand=-.48f*x-z+shore-2.f;
  float inlet=max(fabs(x-2.4f+1.21f*sin(z*.97f)+river)-.62f,9.5f-z);
  float spit=2.8f-hypot((x+3.f+detail)*1.49f,(z-9.42f)*.68f);
  land=max(land,spit);
  land=min(land,inlet);
  float distant=mix(clamp(land,-9.f,9.f),bigLand,ramp(12,54,range));
  float lake=(height(x*.093+3.43,z*.093-37.2,7)-.27)*18;
  return max(island,min(distant,lake+15*(1-ramp(6,16,range))));
}
float stripe(float t,float width){return ramp(width*1.5f,width*.44f,abs(remainderf(t,1)));}

Color color(float x,float z,int i,int j){
  float dist=hypot(x,z);
  float detail=height(x*.56+145.1,z*.56+94.6,7)-.5f;
  float land=aerialLand(x,z,detail);
  float rnd=n(i,j);
  float haze=noise(x*.041,z*.041);
  float w=.5f+detail+.12*haze;
  Color water=blend({14,36,58},{38,83,92},sat((w*.39+.33*expf(min(0.f,land)*.72f))+.09f*rnd));
  if(land<-.06)return water;
  float hills=height(x*.116+39,z*.116,7);
  float ridge=height(x*.116+39.02,z*.116-.02,7);
  float shade=clamp(1.f+(hills-ridge)*4.f,.69f,1.24f);
  float fields=height(x*1.03f,z*1.03f,4);
  float slope=ramp(.32,.68,hills-.16*detail);
  Color terrain=blend({92,102,74},{39,73,57},slope);
  terrain=terrain*(shade*(.69+.63*fields)) + Color{13,11,4}*(rnd-.36f);
  float district=height(x*.173f+31,z*.173f+93,6);
  float city=sat(1.25f-.045f*dist+1.32f*(district-.5f)-.72f*(slope-.37f)-.69f*detail);
  float park=0;
  if(fabs(x)<1.18&&fabs(z)<3.9f){
    park=x>-.312&&x<.312&&z>=-2.64&&z<=-1.2f;
    city=1-park;
  }
  float angle=fabs(x)<2.18?0.f:x<0?.41f:-.23f;
  float u=x*cos(angle)+z*sin(angle),v=z*cos(angle)-x*sin(angle);
  float lanes=max(stripe(u/.156f,.065f),stripe(v/.096f+.5,.08f));
  float highway=max(stripe((u+detail*.3f)/1.86f,.016f),
    stripe((v+detail*.24f)/1.47f,.017f));
  float rings=stripe((hypot(x*.76f,z)+detail*.17f)/4.87f,.006f);
  float avenue=max(highway,rings)*ramp(1.2,3.9,dist);
  float shadows=noise(u*9.f,v*11.f);
  Color built=blend({94,102,110},{145,138,125},district);
  built=built*(.61f+.54f*rnd+.21f*shadows-.33f*lanes);
  Color ground=blend(terrain,built,city);
  ground=blend(ground,{172,152,117},.81f*avenue*sat(city+.24));
  ground=blend(ground,{185,172,143},.47f*ramp(.12f,0.f,land)*(1-city));
  return blend(water,ground,ramp(-.023f,.022f,land));
}
float toKm(float u){return 36*u/(1-.985f*abs(u));}
int main(int argc,char** argv){
  unsigned seed=19231;
  for(float& f:lut){seed=seed*1664525U+1013904223U;f=float(seed>>8)/16777216.f;}
  int size=argc>1?atoi(argv[1]):3072;
  vector<unsigned char> data(size*size*3);
#pragma omp parallel for schedule(dynamic,8)
  for(int j=0;j<size;j++)for(int i=0;i<size;i++){
    float x=toKm((i+.5f)*2.f/size-1),z=toKm((j+.5f)*2.f/size-1);
    Color c=color(x,z,i,j);
    int k=(j*size+i)*3;
    for(float v:{c.r,c.g,c.b})data[k++]=clamp(int(v+.5),0,255);
  }
  printf("P6\n%d %d\n255\n",size,size);
  fwrite(data.data(),1,data.size(),stdout);
}
