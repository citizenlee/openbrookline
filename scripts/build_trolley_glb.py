#!/usr/bin/env python3
"""Build the sculpted Open Brookline Green Line Type 8/9 trolley GLB.

Run with Blender in background mode:
  Blender --background --factory-startup --python scripts/build_trolley_glb.py

Geometry is authored in runtime coordinates (+Y up, +Z forward, -X vehicle
right) and written with one shared vertex-colour material.  The writer first
attempts a Blender scene/export and always falls back to the canonical indexed
GLB writer so the committed asset is reproducible without a GPU device.
"""
from __future__ import annotations

import math
import sys
from pathlib import Path
from typing import List, Sequence, Tuple

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts" / "lib"))

from vehicle_glb import (  # noqa: E402
    MeshBuilder,
    Vec3,
    arc_points,
    build_and_write_glb,
    clamp,
    hex_rgb,
    inspect_glb,
    interp_profile,
    interp_stations,
    lerp,
    rounded_rect_points,
    smoothstep,
)

OUT_PATH = ROOT / "public" / "models" / "blender" / "trolley.glb"
MAX_BYTES = 250 * 1024

TRUCK = 7.4
HALF = 11.3
CENTRE_OFFSET = 12.8
SECTION_START = 0.40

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

SIDE_PROFILE = [
    (0.97, 0.15),
    (1.07, 0.34),
    (1.115, 0.76),
    (1.12, 1.30),
    (1.105, 1.92),
    (1.075, 2.42),
    (1.035, 2.70),
    (0.98, 2.93),
]
ROOF_PROFILE = [
    (-0.98, 2.93),
    (-0.86, 3.02),
    (-0.72, 3.12),
    (-0.45, 3.19),
    (0.0, 3.22),
    (0.45, 3.19),
    (0.72, 3.12),
    (0.86, 3.02),
    (0.98, 2.93),
]
FULL_PROFILE = SIDE_PROFILE + [(0.72, 3.12), (0.0, 3.22)]
WINDOW_SPANS = [
    (0.72, 1.80),
    (3.42, 4.38),
    (4.62, 5.52),
    (5.76, 6.86),
    (7.10, 8.12),
]
DOOR_CENTRES = (2.60, 8.90)
DOOR_WIDTH = 1.25
DOOR_SILL = 0.39
DOOR_HEIGHT = 1.98
DOOR_TOP = DOOR_SILL + DOOR_HEIGHT
WHEEL_ARCH_Z = 0.38
WHEEL_ARCH_Y = 0.76

CAB_SCALE_STATIONS = [
    (9.95, 1.00),
    (10.35, 0.964),
    (10.70, 0.848),
    (10.95, 0.821),
    (11.10, 0.750),
]
FRONT_Z_STATIONS = [
    (0.15, 11.00),
    (0.34, 11.05),
    (0.55, 11.08),
    (0.76, 11.07),
    (0.92, 11.04),
    (1.12, 11.06),
    (1.30, 11.08),
    (1.47, 11.08),
    (1.70, 11.04),
    (1.95, 11.00),
    (2.20, 10.96),
    (2.32, 10.94),
    (2.53, 10.90),
    (2.70, 10.88),
    (2.85, 10.86),
    (2.93, 10.84),
    (3.12, 10.80),
    (3.22, 10.70),
]


def half_width(y: float) -> float:
    return interp_profile(FULL_PROFILE, y)


def side_x(y: float) -> float:
    return interp_profile(SIDE_PROFILE, y)


def cab_scale(z: float) -> float:
    return interp_stations(CAB_SCALE_STATIONS, z)


def front_center_z(y: float) -> float:
    return interp_stations(FRONT_Z_STATIONS, y)


def edge_blend(y: float, y0: float, y1: float, margin: float = 0.12) -> float:
    frac = clamp((y - y0) / (y1 - y0), 0.0, 1.0)
    return smoothstep(min(frac, 1.0 - frac) / margin)


def cross_section_ring(z: float) -> List[Vec3]:
    scale = cab_scale(z)
    points: List[Tuple[float, float]] = [(0.0, 0.15)]
    points.extend(SIDE_PROFILE)
    points.extend([(0.72, 3.12), (0.0, 3.22), (-0.72, 3.12)])
    points.extend(((-x, y) for x, y in reversed(SIDE_PROFILE)))
    return [(x * scale, y, z) for x, y in points]


def add_side_shell(builder: MeshBuilder, side: float) -> None:
    zs = {
        SECTION_START, 0.60, 0.72, 1.80, 1.975, 2.60, 3.225, 3.42,
        4.38, 4.62, 5.52, 5.76, 6.86, 7.02, 7.40,
        7.78, 8.12, 8.275, 8.90, 9.525, 9.70, 9.95,
    }
    z_values = sorted(zs)
    y_values = [
        0.15, 0.34, 0.39, 0.76, 1.12, 1.42, 2.37, 2.42, 2.50, 2.59, 2.70, 2.93,
    ]
    if side < 0:
        y_values = list(reversed(y_values))

    def cell_skipped(z0: float, z1: float, y0: float, y1: float) -> bool:
        zm = (z0 + z1) * 0.5
        ym = (y0 + y1) * 0.5
        for zc in DOOR_CENTRES:
            if zc - DOOR_WIDTH * 0.5 - 1e-6 <= zm <= zc + DOOR_WIDTH * 0.5 + 1e-6 and DOOR_SILL < ym < DOOR_TOP:
                return True
        for z0w, z1w in WINDOW_SPANS:
            if z0w - 1e-6 <= zm <= z1w + 1e-6 and 1.42 < ym < 2.37:
                return True
        if abs(zm - TRUCK) <= WHEEL_ARCH_Z and ym < WHEEL_ARCH_Y:
            return True
        return False

    def face_color(i: int, j: int):
        y0 = y_values[j]
        y1 = y_values[j + 1]
        ym = (y0 + y1) * 0.5
        if ym < 0.34:
            return SKIRT
        if 1.12 <= ym <= 1.42:
            return GREEN
        if 2.50 <= ym <= 2.59:
            return GREEN
        if ym >= 2.70:
            return SILVER
        return SILVER

    rings: List[List[Vec3]] = []
    for z in z_values:
        rings.append([(side * side_x(y), y, z) for y in y_values])

    def skip(i: int, j: int) -> bool:
        z0, z1 = z_values[i], z_values[i + 1]
        y0, y1 = y_values[j], y_values[j + 1]
        return cell_skipped(z0, z1, y0, y1)

    builder.add_loft(
        rings,
        SILVER,
        0.0,
        True,
        close_ring=False,
        cap_start=False,
        cap_end=False,
        skip=skip,
        face_color=face_color,
    )


def add_curved_window(builder: MeshBuilder, side: float, z0: float, z1: float) -> None:
    zc = (z0 + z1) * 0.5
    yc = 1.895
    outer = rounded_rect_points(z1 - z0 + 0.08, 1.01, 0.09, 2)
    inner = rounded_rect_points(z1 - z0 - 0.06, 0.89, 0.075, 2)
    n = len(outer)
    frame_outer: List[Vec3] = []
    frame_inner: List[Vec3] = []
    glass_inner: List[Vec3] = []
    for (u, v) in outer:
        y = yc + v
        frame_outer.append((side * (side_x(y) + 0.006), y, zc + u))
    for (u, v) in inner:
        y = yc + v
        frame_inner.append((side * (side_x(y) + 0.006), y, zc + u))
        glass_inner.append((side * (side_x(y) - 0.025), y, zc + u))
    verts: List[Vec3] = []
    verts.extend(frame_outer)
    verts.extend(frame_inner)
    verts.extend(glass_inner)
    faces: List[Tuple[int, ...]] = []
    for j in range(n):
        k = (j + 1) % n
        faces.append((j, k, n + k, n + j))
        faces.append((n + j, n + k, 2 * n + k, 2 * n + j))
    # Orient frame faces toward the requested side.
    a, b, c = verts[faces[0][0]], verts[faces[0][1]], verts[faces[0][2]]
    normal_x = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1])
    if normal_x * side < 0.0:
        faces = [(f[0], f[2], f[1], f[3]) for f in faces]
    builder.add(verts, faces, DARK, 0.0, False)

    # Silver reveal around the recessed glass, built as a narrow band.
    reveal_outer = rounded_rect_points(z1 - z0 - 0.04, 0.91, 0.08, 2)
    reveal_inner = rounded_rect_points(z1 - z0 - 0.10, 0.85, 0.07, 2)
    rv: List[Vec3] = []
    for (u, v) in reveal_outer:
        y = yc + v
        rv.append((side * (side_x(y) - 0.005), y, zc + u))
    for (u, v) in reveal_inner:
        y = yc + v
        rv.append((side * (side_x(y) - 0.022), y, zc + u))
    rf: List[Tuple[int, ...]] = []
    for j in range(n):
        k = (j + 1) % n
        rf.append((j, k, n + k, n + j))
    a, b, c = rv[rf[0][0]], rv[rf[0][1]], rv[rf[0][2]]
    normal_x = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1])
    if normal_x * side < 0.0:
        rf = [(f[0], f[2], f[1], f[3]) for f in rf]
    builder.add(rv, rf, SEAM, 0.0, False)

    # Curved glass grid at a recessed depth; it carries the side curvature.
    glass_rows = [1.48, 1.92, 2.36]
    glass_cols = [z0 + 0.04, z0 + (z1 - z0) * 0.34, z0 + (z1 - z0) * 0.66, z1 - 0.04]
    grid = [
        [(side * (side_x(y) - 0.028), y, z) for z in glass_cols]
        for y in glass_rows
    ]
    verts_g: List[Vec3] = []
    for row in grid:
        verts_g.extend(row)
    cols = len(glass_cols)
    faces_g: List[Tuple[int, ...]] = []
    for i in range(len(glass_rows) - 1):
        for j in range(cols - 1):
            a = i * cols + j
            b = i * cols + j + 1
            c = (i + 1) * cols + j + 1
            d = (i + 1) * cols + j
            faces_g.append((a, b, c, d))
    a, b, c = verts_g[faces_g[0][0]], verts_g[faces_g[0][1]], verts_g[faces_g[0][2]]
    normal_x = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1])
    if normal_x * side < 0.0:
        faces_g = [(f[0], f[3], f[2], f[1]) for f in faces_g]
    builder.add(verts_g, faces_g, GLASS, 0.55, True)


def add_door_recess(builder: MeshBuilder, side: float, zc: float) -> None:
    z0 = zc - DOOR_WIDTH * 0.5
    z1 = zc + DOOR_WIDTH * 0.5
    x_outer = side * 1.12
    x_inner = side * 0.55
    x_back = side * 0.55
    # Dark vestibule back wall, roughly 0.57 m behind the outer skin.
    builder.add_quad(
        (x_back, DOOR_SILL, z0),
        (x_back, DOOR_SILL, z1),
        (x_back, DOOR_TOP, z1),
        (x_back, DOOR_TOP, z0),
        DARK,
        desired_normal=(-side, 0.0, 0.0),
    )
    # Jambs and cavity sides.
    for z_edge in (z0, z1):
        builder.add_quad(
            (x_inner, DOOR_SILL, z_edge),
            (x_outer, DOOR_SILL, z_edge),
            (x_outer, DOOR_TOP, z_edge),
            (x_inner, DOOR_TOP, z_edge),
            DARK,
            desired_normal=(0.0, 0.0, -1.0 if z_edge == z0 else 1.0),
        )
    builder.add_quad(
        (x_inner, DOOR_SILL, z0),
        (x_outer, DOOR_SILL, z0),
        (x_outer, DOOR_SILL, z1),
        (x_inner, DOOR_SILL, z1),
        DARK,
        desired_normal=(0.0, 1.0, 0.0),
    )
    builder.add_quad(
        (x_inner, DOOR_TOP, z0),
        (x_outer, DOOR_TOP, z0),
        (x_outer, DOOR_TOP, z1),
        (x_inner, DOOR_TOP, z1),
        DARK,
        desired_normal=(0.0, -1.0, 0.0),
    )
    # Inset jamb trim, threshold and a slim green door header.
    for z_edge in (z0 - 0.025, z1 + 0.025):
        builder.add_box(side * 1.02, 1.38, z_edge, 0.22, 1.98, 0.06, SEAM)
    builder.add_box(side * 1.02, DOOR_TOP + 0.035, zc, 0.22, 0.07, DOOR_WIDTH + 0.12, DARK)
    builder.add_box(side * 1.03, DOOR_SILL - 0.025, zc, 0.20, 0.05, DOOR_WIDTH + 0.04, SEAM)
    builder.add_box(side * 1.07, DOOR_SILL + 0.02, zc, 0.10, 0.04, DOOR_WIDTH - 0.12, SKIRT)


def add_wheel_well(builder: MeshBuilder, side: float) -> None:
    for zc in (TRUCK - 0.38, TRUCK + 0.38):
        builder.add_cylinder("x", (side * 0.72, 0.33, zc), 0.33, 0.20, 12, DARK)
        builder.add_cylinder("x", (side * 0.72, 0.33, zc), 0.10, 0.24, 8, EQUIP)
        builder.add_cylinder("x", (side * 0.72, 0.33, zc), 0.052, 0.27, 6, SEAM)
    # Dark arch framing above the wheels and recessed backing behind them.
    builder.add_box(side * 0.88, 0.72, TRUCK, 0.06, 0.08, 0.86, DARK)
    builder.add_box(side * 0.56, 0.36, TRUCK, 0.03, 0.62, 0.84, DARK)
    builder.add_box(side * 0.58, 0.37, TRUCK, 0.08, 0.18, 1.32, DARK)
    builder.add_box(side * 0.60, 0.30, TRUCK - 0.38, 0.08, 0.28, 0.16, EQUIP)
    builder.add_box(side * 0.60, 0.30, TRUCK + 0.38, 0.08, 0.28, 0.16, EQUIP)
    builder.add_box(0.0, 0.42, TRUCK, 1.24, 0.14, 0.28, DARK)


def add_roof_crown(builder: MeshBuilder) -> None:
    ring_a = [(x, y, 1.0) for x, y in ROOF_PROFILE]
    ring_b = [(x, y, 9.8) for x, y in ROOF_PROFILE]
    # Traverse the crown rear-to-front so the geometric winding points outward.
    builder.add_loft([ring_b, ring_a], ROOF, 0.0, True, close_ring=False, cap_start=False, cap_end=False)
    builder.add_planar_polygon(ring_a, ROOF, 0.0, False, (0.0, 0.0, -1.0), center_fan=True)
    builder.add_planar_polygon(ring_b, ROOF, 0.0, False, (0.0, 0.0, 1.0), center_fan=True)
    # Blend the crown forward to the cab roof without adding another end-cap plane.
    ring_c = [(x, y, 9.95) for x, y in ROOF_PROFILE]
    builder.add_loft([ring_c, ring_b], ROOF, 0.0, True, close_ring=False, cap_start=False, cap_end=False)


def add_fairing(builder: MeshBuilder, zc: float, length: float, width: float, top: float) -> None:
    half_len = length * 0.5
    stations = [
        (-half_len, 0.42, 0.03),
        (-half_len * 0.82, 0.72, 0.09),
        (-half_len * 0.52, 0.94, 0.15),
        (-half_len * 0.18, 1.0, 0.17),
        (half_len * 0.18, 1.0, 0.17),
        (half_len * 0.52, 0.94, 0.15),
        (half_len * 0.82, 0.72, 0.09),
        (half_len, 0.42, 0.03),
    ]
    base_y = 3.19
    rings: List[List[Vec3]] = []
    for dz, wf, hf in stations:
        w = width * 0.5 * wf
        top_y = base_y + (top - base_y) * (hf / 0.17)
        rings.append([
            (-w, base_y, zc + dz),
            (-w * 1.03, base_y + 0.035, zc + dz),
            (-w * 0.82, top_y - 0.025, zc + dz),
            (-w * 0.42, top_y, zc + dz),
            (0.0, top_y + 0.012, zc + dz),
            (w * 0.42, top_y, zc + dz),
            (w * 0.82, top_y - 0.025, zc + dz),
            (w * 1.03, base_y + 0.035, zc + dz),
            (w, base_y, zc + dz),
        ])
    builder.add_loft(rings, EQUIP, 0.0, True, close_ring=False, cap_start=True, cap_end=True)
    for dx in (-0.30, 0.0, 0.30):
        builder.add_box(dx, top - 0.002, zc, 0.13, 0.012, length * 0.56, DARK)


def add_nose(builder: MeshBuilder) -> None:
    rings = [cross_section_ring(z) for z in (9.95, 10.35, 10.70)]
    builder.add_loft(rings, SILVER, 0.0, True, close_ring=True, cap_start=False, cap_end=False)

    y_rows = [0.15, 0.34, 0.55, 0.76, 0.92, 1.12, 1.47, 2.32, 2.42, 2.53, 2.70, 2.93, 3.12, 3.22]
    u_cols = [-1.0, -0.80, -0.55, -0.28, 0.0, 0.28, 0.55, 0.80, 1.0]
    boundary_z = 10.70
    grid: List[List[Vec3]] = []
    for y in y_rows:
        edge = edge_blend(y, 0.15, 3.22, 0.12)
        row: List[Vec3] = []
        for u in u_cols:
            z = boundary_z + (front_center_z(y) - boundary_z) * (1.0 - u * u) * edge
            x = u * half_width(y) * cab_scale(z)
            row.append((x, y, z))
        grid.append(row)
    verts: List[Vec3] = []
    for row in grid:
        verts.extend(row)
    cols = len(u_cols)
    faces: List[Tuple[int, ...]] = []
    for i in range(len(y_rows) - 1):
        for j in range(cols - 1):
            a = i * cols + j
            b = i * cols + j + 1
            c = (i + 1) * cols + j + 1
            d = (i + 1) * cols + j
            faces.append((a, b, c, d))
    builder.add(verts, faces, SILVER, 0.0, True)

    # Curved brow above the windshield.
    brow_rows = [2.37, 2.48]
    brow_verts: List[Vec3] = []
    for y in brow_rows:
        edge = edge_blend(y, 0.15, 3.22, 0.12)
        for u in u_cols:
            z = boundary_z + (front_center_z(y) - boundary_z) * (1.0 - u * u) * edge + 0.055
            brow_verts.append((u * half_width(y) * cab_scale(z), y, z))
    brow_faces: List[Tuple[int, ...]] = []
    for j in range(cols - 1):
        a, b = j, j + 1
        c, d = cols + j + 1, cols + j
        brow_faces.append((a, b, c, d))
    builder.add(brow_verts, brow_faces, SILVER, 0.0, True)


def add_windshield(builder: MeshBuilder) -> None:
    y_rows = [1.47, 1.70, 1.95, 2.15, 2.32]
    u_cols = [-1.0, -0.75, -0.50, -0.25, 0.0, 0.25, 0.50, 0.75, 1.0]
    verts: List[Vec3] = []
    for y in y_rows:
        zc = front_center_z(y) + 0.04
        for u in u_cols:
            x = u * half_width(y) * 0.82
            z = zc - 0.14 * u * u
            verts.append((x, y, z))
    cols = len(u_cols)
    faces: List[Tuple[int, ...]] = []
    for i in range(len(y_rows) - 1):
        for j in range(cols - 1):
            a = i * cols + j
            b = i * cols + j + 1
            c = (i + 1) * cols + j + 1
            d = (i + 1) * cols + j
            faces.append((a, b, c, d))
    builder.add(verts, faces, WIND, 0.45, True)

    # Rubber surround and raked A-pillars.
    bottom_y = 1.47
    top_y = 2.32
    for side in (-1.0, 1.0):
        x0 = side * half_width(bottom_y) * 0.82
        z0 = front_center_z(bottom_y) + 0.04 - 0.14
        x1 = side * half_width(top_y) * 0.82
        z1 = front_center_z(top_y) + 0.04 - 0.14
        builder.add_bar((x0, bottom_y, z0), (x1, top_y, z1), 0.045, DARK)
    builder.add_bar((-0.86, 1.44, front_center_z(1.44) + 0.04), (0.86, 1.44, front_center_z(1.44) + 0.04), 0.045, DARK)
    builder.add_bar((-0.84, 2.34, front_center_z(2.34) + 0.03), (0.84, 2.34, front_center_z(2.34) + 0.03), 0.045, DARK)
    builder.add_bar((0.12, 1.54, front_center_z(1.54) + 0.085), (0.48, 2.02, front_center_z(2.02) + 0.075), 0.018, DARK)


def add_front_details(builder: MeshBuilder) -> None:
    # Amber destination sign box on the raked brow.
    builder.add_quad(
        (-0.88, 2.50, 10.965),
        (0.88, 2.50, 10.965),
        (0.88, 2.82, 10.905),
        (-0.88, 2.82, 10.905),
        DARK,
        desired_normal=(0.0, 0.0, 1.0),
    )
    builder.add_quad(
        (-0.82, 2.53, 10.990),
        (0.82, 2.53, 10.990),
        (0.82, 2.79, 10.940),
        (-0.82, 2.79, 10.940),
        AMBER,
        0.85,
        desired_normal=(0.0, 0.0, 1.0),
    )

    # Recessed lamp bezels and glowing lenses.
    for x in (-0.72, 0.72):
        builder.add_cylinder("z", (x, 0.92, 11.13), 0.18, 0.06, 10, DARK)
        builder.add_cylinder("z", (x, 0.92, 11.17), 0.135, 0.02, 10, LAMP, 0.85)

    # Curved lower apron/bumper loft along X.
    x_stations = [-0.98, -0.86, -0.62, -0.30, 0.0, 0.30, 0.62, 0.86, 0.98]
    rings: List[List[Vec3]] = []
    for x in x_stations:
        bulge = math.sqrt(max(0.0, 1.0 - (x / 1.0) ** 2))
        zc = 11.03 + 0.13 * bulge
        half_z = 0.055
        y0, y1 = 0.35, 0.63
        radius = 0.06
        # Rounded rectangle in Y/Z, traversed CCW for outward winding.
        pts = [
            (y0 + radius, zc - half_z),
            (y1 - radius, zc - half_z),
            (y1, zc - half_z + radius),
            (y1, zc + half_z - radius),
            (y1 - radius, zc + half_z),
            (y0 + radius, zc + half_z),
            (y0, zc + half_z - radius),
            (y0, zc - half_z + radius),
        ]
        rings.append([(x, y, z) for y, z in pts])
    builder.add_loft(rings, DARK, 0.0, True, close_ring=True, cap_start=True, cap_end=True)

    # Coupler tip at Z=11.30.
    builder.add_box(0.0, 0.55, 11.19, 0.34, 0.20, 0.16, DARK)
    builder.add_box(0.0, 0.55, 11.27, 0.22, 0.10, 0.06, EQUIP)


def add_side_details(builder: MeshBuilder) -> None:
    for side in (-1.0, 1.0):
        # Skirt and belt trim following the side envelope.
        builder.add_bar((side * 1.075, 0.22, 0.45), (side * 1.075, 0.22, 9.90), 0.05, SKIRT)
        builder.add_bar((side * 1.115, 1.44, 0.45), (side * 1.115, 1.44, 9.90), 0.025, SEAM)
        # Side destination sign housing.
        builder.add_box(side * 1.042, 2.68, 5.60, 0.022, 0.28, 1.74, DARK)
        builder.add_box(side * 1.057, 2.68, 5.60, 0.008, 0.22, 1.70, AMBER, 0.75)
        # Cab side window on the tapered nose.
        z0, z1 = 9.78, 10.32
        y0, y1 = 1.50, 2.30
        cols = [z0, (z0 + z1) * 0.5, z1]
        rows = [y0, (y0 + y1) * 0.5, y1]
        verts: List[Vec3] = []
        for y in rows:
            zc = (z0 + z1) * 0.5
            x = side * (side_x(y) * cab_scale(zc) - 0.022)
            for z in cols:
                verts.append((x, y, z))
        faces = []
        for i in range(len(rows) - 1):
            for j in range(len(cols) - 1):
                a = i * len(cols) + j
                b = i * len(cols) + j + 1
                c = (i + 1) * len(cols) + j + 1
                d = (i + 1) * len(cols) + j
                faces.append((a, b, c, d))
        a, b, c = verts[faces[0][0]], verts[faces[0][1]], verts[faces[0][2]]
        nx = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1])
        if nx * side < 0.0:
            faces = [(f[0], f[3], f[2], f[1]) for f in faces]
        builder.add(verts, faces, GLASS, 0.55, True)


def build_section() -> MeshBuilder:
    builder = MeshBuilder()
    add_side_shell(builder, -1.0)
    add_side_shell(builder, 1.0)
    add_roof_crown(builder)
    for zc in (3.3, 6.0, 8.5):
        add_fairing(builder, zc, 1.72, 1.32, 3.37)
    add_nose(builder)
    add_windshield(builder)
    add_front_details(builder)
    add_side_details(builder)

    for side in (-1.0, 1.0):
        for z0, z1 in WINDOW_SPANS:
            add_curved_window(builder, side, z0, z1)
        for zc in DOOR_CENTRES:
            add_door_recess(builder, side, zc)
        add_wheel_well(builder, side)

    # Floor and rear end wall.
    builder.add_quad(
        (-0.97, 0.15, SECTION_START),
        (0.97, 0.15, SECTION_START),
        (0.97, 0.15, 9.95),
        (-0.97, 0.15, 9.95),
        SKIRT,
        desired_normal=(0.0, -1.0, 0.0),
    )
    rear_outline = [(0.0, 0.15)]
    rear_outline.extend(SIDE_PROFILE)
    rear_outline.extend(((-x, y) for x, y in reversed(SIDE_PROFILE)))
    builder.add_planar_polygon(
        [(x, y, SECTION_START) for x, y in rear_outline],
        SILVER,
        0.0,
        False,
        (0.0, 0.0, -1.0),
        center_fan=True,
    )
    return builder


def build_joint() -> MeshBuilder:
    builder = MeshBuilder()
    # Continuous recessed core spanning both section rear ends.
    core_profile = rounded_rect_points(2.04, 2.52, 0.06, 2)
    core_zs = [-0.86, -0.64, -0.40, -0.20, 0.0, 0.20, 0.40, 0.64, 0.86]
    core_rings = [[(u, 1.68 + v, z) for u, v in core_profile] for z in core_zs]
    builder.add_loft(core_rings, DARK, 0.0, True, close_ring=True, cap_start=True, cap_end=True)

    # Ribbed bellows: rounded, tapered ribs instead of stacked boxes.
    for i in range(7):
        z = -0.40 + i * (0.80 / 6.0)
        width = 2.18 if i % 2 == 0 else 2.02
        rib_profile = rounded_rect_points(width, 2.50, 0.09, 1)
        rings = [
            [(u, 1.68 + v, z - 0.05) for u, v in rib_profile],
            [(u, 1.68 + v, z + 0.05) for u, v in rib_profile],
        ]
        builder.add_loft(
            rings,
            BELLOWS_A if i % 2 == 0 else BELLOWS_B,
            0.0,
            True,
            close_ring=True,
            cap_start=True,
            cap_end=True,
        )

    for side in (-1.0, 1.0):
        for i in range(8):
            z = -0.55 + i * (1.10 / 7.0)
            builder.add_box(side * 1.085, 1.68, z, 0.030, 2.38, 0.045, DARK)

    # Centre bogie under the joint.
    for side in (-1.0, 1.0):
        for zc in (-0.34, 0.34):
            builder.add_cylinder("x", (side * 0.72, 0.33, zc), 0.33, 0.20, 12, DARK)
            builder.add_cylinder("x", (side * 0.72, 0.33, zc), 0.10, 0.24, 8, EQUIP)
        builder.add_box(side * 0.58, 0.37, 0.0, 0.08, 0.18, 1.22, DARK)
    builder.add_box(0.0, 0.42, 0.0, 1.28, 0.14, 0.26, DARK)

    # Roof insulating mounts.
    for x in (-0.52, 0.52):
        builder.add_box(x, 3.10, 0.0, 0.22, 0.12, 0.86, DARK)
        builder.add_cylinder("y", (x, 3.22, 0.0), 0.095, 0.18, 8, EQUIP)

    # Diamond/Z-arm pantograph, reaching Y=5.52 exactly.
    for x in (-0.48, 0.48):
        builder.add_bar((x, 3.24, 0.45), (x, 4.34, -0.78), 0.045, PANTO)
        builder.add_bar((x, 4.34, -0.78), (x, 5.48, 0.0), 0.045, PANTO)
    builder.add_bar((-0.48, 3.24, -0.45), (0.48, 4.34, 0.78), 0.04, PANTO)
    builder.add_bar((-0.48, 4.34, 0.78), (0.48, 3.24, -0.45), 0.04, PANTO)
    builder.add_bar((-0.48, 4.34, -0.78), (0.48, 4.34, 0.78), 0.04, PANTO)
    builder.add_bar((-0.48, 4.34, 0.78), (0.48, 4.34, -0.78), 0.04, PANTO)
    builder.add_box(0.0, 5.48, 0.0, 1.56, 0.08, 0.12, PANTO)
    builder.add_box(0.0, 5.5075, 0.0, 1.44, 0.025, 0.075, DARK)
    return builder


def build_door_leaf() -> MeshBuilder:
    builder = MeshBuilder()
    width = DOOR_WIDTH * 0.5
    height = DOOR_HEIGHT
    thickness = 0.018
    half_t = thickness * 0.5
    radius = 0.065
    outline = rounded_rect_points(width, height, radius, 2)
    n = len(outline)
    # Main panel: outward faces on both sides and a thin perimeter edge.
    verts: List[Vec3] = []
    for x in (-half_t, half_t):
        for u, v in outline:
            verts.append((x, v, u))
    faces: List[Tuple[int, ...]] = []
    # Center-fan faces on both sides.
    center_neg = (-half_t, 0.0, 0.0)
    center_pos = (half_t, 0.0, 0.0)
    fan_verts = [center_neg] + [(-half_t, v, u) for u, v in outline] + [center_pos] + [(half_t, v, u) for u, v in outline]
    for j in range(n):
        k = (j + 1) % n
        faces.append((0, 1 + k, 1 + j))
        faces.append((n + 1, n + 2 + j, n + 2 + k))
    # Perimeter edge between the two faces.
    for j in range(n):
        k = (j + 1) % n
        faces.append((1 + j, 1 + k, n + 2 + k, n + 2 + j))
    builder.add(fan_verts, faces, DOOR, 0.0, False)

    # Recessed-look glass on both sides.
    glass_outline = rounded_rect_points(0.42, 0.72, 0.055, 1)
    gn = len(glass_outline)
    glass_center_y = 0.34
    gv: List[Vec3] = []
    for x in (-half_t - 0.001, half_t + 0.001):
        gv.append((x, glass_center_y, 0.0))
        for u, v in glass_outline:
            gv.append((x, glass_center_y + v, u))
    gf: List[Tuple[int, ...]] = []
    for j in range(gn):
        k = (j + 1) % gn
        gf.append((0, 1 + k, 1 + j))
        gf.append((gn + 1, gn + 2 + j, gn + 2 + k))
    builder.add(gv, gf, GLASS, 0.55, False)

    # Gasket strips around the glass on both faces.
    gasket_y = 0.34
    for x in (-half_t - 0.002, half_t + 0.002):
        builder.add_quad((x, gasket_y - 0.37, -0.22), (x, gasket_y - 0.37, 0.22),
                         (x, gasket_y - 0.35, 0.22), (x, gasket_y - 0.35, -0.22), DARK)
        builder.add_quad((x, gasket_y + 0.35, -0.22), (x, gasket_y + 0.35, 0.22),
                         (x, gasket_y + 0.37, 0.22), (x, gasket_y + 0.37, -0.22), DARK)
        builder.add_quad((x, gasket_y - 0.35, -0.22), (x, gasket_y + 0.35, -0.22),
                         (x, gasket_y + 0.35, -0.20), (x, gasket_y - 0.35, -0.20), DARK)
        builder.add_quad((x, gasket_y - 0.35, 0.20), (x, gasket_y + 0.35, 0.20),
                         (x, gasket_y + 0.35, 0.22), (x, gasket_y - 0.35, 0.22), DARK)

    # Central seam and lower trim.
    for x in (-half_t - 0.002, half_t + 0.002):
        builder.add_quad((x, -height * 0.5 + 0.04, -0.012), (x, height * 0.5 - 0.04, -0.012),
                         (x, height * 0.5 - 0.04, 0.012), (x, -height * 0.5 + 0.04, 0.012), SEAM)
        builder.add_quad((x, -height * 0.5 + 0.06, -width * 0.42), (x, -height * 0.5 + 0.18, -width * 0.42),
                         (x, -height * 0.5 + 0.18, width * 0.42), (x, -height * 0.5 + 0.06, width * 0.42), SEAM)
    return builder


def main() -> None:
    mesh_builders = {
        "Section": build_section(),
        "Joint": build_joint(),
        "DoorLeaf": build_door_leaf(),
    }
    node_specs = {
        "Section": {"children": ["DoorLeaf"]},
        "Joint": {},
        "DoorLeaf": {},
    }
    build_and_write_glb(
        OUT_PATH,
        mesh_builders,
        node_specs,
        ["Section", "Joint"],
        "TrolleyBody",
        "Open Brookline trolley generator",
        metallic=0.25,
        roughness=0.34,
        max_bytes=MAX_BYTES,
    )
    inspect_glb(OUT_PATH, ("Section", "Joint", "DoorLeaf"), MAX_BYTES, ("Section", "Joint"))


if __name__ == "__main__":
    main()
