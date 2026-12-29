"""BMesh primitives and the packed geometry writer for Skyfly pilots."""
import bmesh
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree
from math import sin, cos, pi, radians, sqrt, copysign
from pathlib import Path
from collections import defaultdict
import struct, json

OUT=Path(__file__).resolve().parent.parent/'game'/'assets'
# graphite underlayer, machined parts, titanium, ceramic, signal orange, warning paint, LEDs, visor
FLEX,DARK,METAL,WHITE,RED,GOLD,LED,GLASS,BLACK,INK,REDLED=range(11)
rig={}
vanes={}
parts=defaultdict(list)
def bone(name,parent,x,y,z):
    global joint
    joint=name
    rig[name]=[parent, x,y,z]

# These rigid control surfaces have pivots but no separate ragdoll mass.
def vane(name,parent,x,y,z):
    global joint
    joint=name
    vanes[name]=[parent,x,y,z]

def solid(v,f,mat,b=0,smooth=False):
    bm=bmesh.new()
    verts=[bm.verts.new(pt) for pt in v]
    for face in f:
        bm.faces.new([verts[i] for i in face])
    bmesh.ops.recalc_face_normals(bm,faces=list(bm.faces))
    if b:
        edges=[e for e in bm.edges if e.calc_face_angle(0)>.63]
        if edges:
            bmesh.ops.bevel(bm,geom=edges,offset=b,segments=1,clamp_overlap=True,affect='EDGES')
    bmesh.ops.triangulate(bm,faces=list(bm.faces))
    bm.normal_update()
    bm.verts.index_update()
    vv=[v.co.copy() for v in bm.verts]
    ff=[tuple(v.index for v in t.verts) for t in bm.faces]
    mesh=[]
    for f in bm.faces:
        if f.calc_area() < 1e-11: continue
        for v in f.verts:
            n=Vector()
            for plane in v.link_faces:
                if plane.normal.dot(f.normal)>(.38 if smooth else .91):
                    n+=plane.normal * max(.000001,plane.calc_area())**.36
            mesh.append((v.index,n.normalized()))
    parts[joint].append((mat,vv,ff,mesh))
    bm.free()

def point(p,center,rotate):
    if not rotate:return p
    delta=Vector(p)-Vector(center)
    for a,axis in zip(rotate,'XYZ'):
        if a:delta=Matrix.Rotation(radians(a),3,axis)@delta
    return Vector(center)+delta

def power(v,p):return copysign(abs(v)**p,v)
def shell(mat,levels,n=14,p=.75,arc=None,b=.002,rot=None,axis='Y',smooth=True):
    # A ring = height, radii, optional center X/Z, front/back rake and side rake.
    v=[];f=[]
    def coords(x,y,z):
        if axis=='X':return (y,x,z)
        if axis=='Z':return (x,z,y)
        return (x,y,z)
    l=levels[0]
    center=coords(l[3] if len(l)>3 else 0,l[0],l[4] if len(l)>4 else 0)
    for level in levels:
        y,w,d,x,z,rake,bank=(list(level)+[0]*7)[:7]
        for j in range(n):
            a=2*pi*j/n if not arc else radians(arc[0]+(arc[1]-arc[0])*j/(n-1))
            u,t=power(sin(a),p),power(cos(a),p)
            v.append(point(coords(x+u*w,y+rake*t+bank*u,z+t*d),center,rot))
    for i in range(len(levels)-1):
        for j in range(n):
            k=i*n+j
            l=i*n+(j+1)%n
            f.append((k,l,l+n,k+n))
    last=len(v)-n
    f.extend([tuple(range(n))[::-1],tuple(range(last,last+n))])
    solid(v,f,mat,b,smooth)

def panel(mat,coords,lo,hi,axis='Z',b=.0025):
    v=[];f=[];n=len(coords)
    for h in (lo,hi):
        for x,y in coords:v.append((x,y,h) if axis=='Z' else (h,y,x) if axis=='X' else (x,h,y))
    for i in range(n):
        j=(i+1)%n;f.append((i,j,j+n,i+n))
    f.extend([tuple(range(n))[::-1],tuple(range(n,n*2))])
    solid(v,f,mat,b)

def bar(mat,x,y,z,w,h,d,b=.0025,rot=None):
    verts=[point((x+i*w/2,y+j*h/2,z+k*d/2),(x,y,z),rot) for i,j,k in [
    (-1,-1,1),(1,-1,1),(1,1,1),(-1,1,1),(-1,-1,-1),(1,-1,-1),(1,1,-1),(-1,1,-1)]]
    solid(verts,[(0,1,2,3),(7,6,5,4),(4,5,1,0),(1,5,6,2),(2,6,7,3),(3,7,4,0)],mat,b)
def pin(mat,x,y,z,r,h,axis='Z',n=10,b=.0009):
    if axis=='X':x,y,z=y,x,z
    if axis=='Z':y,z=z,y
    shell(mat,[(y-h/2,r,r,x,z),(y+h/2,r,r,x,z)],n,1,b=b,axis=axis)
def oval(mat,x,y,z,w,h,d,n=12):
    shell(mat,[(y+h*t,w*u,d*u,x,z) for t,u in [(-.965,.24),(-.7,.71),(0,1),(.7,.71),(.965,.24)]],n,.95,b=0)


def bind(name):
    global joint
    assert name in rig
    joint=name

def clear():
    parts.clear()
    vanes.clear()

def export(filename, pivots=False):
    vv=[];ff=[]
    for items in parts.values():
        for mat,v,f,_ in items:
            ff.extend(tuple(x+len(vv) for x in face) for face in f)
            vv.extend(v)
    bvh=BVHTree.FromPolygons(vv,ff,all_triangles=True)
    rays=[]
    for i in range(24):
        y=(i+.5)/12-1
        a=i*2.39996
        rays.append(Vector((sin(a)*sqrt(1-y*y),y,cos(a)*sqrt(1-y*y))))
    def shade(v,n):
        start=v+n*.0014
        shadow=0
        for d in rays:
            weight=d.dot(n)
            if weight>.025:
                _,_,_,t=bvh.ray_cast(start,d,.158)
                if t is not None:shadow+=weight*(1.-t/.158)
        return max(.26,1-shadow*.119)
    buf=bytearray()
    doc=dict(asset={'version':'2.0','generator':'Skyfly armor workshop'},scene=0,
      scenes=[{'nodes':[]}],nodes=[],meshes=[],bufferViews=[],accessors=[])
    def stream(values,fmt,kind,ct,bounds=False):
        loc=len(buf)
        for row in values:buf.extend(struct.pack('<'+fmt,*row))
        ref=dict(bufferView=len(doc['bufferViews']),type=kind,componentType=ct,count=len(values))
        if bounds:
            ref.update(min=list(map(min,zip(*values))),max=list(map(max,zip(*values))))
        if ct==5123 and kind=='VEC2':ref.update(normalized=True)
        doc['bufferViews'].append(dict(buffer=0,byteOffset=loc,byteLength=len(buf)-loc))
        doc['accessors'].append(ref)
        while len(buf)%4:buf.append(0)
        return len(doc['accessors'])-1
    verts=tris=0
    for name,items in parts.items():
        anchor=Vector((vanes[name] if name in vanes else rig[name])[1:])
        positions=[];normals=[];data=[];ind=[]
        for mat,v,_,mesh in items:
            lookup={}
            for i,n in mesh:
                key=(i,*[round(x,3) for x in n])
                if key not in lookup:
                    lookup[key]=len(positions)
                    positions.append(tuple(v[i]-anchor))
                    normals.append(tuple(n))
                    data.append((mat*4096,int(65535*shade(v[i],n))))
                ind.append((lookup[key],))
        verts+=len(positions);tris+=len(ind)//3
        attributes=dict(POSITION=stream(positions,'fff','VEC3',5126,True),NORMAL=stream(normals,'fff','VEC3',5126),TEXCOORD_0=stream(data,'HH','VEC2',5123))
        doc['scenes'][0]['nodes'].append(len(doc['nodes']))
        doc['nodes'].append(dict(name=name,mesh=len(doc['meshes']),translation=list(anchor)))
        if name in vanes:
            doc['nodes'][-1]['extras']=dict(hinge=vanes[name][0])
        doc['meshes'].append(dict(name=name,primitives=[dict(attributes=attributes,indices=stream(ind,'H','SCALAR',5123))]))
    doc['buffers']=[dict(byteLength=len(buf))]
    info=json.dumps(doc,separators=(',',':')).encode()
    info+=b' '*((-len(info))%4)
    with (OUT/filename).open('wb') as f:
        f.write(struct.pack('<4sIII4s',b'glTF',2,28+len(info)+len(buf),len(info),b'JSON'))
        f.write(info)
        f.write(struct.pack('<I4s',len(buf),b'BIN\0'))
        f.write(buf)
    if pivots: (OUT/'pivots.json').write_text(json.dumps(rig,indent=2)+'\n')
    print('Authored',filename,len(rig),'joints',verts,'vertices',tris,'triangles',len(buf),'bytes')
