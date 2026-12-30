import bpy, math, sys
import numpy as np
from mathutils import Vector
import os
LOW=bool(os.environ.get("LOW"))
def reset(w,h,samples=80,alpha=False,world=0.0,scale=1.25):
    if LOW: scale=.6; samples=24
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s=bpy.context.scene; s.render.engine='CYCLES'; s.cycles.samples=min(samples,36); s.cycles.use_denoising=True
    s.cycles.use_adaptive_sampling=True; s.cycles.adaptive_threshold=.05
    s.render.resolution_x=int(w*scale); s.render.resolution_y=int(h*scale); s.render.film_transparent=alpha
    s.view_settings.view_transform='AgX'
    try: s.view_settings.look='AgX - Medium High Contrast'
    except Exception as e: print(e)
    wd=bpy.data.worlds.new('w'); s.world=wd; wd.use_nodes=True
    bg=[n for n in wd.node_tree.nodes if n.type=='BACKGROUND'][0]; bg.inputs[0].default_value=(.45,.55,.8,1); bg.inputs[1].default_value=world
    return s
def ortho(w,h):
    c=bpy.data.cameras.new('c'); c.type='ORTHO'; c.ortho_scale=max(w,h)/100; o=bpy.data.objects.new('c',c); o.location=(0,0,30); bpy.context.collection.objects.link(o); bpy.context.scene.camera=o
def persp(w,h,d=26):
    c=bpy.data.cameras.new('c'); c.sensor_fit='HORIZONTAL' if w>=h else 'VERTICAL'
    m=max(w,h)/100; c.angle=2*math.atan(m/2/d); o=bpy.data.objects.new('c',c); o.location=(0,0,d); bpy.context.collection.objects.link(o); bpy.context.scene.camera=o
def mat(name,col,rough=.5,metal=0,bump=None,emit=0,coat=0,sss=0,var=0):
    m=bpy.data.materials.new(name); m.use_nodes=True; t=m.node_tree; b=[n for n in t.nodes if n.type=='BSDF_PRINCIPLED'][0]
    b.inputs['Base Color'].default_value=(*col,1); b.inputs['Roughness'].default_value=rough; b.inputs['Metallic'].default_value=metal
    if coat: b.inputs['Coat Weight'].default_value=coat; b.inputs['Coat Roughness'].default_value=.15
    if sss: b.inputs['Subsurface Weight'].default_value=sss; b.inputs['Subsurface Radius'].default_value=(.1,.02,.01)
    if emit: b.inputs['Emission Color'].default_value=(*col,1); b.inputs['Emission Strength'].default_value=emit
    if bump:
        prev=None
        for sc,st,det in bump:
            n=t.nodes.new('ShaderNodeTexNoise'); n.inputs['Scale'].default_value=sc; n.inputs['Detail'].default_value=det
            co=t.nodes.new('ShaderNodeTexCoord'); t.links.new(co.outputs['Object'],n.inputs['Vector'])
            k=t.nodes.new('ShaderNodeBump'); k.inputs['Strength'].default_value=st; k.inputs['Distance'].default_value=.05
            t.links.new(n.outputs[0],k.inputs['Height'])
            if prev: t.links.new(prev.outputs[0],k.inputs['Normal'])
            prev=k
        t.links.new(prev.outputs[0],b.inputs['Normal'])
    return m
def obj(me,m):
    o=bpy.context.object; o.data.materials.append(m); return o
def rbox(x,y,w,h,z0,z1,m,r=.12,bev=.04,seg=5):
    """rounded box; x,y centre"""
    pts=[]
    for cx,cy,a0 in((w/2-r,h/2-r,0),(-w/2+r,h/2-r,90),(-w/2+r,-h/2+r,180),(w/2-r,-h/2+r,270)):
        for i in range(17):
            a=math.radians(a0+90*i/16); pts.append((cx+r*math.cos(a),cy+r*math.sin(a)))
    n=len(pts); v=[(p[0],p[1],0) for p in pts]+[(p[0],p[1],z1-z0) for p in pts]
    f=[tuple(range(n-1,-1,-1)),tuple(range(n,2*n))]+[(i,(i+1)%n,n+(i+1)%n,n+i) for i in range(n)]
    me=bpy.data.meshes.new('b'); me.from_pydata(v,[],f); me.update(); o=bpy.data.objects.new('b',me); o.location=(x,y,z0); bpy.context.collection.objects.link(o); me.materials.append(m)
    if bev:
        b=o.modifiers.new('b','BEVEL'); b.width=bev; b.segments=seg; b.limit_method='ANGLE'; b.angle_limit=math.radians(50)
    bpy.context.view_layer.objects.active=o
    for p in me.polygons: p.use_smooth=True
    e=o.modifiers.new('w','WEIGHTED_NORMAL'); return o
def area(loc,rot,sx,sy,p,col=(1,1,1),vis=False):
    l=bpy.data.lights.new('l','AREA'); l.shape='RECTANGLE'; l.size=sx; l.size_y=sy; l.energy=p; l.color=col
    o=bpy.data.objects.new('l',l); o.location=loc; o.rotation_euler=[math.radians(a) for a in rot]; bpy.context.collection.objects.link(o); o.visible_camera=vis; return o
def lathe(prof,loc,m,seg=128):
    v=[];f=[]
    for r,z in prof:
        for i in range(seg):
            a=2*math.pi*i/seg; v.append((r*math.cos(a),r*math.sin(a),z))
    for j in range(len(prof)-1):
        for i in range(seg): f.append((j*seg+i,j*seg+(i+1)%seg,(j+1)*seg+(i+1)%seg,(j+1)*seg+i))
    me=bpy.data.meshes.new('l'); me.from_pydata(v,[],f); me.update(); o=bpy.data.objects.new('l',me); o.location=loc; bpy.context.collection.objects.link(o); me.materials.append(m)
    for p in me.polygons: p.use_smooth=True
    return o
def out(p):
    bpy.context.scene.render.filepath=p; bpy.ops.render.render(write_still=True)
