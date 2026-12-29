"""Author the rigid panels of the Kestrel EVA shell. Run blender -b -t 4 --python scripts/armor.py.
Work directly in glTF coordinates (+Y up, -Z forward) with Blender BMesh.
TEXCOORD_0 encodes the material slot and baked occlusion for our single material.
"""
import bmesh
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree
from math import sin, cos, pi, radians, sqrt, copysign
from pathlib import Path
from collections import defaultdict
import struct, json, sys

OUT=Path(__file__).resolve().parent.parent/'game'/'assets'
# graphite underlayer, machined parts, titanium, ceramic, signal orange, warning paint, LEDs, visor
FLEX,DARK,METAL,WHITE,RED,GOLD,LED,GLASS,BLACK,INK,REDLED=range(11)
rig={}
vanes={}
parts=defaultdict(list)
def bone(name,parent,x,y,z):
    global joint,origin
    joint=name
    origin=Vector((x,y,z))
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

bone('hip',None,0,.99,0)
shell(FLEX,[(.864,.092,.074),(.93,.171,.119),(1.029,.162,.127),(1.114,.129,.094)],16)
shell(DARK,[(.91,.112,.093,0,0,0),(.961,.178,.134),(1.043,.18,.13),(1.082,.144,.121)],14,.67)
shell(METAL,[(1.029,.18,.132),(1.059,.17,.124)],16,b=.0015)
for side in [-1,1]:
    s=side
    shell(WHITE,[(.88,.15,.124,0,0,.048,-s*.008),(.947,.197,.145,0,0,.041),(.982,.193,.14,0,0,.02)],8,.8,(s*12,s*123),b=.004)
    bar(DARK,s*.143,1.028,.08,.064,.094,.081,.009,(0,25*s,-9*s))
    bar(RED,s*.148,1.039,.119,.047,.04,.018,.0035,(0,25*s,-9*s))
    panel(RED,[(s*.008,.966),(s*.082,1.015),(s*.053,1.051),(s*.005,1.049)],.099,.144,b=.004)
bar(METAL,0,1.032,-.135,.118,.061,.036,.007)
bar(BLACK,0,1.032,-.155,.083,.042,.008,.003)
bar(LED,0,1.035,-.16,.043,.005,.005,.001)

bone('chest','hip',0,1.076,0)
shell(FLEX,[(1.026,.12,.096),(1.184,.143,.105),(1.345,.193,.128),(1.515,.242,.144),(1.596,.173,.109)],18)
for i in range(4):
    h=1.072+i*.052
    w=.149+.008*i
    shell(DARK if i%2 else METAL,[(h,w,.113+i*.003,0,0,-.009),(h+.042,w+.011,.12+i*.003,0,0,-.012)],16,.77,b=.004)
    shell(WHITE,[(h,w+.003,.109+i*.005,0,-.014,.013),(h+.041,w+.012,.12+i*.005,0,-.016,.019)],9,.76,(120,240),.003)
    bar(BLACK,0,h+.017,.12+i*.004,.132,.046,.034,.005)
    bar(METAL,0,h+.017,.141+i*.004,.081,.038,.021,.004)
    for s in [-1,1]:
        bar(DARK,.094*s,h+.012,.111,.061,.025,.043,.002,(0,s*23,s*18))
shell(DARK,[(1.245,.165,.123),(1.415,.225,.16),(1.532,.246,.144),(1.603,.173,.13)],16,p=.68,b=.005)
shell(METAL,[(1.55,.166,.145),(1.616,.14,.124),(1.641,.111,.1)],16)
for h in [1.611,1.63,1.649,1.668,1.687]:
    pin(FLEX,0,h,0,.09,.016,'Y',14)
for s in [-1,1]:
    # Split rib plates and overlapping collar.
    for i in range(3):
        h=1.238+.065*i
        w=.188+i*.02
        shell(RED if i==2 else DARK,[(h,w,.152,0,0,.039,s*.015),(h+.066,w+.018,.17,0,0,.029,s*.018)],7,.84,(s*61,s*154),.005)
    panel(WHITE,[(s*.004,1.36),(s*.147,1.337),(s*.216,1.426),(s*.215,1.509),(s*.104,1.54),(s*.005,1.464)],-.12,-.171,b=.012)
    panel(RED,[(s*.003,1.466),(s*.117,1.581),(s*.232,1.55),(s*.214,1.476),(s*.143,1.504),(s*.024,1.409)],-.106,-.179,b=.005)
    panel(METAL,[(s*.018,1.35),(s*.141,1.327),(s*.181,1.38),(s*.081,1.358)],-.128,-.167)
    bar(WHITE,s*.163,1.576,-.004,.109,.078,.233,.014,(0,0,-24*s))
    for i in range(3):
        bar(BLACK,s*(.143+i*.019),1.565-i*.008,-.126,.011,.025,.028,.002,(-25,0,-24*s))
    bar(DARK,s*.139,1.468,.137,.146,.302,.121,.019,(0,0,-12*s))
    # Engine packs sit in separate carbon cages either side of the spine.
    panel(METAL,[(s*.049,1.344),(s*.084,1.557),(s*.181,1.592),(s*.214,1.538),(s*.143,1.295),(s*.08,1.294)],.151,.213,b=.009)
    panel(RED,[(s*.056,1.37),(s*.1,1.606),(s*.182,1.622),(s*.217,1.532),(s*.173,1.382),(s*.106,1.341)],.171,.227,b=.008)
    panel(BLACK,[(s*.083,1.405),(s*.117,1.593),(s*.175,1.604),(s*.191,1.542),(s*.15,1.425)],.22,.235,b=.004)
    for i in range(6):
        bar(METAL,s*(.153-i*.004),1.562-i*.022,.236,.056,.013,.015,.002,(20,s*3,s*11))
    bar(LED,s*.177,1.49,.236,.006,.088,.006,.001,(0,0,-s*13))
    bar(WHITE,s*.195,1.414,.163,.05,.221,.052,.007,(0,0,-s*18))
    for i,(m,y,r,h) in enumerate([(DARK,1.324,.068,.115),(METAL,1.27,.067,.033),(RED,1.244,.063,.016),(BLACK,1.218,.056,.044),(METAL,1.193,.061,.014),(LED,1.185,.047,.009)]):
        pin(m,s*.112,y,.177,r,h,'Y',14)
    for i in range(4):
        bar(METAL,s*(.109-.011*i),1.223,.229,.006,.042,.006,.001)
    # Outer rails keep the folded airbrakes clear of the shoulder bearings.
    panel(WHITE,[(s*.183,1.543),(s*.22,1.609),(s*.245,1.63),(s*.222,1.426),(s*.184,1.32)],.126,.175,b=.004)
    for i in range(2):
        bar(DARK,s*(.212+i*.01),1.529+i*.021,.173,.033,.006,.009,.0008,(0,0,27*s))
bar(BLACK,0,1.432,.159,.133,.339,.094,.019)
panel(WHITE,[(-.095,1.59),(0,1.563),(.095,1.59),(.071,1.462),(.031,1.344),(-.031,1.344),(-.071,1.462)],.171,.219,b=.005)
panel(DARK,[(-.083,1.569),(0,1.541),(.083,1.569),(.054,1.458),(0,1.411),(-.054,1.458)],.214,.224,b=.002)
for s in [-1,1]:
    panel(LED,[(s*.007,1.47),(s*.06,1.528),(s*.047,1.494),(s*.008,1.45)],.224,.228,b=.0009)
    bar(LED,s*.037,1.427,-.184,.009,.084,.007,.001,(0,0,-s*42))
for j in range(6):
    bar(DARK,0,1.361-j*.038,.173,.085,.031,.043,.004)
    bar(METAL,0,1.364-j*.038,.202,.055,.025,.025,.004)
    bar(LED,0,1.37-j*.038,.216,.023,.006,.004,.001)
bar(RED,0,1.308,-.152,.096,.087,.028,.007)

bone('head','chest',0,1.648,-.008)
shell(BLACK,[(1.65,.082,.089,0,-.012),(1.701,.103,.127,0,-.022),(1.823,.116,.151,0,-.012),(1.887,.09,.104),(1.91,.063,.074)],20,.86)
shell(GLASS,[(1.705,.098,.135,0,-.026,.018),(1.79,.123,.157,0,-.019,.022),(1.837,.117,.149,0,-.018,-.003),(1.868,.113,.123)],19,.73,(73,287))
shell(WHITE,[(1.733,.114,.137,0,.001,.001),(1.818,.122,.144,0,-.003),(1.861,.112,.124,0,-.012)],16,.82,(-104,104),.004)
shell(RED,[(1.845,.126,.16,0,-.014,.019),(1.896,.113,.131,0,-.018,-.003),(1.929,.078,.103,0,-.009),(1.94,.038,.068,0,-.012)],20,.85,b=.004)
shell(WHITE,[(1.851,.13,.169,0,-.013,.009),(1.9,.115,.14,0,-.016),(1.94,.067,.084,0,-.015),(1.945,.055,.047,0,-.013)],9,.85,(-24,24),b=.002)
for s in [-1,1]:
    panel(WHITE,[(-.163,1.678),(-.176,1.721),(-.099,1.78),(-.052,1.807),(.084,1.76),(.066,1.692),(-.025,1.706),(-.074,1.665)],s*.082,s*.111,'X',.004)
    for m,x,d,w in [(DARK,.118,.054,.025),(METAL,.132,.043,.01),(RED,.139,.035,.009),(BLACK,.144,.023,.007),(LED,.148,.014,.006)]:
        pin(m,s*x,1.774,.005,d,w,'X',12)
    bar(LED,s*.067,1.819,-.165,.079,.006,.009,.001,(0,-s*18,s*8))
    bar(BLACK,s*.083,1.796,.119,.032,.013,.031,.001,(0,30*s,20*s))
    bar(METAL,s*.065,1.783,.125,.023,.074,.016,.002,(0,21*s,17*s))
bar(DARK,0,1.768,.139,.116,.064,.017,.006)
bar(LED,0,1.78,.149,.083,.007,.004,.0008)
for i in range(3):
    bar(METAL,0,1.759-.013*i,.148,.07,.004,.012,.0005)
bar(WHITE,0,1.704,-.155,.142,.063,.045,.011,(-10,0,0))
bar(DARK,0,1.692,-.176,.113,.028,.017,.004)

for s,label in [(-1,'L'),(1,'R')]:
    x=s*.278
    bone('arm'+label,'chest',x,1.492,0)
    oval(FLEX,x,1.487,0,.106,.112,.112)
    shell(FLEX,[(1.154,.056,.064,x),(1.322,.079,.083,x),(1.485,.078,.092,x)],14)
    shell(DARK,[(1.187,.065,.063,x),(1.228,.079,.085,x),(1.382,.084,.094,x),(1.431,.081,.081,x)],12)
    shell(WHITE,[(1.23,.084,.087,x,0,.009,-s*.018),(1.36,.09,.097,x,0,0,s*.009),(1.392,.082,.093,x)],9,.76,(s*-31,s*145),.005)
    shell(RED,[(1.287,.089,.097,x,0,-.031),(1.324,.093,.098,x,0,-.031)],8,.76,(s*-5,s*134),.002)
    shell(METAL,[(1.406,.113,.123,x,0,.004,-s*.014),(1.443,.127,.136,x),(1.504,.12,.14,x)],16)
    shell(WHITE,[(1.423,.121,.141,x,0,-.006,-s*.033),(1.498,.127,.148,x),(1.555,.12,.134,x),(1.591,.093,.109,x),(1.61,.058,.079,x)],18,.84,b=.006)
    shell(RED,[(1.407,.133,.139,x,0,.003,-s*.013),(1.507,.136,.153,x),(1.56,.123,.143,x)],10,.85,(s*27,s*137),.004)
    panel(DARK,[(-.043,1.437),(-.065,1.504),(.052,1.531),(.068,1.426)],x+s*.122,x+s*.135,'X',.003)
    for i in range(3):
        bar(WHITE,x+s*.135,1.471,.023-i*.023,.005,.05,.011,.0008,(23,0,0))
    panel(METAL,[(x-s*.013,1.45),(x+s*.087,1.45),(x+s*.081,1.518),(x+s*.002,1.489)],.116,.144,b=.003)
    bar(LED,x+s*.043,1.474,.146,.064,.008,.004,.0007,(0,0,s*12))
    pin(METAL,x,1.189,0,.074,.142,'X')
    pin(BLACK,x+s*.078,1.189,0,.056,.021,'X')
    pin(RED,x+s*.09,1.189,0,.031,.011,'X')
    bone('fore'+label,'arm'+label,x,1.187,0)
    shell(DARK,[(.882,.049,.05,x),(.955,.06,.064,x),(1.094,.083,.088,x),(1.151,.08,.086,x),(1.201,.063,.067,x)],14)
    panel(METAL,[(x-.06,1.078),(x-.064,1.159),(x,1.237),(x+.064,1.159),(x+.06,1.078),(x,1.033)],.054,.089,b=.006)
    shell(RED,[(.914,.059,.063,x),(.978,.073,.071,x),(1.109,.091,.089,x,0,-.005,s*.021),(1.146,.071,.085,x,0,.001,s*.011)],14,.77,b=.004)
    shell(WHITE,[(.946,.068,.07,x,0,.013),(.996,.078,.078,x),(1.074,.092,.09,x,0,-.014,-s*.012),(1.091,.088,.09,x,0,-.014,-s*.012)],10,.7,(s*-25,s*173),.004)
    bar(DARK,x+s*.082,1.017,.008,.025,.139,.073,.006,(0,0,-7*s))
    bar(BLACK,x+s*.097,1.017,.008,.012,.12,.048,.003,(0,0,-7*s))
    for j in range(3):
        bar(LED,x+s*(.098+.004*j),.988+.03*j,.009,.009,.021,.019,.001)
    shell(DARK,[(.878,.057,.06,x),(.917,.062,.068,x)],12)
    pin(METAL,x,.893,0,.063,.015,'Y',12)
    bone('hand'+label,'fore'+label,x,.886,0)
    bar(FLEX,x,.83,0,.081,.121,.119,.021)
    bar(RED,x+s*.037,.833,0,.039,.098,.119,.012)
    bar(METAL,x+s*.056,.833,0,.011,.065,.082,.004)
    for m,d,r,h in [(BLACK,.039,.048,.026),(METAL,.052,.043,.01),(DARK,.058,.037,.007),(LED,.063,.03,.007)]:
        pin(m,x-s*d,.827,0,r,h,'X',12)
    for i in range(4):
        z=-.043+.029*i
        for j in range(3):
            h=1.-abs(i-1)*.085
            bar(FLEX,x-s*.007*j*j,.766-j*.031*h,z,.028,.041*h,.026,.004,(0,0,-j*s*19))
            bar(WHITE if j==0 else METAL,x+s*(.012-.007*j*j),.769-j*.031*h,z,.016,.022*h,.023,.002,(0,0,-j*s*19))
    bar(DARK,x-s*.035,.806,-.064,.049,.098,.04,.009,(0,0,-s*33))
    bar(RED,x-s*.048,.808,-.077,.036,.074,.022,.004,(0,0,-s*33))

    x=.112*s
    bone('thigh'+label,'hip',x,.946,0)
    shell(FLEX,[(.531,.062,.073,x),(.673,.085,.096,x),(.837,.103,.112,x),(.953,.098,.104,x)],16)
    shell(DARK,[(.567,.078,.089,x),(.658,.09,.102,x),(.842,.11,.122,x),(.889,.104,.111,x)],16)
    shell(RED,[(.616,.087,.098,x,0,.021,-s*.019),(.746,.106,.119,x),(.85,.113,.129,x,0,-.018,s*.022)],11,.83,(s*14,s*184),.004)
    shell(WHITE,[(.572,.079,.099,x,0,-.014,s*.024),(.705,.108,.119,x,0,.004),(.839,.116,.129,x,0,-.033,s*.013),(.873,.11,.128,x,0,-.039,s*.012)],13,.84,(s*52,s*232),.005)
    shell(METAL,[(.622,.089,.103,x,0,-.026),(.641,.096,.108,x,0,-.026)],10,.81,(s*2,s*125),.002)
    panel(METAL,[(x-.071,.828),(x-.061,.702),(x-.022,.611),(x+.034,.621),(x+.071,.753),(x+.069,.834)],.076,.112,b=.006)
    panel(DARK,[(x-.046,.812),(x-.021,.689),(x+.018,.661),(x+.048,.779),(x+.04,.819)],.102,.124,b=.004)
    for k in range(4):
        bar(METAL,x,.797-k*.029,.127,.078-.009*k,.014,.011,.001,(0,0,s*12))
    bar(DARK,x+s*.099,.757,.025,.036,.184,.081,.004,(0,0,-s*9))
    bar(RED,x+s*.12,.792,.022,.017,.112,.063,.003,(0,0,-s*9))
    for i in range(2):bar(WHITE,x+s*.127,.784+i*.019,.013,.003,.009,.057,.0005,(-28,0,0))
    bone('shin'+label,'thigh'+label,x,.535,0)
    pin(BLACK,x,.532,0,.078,.152,'X',14)
    for m,d,r,h in [(DARK,.079,.064,.024),(METAL,.091,.048,.011),(BLACK,.098,.034,.006),(RED,.103,.024,.009)]:
        pin(m,x+s*d,.532,0,r,h,'X',10)
    shell(FLEX,[(.093,.058,.063,x),(.345,.076,.103,x,.014),(.482,.073,.078,x),(.535,.065,.067,x)])
    shell(METAL,[(.16,.069,.073,x),(.349,.091,.119,x,.021),(.426,.088,.096,x,.014),(.466,.077,.09,x)],14,.79)
    shell(WHITE,[(.133,.077,.087,x,0,-.009),(.264,.083,.111,x,.016),(.424,.101,.116,x,.021,.016),(.481,.083,.091,x,0,.023)],16,.75,b=.004)
    shell(RED,[(.185,.079,.103,x,0,.022),(.329,.099,.122,x,.019),(.463,.088,.111,x,.015,.013)],14,.76,(s*-78,s*75),.005)
    panel(RED,[(x-.058,.575),(x+.058,.575),(x+.073,.495),(x+.032,.431),(x,.403),(x-.065,.489)],-.116,-.068,b=.007)
    bar(WHITE,x,.525,-.117,.083,.071,.014,.004,(12,0,0))
    bar(BLACK,x,.342,.137,.113,.186,.043,.01,(8,0,0))
    bar(METAL,x,.351,.16,.078,.136,.021,.005,(8,0,0))
    for j in range(4):bar(BLACK,x,.384-.025*j,.174-j*.003,.064,.017,.01,.002,(8,0,0))
    for s2 in [-1,1]:
        bar(LED,x+s2*.044,.343,.161,.008,.117,.009,.001,(8,0,0))
        bar(DARK,x+s2*.08,.335,.052,.04,.183,.066,.008,(14,0,0))
    shell(DARK,[(.113,.071,.086,x,0),(.172,.081,.098,x,.012)],14,.72)
    bone('boot'+label,'shin'+label,x,.118,0)
    shell(BLACK,[(.004,.077,.147,x,-.057),(.022,.086,.164,x,-.058),(.068,.089,.17,x,-.06)],12,.55,b=.005)
    shell(RED,[(.049,.089,.169,x,-.061),(.097,.088,.155,x,-.054),(.155,.08,.107,x,-.006),(.191,.073,.084,x,0)],14,.58,b=.004)
    shell(WHITE,[(.064,.091,.163,x,-.067),(.105,.084,.144,x,-.076),(.144,.074,.09,x,-.07)],9,.54,(99,261),.004)
    bar(DARK,x,.082,.092,.144,.093,.051,.009)
    for i in range(3):bar(METAL,x,.057+i*.022,.118,.112,.009,.009,.001)
    for mat,y,r,h in [(METAL,.011,.078,.021),(BLACK,.003,.067,.018),(LED,-.005,.054,.01)]:
        pin(mat,x,y,.003,r,h,'Y',14)
    bar(METAL,x,.001,-.14,.116,.01,.095,.003)
    for i in range(3):bar(DARK,x,-.004,-.112-.029*i,.097,.006,.013,.001)


for s,label in [(-1,'L'),(1,'R')]:
    joint='chest'
    pin(METAL,s*.19,1.584,.237,.017,.096,'X',10)
    pin(BLACK,s*.232,1.584,.237,.012,.018,'X',10)
    vane('brakeBack'+label,'chest',s*.19,1.584,.237)
    def contour(points):
        return [(s*x,y) for x,y in points]
    # Leading edge pivots over the engine rail. Both faces are visible in flight.
    panel(DARK,contour([(.16,1.58),(.214,1.592),(.253,1.526),(.228,1.296),(.18,1.314),(.174,1.435)]),.222,.244,b=.004)
    panel(WHITE,contour([(.163,1.57),(.217,1.579),(.256,1.527),(.237,1.365),(.196,1.323),(.192,1.44)]),.242,.258,b=.004)
    panel(RED,contour([(.195,1.412),(.243,1.448),(.228,1.303),(.18,1.319)]),.249,.261,b=.002)
    panel(METAL,contour([(.18,1.56),(.21,1.558),(.232,1.521),(.217,1.38),(.198,1.394)]),.216,.224,b=.002)
    for j in range(3):
        bar(BLACK,s*(.221-.002*j),1.515-.023*j,.259,.044,.012,.005,.001,(0,0,12*s))
        bar(BLACK,s*.205,1.514-.032*j,.216,.034,.013,.005,.001,(0,0,12*s))
    bar(LED,s*.217,1.356,.261,.008,.054,.005,.001,(0,0,-5*s))
    bar(RED,s*.202,1.36,.219,.042,.035,.01,.002,(0,0,12*s))
    joint='shin'+label
    pin(METAL,s*.186,.409,.136,.012,.063,'X')
    vane('brakeLeg'+label,joint,s*.186,.409,.136)
    panel(DARK,contour([(.158,.413),(.207,.414),(.22,.352),(.202,.226),(.172,.242)]),.128,.151,b=.003)
    panel(WHITE,contour([(.164,.4),(.206,.402),(.221,.343),(.201,.241),(.172,.256)]),.148,.159,b=.002)
    panel(RED,contour([(.17,.292),(.214,.313),(.204,.246),(.176,.252)]),.156,.162,b=.001)
    bar(METAL,s*.189,.338,.13,.033,.093,.008,.002)
    for i in range(2):
        bar(BLACK,s*.191,.368-.023*i,.159,.037,.009,.003,.001,(0,0,s*15))


def optimize():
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
    with (OUT/'shell.glb').open('wb') as f:
        f.write(struct.pack('<4sIII4s',b'glTF',2,28+len(info)+len(buf),len(info),b'JSON'))
        f.write(info)
        f.write(struct.pack('<I4s',len(buf),b'BIN\0'))
        f.write(buf)
    (OUT/'pivots.json').write_text(json.dumps(rig,indent=2)+'\n')
    print('Authored',len(rig),'joints',verts,'vertices',tris,'triangles',len(buf),'bytes')
optimize()
