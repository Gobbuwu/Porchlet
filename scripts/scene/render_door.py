# The scene pictures of / , /login and /mfa (ADR 0073). Needs Blender's Python module (bpy) and Pillow.
#   python3 scripts/scene/render_door.py          -> src/app/scene/door.webp  (wide screens)
#   python3 scripts/scene/render_door.py phone    -> src/app/scene/doorp.webp (narrow screens)
import tempfile
from lib import *
# One door, one lamp: shared by the front door (/) and the login page.
ph='phone' in sys.argv
W,H,cx,name=(390,760,195,'doorp') if ph else (1280,860,930,'door')
dw,dh,top=(196,390,96) if ph else (330,760,150)
reset(W,H,56,world=.012,scale=1.6 if ph else 1.25); persp(W,H)
X=lambda x:(x-W/2)/100; Y=lambda y:(H/2-y)/100
wall=mat('wall',(.30,.265,.24),.9,bump=[(.7,.5,5),(6,.22,8),(45,.16,4)])
bpy.ops.mesh.primitive_plane_add(size=60,location=(0,0,0)); obj(0,wall)
paint=mat('paint',(.035,.05,.045),.32,bump=[(30,.03,3)])
trim=mat('trim',(.05,.045,.04),.45)
brass=mat('br',(.62,.42,.22),.27,1,bump=[(80,.02,2)])
k=dw/330; x0=X(cx); yt=Y(top); yb=yt-dh/100 if not ph else yt-dh/100
w,h=dw/100,dh/100; yc=(yt+yb)/2
t=.2*k
for sx in(-1,1): rbox(x0+sx*(w/2+t/2),yc+t/2,t,h+t,.0,.2,trim,r=.01,bev=.02)
rbox(x0,yt+t/2,w+2*t,t,.0,.22,trim,r=.01,bev=.02)
rbox(x0,yc,w,h,.0,.08,paint,r=.01,bev=.01)
# raised panels: two tall over two short
g=.34*k; pw=(w-3*g)/2
def panel(px,py,pw_,ph_):
    rbox(px,py,pw_+.1*k,ph_+.1*k,.07,.05,paint,r=.01,bev=.03*k)
    rbox(px,py,pw_-.12*k,ph_-.12*k,.10,.06,paint,r=.01,bev=.05*k)
th=(3.72 if not ph else 2.0); sh=h-3*g-th
for sx in(-1,1):
    px=x0+sx*(pw/2+g/2); panel(px,yt-g-th/2,pw,th); panel(px,yb+g+sh/2,pw,sh)
# knob and letter slot
bpy.ops.mesh.primitive_cylinder_add(radius=.13*k,depth=.04,location=(x0-w/2+.17*k,yc-.25*k,.12),vertices=64); obj(0,brass)
bpy.ops.mesh.primitive_uv_sphere_add(radius=.115*k,location=(x0-w/2+.17*k,yc-.25*k,.3),segments=64,ring_count=32); q=obj(0,brass); bpy.ops.object.shade_smooth()
slot=mat("slot",(.62,.42,.22),.5,.55); rbox(x0,yt-g-th-g/2,.9*k,.17*k,.08,.1,slot,r=.02,bev=.03)
# the same picture lamp, over the door
lw=w*.62; y=yt+.62*k+.1; R=.21*max(k,.75); z0=1.5; v=[];f=[];n=40
for r in (R,R-.02):
    for sx in(-lw/2,lw/2):
        for i in range(n+1):
            a=math.radians(-35+230*i/n); v.append((sx,r*math.sin(a),r*math.cos(a)))
m=n+1
for i in range(n):
    f+=[(i,i+1,m+i+1,m+i),(2*m+i,3*m+i,3*m+i+1,2*m+i+1),(i,2*m+i,2*m+i+1,i+1),(m+i,m+i+1,3*m+i+1,3*m+i)]
f+=[(0,m,3*m,2*m),(n,2*m+n,3*m+n,m+n)]
me=bpy.data.meshes.new('t'); me.from_pydata(v,[],f); me.update(); o=bpy.data.objects.new('t',me); o.location=(x0,y,z0); bpy.context.collection.objects.link(o); me.materials.append(brass)
for sx in(-1,1):
    bpy.ops.mesh.primitive_cylinder_add(radius=R+.012,depth=.05,location=(x0+sx*lw/2,y,z0),rotation=(0,math.radians(90),0),vertices=96); obj(0,brass)
bpy.ops.mesh.primitive_cylinder_add(radius=.035,depth=1.5,location=(x0,y+.1,.75),vertices=48); obj(0,brass)
bpy.ops.mesh.primitive_cylinder_add(radius=.17,depth=.06,location=(x0,y+.1,.03),vertices=96); obj(0,brass)
l=area((x0,y-.06,z0-.02),(0,0,0),lw-.1,.12,120*lw/2,(1,.74,.48)); l.rotation_euler=Vector((0,-1,-.3)).to_track_quat('-Z','Y').to_euler()
sp=bpy.data.lights.new('sp','SPOT'); sp.energy=900 if ph else 2100; sp.color=(1,.76,.5); sp.spot_size=math.radians(64 if ph else 74); sp.spot_blend=1; sp.shadow_soft_size=.6
so=bpy.data.objects.new('sp',sp); so.location=(x0,y+1.3,3.6); so.rotation_euler=(Vector((x0,yc,0))-so.location).to_track_quat('-Z','Y').to_euler(); bpy.context.collection.objects.link(so)
area((x0,y+.05,z0-.12),(0,0,0),lw-.1,.05,4,(1,.7,.4))
area((-9,5,9),(0,0,0),5,5,60,(.45,.6,1)).rotation_euler=Vector((9,-5,-9)).to_track_quat('-Z','Y').to_euler()
png=os.path.join(tempfile.gettempdir(),name+'.png'); out(png)
from PIL import Image
Image.open(png).convert('RGB').save(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','..','src','app','scene',name+'.webp'),quality=82,method=6)
