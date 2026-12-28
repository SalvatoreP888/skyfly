// Offline terrain, erosion and lighting baker for the Aster Isles.
// The binary height field and colour maps are tracked in the repository.
// Run node scripts/generate-land.mjs to regenerate all three assets.
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <random>
using namespace std;
constexpr int N=2048, M=N*N, CELL=16;
constexpr float pi=3.14159265359f;
struct RGB{
 float r,g,b;
 RGB operator*(float k) const{return {r*k,g*k,b*k};}
 RGB operator*(RGB v) const{return {r*v.r,g*v.g,b*v.b};}
 RGB operator+(RGB v) const{return {r+v.r,g+v.g,b+v.b};}
};
struct Peak{float x,z,rx,rz,h,yaw;};
const Peak peaks[]={
  // Port Sol, hooked around a small lagoon
  {-1770, -100,2420,2600,610,.35},{-285, -300,1020,1750,98,-.15},
  {-2020,-2780,2400,1850,670,-.75},{-640,-3480,1960,1090,370,.14},
  {530,-3440,575,540,125,.23},{-4150,840,1260,1000,330,.13},
  // Central mountain range
  {-3860,-7490,3420,3850,2290,-.6},{-1080,-7630,2180,2840,1050,.31},
  {-5950,-9510,2600,2750,1530,-.2},{-8010,-5730,2690,1460,1250,.28},
  {-10290,-4760,1480,2540,600,.44},{-9600,1960,2800,3320,1090,.34},
  {-6800,2910,1330,540,210,.55},{-6200,2260,370,410,188,.25},
  // North eastern coast and an east-west strip
  {4940,-4140,2050,2730,1100,-.67},{3120,-3410,790,690,195,.06},
  {8400,-3820,2440,1980,625,.36},{8000,-6420,2450,1290,340,-.12},
  {8770,-9460,2580,2380,1810,.28},{5900,-10450,1400,1200,460,0},
  {10890,-730,1230,2190,580,.72},{8340,-620,1150,610,144,-.7},
  {4200,-460,790,910,355,.4},{3550,1080,630,860,320,-.2},
  {3010,1400,180,210,135,0},{3830,2120,230,310,148,0},
  {2530,1060,240,380,130,.4},{2040,128,640,440,104,.25},
  {1780,-1570,190,240,74,.29},{2770,-1180,455,390,164,.16},
  {3070,-7290,860,1670,470,.4},{1180,-10340,1200,980,320,.2},
  // Tropical south islands and outliers
  {-4650,8080,1110,1770,180,.03},{-3350,6980,1800,1110,405,.11},
  {-3620,9740,1730,840,290,.4},{800,8890,950,1810,310,.62},
  {6190,6590,2890,2100,940,.39},{4480,5050,1380,1490,460,.21},
  {8740,5380,1060,1920,620,-.39},{9680,8570,1680,1150,566,-.86},
  {3220,6700,430,1260,98,-.4},{6440,3700,1480,520,145,-.72},
  {-10600,9460,2290,2580,675,.03},{-12230,-9520,1290,920,580,.35},
  {11480,11500,1100,740,304,.18},{900,4060,770,480,135,-.65}
};
struct Airstrip{float x,z,length,h;bool east;};
const Airstrip ports[]={{0,0,1720,22,false},{7560,-6432,1400,42,true},{-4900,8080,1140,12,false}};
static float land[M],flow[M],temp[M];
static int16_t heights[M];
static uint8_t lighting[2][M][3];
inline int ix(int i,int j){return (i&(N-1))+N*(j&(N-1));}
inline float sat(float x){return clamp(x,0.f,1.f);}
inline float smooth(float a,float b,float x){float v=sat((x-a)/(b-a));return v*v*(3-2*v);}
inline float mix(float x,float y,float t){return x+(y-x)*t;}
inline RGB mix(RGB x,RGB y,float t){return x*(1-t)+y*t;}
inline float hashv(int x,int z){
 uint32_t k=uint32_t(x)*0x8da6b343U ^ uint32_t(z)*0xd8163841U;
 k=(k^(k>>13))*0x85ebca6bU;
 return (k^(k>>16))/4294967296.f;
}
float noise(float x,float z){
 int i=(int)floorf(x),j=(int)floorf(z);float u=smooth(0,1,x-i),v=smooth(0,1,z-j);
 return mix(mix(hashv(i,j),hashv(i+1,j),u),mix(hashv(i,j+1),hashv(i+1,j+1),u),v);
}
float fbm(float x,float z,int layers=5){
 float sum=0,amp=.54f;
 for(int k=0;k<layers;k++){
  sum+=amp*(noise(x,z)-.5f);
  float t=1.583f*x-1.317f*z+17.37f;
  z=x*1.317f+1.583f*z-5.17f;x=t;amp*=.524f;
 }
 return sum;
}
float sample(float x,float z){
 int i=floorf(x),j=floorf(z);float a=x-i,b=z-j;
 return mix(mix(land[ix(i,j)],land[ix(i+1,j)],a),mix(land[ix(i,j+1)],land[ix(i+1,j+1)],a),b);
}
void uplift(){
 fill(land,land+M,-180.f);
 for(auto p:peaks){
  const float c=cosf(p.yaw),s=sinf(p.yaw);
  const float ex=hypotf(p.rx*c,p.rz*s)*1.52f,ez=hypotf(p.rx*s,p.rz*c)*1.52f;
  const float warp=min(p.rx,p.rz)*.51f;
  #pragma omp parallel for schedule(static)
  for(int j=floorf((p.z-ez)/CELL);j<=int((p.z+ez)/CELL);j++)
  for(int i=floorf((p.x-ex)/CELL);i<=int((p.x+ex)/CELL);i++){
   const float x=i*CELL,z=j*CELL;
   const float a=x-p.x+warp*fbm(x/1040,z/1040);
   const float b=z-p.z+warp*fbm(x/983+54,z/983+53);
   const float d=1-hypotf((a*c+b*s)/p.rx,(b*c-a*s)/p.rz);
   if(d<-.59f)continue;
   const int k=ix(i+N/2,j+N/2);
   const float shelf=min(440.f,40+p.h*1.2f);
   float q=d>0?p.h*powf(d,1.16f)*(1.545f-.59f*d):shelf*d;
   const float blend=max(.0f,1-fabsf(q-land[k])/(27.f+p.h*.046f));
   land[k]=max(land[k],q)+blend*blend*(6.75f+p.h*.0115f);
  }
 }
 #pragma omp parallel for
 for(int k=0;k<M;k++){
  float h=land[k];if(h< -169.f)continue;
  float x=(k%N-N/2)*CELL,z=(k/N-N/2)*CELL;
  float ridge=0,amp=.63f,prior=1.f;
  float a=x*.00076f+fbm(x/1382,z/1382)*.68f,b=z*.00071f+fbm(x/814,z/814)*.41f;
  for(int n=0;n<6;n++){
   float ridge0=1-fabsf(2*noise(a,b)-1);
   ridge+=amp*(ridge0*ridge0-.39f)*prior;
   prior=mix(prior,.35f+ridge0*.65f,.46f);
   float t=a*1.82f-b*.97f+12.15f;
   b=a*.97f+b*1.82f-19.76f;a=t;amp*=.509f;
  }
  float fr=fbm(x/317,z/317,4),rough=min(1.f,sqrtf(fabsf(h)/850.f));
  h+=ridge*(5+rough*min(535.f,fabsf(h)*1.78f))+fr*(8+rough*72);
  h+=fbm(x/1462+6,z/1381-15)*min(280.f,14+fabsf(h)*.71f);
  if(h>0)h*=1-.39f*(1-smooth(0,125,h));
  land[k]=h;
 }
}
// Droplets follow a bilinearly sampled height gradient. Material is eroded
// across a compact footprint and deposited as each droplet loses capacity.
void erode(){
 mt19937 rnd(3477982);
 auto random=[&](){return rnd()/4294967296.f;};
 for(int drop=0;drop<2880000;drop++){
  float x=random()*N,z=random()*N;
  if(land[ix(x,z)]<12)continue;
  float dx=0,dz=0,water=1,speed=1,sediment=0;
  for(int life=0;life<48;life++){
   int i=floorf(x),j=floorf(z);float u=x-i,v=z-j;
   int k=ix(i,j),l=ix(i+1,j),m=ix(i,j+1),n=ix(i+1,j+1);
   float a=land[k],b=land[l],c=land[m],d=land[n];
   float y=mix(mix(a,b,u),mix(c,d,u),v);
   if(y<3)break;
   dx=.30f*dx-.70f*mix(b-a,d-c,v)/CELL;dz=.30f*dz-.70f*mix(c-a,d-b,u)/CELL;
   float len=hypotf(dx,dz);if(len<.0001f)break;
   dx/=len;dz/=len;
   x+=dx;z+=dz;
   float dropHeight=y-sample(x,z);
   float cap=max(.015f,dropHeight)*water*clamp(speed,.32f,3.f)*1.25f;
   if(dropHeight<0||cap<sediment){
    float deposit=dropHeight<0?min(-dropHeight,sediment):.24f*(sediment-cap);
    land[k]+=deposit*(1-u)*(1-v);land[l]+=deposit*u*(1-v);
    land[m]+=deposit*(1-u)*v;land[n]+=deposit*u*v;
    sediment-=deposit;
   }else{
    float remove=min((cap-sediment)*.19f,dropHeight*.73f)*smooth(4,75,y);
    for(int q=-1;q<=1;q++)for(int p=-1;p<=1;p++){
     int idx=ix(i+p,j+q);
     land[idx]-=remove*(p?1:2)*(q?1:2)/16.f;
    }
    sediment+=remove;
   }
   flow[k]+=water;
   speed=sqrtf(max(.02f,speed*speed+dropHeight*.085f));water*=.954f;
  }
 }
 for(int j=0;j<2;j++){
  #pragma omp parallel for
  for(int k=0;k<M;k++){
   int x=k%N,z=k/N;
   float avg=(land[ix(x+1,z)]+land[ix(x-1,z)]+land[ix(x,z+1)]+land[ix(x,z-1)])*.25f;
   temp[k]=mix(land[k],avg,j?.16f:.33f);
  }
  copy(temp,temp+M,land);
 }
}
void grade(){
 #pragma omp parallel for
 for(int k=0;k<M;k++){
  float x=(k%N-N/2)*CELL,z=(k/N-N/2)*CELL,h=land[k];
  for(auto s:ports){
   float u=s.east?z-s.z:x-s.x,v=s.east?s.x-x:z-s.z;
   float end=max(0.f,fabsf(v)-s.length*.5f-90),side=max({-u-310,u-164,.0f});
   float flatten=1-smooth(0,u<0?380:245,hypotf(side,end));
   h=mix(h,s.h,flatten);
   float approach=(1-smooth(135,450,fabsf(u)))*(1-smooth(1750,2480,end));
   if(end>0)h=mix(h,min(h,s.h+end*.018f),approach);
  }
  // A walkable saddle at the northern turn, well under the ring line.
  float saddle=(1-smooth(110,670,fabsf(x-575)))*(1-smooth(230,1230,fabsf(z+5830)));
  h=mix(h,min(h,232.f),saddle);
  heights[k]=roundf(max(h,-165.f)*4.f);
  land[k]=heights[k]*.25f;
 }
}
float horizon(float i,float j,float h,float ca,float sa,int steps){
 float best=-.65f,rad=1.2f;
 for(int k=0;k<steps;k++){
  float ht=sample(i+ca*rad,j+sa*rad);
  best=max(best,(ht-h-.29f)/(rad*CELL));
  rad=rad*1.19f+.33f;
 }
 return best;
}
void bake(){
 #pragma omp parallel for schedule(dynamic,512)
 for(int k=0;k<M;k++){
  int i=k%N,j=k/N;
  float x=(i-N/2)*CELL,z=(j-N/2)*CELL,h=land[k];
  if(h<-40){
   for(auto& map:lighting){map[k][0]=121;map[k][1]=120;map[k][2]=94;}
   continue;
  }
  float nx=(land[ix(i-1,j)]-land[ix(i+1,j)])/(2.f*CELL);
  float nz=(land[ix(i,j-1)]-land[ix(i,j+1)])/(2.f*CELL);
  float ny=1.f/sqrtf(1+nx*nx+nz*nz);nx*=ny;nz*=ny;
  float occl=0;
  for(int q=0;q<8;q++){
   float a=q*pi*.25f;
   float s=horizon(i,j,h,cosf(a),sinf(a),17);
   occl+=sat((s+.14f)*.78f);
  }
  float sky=1-.85f*occl/8;
  float broad=fbm(x/963+4,z/912-17);
  float small=fbm(x/282,z/305,5);
  float veins=fbm(x/148+z/568,h/48+small*.33f,4);
  float fine=noise(x/37,z/39)-.5f;
  float grain=hashv(i,j)-.5f;
  float ch=1-expf(-flow[k]*.033f);
  float wet=sat(.57f+broad+.48f*small+.27f*ch);
  float lowland=smooth(10,60,h)*(1-smooth(118,355,h));
  float lush=smooth(.17,.65,wet+small*.53f)*(1-smooth(580,1170,h+245*broad));
  float slope=1-ny;
  RGB grass=mix({170,156,109},{104,123,73},wet);
  grass=grass*(.95f+.36f*small+.19f*grain+.32f*fine);
  RGB forest=mix({77,91,52},{24,51,42},sat(.28f+wet*.71f+broad+fine*.53f));
  forest=forest*(1.f+.38f*fine+.32f*grain+.29f*small);
  float wood=clamp(lush*(1.f-.63f*lowland)*smooth(3,30,h),.0f,1.f);
  RGB base=mix(grass,forest,wood);
  RGB cliff=mix({64,65,61},{161,152,132},sat(.6f+veins+small*.52f+grain*.16f-ch*.35f));
  cliff=cliff*(.88f+veins*.48f+grain*.20f);
  float bare=smooth(.068f,.264f,slope+.125f*small+.074f*fine+.06f*grain);
  bare=max(bare,smooth(850,1370,h+380*small+130*fine));
  base=mix(base,cliff,bare);
  float snow=smooth(1310,1610,h-590*slope+295*broad+320*small+146*fine+198*ch);
  base=mix(base,RGB{232,237,238}*(.969f+fine*.06f),snow);
  // Preserve the lower coastal vegetation right up to the surf line.
  if(h<5)base=mix({137,136,95},base,smooth(-1,5,h));
  for(int light=0;light<2;light++){
   float sx=light?.706f:.827f, sy=light?.269f:.64f, sz=light?-.655f:-.417f;
   float hor=hypotf(sx,sz);
   float dotn=sat((nx*sx+ny*sy+nz*sz)/hypotf(hor,sy));
   float ang=horizon(i,j,h,sx/hor,sz/hor,32);
   float sunlight=1-smooth(-.036f,.062f,ang-sy/hor);
   RGB ambient=light?RGB{.446f,.478f,.59f}:RGB{.479f,.564f,.689f};
   RGB direct=light?RGB{1.38f,.996f,.63f}:RGB{1.1f,1.032f,.888f};
   float bounce=(.64f+.36f*ny)*sky;
   RGB lit=base*(ambient*bounce+direct*(dotn*sunlight));
   lit=lit*(1-.18f*ch*(1-snow));
   lighting[light][k][0]=min(255.f,lit.r);
   lighting[light][k][1]=min(255.f,lit.g);
   lighting[light][k][2]=min(255.f,lit.b);
  }
 }
}
int main(){
 uplift();erode();grade();bake();
 fwrite(heights,1,sizeof heights,stdout);
 fwrite(lighting,1,sizeof lighting,stdout);
}
