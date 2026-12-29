// Precompute a hemispherical cloud light field. RGB = opacity, direct light, skylight.
// The shader supplies the sky color, aerial perspective and time of day.
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <vector>
using namespace std;
constexpr int N=128;
static float noise[N*N*N];
float sat(float x){ return max(0.f,min(1.f,x)); }
float s(float x){return x*x*(3-2*x);}
float step(float a,float b,float x){return s(sat((x-a)/(b-a)));}
float lerp(float a,float b,float x){return a+(b-a)*x;}
float at(int i,int j,int k){return noise[((k&127)*N+(j&127))*N+(i&127)];}
float n(float x,float y,float z){
  int i=floorf(x),j=floorf(y),k=floorf(z);
  float a=s(x-i),b=s(y-j),c=s(z-k);
  return lerp(lerp(lerp(at(i,j,k),at(i+1,j,k),a),lerp(at(i,j+1,k),at(i+1,j+1,k),a),b),
   lerp(lerp(at(i,j,k+1),at(i+1,j,k+1),a),lerp(at(i,j+1,k+1),at(i+1,j+1,k+1),a),b),c);
}
float field(float x,float y,float z,int detail){
  float v=0,amp=.51;
  for(int i=0;i<detail;i++){
    v+=n(x,y,z)*amp;
    float rx=x*1.66+z*1.19;
    z=z*1.66-x*1.19;
    x=rx; y*=2.04;
    amp*=.5;
  }
  return v;
}
float cloud(float x,float y,float z,int detail){
  float h=y-2.f;
  if(h<-.14||h>2.45)return 0;
  float body=field(x*.36+18.8f,y*.6,z*.36+6,3)*.75f+.35f*n(x*.113,13,z*.113);
  float d=body-.51f-.145f*h-.26f*step(.18,-.14,h);
  if(d<-.145)return 0;
  d+=.46f*(field(x*1.75,y*1.44,z*1.75,detail)-.45f);
  return step(-.025,.18,d);
}
int main(int argc, char** argv){
  unsigned int seed=4377;
  for(float& v:noise){seed=1664525U*seed+1013904223U;v=float(seed>>8)/16777216.f;}
  const int W=argc<2?4096:atoi(argv[1]),H=W/4;
  vector<unsigned char> img(W*H*3);
#pragma omp parallel for schedule(dynamic,2)
  for(int j=0;j<H;j++)for(int i=0;i<W;i++){
    float a=((i+.5f)/W-.5f)*M_PI*2;
    float t=(j+.5f)/H, angle=(.50f*t+.50f*t*t)*M_PI*.5;
    float u=sin(a)*cos(angle), v=sin(angle),w=-cos(a)*cos(angle);
    float trans=1,direct=0,ambient=0;
    float dy=max(v,.062f), start=1.86/dy;
    float stepSize=.022+start*.002;
    float jitter=at(i,j,2);
    for(float l=start+stepSize*jitter;l<4.45/dy&&trans>.004f;l+=stepSize){
      float x=u*l,y=dy*l,z=w*l;
      float f=cloud(x,y,z,6);
      if(f<.001)continue;
      float a=(1-exp(-f*stepSize*5.5))*trans;
      float shadow=0,dist=0;
      for(float h=.035;h<1;h*=1.59f){
        dist+=h;
        shadow+=cloud(x+dist*.185,y+dist*.165,z-dist*.97,4)*h;
      }
      direct+=a*(exp(-shadow*3.8)*.96+.04);
      ambient+=a*(.38+.62*step(1.92,3.5,y))*(1-.2*f);
      trans-=a;
    }
    float dist=7.5/dy;
    float x=u*dist,z=w*dist;
    float cirrus=step(.45,.84,field(.18*x,11,.34*z+.82*field(.3*x,1,.3*z,4),7))*.59;
    float fade=step(.02,.19,v);
    float alpha=1-trans+trans*cirrus;
    int k=3*((H-1-j)*W+i);
    img[k]=255*sat(alpha*fade);
    img[k+1]=255*sat((direct+trans*cirrus)*fade);
    img[k+2]=255*sat((ambient+trans*cirrus*.8)*fade);
  }
  printf("P6\n%d %d\n255\n",W,H);
  fwrite(img.data(),1,img.size(),stdout);
}
