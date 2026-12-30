"""Builds the rider and the people on the trails: meshes, rig and baked animation clips.

    blender -b --python blender/characters.py            writes public/models/people.glb and blender/people.blend
    blender -b --python blender/characters.py -- --preview=/tmp/shots    also renders a few stills

Blender axes: x right, y forward, z up, metres. The glTF exporter turns that into the game's x right, -z forward, y up.
Each vertex stores a colour region in UV.x (see REGIONS) and an "is an arm" flag in UV.y, so one draw call can wear
any palette and the first-person view can show only the arms.
"""
import math
import os
import sys

import bmesh
import bpy
from mathutils import Matrix, Quaternion, Vector as V

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'public', 'models', 'people.glb')
FPS = 30
REGIONS = ['skin', 'top', 'bottom', 'shoe', 'sole', 'hair', 'dark', 'accent']
SK, TOP, BOT, SHOE, SOLE, HAIR, DARK, ACC = range(8)
X, Y, Z = V((1, 0, 0)), V((0, 1, 0)), V((0, 0, 1))
rad = math.radians

# --- Skeleton -------------------------------------------------------------------------------------------------------

ARM_A = rad(30)
J = {
    'hips': (V((0, 0, 0.95)), V((0, 0, 1.06)), None),
    'spine': (V((0, 0, 1.06)), V((0, -0.005, 1.24)), 'hips'),
    'chest': (V((0, -0.005, 1.24)), V((0, -0.015, 1.49)), 'spine'),
    'neck': (V((0, -0.015, 1.49)), V((0, 0.005, 1.56)), 'chest'),
    'head': (V((0, 0.005, 1.56)), V((0, 0.005, 1.775)), 'neck'),
}
for n, s in (('R', 1), ('L', -1)):
    sh = V((s * 0.182, -0.015, 1.435))
    d = V((s * math.sin(ARM_A), 0, -math.cos(ARM_A)))
    el, wr = sh + d * 0.28, sh + d * 0.535
    J[f'clav.{n}'] = (V((s * 0.03, -0.01, 1.45)), sh, 'chest')
    J[f'uarm.{n}'] = (sh, el, f'clav.{n}')
    J[f'farm.{n}'] = (el, wr, f'uarm.{n}')
    J[f'twist.{n}'] = (sh + d * 0.41, wr, f'farm.{n}')
    J[f'hand.{n}'] = (wr, wr + d * 0.10, f'twist.{n}')
    hip, kn, an = V((s * 0.088, 0, 0.93)), V((s * 0.092, 0.012, 0.50)), V((s * 0.095, -0.012, 0.085))
    ball = V((s * 0.1, 0.115, 0.03))
    J[f'thigh.{n}'] = (hip, kn, 'hips')
    J[f'shin.{n}'] = (kn, an, f'thigh.{n}')
    J[f'foot.{n}'] = (an, ball, f'shin.{n}')
    J[f'toe.{n}'] = (ball, V((s * 0.1, 0.195, 0.03)), f'foot.{n}')
LU, LF, LT = 0.28, 0.255, (J['thigh.R'][1] - J['thigh.R'][0]).length
LS = (J['shin.R'][1] - J['shin.R'][0]).length


def build_rig():
    arm = bpy.data.armatures.new('Rig')
    ob = bpy.data.objects.new('Rig', arm)
    bpy.context.collection.objects.link(ob)
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.mode_set(mode='EDIT')
    for n, (a, b, p) in J.items():
        e = arm.edit_bones.new(n)
        e.head, e.tail = a, b
        if p:
            e.parent = arm.edit_bones[p]
    bpy.ops.object.mode_set(mode='OBJECT')
    for pb in ob.pose.bones:
        pb.rotation_mode = 'QUATERNION'
    return ob


# --- Modelling ------------------------------------------------------------------------------------------------------

def smooth(a, b, v):
    t = min(1, max(0, (v - a) / (b - a)))
    return t * t * (3 - 2 * t)


def loft(rings, n=22, sub=4, side=X):
    """Closed skin through rings (centre, half width, front depth, back depth); width runs along `side`."""
    def cr(p0, p1, p2, p3, t):
        return p1 + (p2 - p0) * 0.5 * t + (p0 * 2.0 - p1 * 5.0 + p2 * 4.0 - p3) * 0.5 * t * t + (p1 * 3.0 - p0 - p2 * 3.0 + p3) * 0.5 * t ** 3
    R = [(V(c), V((w, f, b))) for c, w, f, b in rings]
    fine = []
    for i in range(len(R) - 1):
        a, b, c, d = R[max(0, i - 1)], R[i], R[i + 1], R[min(len(R) - 1, i + 2)]
        for k in range(sub):
            t = k / sub
            fine.append((cr(a[0], b[0], c[0], d[0], t), cr(a[1], b[1], c[1], d[1], t)))
    fine.append(R[-1])
    bm = bmesh.new()
    loops = []
    for i, (c, r) in enumerate(fine):
        t = (fine[min(i + 1, len(fine) - 1)][0] - fine[max(i - 1, 0)][0]).normalized()
        u = (side - t * side.dot(t)).normalized()
        v = t.cross(u)
        if v.dot(Y) < -0.2 or (abs(v.dot(Y)) <= 0.2 and v.dot(Z) < 0):
            v = -v
        ring = []
        for k in range(n):
            q = 2 * math.pi * k / n
            s = math.sin(q)
            ring.append(bm.verts.new(c + u * math.cos(q) * r[0] + v * s * (r[1] if s > 0 else r[2])))
        loops.append(ring)
    for a, b in zip(loops, loops[1:]):
        for k in range(n):
            bm.faces.new((a[k], a[(k + 1) % n], b[(k + 1) % n], b[k]))
    for ring, s in ((loops[0], -1), (loops[-1], 1)):
        bm.faces.new(ring if s > 0 else ring[::-1])
    return bm


def ball(c, r, seg=20):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=seg * 2 // 3, radius=1)
    bmesh.ops.scale(bm, vec=r, verts=bm.verts)
    bmesh.ops.translate(bm, vec=c, verts=bm.verts)
    return bm


def solid(parts, voxel, faces, smooth_n=6):
    """Weld overlapping volumes into one smooth surface of about `faces` triangles."""
    me = bpy.data.meshes.new('part')
    bm = bmesh.new()
    for p in parts:
        t = bpy.data.meshes.new('t')
        bmesh.ops.recalc_face_normals(p, faces=p.faces)
        p.to_mesh(t)
        bm.from_mesh(t)
        p.free()
    bm.to_mesh(me)
    ob = bpy.data.objects.new('part', me)
    bpy.context.collection.objects.link(ob)
    m = ob.modifiers.new('r', 'REMESH')
    m.mode, m.voxel_size = 'VOXEL', voxel
    m = ob.modifiers.new('s', 'SMOOTH')
    m.factor, m.iterations = 0.5, smooth_n
    m = ob.modifiers.new('t', 'TRIANGULATE')
    dg = bpy.context.evaluated_depsgraph_get()
    count = len(ob.evaluated_get(dg).data.polygons)
    if count > faces:
        m = ob.modifiers.new('d', 'DECIMATE')
        m.ratio = faces / count
    dg = bpy.context.evaluated_depsgraph_get()
    res = bmesh.new()
    res.from_mesh(ob.evaluated_get(dg).to_mesh())
    bpy.data.objects.remove(ob)
    return res


# Weight functions return {bone: weight} for a rest-pose point.
def torso_w(p):
    w = {}
    marks = [('hips', 0.97), ('spine', 1.12), ('chest', 1.30), ('neck', 1.505), ('head', 1.58)]
    for i, (n, z) in enumerate(marks):
        lo = smooth(marks[i - 1][1], z, p.z) if i else 1
        hi = smooth(z, marks[i + 1][1], p.z) if i < 4 else 0
        if lo - hi > 0:
            w[n] = lo - hi if i else 1 - hi
    s = 'R' if p.x > 0 else 'L'
    c = 0.65 * smooth(0.06, 0.15, abs(p.x)) * smooth(1.30, 1.42, p.z) * (1 - smooth(1.49, 1.54, p.z))
    if c > 0:
        w = {k: v * (1 - c) for k, v in w.items()}
        w[f'clav.{s}'] = c
    return w


def arm_w(p, s=None):
    s = s or ('R' if p.x > 0 else 'L')
    a = J[f'uarm.{s}'][0]
    d = (J[f'uarm.{s}'][1] - a).normalized()
    t = (p - a).dot(d)
    e, h = smooth(0.225, 0.335, t), smooth(0.505, 0.555, t)
    tw = smooth(0.36, 0.50, t)
    w = {f'uarm.{s}': 1 - e, f'farm.{s}': e * (1 - tw), f'twist.{s}': e * tw * (1 - h), f'hand.{s}': h}
    return w, t, (p - a - d * t).length


def sleeve_w(p):
    w, t, d = arm_w(p)
    k = smooth(-0.045, 0.06, t) * (1 - smooth(0.075, 0.115, d))
    out = {n: v * (1 - k) for n, v in torso_w(p).items()}
    for n, v in w.items():
        out[n] = out.get(n, 0) + v * k
    return out


def leg_w(p):
    r = smooth(-0.022, 0.022, p.x)
    out = {}
    for s, side in (('R', r), ('L', 1 - r)):
        if side <= 0:
            continue
        h = smooth(0.99, 0.86, p.z)
        k = smooth(0.565, 0.44, p.z)
        f = smooth(0.125, 0.07, p.z)
        toe = smooth(0.09, 0.14, p.y) * f
        for n, v in ((f'thigh.{s}', h * (1 - k)), (f'shin.{s}', k * (1 - f)), (f'foot.{s}', f - toe), (f'toe.{s}', toe), ('hips', 1 - h)):
            if v > 0:
                out[n] = out.get(n, 0) + v * side
    return out


head_w = lambda p: {'head': 1}
# Smoothstep works with reversed edges too, which leg_w uses for "below this height".


class Figure:
    def __init__(self, name):
        self.name, self.parts, self.dz = name, [], 0

    def add(self, bm, region, weights, blur=3):
        """`region` is an index or a function of a face."""
        bmesh.ops.translate(bm, vec=(0, 0, self.dz), verts=bm.verts)
        bm.verts.ensure_lookup_table()
        ws = [weights(v.co) for v in bm.verts]
        for _ in range(blur):
            nxt = []
            for v in bm.verts:
                acc = dict(ws[v.index])
                for e in v.link_edges:
                    for k, x in ws[e.other_vert(v).index].items():
                        acc[k] = acc.get(k, 0) + x / len(v.link_edges)
                nxt.append(acc)
            ws = [{k: x / 2 for k, x in a.items()} for a in nxt]
        self.parts.append((bm, region, ws))

    def finish(self, rig):
        verts, faces, uvs, weights = [], [], [], []
        for bm, region, ws in self.parts:
            o = len(verts)
            bm.normal_update()
            for v, w in zip(bm.verts, ws):
                verts.append(v.co.copy())
                top = sorted(w.items(), key=lambda q: -q[1])[:4]
                t = sum(q[1] for q in top)
                weights.append([(k, x / t) for k, x in top])
            for f in bm.faces:
                r = region(f) if callable(region) else region
                faces.append([o + v.index for v in f.verts])
                for v in f.verts:
                    arm = sum(x for k, x in weights[o + v.index] if k.split('.')[0] in ('uarm', 'farm', 'twist', 'hand'))
                    uvs.append((r, arm))
            bm.free()
        me = bpy.data.meshes.new(self.name)
        me.from_pydata(verts, [], faces)
        uv = me.uv_layers.new(name='region')
        for i, q in enumerate(uvs):
            uv.data[i].uv = (q[0], 1 - q[1])  # the exporter flips v
        me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
        ob = bpy.data.objects.new(self.name, me)
        bpy.context.collection.objects.link(ob)
        groups = {n: ob.vertex_groups.new(name=n) for n in J}
        for i, w in enumerate(weights):
            for k, x in w:
                groups[k].add([i], x, 'REPLACE')
        ob.parent = rig
        ob.modifiers.new('Rig', 'ARMATURE').object = rig
        me.materials.append(preview_material())
        print(f'{self.name}: {sum(len(p.vertices) - 2 for p in me.polygons)} triangles')
        return ob


PREVIEW = {}


def preview_material():
    """Only for looking at the model inside Blender; the game applies its own palettes."""
    if 'm' in PREVIEW:
        return PREVIEW['m']
    m = bpy.data.materials.new('People')
    m.use_nodes = True
    t = m.node_tree
    uv, sep, div, ramp = (t.nodes.new(k) for k in ('ShaderNodeUVMap', 'ShaderNodeSeparateXYZ', 'ShaderNodeMath', 'ShaderNodeValToRGB'))
    uv.uv_map = 'region'
    div.operation, div.inputs[1].default_value = 'DIVIDE', 8
    ramp.color_ramp.interpolation = 'CONSTANT'
    cols = [(0.33, 0.15, 0.08), (0.75, 0.68, 0.55), (0.02, 0.03, 0.05), (0.7, 0.7, 0.68), (0.05, 0.05, 0.05), (0.04, 0.02, 0.015), (0.01, 0.01, 0.012), (0.5, 0.06, 0.02)]
    el = ramp.color_ramp.elements
    for i, c in enumerate(cols):
        e = el[i] if i < 2 else el.new((i - 0.25) / 8)
        e.position, e.color = max(0, (i - 0.25) / 8), (*c, 1)
    bsdf = t.nodes['Principled BSDF']
    bsdf.inputs['Roughness'].default_value = 0.7
    t.links.new(uv.outputs[0], sep.inputs[0])
    t.links.new(sep.outputs[0], div.inputs[0])
    t.links.new(div.outputs[0], ramp.inputs[0])
    t.links.new(ramp.outputs[0], bsdf.inputs['Base Color'])
    PREVIEW['m'] = m
    return m


def arm_axis(s, t):
    a = J[f'uarm.{s}'][0]
    return a + (J[f'uarm.{s}'][1] - a).normalized() * t


def head(fig, female=False):
    c = V((0, 0.02, 1.688))
    skull = ball(c, V((0.076, 0.096, 0.104)), 28)
    for v in skull.verts:
        z = v.co.z - c.z
        if z < 0:  # taper to a jaw and bring the chin forward
            k = -z / 0.104
            v.co.x *= 1 - 0.30 * k * k
            v.co.y += 0.014 * k
    jaw = ball(V((0, 0.052, 1.607)), V((0.043, 0.045, 0.030)))
    nose = loft([((0, 0.108, 1.708), 0.008, 0.008, 0.01), ((0, 0.120, 1.685), 0.010, 0.010, 0.012), ((0, 0.130, 1.668), 0.014, 0.010, 0.014), ((0, 0.118, 1.658), 0.011, 0.006, 0.01)], 12)
    brow = loft([((-0.045, 0.098, 1.716), 0.01, 0.006, 0.006), ((0, 0.108, 1.716), 0.01, 0.007, 0.007), ((0.045, 0.098, 1.716), 0.01, 0.006, 0.006)], 10, side=Z)
    lips = ball(V((0, 0.104, 1.628)), V((0.022, 0.012, 0.009)), 12)
    ears = [ball(V((s * 0.077, 0.004, 1.682)), V((0.010, 0.019, 0.030)), 12) for s in (1, -1)]
    k = 0.86 if female else 1
    neck = loft([((0, -0.020, 1.45), 0.085 * k, 0.05, 0.06), ((0, -0.016, 1.51), 0.056 * k, 0.050 * k, 0.054 * k), ((0, -0.006, 1.565), 0.047 * k, 0.045 * k, 0.050 * k), ((0, 0.004, 1.64), 0.047 * k, 0.040, 0.06)])
    fig.add(solid([skull, jaw, nose, brow, lips, neck, *ears], 0.0055, 1900, 4), SK, torso_w, 2)
    for s in (1, -1):
        fig.add(ball(V((s * 0.031, 0.098, 1.695)), V((0.013, 0.012, 0.0075)), 10), DARK, head_w, 0)


def arms(fig, start=0.10, k=1.0):
    for s in ('R', 'L'):
        A = lambda t, w, f, b=None: (arm_axis(s, t), w * k, f * k, (b or f) * k)
        fig.add(solid([loft([A(start, .045, .046), A(.18, .041, .043), A(.245, .036, .037), A(.285, .036, .036, .038), A(.335, .040, .041), A(.40, .036, .038), A(.48, .027, .030), A(.53, .022, .029), A(.56, .022, .031)], 20, 3)], 0.007, 520, 3), SK, lambda p, s=s: arm_w(p, s)[0], 2)


def hand(fig, s, curl, region):
    """Palm faces the thigh, thumb forward. `curl` bends the fingers toward the palm, in radians per joint."""
    sg = 1 if s == 'R' else -1
    d = (J[f'uarm.{s}'][1] - J[f'uarm.{s}'][0]).normalized()
    inn = (V((-sg, 0, 0)) - d * V((-sg, 0, 0)).dot(d)).normalized()
    w = J[f'hand.{s}'][0]
    P = lambda along, fwd, palm: w + d * along + Y * fwd + inn * palm
    parts = [loft([(P(-0.012, 0, 0), .029, .020, .019), (P(.02, .002, 0), .034, .018, .016), (P(.055, .003, .001), .042, .016, .015), (P(.088, .002, .002), .041, .013, .013)], 16, 3, side=Y)]
    for i, (y, l) in enumerate(((.031, .074), (.0105, .082), (-.0105, .077), (-.030, .061))):
        p, a, rings = P(.082, y, .001), 0.0, []
        for j, f in enumerate((0, .45, .32, .23)):
            a += curl * (0.75 if j == 1 else 1) if j else 0
            p = p + (d * math.cos(a) + inn * math.sin(a)) * l * f
            r = .0098 - j * .0008
            rings.append((p.copy(), r, r, r))
        parts.append(loft(rings, 9, 3, side=Y))
    a = curl * 0.5
    parts.append(loft([(P(.012, .022, .006), .013, .013, .013), (P(.045, .046, .012 + .01 * a), .0115, .0115, .0115), (P(.072, .050 - .01 * a, .02 + .018 * a), .0098, .01, .01), (P(.092, .046 - .02 * a, .028 + .03 * a), .008, .008, .008)], 10, 3, side=inn))
    fig.add(solid(parts, 0.0045, 620, 2), region, lambda p: arm_w(p, s)[0], 1)


def cut(rings, top):
    """Drop rings above `top` and end exactly there."""
    keep = [q for q in rings if q[0][2] < top - 0.005]
    i = len(rings) - len(keep)
    if i == 0:
        return keep
    a, b = rings[i - 1], rings[i]
    t = min(1, (top - b[0][2]) / (a[0][2] - b[0][2]))
    mix = lambda p, q: q + (p - q) * t
    return [(tuple(mix(p, q) for p, q in zip(a[0], b[0])), *(mix(p, q) for p, q in zip(a[1:], b[1:])))] + keep


def pelvis(z):
    """Half width, front and back depth of the clothed hips at height z."""
    k = smooth(1.05, 0.90, z)
    return .138 + .028 * k, .099 + .004 * k, .097 + .030 * k


def leg_skin(fig, top, region, k=1.0):
    for s in (1, -1):
        L = lambda x, y, z, w, f, b: ((s * x, y, z), w * k, f * k, b * k)
        rings = [L(.090, .0, .84, .078, .082, .084), L(.091, .006, .72, .070, .078, .074), L(.092, .010, .60, .058, .062, .058), L(.092, .012, .52, .051, .054, .049), L(.093, .008, .45, .049, .050, .052), L(.094, -.004, .36, .052, .046, .064), L(.095, -.010, .27, .045, .040, .055), L(.095, -.012, .17, .034, .033, .037), L(.095, -.012, .10, .033, .035, .037), L(.095, -.010, .06, .033, .036, .040)]
        fig.add(solid([loft(cut(rings, top), 20, 4)], 0.009, 700, 4), region, leg_w, 2)


def shoes(fig, sock=True):
    for s in (1, -1):
        def ring(y, w, up, lo=0.0):
            return ((s * (0.096 + 0.05 * max(0, y) * 0.4), y, (up + lo) / 2), w, (up - lo) / 2, (up - lo) / 2)
        up = loft([ring(-.078, .016, .062, .012), ring(-.066, .030, .094, .008), ring(-.03, .037, .106, .008), ring(.03, .040, .092, .008), ring(.09, .046, .068, .008), ring(.14, .046, .052, .008), ring(.18, .036, .042, .010), ring(.198, .018, .032, .014)], 18, 3)
        fig.add(solid([up], 0.0065, 520, 3), SHOE, leg_w, 1)
        sole = loft([ring(-.084, .020, .026, .003), ring(-.066, .034, .024, 0), ring(.0, .036, .022, 0), ring(.08, .049, .021, 0), ring(.14, .050, .021, 0), ring(.182, .038, .024, .003), ring(.200, .020, .030, .012)], 18, 2)
        fig.add(sole, SOLE, leg_w, 1)
        if sock:
            fig.add(loft([((s * .095, -.012, .07), .038, .040, .042), ((s * .095, -.012, .13), .037, .038, .042), ((s * .095, -.012, .185), .0395, .040, .046), ((s * .095, -.012, .19), .034, .034, .04)], 18, 2), SHOE, leg_w, 1)


def torso(fig, female=False, puff=0.008, hem=0.93, sleeve=0.17, flare=1.0, region=TOP):
    g = puff
    a, b, c = (0.90, 0.86, 0.93) if female else (1, 1, 1)
    hips = 1.05 if female else 1
    r = [
        *(((0, -.002, z), *(v * hips * (flare if z < hem + .02 else 1) + g + .004 for v in pelvis(z))) for z in (hem - .02, hem + .02, hem + .055)),
        ((0, 0, 1.09), .137 * b + g, .098 * b + g, .096 * b + g),
        ((0, -.002, 1.20), .143 * b + g, .104 * a + g, .100 * a + g),
        ((0, -.006, 1.31), .160 * a + g, .114 * c + g + (.012 if female else 0), .108 * a + g),
        ((0, -.012, 1.40), .160 * a + g, .096 * c + g, .100 * a + g),
        ((0, -.016, 1.455), .112 * a + g, .066 + g, .076 + g),
        ((0, -.016, 1.492), .066 * a + g, .056 + g, .062 + g),
    ]
    parts = [loft(r, 28, 4)]
    for s in ('R', 'L'):
        A = lambda t, w, f: (arm_axis(s, t), w * a + g, f * a + g, f * a + g)
        parts.append(ball(arm_axis(s, 0.012), V((.047 * a + g, .053 * a + g, .047 * a + g))))
        parts.append(loft([A(-.03, .036, .046), A(.04, .046, .053), A(.10, .046, .050), A(sleeve, .044 * flare, .047 * flare)], 20, 3))
        k = 1 if s == 'R' else -1
        # Trapezius slope from the neck to the shoulder.
        parts.append(loft([((k * .035, -.024, 1.488), .040, .040 + g, .036 + g), ((k * .10, -.022, 1.452), .040, .034 + g, .032 + g), ((k * .165, -.016, 1.436), .034, .030 + g, .028 + g)], 16, 3, side=Y))
    fig.add(solid(parts, 0.009, 2300, 6), region, sleeve_w, 4)


def bottoms(fig, length, waist, female=False, puff=0.006, flare=1.0, region=BOT):
    h = 1.05 if female else 1
    w = lambda z, y=0: ((0, y, z), pelvis(z)[0] * h, pelvis(z)[1], pelvis(z)[2])
    parts = [loft([w(waist), w(waist - .03), w((waist + .87) / 2, -.002), w(.895, -.004), ((0, -.004, .845), .150 * h, .080, .108), ((0, 0, .82), .11, .05, .07)], 28, 4)]
    for s in (1, -1):
        rows = [(.92, .080, .088, .098), (.84, .080, .085, .092), (.72, .072, .080, .077), (.60, .060, .064, .061), (.52, .053, .056, .052), (.45, .051, .052, .055), (.36, .054, .048, .067), (.27, .047, .042, .058), (.17, .037, .036, .040), (.12, .036, .036, .040)]
        rows = [q for q in rows if q[0] >= length - 0.03]
        n = len(rows)
        parts.append(loft([((s * .091, .006 if q[0] < .8 else 0, max(q[0], length)), *(v * (1 + (flare - 1) * i / max(1, n - 1)) + puff * smooth(.90, .80, q[0]) for v in q[1:])) for i, q in enumerate(rows)], 22, 4))
    fig.add(solid(parts, 0.009, 2200, 5), region, leg_w, 4)


def helmet(fig):
    """Road helmet: three rows of vents sunk into the shell, thicker at the back."""
    bm = bmesh.new()
    nu, nv, c = 60, 22, V((0, 0.008, 1.700))
    region = {}
    grid = []
    for i in range(nv + 1):
        t = i / nv * rad(100)
        row = []
        for k in range(nu):
            q = 2 * math.pi * k / nu
            x, y, z = math.sin(t) * math.sin(q), math.sin(t) * math.cos(q), math.cos(t)
            low = smooth(rad(72), rad(100), t)
            r = V((0.100, 0.136 if y > 0 else 0.146, 0.118))
            p = V((x * r.x, y * r.y, z * r.z))
            p.z += low * (0.018 if y > 0.3 else -0.016 if y < -0.3 else 0)  # raised brow, deeper nape
            row.append(p + c)
        grid.append(row)
    vent = lambda i, k: 2 <= i <= 17 and any(abs(((k + 0.5) / nu * 360 + 180) % 360 - 180 - a) < w or abs(((k + 0.5) / nu * 360) % 360 - 180 - a * 0.8) < w for a, w in ((0, 7), (34, 7), (-34, 7), (66, 6), (-66, 6))) and i % 9 not in (0, 1)
    pole = bm.verts.new(grid[0][0])
    vs = [[pole] * nu] + [[bm.verts.new(p) for p in row] for row in grid[1:]]
    for i in range(nv):
        for k in range(nu):
            q = [vs[i][k], vs[i][(k + 1) % nu], vs[i + 1][(k + 1) % nu], vs[i + 1][k]]
            if i == 0:
                q = q[1:]
            f = bm.faces.new(q[::-1])
            f.material_index = 1 if vent(i, k) else 0
    dark = [f for f in bm.faces if f.material_index]
    ret = bmesh.ops.inset_region(bm, faces=dark, thickness=0.0025, depth=-0.014)
    for f in ret['faces']:
        f.material_index = 1
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    g = bmesh.ops.extrude_edge_only(bm, edges=[e for e in bm.edges if e.is_boundary])
    lip = [v for v in g['geom'] if isinstance(v, bmesh.types.BMVert)]
    for v in lip:
        v.co = c + (v.co - c) * 0.86 + V((0, 0, 0.003))
    fig.add(bm, lambda f: DARK if f.material_index else ACC, head_w, 0)
    # Straps and wrap-around glasses.
    for s in (1, -1):
        fig.add(loft([((s * .086, .035, 1.685), .006, .002, .002), ((s * .076, .040, 1.64), .006, .002, .002), ((s * .035, .055, 1.578), .006, .002, .002), ((0, .058, 1.572), .006, .002, .002)], 6, 3, side=Y), DARK, head_w, 0)
    lens = bmesh.new()
    rows = []
    for z, k in ((1.716, 1.0), (1.698, 1.05), (1.676, 0.99)):
        rows.append([lens.verts.new((0.084 * k * math.sin(a), 0.02 + 0.102 * k * math.cos(a), z - (0.006 * abs(math.sin(a)) if z > 1.7 else -0.012 * abs(math.sin(a))) - (0.0 if abs(a) > 0.12 or z > 1.69 else -0.010))) for a in [rad(-88 + 11 * i) for i in range(17)]])
    for a, b in zip(rows, rows[1:]):
        for k in range(16):
            lens.faces.new((a[k], b[k], b[k + 1], a[k + 1]))
    bmesh.ops.solidify(lens, geom=lens.faces[:], thickness=0.004)
    fig.add(lens, DARK, head_w, 0)


def hair(fig, long):
    cap = ball(V((0, 0.006, 1.703)), V((0.086, 0.106, 0.106)), 32)
    # Keep the volume above a hairline that drops from the brow to the nape.
    for v in cap.verts:
        y = v.co.y - 0.006
        line = 1.742 if y > 0.05 else 1.742 - (0.05 - y) * (0.72 if long else 0.62)
        if v.co.z < line:
            v.co.x *= 0.84
            v.co.y = 0.006 + y * 0.84
            v.co.z = max(v.co.z, 1.62)
    parts = [cap]
    if long:
        parts.append(ball(V((0, -.105, 1.735)), V((.026, .026, .026)), 12))
        parts.append(loft([((0, -.10, 1.735), .018, .018, .018), ((0, -.150, 1.725), .028, .028, .028), ((0, -.172, 1.66), .030, .024, .024), ((0, -.165, 1.58), .022, .018, .018), ((0, -.155, 1.52), .006, .006, .006)], 14, 3))
    fig.add(solid(parts, 0.007, 900 if long else 650, 3), HAIR, head_w, 0)


def model(rig):
    rider, a, b = Figure('Rider'), Figure('WalkerA'), Figure('WalkerB')
    for f in (rider, a, b):
        f.dz = -0.025
    head(rider)
    helmet(rider)
    rider.dz = 0
    torso(rider, puff=0.006, hem=0.945, sleeve=0.17)
    bottoms(rider, 0.625, 0.985, puff=0.005)
    arms(rider)
    leg_skin(rider, 0.655, SK)
    shoes(rider)
    for s in ('R', 'L'):
        hand(rider, s, 0.95, DARK)
    # Contrast chest band.
    band = loft([((0, -.004, 1.285), .172, .127, .121), ((0, -.007, 1.315), .1725, .1275, .1215), ((0, -.008, 1.335), .172, .125, .119)], 28, 2)
    rider.add(band, ACC, torso_w, 3)

    head(a)
    hair(a, False)
    a.dz = 0
    torso(a, puff=0.016, hem=0.89, sleeve=0.20, flare=1.06)
    bottoms(a, 0.55, 0.955, puff=0.014, flare=1.18)
    arms(a, 0.13)
    leg_skin(a, 0.60, SK)
    shoes(a)

    head(b, True)
    hair(b, True)
    b.dz = 0
    torso(b, True, puff=0.006, hem=0.96, sleeve=0.09)
    bottoms(b, 0.15, 0.99, True, puff=0.002)
    arms(b, 0.04, 0.88)
    leg_skin(b, 0.16, SK, 0.95)
    shoes(b, False)
    for f in (a, b):
        for s in ('R', 'L'):
            hand(f, s, 0.32, SK)
    return [f.finish(rig) for f in (rider, a, b)]


# --- Posing ---------------------------------------------------------------------------------------------------------

I3 = Matrix.Identity(3)
Rx = lambda a: Matrix.Rotation(a, 3, 'X')
Ry = lambda a: Matrix.Rotation(a, 3, 'Y')
Rz = lambda a: Matrix.Rotation(a, 3, 'Z')
lean = lambda deg: Rx(-rad(deg))  # positive tips forward


def frame(d, n):
    d = d.normalized()
    n = (n - d * n.dot(d)).normalized()
    return Matrix((d, n, d.cross(n))).transposed()


def turn(d0, n0, d, n):
    return frame(d, n) @ frame(d0, n0).transposed()


class Pose:
    """World-space pose built by forward kinematics with analytic two-bone IK for the limbs."""

    def __init__(self, hip_at, hips, spine, chest, neck, headr):
        self.R, self.P = {'hips': hips}, {'hips': hip_at + hips @ (J['hips'][0] - V((0, 0, 0.93)))}
        for n, r in (('spine', spine), ('chest', chest), ('neck', neck), ('head', headr), ('clav.R', chest), ('clav.L', chest)):
            self.put(n, r)

    def put(self, n, r):
        p = J[n][2]
        self.P[n] = self.P[p] + self.R[p] @ (J[n][0] - J[p][0])
        self.R[n] = r

    def shrug(self, s, fwd=0, up=0):
        k = 1 if s == 'R' else -1
        self.put(f'clav.{s}', self.R['chest'] @ Rz(k * rad(fwd)) @ Ry(-k * rad(up)))

    def _bend(self, root, tip, la, lb, pole):
        d = tip - root
        L = min(d.length, la + lb - 0.004)
        L = max(L, abs(la - lb) + 0.01)
        d.normalize()
        n = (pole - d * pole.dot(d)).normalized()
        x = (la * la - lb * lb + L * L) / (2 * L)
        mid = root + d * x + n * math.sqrt(max(0, la * la - x * x))
        return (mid - root).normalized(), (root + d * L - mid).normalized(), n

    def arm(self, s, wrist, pole, hand):
        self.put(f'uarm.{s}', I3)
        a, b, n = self._bend(self.P[f'uarm.{s}'], wrist, LU, LF, pole)
        self._arm(s, a, b, n, hand)

    def arm_fk(self, s, swing, out, flex, hand_turn=0):
        """Relaxed arm: swing forward, spread sideways, bend the elbow (degrees)."""
        k = 1 if s == 'R' else -1
        base = self.R['chest'] @ Rx(-rad(-swing))
        d = base @ V((k * math.sin(rad(out)), 0, -math.cos(rad(out))))
        f = base @ Y
        fw = (d * math.cos(rad(flex)) + f * math.sin(rad(flex)) - base @ X * k * 0.25 * math.sin(rad(flex))).normalized()
        self.put(f'uarm.{s}', I3)
        self._arm(s, d, fw, -f, None)

    def _arm(self, s, a, b, n, hand):
        d0 = (J[f'uarm.{s}'][1] - J[f'uarm.{s}'][0]).normalized()
        self.put(f'uarm.{s}', turn(d0, -Y, a, n))
        fore = turn(d0, -Y, b, n)
        self.put(f'farm.{s}', fore)
        if hand is None:
            hand = fore
        # Share the wrist's roll with the forearm, as the radius does.
        q = (fore.transposed() @ hand).to_quaternion()
        ax = d0
        t = Quaternion((q.w, *(ax * V((q.x, q.y, q.z)).dot(ax)))).normalized()
        self.put(f'twist.{s}', fore @ Quaternion().slerp(t, 0.6).to_matrix())
        self.put(f'hand.{s}', hand)

    def leg(self, s, ankle, pole, foot, toe=None):
        self.put(f'thigh.{s}', I3)
        a, b, n = self._bend(self.P[f'thigh.{s}'], ankle, LT, LS, pole)
        for bone, d in (('thigh', a), ('shin', b)):
            h, t, _ = J[f'{bone}.{s}']
            self.put(f'{bone}.{s}', turn((t - h).normalized(), Y, d, n))
        self.put(f'foot.{s}', foot)
        self.put(f'toe.{s}', toe or foot)


def key(rig, pose, f):
    rest = {n: rig.data.bones[n].matrix_local for n in J}
    world = {n: Matrix.Translation(pose.P[n]) @ (pose.R[n] @ rest[n].to_3x3()).to_4x4() for n in J}
    for n in J:
        p = J[n][2]
        base = world[p] @ rest[p].inverted() @ rest[n] if p else rest[n]
        m = base.inverted() @ world[n]
        pb = rig.pose.bones[n]
        q = m.to_quaternion()
        if f and q.dot(pb.rotation_quaternion) < 0:
            q.negate()
        pb.rotation_quaternion = q
        pb.keyframe_insert('rotation_quaternion', frame=f)
        if not p:
            pb.location = m.to_translation()
            pb.keyframe_insert('location', frame=f)


def clip(rig, name, frames, fn):
    act = bpy.data.actions.new(name)
    act.use_fake_user = True
    rig.animation_data_create().action = act
    for f in range(frames + 1):
        key(rig, fn(f / frames), f)
    for fc in act.fcurves:
        for k in fc.keyframe_points:
            k.interpolation = 'LINEAR'
    return act


# Bike contact points, copied from src/rider.ts (game x, y, z -> Blender x, -z, y).
BB = V((0, -0.06, 0.29))
CRANK, PEDAL_X = 0.17, 0.12
GRIP = V((0.265, 0.478, 0.986))
WRIST = V((0.012, -0.082, 0.040))
SEAT = V((0, -0.225, 1.062))
SIDES = (('R', 1), ('L', -1))
TAU = 2 * math.pi


def blend(keys, u):
    """Cosine-eased interpolation through (time, tuple) keys."""
    for (a, p), (b, q) in zip(keys, keys[1:]):
        if u <= b:
            t = 0.5 - 0.5 * math.cos(math.pi * (u - a) / (b - a))
            return [x + (y - x) * t for x, y in zip(p, q)]
    return list(keys[-1][1])


def on_bike(hip, tors, look, phase, roll=0.0, yaw=0.0, elbow=0.55, ankle_amp=1.0, feet=True):
    """`tors` is the lean of the chest from upright; the back curves up to it."""
    r = Ry(roll)
    chest = lean(tors + 6) @ Ry(roll * 0.4) @ Rz(-yaw * 0.6)
    p = Pose(hip, lean(tors * 0.66) @ r @ Rz(yaw), lean(tors * 0.94) @ Ry(roll * 0.7), chest, lean(tors * 0.42), lean(look))
    for s, k in SIDES:
        p.shrug(s, 9, 3)
        grip_hand = turn_hand(k)
        p.arm(s, V((k * GRIP.x + k * WRIST.x, GRIP.y + WRIST.y, GRIP.z + WRIST.z)), V((k * elbow, -0.35, -0.75)), grip_hand)
        if feet:
            a = phase + (math.pi if s == 'L' else 0)
            pedal(p, s, k, a, ankle_amp)
    return p


def turn_hand(k):
    """Fist closed over the grip: knuckles up and forward, thumb inboard."""
    d0 = (J['hand.R' if k > 0 else 'hand.L'][1] - J['hand.R' if k > 0 else 'hand.L'][0]).normalized()
    return turn(d0, Y, V((-k * 0.10, 0.93, -0.36)), V((-k, -0.12, 0.05)))


def pedal(p, s, k, a, amp=1.0):
    at = V((k * PEDAL_X, BB.y + math.cos(a) * CRANK, BB.z + math.sin(a) * CRANK + 0.010))
    # Heel drops as the pedal is driven forward and down, then lifts through the back of the stroke.
    toe_down = 14 - amp * 11 * math.cos(a - 0.6)
    foot = lean(toe_down) @ Rz(-k * rad(4))
    rest_ball = V((k * 0.1, 0.105, 0))
    ankle = at + foot @ (J[f'foot.{s}'][0] - rest_ball)
    p.leg(s, ankle, V((k * 0.10, 1, 0.12)), foot)


def pedal_clip(u):
    # Right pedal height sin(a), forward cos(a). The game plays this clip in reverse: pedals go over the top and down
    # the front. The body tips toward the leg that is pushing.
    a = u * TAU
    s = math.cos(a + 0.2)
    hip = SEAT + V((0.006 * s, 0, 0.003 * math.cos(2 * a)))
    return on_bike(hip, 45 + 0.6 * math.cos(2 * a), 4, a, roll=rad(2.2) * s, yaw=rad(1.6) * s)


def sprint_clip(u):
    a = u * TAU
    s = math.cos(a + 0.2)
    hip = V((0.030 * s, 0.015 + 0.012 * math.cos(2 * a), 1.082 + 0.016 * math.cos(2 * a + 0.7)))
    return on_bike(hip, 56 + 2 * math.cos(2 * a), 0, a, roll=rad(6) * s, yaw=rad(4) * s, elbow=0.95, ankle_amp=1.3)


def brake_clip(u):
    a = u * TAU
    return on_bike(V((0, -0.31, 1.055)), 49, -2, a, elbow=0.8)


def hop_clip(u):
    # hip y, hip z, torso, look; pedals held level
    y, z, t, l = blend([(0, (-0.225, 1.062, 45, 4)), (0.14, (-0.03, 1.17, 36, 4)), (0.42, (-0.13, 1.045, 56, 2)), (0.66, (-0.05, 1.03, 58, -2)), (1, (-0.225, 1.062, 45, 4))], u)
    return on_bike(V((0, y, z)), t, l, 0, elbow=0.9, ankle_amp=0)


IDLE_LEAN = rad(11)  # the bike tips left onto the rider's foot; src/rider.ts uses the same number


def idle_clip(u):
    b = math.sin(u * TAU * 2)
    turnh = blend([(0, (0,)), (0.2, (0,)), (0.32, (26,)), (0.48, (26,)), (0.6, (-20,)), (0.74, (-20,)), (0.88, (0,)), (1, (0,))], u)[0]
    hip = V((-0.062, -0.06, 1.012 + 0.002 * b))
    p = on_bike(hip, 24 + 0.8 * b, 2, 0, roll=IDLE_LEAN * 0.45, elbow=0.5, feet=False)
    p.put('neck', lean(12) @ Ry(IDLE_LEAN * 0.8) @ Rz(rad(turnh * 0.4)))
    p.put('head', Ry(IDLE_LEAN) @ Rz(rad(turnh)) @ lean(4))
    pedal(p, 'R', 1, 0.55, 0)
    up = Ry(IDLE_LEAN)  # ground tilted into bike space
    foot = up @ Rz(rad(12)) @ lean(20)
    ground = up @ V((-0.34, -0.02, 0.0))
    p.leg('L', ground + foot @ (J['foot.L'][0] - V((-0.1, 0.105, 0))), V((-0.35, 1, 0)), foot, up @ Rz(rad(12)))
    return p


def stand_clip(u, wave=False):
    b = math.sin(u * TAU * 2)
    look = blend([(0, (0,)), (0.15, (0,)), (0.3, (30,)), (0.5, (30,)), (0.65, (-18,)), (0.85, (-18,)), (1, (0,))], u)[0] * (0 if wave else 1)
    shift = Ry(rad(3))
    p = Pose(V((0.028, 0, 0.918 + 0.001 * b)), shift, lean(1.5), lean(2 + 0.5 * b) @ Ry(rad(-2)), lean(3) @ Rz(rad(look * 0.4)), Rz(rad(look)) @ lean(2))
    for s, k in SIDES:
        foot = Rz(-k * rad(9 if s == 'R' else 16))
        p.leg(s, V((0.03 + k * 0.085, -0.02 if s == 'R' else 0.05, 0.085)), V((k * 0.12, 1, 0)), foot)
        if wave and s == 'R':
            up = math.sin(math.pi * min(1, max(0, u))) ** 0.45
            side = math.sin(u * TAU * 3) * 0.10 * up
            p.shrug(s, 0, 8 * up)
            sh = p.P['uarm.R'] if 'uarm.R' in p.P else p.P['clav.R'] + p.R['clav.R'] @ (J['uarm.R'][0] - J['clav.R'][0])
            low, high = sh + V((0.10, 0.02, -0.51)), sh + V((0.20 + side, 0.16, 0.30))
            palm = turn((J['hand.R'][1] - J['hand.R'][0]).normalized(), Y, V((0.12 + side * 2, 0.1, 1)), V((-1, 0.15, 0)))
            rest = turn((J['hand.R'][1] - J['hand.R'][0]).normalized(), Y, V((0.1, 0.1, -1)), Y)
            mid = sh + V((0.34, 0.26, -0.15))
            wrist = low * (1 - up) ** 2 + mid * 2 * up * (1 - up) + high * up ** 2
            p.arm(s, wrist, V((0.7, -0.35, -0.6)), rest.to_quaternion().slerp(palm.to_quaternion(), up).to_matrix())
        else:
            p.arm_fk(s, 2 + b * 0.5, 8, 14)
    return p


def gait(u, run):
    st = 0.36 if run else 0.62
    travel = JOG_STRIDE * st if run else WALK_STRIDE * st
    a = u * TAU
    bob = (0.030 * math.cos(2 * a - 2.6 * 1) if run else -0.016 * math.cos(2 * a - 0.35))
    hip_z = (0.885 if run else 0.912) + bob
    fwd = 9 if run else 2
    sw = math.cos(a)  # +1 when the right heel strikes
    tw = 9 if run else 7
    pel = Rz(rad(tw * 0.8) * sw) @ Ry(rad(3.5) * math.sin(a) * (1 if run else 0.8))
    p = Pose(V((0.016 * math.sin(a) * (0.6 if run else 1), 0, hip_z)), lean(fwd * 0.6) @ pel, lean(fwd) @ Rz(0), lean(fwd) @ Rz(-rad(tw) * sw), lean(fwd * 0.6), lean(1))
    for s, k in SIDES:
        v = (u + (0 if s == 'R' else 0.5)) % 1
        ankle, pitch = foot_path(v, st, travel, run)
        x = k * (0.055 if run else 0.075)
        foot = lean(pitch) @ Rz(-k * rad(5))
        toe = lean(min(pitch, 0 if v < st else pitch)) if pitch > 0 and v < st else foot
        p.leg(s, V((x, ankle[0], ankle[1])), V((k * 0.06, 1, 0)), foot, toe)
        c = math.cos(TAU * v + (0.25 if run else 0.2))
        if run:
            p.arm_fk(s, -34 * c + -8, 12, 92 - 14 * c)
        else:
            p.arm_fk(s, -20 * c, 9, 20 - 11 * c)
    return p


WALK_STRIDE, JOG_STRIDE = 1.28, 2.05


def foot_path(v, st, travel, run):
    """Ankle (y, z) and foot pitch (degrees, toe-down positive) through one stride."""
    an, heel, bl = (0.0, 0.085), (-0.055, 0.0), (0.118, 0.0)

    def pivoted(y, pitch):
        h = heel if pitch < 0 else bl
        r = rad(-pitch)
        dy, dz = an[0] - h[0], an[1] - h[1]
        return (y + h[0] + dy * math.cos(r) - dz * math.sin(r), h[1] + dy * math.sin(r) + dz * math.cos(r))

    strike, off = (-6, 48) if run else (-17, 36)

    def stance(t):
        y = travel * (0.5 - t) - (0.02 if run else 0.0)
        pitch = strike * (1 - smooth(0, 0.18, t)) + off * smooth(0.55, 1.05, t)
        return pivoted(y, pitch), pitch
    if v < st:
        return stance(v / st)
    t = (v - st) / (1 - st)
    (p0, a0), (p1, a1) = stance(1), stance(0)
    # Hermite path leaves and lands with the ground's speed so the feet never skate.
    m = -travel / st * (1 - st)
    h = (2 * t ** 3 - 3 * t * t + 1, t ** 3 - 2 * t * t + t, -2 * t ** 3 + 3 * t * t, t ** 3 - t * t)
    y = h[0] * p0[0] + h[1] * m * 0.6 + h[2] * p1[0] + h[3] * m * 0.6
    lift = (0.27 if run else 0.085) * math.sin(math.pi * min(1, t * 1.02)) ** 1.3 * (1 - 0.45 * t)
    z = p0[1] + (p1[1] - p0[1]) * smooth(0, 1, t) + lift
    pitch = blend([(0, (a0,)), (0.28, (62 if run else 44,)), (0.8, (a1 - 3,)), (1, (a1,))], t)[0]
    return (y, z), pitch


# --- Build ----------------------------------------------------------------------------------------------------------

def preview(folder, rig, obs):
    """Stills for checking the poses; not used by the game."""
    os.makedirs(folder, exist_ok=True)
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    sc.cycles.samples, sc.cycles.use_denoising = 10, False
    sc.render.resolution_x, sc.render.resolution_y = 420, 480
    sc.world = bpy.data.worlds.new('w')
    sc.world.use_nodes = True
    sc.world.node_tree.nodes['Background'].inputs[0].default_value = (0.75, 0.8, 0.9, 1)
    sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN'))
    sun.data.energy, sun.rotation_euler = 3, (0.7, 0.3, 0.6)
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    cam.data.type = 'ORTHO'
    for o in (sun, cam):
        bpy.context.collection.objects.link(o)
    sc.camera = cam
    shots = [
        ('rest_f', 0, None, 0, (0, 3, 0.92), 2.0), ('rest_b', 1, None, 0, (2, 2.4, 0.92), 2.0), ('rest_c', 2, None, 0, (2, 2.4, 0.92), 2.0),
        ('pedal', 0, 'Pedal', 0.75, (3, 0, 0.92), 1.9), ('pedal_b', 0, 'Pedal', 0.1, (-1.8, -2.4, 1.5), 1.9), ('sprint', 0, 'Sprint', 0.2, (3, 0.6, 1.0), 1.9),
        ('idle', 0, 'Idle', 0.4, (-1.5, 2.6, 1.1), 2.0), ('hop', 0, 'Hop', 0.42, (3, 0, 0.92), 1.9),
        ('walk0', 1, 'Walk', 0.02, (3, 0, 0.92), 2.0), ('walk1', 1, 'Walk', 0.3, (3, 0, 0.92), 2.0), ('jog0', 2, 'Jog', 0.05, (3, 0, 0.92), 2.0), ('jog1', 2, 'Jog', 0.4, (3, 0.8, 0.92), 2.0),
        ('stand', 1, 'Stand', 0.4, (1.5, 2.6, 1.1), 2.0), ('wave', 2, 'Wave', 0.5, (0.6, 2.6, 1.1), 2.1),
        ('face', 0, None, 0, (0.7, 1.4, 1.75), 0.5), ('face_b', 2, None, 0, (0.7, 1.4, 1.75), 0.55), ('hand', 0, 'Pedal', 0, (0.5, 1.6, 1.5), 0.75),
    ]
    only = os.environ.get('ONLY')
    for name, who, act, u, eye, scale in shots:
        if only and name not in only.split(','):
            continue
        for i, o in enumerate(obs):
            o.hide_render = i != who
        if act:
            a = bpy.data.actions[act]
            rig.animation_data.action = a
            sc.frame_set(round(u * a.frame_range[1]))
        else:
            rig.animation_data.action = None
            for pb in rig.pose.bones:
                pb.matrix_basis = Matrix()
        target = V((0, 0, 0.92)) if scale > 1 else V((0, 0.02, 1.68)) if 'face' in name else V((0, 0.35, 1.1))
        e = V(eye)
        if scale > 1:
            e.z = max(e.z, target.z)
        cam.location = e
        cam.rotation_euler = (target - e).to_track_quat('-Z', 'Y').to_euler()
        cam.data.ortho_scale = scale
        sc.render.filepath = os.path.join(folder, name + '.png')
        bpy.ops.render.render(write_still=True)


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.fps = FPS
    rig = build_rig()
    obs = model(rig)
    for name, frames, fn in (
        ('Pedal', 32, pedal_clip), ('Sprint', 32, sprint_clip), ('Brake', 24, brake_clip), ('Hop', 24, hop_clip), ('Idle', 180, idle_clip),
        ('Stand', 210, stand_clip), ('Wave', 60, lambda u: stand_clip(u, True)),
        ('Walk', 32, lambda u: gait(u, False)), ('Jog', 24, lambda u: gait(u, True)),
    ):
        clip(rig, name, frames, fn)
    folder = next((a.split('=', 1)[1] for a in sys.argv if a.startswith('--preview=')), None)
    if folder:
        preview(folder, rig, obs)
        return
    rig.animation_data.action = bpy.data.actions['Pedal']
    sc.frame_end = 32
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(HERE, 'people.blend'), compress=True)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=os.path.abspath(OUT), export_format='GLB', export_materials='NONE', export_animations=True,
        export_animation_mode='ACTIONS', export_force_sampling=True, export_optimize_animation_size=True,
        export_yup=True, export_skins=True, export_def_bones=False,
    )
    print('Wrote', os.path.abspath(OUT), os.path.getsize(OUT) // 1024, 'kB')


main()
