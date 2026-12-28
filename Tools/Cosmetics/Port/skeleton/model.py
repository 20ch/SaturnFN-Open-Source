# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "scipy==1.18.1", "scikit-image==0.26.0", "fast-simplification==0.2.0"]
# ///
"""Model Skeleton in the native bind pose. Coordinates are centimetres, +Y forward."""
import json
import sys
from pathlib import Path

import fast_simplification
import numpy as np
from scipy.interpolate import CubicSpline
from scipy.spatial.transform import Rotation
from skimage.measure import marching_cubes

work = Path(sys.argv[1])
joints, transforms = {}, []
for bone in json.loads((work / 'bones.json').read_text()):
    pose = bone['pose']
    matrix = np.eye(4)
    matrix[:3, :3] = Rotation.from_quat(pose[:4]).as_matrix() * pose[7:]
    matrix[:3, 3] = pose[4:7]
    if bone['parent'] >= 0:
        matrix = transforms[bone['parent']] @ matrix
    joints[bone['name'].lower()] = matrix[:3, 3]
    transforms.append(matrix)

parts = []


def add(bone, vertices, faces, budget=None):
    # Use outward winding here. Reverse once at serialization for UE's left-handed coordinates.
    v, f = np.asarray(vertices, float), np.asarray(faces, np.int32)
    a, b, c = v[f].transpose(1, 0, 2)
    if (np.cross(b - a, c - a) * a).sum() < 0:
        f = f[:, ::-1].copy()
    if budget and len(f) > budget:
        v, f = fast_simplification.simplify(v, f, target_count=budget)
    parts.append((bone, v, f))


def surface(bone, rings):
    rows, sides, _ = rings.shape
    i = np.arange((rows - 1) * sides)
    j = np.where(i % sides == sides - 1, i - sides + 1, i + 1)
    cap = np.arange(1, sides - 1)
    end = rows * sides - 1
    faces = np.vstack([np.c_[i, j, j + sides], np.c_[i, j + sides, i + sides],
                       np.c_[0 * cap, cap + 1, cap], np.c_[end - cap * 0, end - cap - 1, end - cap]])
    add(bone, rings.reshape(-1, 3), faces)


def oval(bone, center, radii, sides=10, steps=7, power=1):
    a = np.linspace(-1.48, 1.48, steps)[:, None]
    b = np.arange(sides) * (2 * np.pi / sides)
    xyz = np.stack([np.cos(a) * np.cos(b), np.cos(a) * np.sin(b), np.sin(a) + b * 0], axis=-1)
    surface(bone, center + radii * np.sign(xyz) * np.abs(xyz) ** power)


def tube(bone, points, radii, sides=8, steps=None, flat=1):
    points = np.asarray(points)
    if steps:
        t = np.linspace(0, len(points) - 1, steps)
        points = CubicSpline(np.arange(len(points)), points)(t)
        radii = np.interp(t, np.arange(len(radii)), radii)
    axis = np.gradient(points, axis=0)
    axis /= np.linalg.norm(axis, axis=1)[:, None]
    # Parallel transport keeps rings stable around the tight curves of the ribs.
    normal = np.eye(3)[np.argmin(abs(axis[0]))]
    frames = []
    for direction in axis:
        normal = normal - direction * (normal @ direction)
        normal /= np.linalg.norm(normal)
        frames.append([normal, np.cross(direction, normal)])
    a = np.arange(sides) * (2 * np.pi / sides)
    rings = np.c_[np.cos(a), flat * np.sin(a)] @ np.array(frames)
    surface(bone, points[:, None] + np.asarray(radii)[:, None, None] * rings)


def shaft(bone, start, end, radius, sides=9):
    t = np.array([-.018, .014, .06, .16, .47, .77, .91, .965, .994, 1.018])
    profile = np.array([.63, 1.54, 1.59, 1.06, .85, .93, 1.21, 1.76, 1.53, .57])
    tube(bone, start + t[:, None] * (end - start), radius * profile, sides)


def union(a, b, blend=.55):
    return np.minimum(a, b) - np.maximum(blend - abs(a - b), 0) ** 2 / (4 * blend)


def carve(a, b, blend=.18):
    return -union(-a, b, blend)


def field(bounds, step):
    x, y, z = np.ogrid[tuple(slice(l, h, step) for l, h in bounds)]
    x = abs(x)

    def mass(cx, cy, cz, rx, ry, rz, n=2):
        return ((abs((x-cx)/rx)**n + abs((y-cy)/ry)**n + abs((z-cz)/rz)**n)**(1/n)-1) * min(rx, ry, rz)

    def sculpt(bone, distance, budget):
        vertices, faces, _, _ = marching_cubes(distance, 0, allow_degenerate=False)
        add(bone, vertices * step + np.array(bounds)[:, 0], faces, budget)
    return x, y, z, mass, sculpt


def skull():
    x, y, z, mass, sculpt = field([(-9, 9), (-11, 13), (143, 170)], .16)
    # Dome, brow ridge, cheek arches, nasal bridge and upper jaw.
    cranium = mass(0, -.75, 159.65, 7.02, 8.65, 7.95, 2.12)
    cranium = union(cranium, mass(0, 4, 157.9, 6.46, 5.3, 5.38, 2.35), 1.5)
    cranium = union(cranium, mass(3.12, 7.0, 159.25 + .16*x, 3.12, 2.03, 1.32), .97)
    cranium = union(cranium, mass(5.12, 5.15, 154.43 + .21*x, 1.86, 3.25, 1.67), .78)
    cranium = union(cranium, mass(5.98, 2.5, 155.33, .86, 3.6, .86), .45)
    cranium = union(cranium, mass(0, 6.42, 153.35, 4.05, 2.96, 2.71, 2.6), 1.18)
    cranium = union(cranium, mass(0, 8.84, 155.9, 1.4, 1.37, 2.74), .53)
    cranium = carve(cranium, mass(3.35, 8.36 - .32*x, 156.88 + .13*x, 2.55, 4.11, 2.16, 2.45), .28)
    cranium = carve(cranium, mass(.32, 9.43, 154.1, .82, 2.6, 1.19), .12)
    cranium = carve(cranium, mass(0, 9.38, 154.9, .68, 1.91, 1.38), .12)
    cranium = carve(cranium, mass(0, 7.1, 149.48, 6, 5, 1.87, 4), .18)
    sculpt('head', cranium, 5400)

    jaw = mass(0, 7.18 - .13*x*x, 147.6 + .05*x*x, 4.23, 1.48, 1.43, 2.6)
    jaw = union(jaw, mass(4.02 + .26*(z-149), 2.22 - .53*(z-151), 150.97, .77, 1.56, 3.64), .52)
    jaw = union(jaw, mass(3.96, 4.18, 148.84, .86, 2.32, 1.02), .58)
    sculpt('head', jaw, 1400)
    for i in range(-6, 6):
        angle = (i + .5) * .238
        for row in [0, 1]:
            oval('head', [3.85*np.sin(angle), 5.46 + 3.46*np.cos(angle) - row*.17, 150.91 - row*1.17],
                 [.443, .49, .64], 9, 6, .53)


def pelvis():
    x, y, z, mass, sculpt = field([(-18, 18), (-14, 13), (81, 108)], .28)
    hips = mass(8.5 + .43*(z-97), -2.9 + .56*(x-9), 97.7, 6.35, 6.46, 6.75)
    hips = carve(hips, mass(7.6, 4.23, 99.2, 6.73, 8.82, 6.62), .6)
    hips = union(hips, mass(0, -5.33, 94, 5.21, 2.55, 6.48), 1.5)
    hips = union(hips, mass(7.51, -.61, 91.48, 3.77, 3.86, 3.62), 1.11)
    hips = union(hips, mass(4.2, 4.5 - .69*x, 87.92 + .18*x, 5.86, 2.7, 4.47), .66)
    hips = carve(hips, mass(4.55, 1, 88.39, 2.63, 6.35, 2.37), .45)
    hips = carve(hips, mass(9.84, .44, 89.88, 2.47, 2.75, 2.53), .35)
    sculpt('pelvis', hips, 3300)


def torso():
    # Individual vertebrae overlap at the native spine and neck joints.
    chain = ['pelvis'] + [f'spine_0{i}' for i in range(1, 6)] + ['neck_01', 'neck_02', 'head']
    for i, (bone, following) in enumerate(zip(chain, chain[1:])):
        a, b = joints[bone], joints[following]
        r = 2.34 - .085*i
        for t in np.arange(0, 1, 1 / round((b[2]-a[2])/2.45)):
            center = a + (b-a)*t + [0, -2.32 if i < 6 else -.54, 0]
            oval(bone, center, [r, r*.86, 1.52], 10, 6, .74)
            tube(bone, [center + v for v in [[0, -1, 0], [0, -2, 0], [0, -4, -.88]]],
                 [1.41, 1.13, .35], 7)
            tube(bone, [center + v for v in [[-r*1.58, -1, .48], [0, -1, 0], [r*1.58, -1, .48]]],
                 [.48, 1.1, .48], 7)
    tube('spine_05', [[0, 7, 136], [0, 9, 133], [0, 10.3, 127], [0, 10.1, 122], [0, 9.74, 119]],
         [1.42, 1.76, 1.08, 1.25, .38], 10, 15, .57)
    for side, s in [('l', 1), ('r', -1)]:
        def mirror(points):
            return np.array(points)*[s, 1, 1]
        tube('clavicle_'+side, mirror([[0, 6.8, 135], [4, 6.6, 135.8], [10, 4.44, 136.13],
                                      [14.87, .58, 136.87], [18, -4.5, 136.59]]),
             [1.26, .85, .71, .95, 1.46], 10, 16)
        oval('clavicle_'+side, [s*12, -7.43, 131], [3.79, .84, 4.52])
        for i, width in enumerate([7.3, 9.82, 12.24, 13.68, 14.72, 15.1, 15.21, 14.9, 14.18, 13.4, 12, 10]):
            z = 137.85 - i*2.08
            drop = min(6.1, 4.2 + .36*i)
            reach = 6.4 + min(i, 4) - max(0, i-5)*.64
            points = [[1.15, -6.72, z], [.53*width, -8.73, z+.36], [.88*width, -6.44, z-1.1],
                      [width, -.87, z-drop*.63], [.86*width, reach*.58, z-drop+.37],
                      [.55*width, reach*.91, z-drop], [1, reach, z-drop+max(0, i-5)*1.95]]
            if i >= 10:
                points = points[:5]
            elif i >= 7:
                points[-1] = [2.8+(i-7)*1.84, reach+.44, z-drop+2.33]
            tube('spine_05', mirror(points),
                 [1, .85, .78, .72, .65, .61, .65][:len(points)], 8, 20 if i < 10 else 13, .82)


def limbs(side, s):
    def key(b):
        return b + '_' + side
    def joint(b):
        return joints[key(b)]
    for a, b, radius in [('upperarm', 'lowerarm', 1.31), ('thigh', 'calf', 1.79), ('calf', 'foot', 1.27)]:
        shaft(key(a), joint(a), joint(b), radius, 12)
    oval(key('upperarm'), joint('upperarm'), [2.69, 2.53, 2.53])
    oval(key('thigh'), joint('thigh') + [s*1.89, 0, -.8], [2.53, 2.44, 2.54])
    oval(key('calf'), joint('calf') + [0, 2.32, 0], [1.85, 1.09, 2.08])
    shaft(key('calf'), joint('calf') + [s*2.72, -1.42, -1.52], joint('foot') + [s*1.64, 0, -.53], .67)
    for sign in [-1, 1]:
        shaft(key('lowerarm'), joint('lowerarm') + [sign*s*.62, sign*.72, 0],
              joint('hand') + [s*sign*.41, sign*1.31, 0], .79)
    oval(key('hand'), joint('hand'), [1.39, 2.53, 1.68])
    for finger in ['thumb', 'index', 'middle', 'ring', 'pinky']:
        phalanges = [finger + '_0' + str(i) for i in range(1, 4)]
        if finger != 'thumb':
            meta = finger + '_metacarpal'
            shaft(key(meta), joint(meta), joint(phalanges[0]), .49, 7)
        for i, bone in enumerate(phalanges):
            start = joint(bone)
            end = joint(phalanges[i+1]) if i < 2 else start + .8 * (start - joint(phalanges[1]))
            shaft(key(bone), start, end, (.54 if finger == 'thumb' else .41) - i*.054, 7)
    heel = joint('foot') + [0, -1.21, -6.18]
    oval(key('foot'), heel, [2.58, 3.68, 2.91])
    oval(key('foot'), joint('foot') + [0, .35, -2.34], [2.2, 2.99, 2.26])
    for i in range(-2, 3):
        toe = joint('ball') + [s*i*1.53, -i*.26, -1.22]
        shaft(key('foot'), heel + [s*i*.75, 1.98, 2.05], toe, .61, 8)
        shaft(key('ball'), toe, toe + [s*i*.29, 4.63-i*.49, -.83], .71-i*.087, 8)


skull()
pelvis()
torso()
limbs('l', 1)
limbs('r', -1)

# Simplify each bone separately so adjacent fingers, teeth and ribs never weld.
for level, ratio in enumerate([1, .56, .28, .135]):
    groups = {'Head': [], 'Body': []}
    for bone, vertices, faces in parts:
        if level:
            vertices, faces = fast_simplification.simplify(vertices, faces, target_count=max(10, int(len(faces)*ratio)))
        group = groups['Head' if bone == 'head' else 'Body']
        group.append([bone, vertices.round(5).tolist(), faces.tolist()])
    (work / f'lod{level}.json').write_text(json.dumps(groups, separators=(',', ':')))
