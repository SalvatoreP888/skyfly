// Offline volume baker. This is only needed to regenerate clouds.webp.
// g++ -O3 -fopenmp -std=c++17 scripts/clouds.cpp -o clouds
// ./clouds | ffmpeg -loglevel error -f rawvideo -s 1536x768 -pix_fmt rgba -i - -c:v libwebp -quality 94 -frames:v 1 -y src/render/clouds.webp
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <random>
#include <vector>
using namespace std;
constexpr int W=768,H=384,D=224;
unsigned char atlas[H*2][W*2][4];
float field[D][H][W];
struct Puff{float x,y,z,a,b,c;};
float sat(float x){return clamp(x,0.f,1.f);}
float hermite(float a){return a*a*(3.f-2.f*a);}
float mix(float x,float y,float a){return x+(y-x)*a;}
float randomValue(int x,int y,int z){
 uint32_t h=uint32_t(x)*0x8da6b343U ^ uint32_t(y)*0xd8163841U ^ uint32_t(z)*0xcb1ab31fU;
 h=(h^(h>>13))*0x85ebca6bU;
 return (h^(h>>16))/4294967296.f;
}
float noise(float a,float b,float c){
 int x=floorf(a),y=floorf(b),z=floorf(c);
 float u=hermite(a-x),v=hermite(b-y),w=hermite(c-z);
 auto layer=[&](int i){return mix(mix(randomValue(x,y,i),randomValue(x+1,y,i),u),mix(randomValue(x,y+1,i),randomValue(x+1,y+1,i),u),v);};
 return mix(layer(z),layer(z+1),w);
}
int main(){
 for(int cloud=0;cloud<4;cloud++){
   mt19937 random(593-51*cloud);
   auto r=[&](){return random()/4294967296.f;};
   vector<Puff> balls;
   float peak=cloud==1?.82f:cloud==2?.47f:cloud==3?.33f:.68f;
   float cx=cloud==2?-.29f:cloud==0?.19f:0.f;
   balls.push_back({0,.185,0,.76,.083,.34});
   for(int n=0;n<22;n++){
     float x=(r()-.5f)*1.55f;
     float rad=.085f+.095f*r();
     float t=max(.0f,1-abs(x-cx)*1.25f);
     float y=.18f+(.45f+.55f*r())*t*(peak-.30f);
     float ry=rad*(.9f+r()*.46f);
     balls.push_back({x,y,(r()-.5f)*.31f,rad,ry,rad*1.3f});
     if(y>.33f)balls.push_back({x,(y+.15f)*.5f,0,rad*1.15f,ry*1.12f,rad*1.25f});
   }
   #pragma omp parallel for schedule(dynamic)
   for(int k=0;k<D;k++)for(int j=0;j<H;j++)for(int i=0;i<W;i++){
     float x=(i-W*.5f)/H,y=1-j/float(H),z=(k-D*.5f)/H;
     float raw=-2.f;
     for(auto& p:balls){
       float dx=(x-p.x)/p.a,dy=(y-p.y)/p.b,dz=(z-p.z)/p.c;
       raw=max(raw,1-(dx*dx+dy*dy+dz*dz));
     }
     float density=0;
     if(raw> -1.25f&&y>.045f){
       float sum=0,amp=.68f;
       float fx=x*8+7.32f*cloud,fy=y*8,fz=z*8;
       for(int it=0;it<6;it++){
         float signal=noise(fx,fy,fz);
         sum+=amp*(.52f-abs(signal*2-1));
         float t=fx*1.96f-fy*.74f;
         fy=fx*.74f+fy*1.96f;fx=t;fz*=2.1f;amp*=.53f;
       }
       float border=min(min(1.f-abs(x),y-.045f),1-y);
       density=sat((raw+sum*2.08f-.385f)*1.28f)*sat(border*16.f)*sat((y-.064f)*9);
     }
     field[k][j][i]=density;
   }
   #pragma omp parallel for schedule(dynamic)
   for(int j=0;j<H;j++)for(int i=0;i<W;i++){
     float trans=1,lum=0;
     for(int k=0;k<D&&trans>.004;k++){
       float d=field[k][j][i];
       if(d<.001f)continue;
       float depth=0;
       for(int s=2;s<140;s+=5){
         int px=i-int(.7f*s),py=j-s,pz=k-int(.27f*s);
         if(px<0||py<0||pz<0)break;
         depth+=.128f*field[pz][py][px];
       }
       float light=.70f*exp(-depth*1.96f)+.30f*exp(-depth*.32f);
       light+=.22f*(1-j/float(H))+.045f;
       float a=d*.105f;
       lum+=trans*a*light;
       trans*=1-a;
     }
     auto& pix=atlas[cloud/2*H+j][cloud%2*W+i];
     float alpha=1-trans;
     float l=alpha>0?lum/alpha:1;
     pix[0]=pix[1]=pix[2]=int(255*sat(l));
     pix[3]=int(255*alpha*sat(float(min({i,W-1-i,j,H-1-j}))/21));
   }
 }
 fwrite(atlas,1,sizeof(atlas),stdout);
}
