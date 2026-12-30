from lib import *
W,H,px,py,pw,ph,ly,lw,name=1280,860,640,392,760,475,92,3.2,'porch'
if 'phone' in sys.argv: W,H,px,py,pw,ph,ly,lw,name=390,760,195,322,342,342*475/760,150,1.7,'porchp'
for on in (1,0):
    reset(W,H,56,world=.012 if on else .02,scale=2 if W<H else 1.25); persp(W,H)
    X=lambda x:(x-W/2)/100; Y=lambda y:(H/2-y)/100
    wall=mat('wall',(.30,.265,.24),.9,bump=[(.7,.5,5),(6,.22,8),(45,.16,4)])
    bpy.ops.mesh.primitive_plane_add(size=60,location=(0,0,0)); obj(0,wall)
    fr=mat('fr',(.02,.018,.016),.35)
    rbox(X(px),Y(py),pw/100+.05,ph/100+.05,.05,.32,fr,r=.03,bev=.012)
    brass=mat('br',(.62,.42,.22),.27,1,bump=[(80,.02,2)])
    y=Y(ly)
    # half-tube shade, open toward wall/below
    R=.21; v=[];f=[];n=40;z0=1.5
    for r in (R,R-.02):
        for sx in(-lw/2,lw/2):
            for i in range(n+1):
                a=math.radians(-35+230*i/n); v.append((sx,r*math.sin(a),r*math.cos(a)))
    m=n+1
    for i in range(n):
        f+= [(i,i+1,m+i+1,m+i),(2*m+i,3*m+i,3*m+i+1,2*m+i+1),(i,2*m+i,2*m+i+1,i+1),(m+i,m+i+1,3*m+i+1,3*m+i)]
    f+=[(0,m,3*m,2*m),(n,2*m+n,3*m+n,m+n)]
    me=bpy.data.meshes.new('t'); me.from_pydata(v,[],f); me.update(); o=bpy.data.objects.new('t',me); o.location=(0,y,z0); bpy.context.collection.objects.link(o); me.materials.append(brass)
    for sx in(-1,1):
        bpy.ops.mesh.primitive_cylinder_add(radius=R+.012,depth=.05,location=(sx*lw/2,y,z0),rotation=(0,math.radians(90),0),vertices=96); q=obj(0,brass); b=q.modifiers.new('b','BEVEL'); b.width=.012; b.segments=3
    # arm + rose
    bpy.ops.mesh.primitive_cylinder_add(radius=.035,depth=1.5,location=(0,y+.2,.75),vertices=48); obj(0,brass)
    bpy.ops.mesh.primitive_cylinder_add(radius=.2,depth=.06,location=(0,y+.2,.03),vertices=96); q=obj(0,brass); b=q.modifiers.new('b','BEVEL'); b.width=.02; b.segments=4
    if on:
        # bulb throws down the wall
        l=area((0,y-.06,z0-.02),(0,0,0),lw-.2,.12,150*lw/3.2,(1,.74,.48)); l.rotation_euler=Vector((0,-1,-.3)).to_track_quat('-Z','Y').to_euler()
        sp=bpy.data.lights.new('sp','SPOT'); sp.energy=2300 if W>H else 900; sp.color=(1,.76,.5); sp.spot_size=math.radians(88 if W>H else 60); sp.spot_blend=1; sp.shadow_soft_size=.8
        so=bpy.data.objects.new('sp',sp); so.location=(0,y+1.2,3.6); so.rotation_euler=(Vector((0,Y(py)-.6,0))-so.location).to_track_quat('-Z','Y').to_euler(); bpy.context.collection.objects.link(so)
        area((0,y+.05,z0-.12),(0,0,0),lw-.2,.05,5,(1,.7,.4))
    area((-9,5,9),(0,0,0),5,5,60 if on else 420,(.45,.6,1)).rotation_euler=Vector((9,-5,-9)).to_track_quat('-Z','Y').to_euler()
    area((0,y+4,7),(0,0,0),4,.6,18,(.9,.85,.8)).rotation_euler=Vector((0,-4,-6)).to_track_quat('-Z','Y').to_euler()
    out(f'{os.environ.get("OUT", "out")}/{name}{on}.png')
