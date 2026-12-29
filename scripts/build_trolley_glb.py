#!/usr/bin/env python3
"""Build the Open Brookline Green Line articulated trolley GLB.

Run with Blender in background mode:
  Blender --background --factory-startup --python scripts/build_trolley_glb.py

The model is authored in runtime coordinates (X east/right, Y up, Z forward),
converted to Blender coordinates with to_blender(), and exported with Y-up so
Three.js receives the exact runtime contract. The procedural fallback is only
used when Blender cannot initialize a Metal device in a headless environment.
"""
from __future__ import annotations

import json
import math
import struct
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT_PATH = ROOT / "public" / "models" / "blender" / "trolley.glb"


def to_blender(x: float, y: float, z: float) -> tuple[float, float, float]:
    return (x, -z, y)


def srgb_to_linear(value: int) -> float:
    c = value / 255.0
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_rgb(value: int) -> tuple[float, float, float]:
    return (srgb_to_linear((value >> 16) & 255), srgb_to_linear((value >> 8) & 255), srgb_to_linear(value & 255))


SILVER = hex_rgb(0xC3C8CA)
GREEN = hex_rgb(0x00843D)
GLASS = hex_rgb(0x14232C)
ROOF = hex_rgb(0x8F979A)
EQUIP = hex_rgb(0x747C80)
DARK = hex_rgb(0x1B1D1E)
DOOR = hex_rgb(0x2A3A42)
SEAM = hex_rgb(0xD5D9DA)
SKIRT = hex_rgb(0x2B2F31)
WIND = hex_rgb(0x0F1B22)
BELLOWS_A = hex_rgb(0x26292B)
BELLOWS_B = hex_rgb(0x34383A)
PANTO = hex_rgb(0x33383A)
AMBER = hex_rgb(0xF0A21A)
RED = hex_rgb(0x8E1712)
LAMP = hex_rgb(0xF2E8C8)

# Authoring primitives: each primitive is (vertices, faces, linear_rgb, glow, smooth).
# Vertices are runtime coordinates; the Blender builder converts them.
RUNTIME_PARTS: dict[str, list[tuple[list[tuple[float, float, float]], list[tuple[int, ...]], tuple[float, float, float], float, bool]]] = {
    "Section": [],
    "Joint": [],
}


def add_box(target: str, x: float, y: float, z: float, w: float, h: float, d: float,
            color: tuple[float, float, float], glow: float = 0.0) -> None:
    hx, hy, hz = w * 0.5, h * 0.5, d * 0.5
    verts = [
        (x - hx, y - hy, z - hz), (x + hx, y - hy, z - hz),
        (x + hx, y + hy, z - hz), (x - hx, y + hy, z - hz),
        (x - hx, y - hy, z + hz), (x + hx, y - hy, z + hz),
        (x + hx, y + hy, z + hz), (x - hx, y + hy, z + hz),
    ]
    faces = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    RUNTIME_PARTS[target].append((verts, faces, color, glow, False))


def add_prism(target: str, polygon_xz: list[tuple[float, float]], y0: float, y1: float,
              color: tuple[float, float, float], glow: float = 0.0) -> None:
    n = len(polygon_xz)
    verts = [(x, y0, z) for x, z in polygon_xz] + [(x, y1, z) for x, z in polygon_xz]
    faces = [tuple(reversed(range(n))), tuple(range(n, 2 * n))]
    for i in range(n):
        j = (i + 1) % n
        faces.append((i, j, n + j, n + i))
    RUNTIME_PARTS[target].append((verts, faces, color, glow, False))


def add_prism_xy(target: str, polygon_xy: list[tuple[float, float]], z0: float, z1: float,
                 color: tuple[float, float, float], glow: float = 0.0) -> None:
    n = len(polygon_xy)
    verts = [(x, y, z0) for x, y in polygon_xy] + [(x, y, z1) for x, y in polygon_xy]
    faces = [tuple(reversed(range(n))), tuple(range(n, 2 * n))]
    for i in range(n):
        j = (i + 1) % n
        faces.append((i, j, n + j, n + i))
    RUNTIME_PARTS[target].append((verts, faces, color, glow, False))


def add_prism_yz(target: str, polygon_yz: list[tuple[float, float]], x0: float, x1: float,
                 color: tuple[float, float, float], glow: float = 0.0) -> None:
    n = len(polygon_yz)
    verts = [(x0, y, z) for y, z in polygon_yz] + [(x1, y, z) for y, z in polygon_yz]
    faces = [tuple(reversed(range(n))), tuple(range(n, 2 * n))]
    for i in range(n):
        j = (i + 1) % n
        faces.append((i, j, n + j, n + i))
    RUNTIME_PARTS[target].append((verts, faces, color, glow, False))


def add_cylinder_x(target: str, x: float, y: float, z: float, radius: float, width: float,
                   segments: int, color: tuple[float, float, float], glow: float = 0.0) -> None:
    verts = []
    for side in (-0.5, 0.5):
        for i in range(segments):
            a = 2.0 * math.pi * i / segments
            verts.append((x + side * width, y + math.cos(a) * radius, z + math.sin(a) * radius))
    faces = []
    for i in range(segments):
        j = (i + 1) % segments
        faces.append((i, j, segments + j, segments + i))
    faces.append(tuple(range(segments - 1, -1, -1)))
    faces.append(tuple(range(segments, segments * 2)))
    RUNTIME_PARTS[target].append((verts, faces, color, glow, False))


def add_cylinder_y(target: str, x: float, y: float, z: float, radius: float, height: float,
                   segments: int, color: tuple[float, float, float], glow: float = 0.0) -> None:
    verts = []
    for side in (-0.5, 0.5):
        for i in range(segments):
            a = 2.0 * math.pi * i / segments
            verts.append((x + math.cos(a) * radius, y + side * height, z + math.sin(a) * radius))
    faces = []
    for i in range(segments):
        j = (i + 1) % segments
        faces.append((i, j, segments + j, segments + i))
    faces.append(tuple(range(segments - 1, -1, -1)))
    faces.append(tuple(range(segments, segments * 2)))
    RUNTIME_PARTS[target].append((verts, faces, color, glow, False))


def add_cylinder_z(target: str, x: float, y: float, z: float, radius: float, depth: float,
                   segments: int, color: tuple[float, float, float], glow: float = 0.0) -> None:
    verts = []
    for side in (-0.5, 0.5):
        for i in range(segments):
            a = 2.0 * math.pi * i / segments
            verts.append((x + math.cos(a) * radius, y + math.sin(a) * radius, z + side * depth))
    faces = []
    for i in range(segments):
        j = (i + 1) % segments
        faces.append((i, j, segments + j, segments + i))
    faces.append(tuple(range(segments - 1, -1, -1)))
    faces.append(tuple(range(segments, segments * 2)))
    RUNTIME_PARTS[target].append((verts, faces, color, glow, False))


def add_bar(target: str, a: tuple[float, float, float], b: tuple[float, float, float], thickness: float,
            color: tuple[float, float, float], glow: float = 0.0) -> None:
    ax, ay, az = a
    bx, by, bz = b
    dx, dy, dz = bx - ax, by - ay, bz - az
    length = math.sqrt(dx * dx + dy * dy + dz * dz)
    if length < 1e-8:
        return
    # A box oriented with its local long axis along a->b.
    ux, uy, uz = dx / length, dy / length, dz / length
    ref = (0.0, 1.0, 0.0) if abs(uy) < 0.92 else (1.0, 0.0, 0.0)
    sx, sy, sz = (uy * ref[2] - uz * ref[1], uz * ref[0] - ux * ref[2], ux * ref[1] - uy * ref[0])
    sl = math.sqrt(sx * sx + sy * sy + sz * sz) or 1.0
    sx, sy, sz = sx / sl, sy / sl, sz / sl
    tx, ty, tz = uy * sz - uz * sy, uz * sx - ux * sz, ux * sy - uy * sx
    half = thickness * 0.5
    verts = []
    for along in (0.0, length):
        for sign_s, sign_t in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
            verts.append((
                ax + ux * along + sx * half * sign_s + tx * half * sign_t,
                ay + uy * along + sy * half * sign_s + ty * half * sign_t,
                az + uz * along + sz * half * sign_s + tz * half * sign_t,
            ))
    faces = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    RUNTIME_PARTS[target].append((verts, faces, color, glow, False))


def add_panel(target: str, corners: list[tuple[float, float, float]], color: tuple[float, float, float],
              glow: float = 0.0) -> None:
    RUNTIME_PARTS[target].append((corners, [(0, 1, 2, 3)], color, glow, False))


def add_smooth_panel(target: str, corners: list[tuple[float, float, float]], color: tuple[float, float, float],
                     glow: float = 0.0) -> None:
    RUNTIME_PARTS[target].append((corners, [(0, 1, 2, 3)], color, glow, True))


def build_runtime_parts() -> None:
    # Section: one articulated half-car. +Z points toward its cab.
    add_box("Section", 0.0, 0.825, 5.55, 2.28, 0.95, 10.30, SILVER)
    add_box("Section", 0.0, 1.27, 5.55, 2.30, 0.30, 10.30, GREEN)
    add_box("Section", 0.0, 1.945, 5.50, 2.24, 1.05, 10.20, GLASS, 1.0)
    add_box("Section", 0.0, 2.67, 5.55, 2.28, 0.40, 10.30, SILVER)
    add_box("Section", 0.0, 2.545, 5.55, 2.30, 0.09, 10.30, GREEN)
    add_box("Section", 0.0, 0.245, 5.65, 2.10, 0.25, 9.70, SKIRT)
    add_box("Section", 0.0, 2.96, 5.55, 2.05, 0.18, 10.30, ROOF)

    # Curved roofline: low-profile side arcs and chamfered equipment pods.  The
    # profile runs right-to-left over the crown with outward-facing winding.
    roof_profile = [(-0.90, 2.90), (-0.98, 2.98), (-0.72, 3.12), (0.0, 3.22), (0.72, 3.12), (0.98, 2.98), (0.90, 2.90)]
    n_roof = len(roof_profile)
    roof_verts = [(x, y, 1.0) for x, y in roof_profile] + [(x, y, 9.8) for x, y in roof_profile]
    # Keep the end caps flat and separate from the smooth curved shell so the
    # end-cap normals do not bleed into the roof profile.
    RUNTIME_PARTS["Section"].append((
        [(x, y, 1.0) for x, y in roof_profile],
        [tuple(range(n_roof))], ROOF, 0.0, False,
    ))
    RUNTIME_PARTS["Section"].append((
        [(x, y, 9.8) for x, y in roof_profile],
        [tuple(reversed(range(n_roof)))], ROOF, 0.0, False,
    ))
    roof_faces = []
    for i in range(n_roof):
        j = (i + 1) % n_roof
        roof_faces.append((i, n_roof + i, n_roof + j, j))
    RUNTIME_PARTS["Section"].append((roof_verts, roof_faces, ROOF, 0.0, True))
    for z in (3.5, 6.0, 8.4):
        add_box("Section", 0.0, 3.28, z, 1.32, 0.22, 1.72, EQUIP)
        add_box("Section", 0.0, 3.40, z, 1.04, 0.08, 1.38, ROOF)
        for dx in (-0.45, 0.0, 0.45):
            add_box("Section", dx, 3.445, z, 0.16, 0.025, 1.04, DARK)
        for dz in (-0.46, 0.46):
            add_box("Section", 0.0, 3.27, z + dz, 1.42, 0.12, 0.12, DARK)

    # Type 8/9 cab nose: smooth taper to 1.90 m width, raked windshield, chamfers.
    nose_stations = [
        (10.70, 1.14, 0.35, 2.87),
        (10.84, 1.08, 0.35, 2.74),
        (10.98, 0.99, 0.37, 2.38),
        (11.10, 0.95, 0.42, 1.45),
    ]
    nose_polys = []
    for z, half_w, low_y, high_y in nose_stations:
        nose_polys.append([(-half_w, low_y), (half_w, low_y), (half_w, high_y), (half_w * 0.78, high_y + 0.16), (-half_w * 0.78, high_y + 0.16), (-half_w, high_y)])
    nose_verts = []
    for station, polygon in zip(nose_stations, nose_polys):
        nose_verts.extend((x, y, station[0]) for x, y in polygon)
    nose_ring = len(nose_polys[0])
    nose_faces = []
    for i in range(len(nose_polys) - 1):
        for j in range(nose_ring):
            k = (j + 1) % nose_ring
            nose_faces.append((i * nose_ring + j, i * nose_ring + k, (i + 1) * nose_ring + k, (i + 1) * nose_ring + j))
    RUNTIME_PARTS["Section"].append((nose_verts, nose_faces, SILVER, 0.0, True))
    front = nose_polys[-1]
    center = (0.0, 1.62, 11.10)
    for j in range(len(front)):
        k = (j + 1) % len(front)
        RUNTIME_PARTS["Section"].append((
            [center, (front[j][0], front[j][1], 11.10), (front[k][0], front[k][1], 11.10)],
            [(0, 1, 2)], SILVER, 0.0, False,
        ))
    add_box("Section", 0.0, 1.27, 11.115, 1.90, 0.27, 0.035, GREEN)

    # Raked windshield with surround and wiper.  The nose loft is convex: its
    # frontmost Z over this span runs from 11.10 at y=1.47 to 10.86 at y=2.843.
    # Keep the glazing and trim just ahead of that surface at every height.
    add_panel("Section", [(-0.83, 1.47, 11.116), (0.83, 1.47, 11.116), (0.77, 2.26, 11.032), (-0.77, 2.26, 11.032)], WIND, 0.35)
    add_bar("Section", (-0.90, 1.42, 11.122), (-0.83, 2.30, 11.032), 0.045, DARK)
    add_bar("Section", (0.90, 1.42, 11.122), (0.83, 2.30, 11.032), 0.045, DARK)
    add_bar("Section", (-0.90, 2.31, 11.022), (0.90, 2.31, 11.022), 0.045, DARK)
    add_bar("Section", (-0.90, 1.42, 11.122), (0.90, 1.42, 11.122), 0.045, DARK)
    add_bar("Section", (0.14, 1.53, 11.110), (0.52, 2.02, 11.050), 0.018, DARK)

    # Destination sign housing on the raked brow, outside the nose loft.
    add_panel("Section", [
        (-0.84, 2.531, 11.008), (0.84, 2.531, 11.008),
        (0.84, 2.789, 10.918), (-0.84, 2.789, 10.918),
    ], DARK)
    add_panel("Section", [
        (-0.75, 2.557, 11.022), (0.75, 2.557, 11.022),
        (0.75, 2.763, 10.942), (-0.75, 2.763, 10.942),
    ], AMBER)
    add_panel("Section", [
        (-0.28, 2.777, 10.953), (0.28, 2.777, 10.953),
        (0.28, 2.863, 10.899), (-0.28, 2.863, 10.899),
    ], DARK)
    add_panel("Section", [
        (-0.25, 2.785, 10.974), (0.25, 2.785, 10.974),
        (0.25, 2.855, 10.929), (-0.25, 2.855, 10.929),
    ], LAMP, 1.0)

    # Headlight bezels and lenses, held ahead of the frontmost nose face.
    for x in (-0.72, 0.72):
        add_cylinder_z("Section", x, 0.92, 11.132, 0.18, 0.06, 12, DARK)
        add_cylinder_z("Section", x, 0.92, 11.170, 0.135, 0.018, 12, LAMP)
    add_box("Section", 0.0, 0.55, 11.20, 0.34, 0.20, 0.18, DARK)
    add_box("Section", 0.0, 0.55, 11.27, 0.22, 0.10, 0.06, EQUIP)

    # Side windows: recessed glass panes with dark mullions and silver pillars.
    for side in (-1.0, 1.0):
        x_outer = side * 1.132
        # Window panes between doors and at the cab end.
        for z0, z1 in ((0.95, 1.82), (1.95, 3.12), (3.30, 4.20), (5.05, 5.60), (5.60, 6.25), (6.45, 7.15), (7.35, 8.20), (9.18, 10.25)):
            zc = (z0 + z1) * 0.5
            add_box("Section", x_outer, 1.945, zc, 0.018, 0.90, z1 - z0, GLASS, 1.0)
            add_box("Section", side * 1.136, 1.945, z0, 0.022, 0.98, 0.055, DARK)
            add_box("Section", side * 1.136, 1.945, z1, 0.022, 0.98, 0.055, DARK)
        for z in (0.88, 4.24, 5.60, 7.18, 10.28):
            add_box("Section", side * 1.138, 1.945, z, 0.024, 1.05, 0.085, SILVER)
        # Paired bi-parting doors with recessed threshold and glass.
        for z in (2.60, 8.90):
            add_box("Section", side * 1.137, 1.38, z, 0.020, 1.98, 1.25, DOOR)
            add_box("Section", side * 1.141, 1.38, z - 0.315, 0.010, 1.96, 0.60, DOOR)
            add_box("Section", side * 1.141, 1.38, z + 0.315, 0.010, 1.96, 0.60, DOOR)
            add_box("Section", side * 1.145, 1.38, z, 0.010, 1.98, 0.045, SEAM)
            add_box("Section", side * 1.144, 1.93, z - 0.315, 0.008, 0.50, 0.42, GLASS, 0.6)
            add_box("Section", side * 1.144, 1.93, z + 0.315, 0.008, 0.50, 0.42, GLASS, 0.6)
            add_box("Section", side * 1.137, 0.385, z, 0.024, 0.035, 1.27, SEAM)
            add_box("Section", side * 1.145, 0.50, z - 0.16, 0.008, 0.06, 0.08, LAMP)
            add_box("Section", side * 1.145, 0.50, z + 0.16, 0.008, 0.06, 0.08, LAMP)

        # Side destination sign housing aligned with signGeo().
        add_box("Section", side * 1.136, 2.68, 5.60, 0.018, 0.28, 1.74, DARK)
        add_box("Section", side * 1.144, 2.68, 5.60, 0.008, 0.22, 1.70, AMBER)

        # Side sill / skirt trim.
        add_box("Section", side * 1.130, 0.20, 5.55, 0.038, 0.13, 9.90, DARK)
        add_box("Section", side * 1.138, 1.45, 5.55, 0.018, 0.035, 9.90, SILVER)

    # Outer bogie at Z=7.40 with 12-sided wheels, hubs and side frames.
    bogie_z = 7.40
    for x in (-0.72, 0.72):
        for dz in (-0.38, 0.38):
            add_cylinder_x("Section", x, 0.33, bogie_z + dz, 0.33, 0.20, 12, DARK)
            add_cylinder_x("Section", x, 0.33, bogie_z + dz, 0.10, 0.24, 12, EQUIP)
    for side in (-1.0, 1.0):
        add_box("Section", side * 0.92, 0.37, bogie_z, 0.10, 0.18, 1.32, DARK)
        add_box("Section", side * 0.96, 0.30, bogie_z - 0.38, 0.08, 0.28, 0.16, EQUIP)
        add_box("Section", side * 0.96, 0.30, bogie_z + 0.38, 0.08, 0.28, 0.16, EQUIP)
    add_box("Section", 0.0, 0.42, bogie_z, 1.55, 0.14, 0.28, DARK)

    # Joint: ribbed bellows, continuous recessed core, centre bogie, roof mounts,
    # and diamond pantograph.  The core spans both section rear ends (Z=±0.40)
    # and overlaps beyond them so side rays never see through the joint on a
    # sharp Green-D bend.
    add_box("Joint", 0.0, 1.675, 0.0, 1.92, 2.50, 1.72, DARK)
    for i in range(7):
        z = -0.40 + i * (0.80 / 6.0)
        width = 2.18 if i % 2 == 0 else 2.02
        add_box("Joint", 0.0, 1.675, z, width, 2.50, 0.10, BELLOWS_A if i % 2 == 0 else BELLOWS_B)
    for side in (-1.0, 1.0):
        for i in range(9):
            z = -0.55 + i * (1.10 / 8.0)
            add_box("Joint", side * (1.10 if i % 2 == 0 else 1.04), 1.68, z, 0.030, 2.38, 0.050, DARK)
    # Centre bogie under the joint.
    for x in (-0.72, 0.72):
        for dz in (-0.34, 0.34):
            add_cylinder_x("Joint", x, 0.33, dz, 0.33, 0.20, 12, DARK)
            add_cylinder_x("Joint", x, 0.33, dz, 0.10, 0.24, 12, EQUIP)
    for side in (-1.0, 1.0):
        add_box("Joint", side * 0.91, 0.37, 0.0, 0.10, 0.18, 1.22, DARK)
    add_box("Joint", 0.0, 0.42, 0.0, 1.48, 0.14, 0.26, DARK)
    # Roof insulating mounts.
    for x in (-0.52, 0.52):
        add_box("Joint", x, 3.10, 0.0, 0.22, 0.12, 0.86, DARK)
        add_cylinder_y("Joint", x, 3.22, 0.0, 0.095, 0.18, 10, EQUIP)
    # Diamond/Z-arm pantograph, reaching Y=5.52 exactly.
    for x in (-0.48, 0.48):
        add_bar("Joint", (x, 3.24, 0.45), (x, 4.34, -0.78), 0.045, PANTO)
        add_bar("Joint", (x, 4.34, -0.78), (x, 5.48, 0.0), 0.045, PANTO)
    add_bar("Joint", (-0.48, 3.24, -0.45), (0.48, 4.34, 0.78), 0.04, PANTO)
    add_bar("Joint", (-0.48, 4.34, 0.78), (0.48, 3.24, -0.45), 0.04, PANTO)
    add_bar("Joint", (-0.48, 4.34, -0.78), (0.48, 4.34, 0.78), 0.04, PANTO)
    add_bar("Joint", (-0.48, 4.34, 0.78), (0.48, 4.34, -0.78), 0.04, PANTO)
    add_box("Joint", 0.0, 5.48, 0.0, 1.56, 0.08, 0.12, PANTO)
    add_box("Joint", 0.0, 5.5075, 0.0, 1.44, 0.025, 0.075, DARK)


def build_with_blender() -> bool:
    try:
        import bpy
        import bmesh  # noqa: F401
    except Exception:
        return False
    try:
        # Verify bpy is initialized before touching data blocks.
        _ = bpy.data
    except Exception:
        return False

    bpy.ops.wm.read_factory_settings(use_empty=True)
    mat = bpy.data.materials.new("TrolleyBody")
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    bsdf = nodes.get("Principled BSDF")
    bsdf.inputs["Roughness"].default_value = 0.34
    bsdf.inputs["Metallic"].default_value = 0.25
    attr_node = nodes.new("ShaderNodeVertexColor")
    attr_node.layer_name = "Color"
    links.new(attr_node.outputs["Color"], bsdf.inputs["Base Color"])

    for target in ("Section", "Joint"):
        mesh = bpy.data.meshes.new(target + "Mesh")
        obj = bpy.data.objects.new(target, mesh)
        bpy.context.collection.objects.link(obj)
        bm = bmesh.new()
        part_records = []
        for verts, faces, color, glow, smooth in RUNTIME_PARTS[target]:
            base = len(bm.verts)
            for vertex in verts:
                bm.verts.new(to_blender(*vertex))
            bm.verts.ensure_lookup_table()
            for face in faces:
                bm_face = bm.faces.new([bm.verts[base + idx] for idx in face])
                bm_face.smooth = smooth
            part_records.append((base, len(verts), len(faces), color, glow, smooth))
        bm.normal_update()
        bm.to_mesh(mesh)
        bm.free()
        mesh.update()

        color_attr = mesh.color_attributes.new(name="Color", type="FLOAT_COLOR", domain="CORNER")
        try:
            mesh.color_attributes.active_color = color_attr
        except Exception:
            pass
        try:
            mesh.color_attributes.active_color_index = mesh.color_attributes.find("Color")
        except Exception:
            pass
        glow_attr = mesh.attributes.new(name="_GLOW", type="FLOAT", domain="CORNER")
        # Vertex index -> part metadata. Blender preserves loop vertex indices.
        part_by_vertex = []
        for base, count, face_count, color, glow, smooth in part_records:
            part_by_vertex.extend([(color, glow)] * count)
        colors = []
        glows = []
        for poly in mesh.polygons:
            for loop_index in poly.loop_indices:
                vertex_index = mesh.loops[loop_index].vertex_index
                color, glow = part_by_vertex[vertex_index]
                colors.extend((color[0], color[1], color[2], 1.0))
                glows.append(glow)
        color_attr.data.foreach_set("color", colors)
        glow_attr.data.foreach_set("value", glows)
        mesh.materials.append(mat)

        # Keep smooth normals on the curved roof, while leaving boxes and
        # hard-edged parts crisp.  No bevel modifier is needed on small parts.
        if any(record[-1] for record in part_records):
            weighted = obj.modifiers.new(name="WeightedNormals", type="WEIGHTED_NORMAL")
            weighted.keep_sharp = True
            weighted.weight = 50

    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    try:
        bpy.ops.export_scene.gltf(
            filepath=str(OUT_PATH),
            export_format="GLB",
            export_yup=True,
            export_apply=True,
            export_attributes=True,
            export_vertex_color="ACTIVE",
            export_all_vertex_colors=True,
            export_cameras=False,
            export_lights=False,
            export_animations=False,
        )
    except Exception as exc:
        print(f"Blender glTF export failed ({exc}); using fallback writer")
        return False
    inspect_glb(OUT_PATH)
    return True


def _cross(a: tuple[float, float, float], b: tuple[float, float, float]) -> tuple[float, float, float]:
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def _normal(a: tuple[float, float, float], b: tuple[float, float, float], c: tuple[float, float, float]) -> tuple[float, float, float]:
    n = _cross((b[0] - a[0], b[1] - a[1], b[2] - a[2]), (c[0] - a[0], c[1] - a[1], c[2] - a[2]))
    length = math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]) or 1.0
    return (n[0] / length, n[1] / length, n[2] / length)


def _fallback_write_glb() -> None:
    """Write a compact GLB with the same runtime contract if Blender cannot start."""
    from array import array

    gltf = {
        "asset": {"version": "2.0", "generator": "Open Brookline trolley generator"},
        "scene": 0,
        "scenes": [{"name": "TrolleyScene", "nodes": [0, 1]}],
        "nodes": [
            {"name": "Section", "mesh": 0},
            {"name": "Joint", "mesh": 1},
        ],
        "materials": [{
            "name": "TrolleyBody",
            "pbrMetallicRoughness": {"baseColorFactor": [1, 1, 1, 1], "metallicFactor": 0.25, "roughnessFactor": 0.34},
            "extras": {"vertexColor": "Color", "roughness": 0.34, "metallic": 0.25},
        }],
        "meshes": [],
        "buffers": [{"byteLength": 0}],
        "bufferViews": [],
        "accessors": [],
    }
    chunks: list[bytes] = []
    byte_length = 0

    def append_view(data: bytes, target: int | None = None) -> int:
        nonlocal byte_length
        pad = (-byte_length) % 4
        if pad:
            chunks.append(b"\x00" * pad)
            byte_length += pad
        offset = byte_length
        chunks.append(data)
        byte_length += len(data)
        view = {"buffer": 0, "byteOffset": offset, "byteLength": len(data)}
        if target is not None:
            view["target"] = target
        gltf["bufferViews"].append(view)
        return len(gltf["bufferViews"]) - 1

    def add_accessor(view: int, component: int, count: int, typ: str, minmax=None, normalized: bool = False) -> int:
        accessor = {"bufferView": view, "componentType": component, "count": count, "type": typ}
        if minmax:
            accessor["min"], accessor["max"] = minmax
        if normalized:
            accessor["normalized"] = True
        gltf["accessors"].append(accessor)
        return len(gltf["accessors"]) - 1

    for target in ("Section", "Joint"):
        positions = []
        normals = []
        colors = []
        glows = []
        indices = []
        smooth_triangles: set[tuple[tuple[float, float, float], ...]] = set()
        for verts, faces, color, glow, smooth in RUNTIME_PARTS[target]:
            if not smooth:
                continue
            for face in faces:
                tris = [face] if len(face) == 3 else [(face[0], face[i], face[i + 1]) for i in range(1, len(face) - 1)]
                for tri in tris:
                    smooth_triangles.add(tuple(verts[idx] for idx in tri))
        smooth_vertex_set: set[tuple[float, float, float]] = set()
        for triangle in smooth_triangles:
            smooth_vertex_set.update(triangle)
        smooth_vertex_flags: list[bool] = []
        vertex_cache: dict[tuple[tuple[float, float, float], tuple[float, float, float], bool], int] = {}
        for verts, faces, color, glow, smooth in RUNTIME_PARTS[target]:
            for face in faces:
                if len(face) == 3:
                    tris = [face]
                else:
                    tris = [(face[0], face[i], face[i + 1]) for i in range(1, len(face) - 1)]
                for tri in tris:
                    n = _normal(verts[tri[0]], verts[tri[1]], verts[tri[2]])
                    for idx in tri:
                        key = (verts[idx], (0.0, 0.0, 0.0) if smooth else n, smooth)
                        vertex_index = vertex_cache.get(key)
                        if vertex_index is None:
                            vertex_index = len(positions)
                            vertex_cache[key] = vertex_index
                            positions.append(verts[idx])
                            normals.append((0.0, 0.0, 0.0) if smooth else n)
                            colors.append((color[0], color[1], color[2], 1.0))
                            glows.append(glow)
                            smooth_vertex_flags.append(smooth)
                        indices.append(vertex_index)
        if any(smooth_vertex_flags):
            accum = [[0.0, 0.0, 0.0] for _ in positions]
            for tri_start in range(0, len(indices), 3):
                ia, ib, ic = indices[tri_start:tri_start + 3]
                if (positions[ia], positions[ib], positions[ic]) not in smooth_triangles:
                    continue
                tri_normal = _normal(positions[ia], positions[ib], positions[ic])
                for vertex_index in (ia, ib, ic):
                    if positions[vertex_index] in smooth_vertex_set:
                        accum[vertex_index][0] += tri_normal[0]
                        accum[vertex_index][1] += tri_normal[1]
                        accum[vertex_index][2] += tri_normal[2]
            for i, normal in enumerate(normals):
                if smooth_vertex_flags[i]:
                    x, y, z = accum[i]
                    length = math.sqrt(x * x + y * y + z * z) or 1.0
                    normals[i] = (x / length, y / length, z / length)
        pos_arr = array("f", (value for point in positions for value in point))
        nor_arr = array("f", (value for normal in normals for value in normal))
        col_arr = array("B", (round(value * 255) for color in colors for value in color))
        glow_arr = array("f", glows)
        idx_arr = array("H", indices)
        pos_view = append_view(pos_arr.tobytes(), 34962)
        nor_view = append_view(nor_arr.tobytes(), 34962)
        col_view = append_view(col_arr.tobytes(), 34962)
        glow_view = append_view(glow_arr.tobytes(), 34962)
        idx_view = append_view(idx_arr.tobytes(), 34963)
        mins = [min(point[axis] for point in positions) for axis in range(3)]
        maxs = [max(point[axis] for point in positions) for axis in range(3)]
        pos_acc = add_accessor(pos_view, 5126, len(positions), "VEC3", [mins, maxs])
        nor_acc = add_accessor(nor_view, 5126, len(normals), "VEC3")
        col_acc = add_accessor(col_view, 5121, len(colors), "VEC4", normalized=True)
        glow_acc = add_accessor(glow_view, 5126, len(glows), "SCALAR")
        idx_acc = add_accessor(idx_view, 5123, len(indices), "SCALAR")
        gltf["meshes"].append({
            "name": target + "Mesh",
            "primitives": [{
                "attributes": {"POSITION": pos_acc, "NORMAL": nor_acc, "COLOR_0": col_acc, "_GLOW": glow_acc},
                "indices": idx_acc,
                "material": 0,
                "mode": 4,
            }],
        })

    gltf["buffers"][0]["byteLength"] = byte_length
    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    json_bytes += b" " * ((-len(json_bytes)) % 4)
    bin_bytes = b"".join(chunks) + b"\x00" * ((-byte_length) % 4)
    total = 12 + 8 + len(json_bytes) + 8 + len(bin_bytes)
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    with OUT_PATH.open("wb") as fh:
        fh.write(struct.pack("<4sII", b"glTF", 2, total))
        fh.write(struct.pack("<I4s", len(json_bytes), b"JSON"))
        fh.write(json_bytes)
        fh.write(struct.pack("<I4s", len(bin_bytes), b"BIN\x00"))
        fh.write(bin_bytes)


def inspect_glb(path: Path) -> None:
    data = path.read_bytes()
    if len(data) > 250 * 1024:
        raise RuntimeError(f"GLB size {len(data)} exceeds 250 KiB")
    magic, version, total = struct.unpack_from("<4sII", data, 0)
    if magic != b"glTF" or version != 2 or total != len(data):
        raise RuntimeError("invalid GLB header")
    json_len, json_type = struct.unpack_from("<I4s", data, 12)
    if json_type != b"JSON":
        raise RuntimeError("missing JSON chunk")
    doc = json.loads(data[20:20 + json_len].decode("utf-8"))
    bin_offset = 20 + json_len
    bin_len, bin_type = struct.unpack_from("<I4s", data, bin_offset)
    binary = data[bin_offset + 8:bin_offset + 8 + bin_len]
    accessors = doc.get("accessors", [])
    views = doc.get("bufferViews", [])

    def read_accessor(index: int):
        acc = accessors[index]
        view = views[acc["bufferView"]]
        count = acc["count"]
        comps = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[acc["type"]]
        dtype = {5126: "<f4", 5123: "<u2", 5125: "<u4", 5121: "u1"}[acc["componentType"]]
        start = view.get("byteOffset", 0) + acc.get("byteOffset", 0)
        raw = binary[start:start + count * comps * np_dtype_size(acc["componentType"])]
        arr = __import__("array").array
        out = arr(dtype)
        out.frombytes(raw)
        return out, comps

    def np_dtype_size(component: int) -> int:
        return {5126: 4, 5123: 2, 5125: 4, 5121: 1}[component]

    def bounds_for_mesh(mesh: dict):
        mins = [float("inf")] * 3
        maxs = [float("-inf")] * 3
        tris = 0
        attrs = set()
        for prim in mesh.get("primitives", []):
            attrs.update(prim.get("attributes", {}).keys())
            pa = prim.get("attributes", {}).get("POSITION")
            if pa is not None:
                acc = accessors[pa]
                for lo, hi in zip(acc["min"], acc["max"]):
                    pass
                mins = [min(a, b) for a, b in zip(mins, acc["min"])]
                maxs = [max(a, b) for a, b in zip(maxs, acc["max"])]
            if "indices" in prim:
                tris += accessors[prim["indices"]]["count"] // 3
            elif pa is not None:
                tris += accessors[pa]["count"] // 3
        return tris, mins, maxs, attrs

    meshes = doc.get("meshes", [])
    nodes = {n.get("name"): n for n in doc.get("nodes", [])}
    for name in ("Section", "Joint"):
        if name not in nodes:
            raise RuntimeError(f"missing {name} node")
        mesh = meshes[nodes[name]["mesh"]]
        tris, mins, maxs, attrs = bounds_for_mesh(mesh)
        limit = 4000 if name == "Section" else 1200
        if tris > limit:
            raise RuntimeError(f"{name} triangles {tris} exceed {limit}")
        print(f"{name}: triangles={tris}, bbox min={[round(v, 4) for v in mins]}, max={[round(v, 4) for v in maxs]}, attrs={sorted(attrs)}")
    print(f"GLB size: {len(data)} bytes ({len(data) / 1024:.1f} KiB)")


def main() -> None:
    build_runtime_parts()
    if not build_with_blender():
        _fallback_write_glb()
        inspect_glb(OUT_PATH)


if __name__ == "__main__":
    main()
