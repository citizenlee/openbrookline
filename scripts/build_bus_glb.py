#!/usr/bin/env python3
"""Build the sculpted Open Brookline Route 66 low-floor bus GLB.

Run with Blender in background mode:
  Blender --background --factory-startup --python scripts/build_bus_glb.py

Geometry is authored in runtime coordinates (+Y up, +Z forward, -X vehicle
right), converted to Blender coordinates with to_blender(), and written with
one shared vertex-colour material.  The canonical fallback writer emits the
same node and attribute contract as the Blender export.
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

OUT_PATH = ROOT / "public" / "models" / "blender" / "bus.glb"
MAX_BYTES = 220 * 1024

BUS_HALF_LENGTH = 6.0
BUS_HALF_WIDTH = 1.31

SILVER = hex_rgb(0xD9DCDC)
YELLOW = hex_rgb(0xFFC72C)
GLASS = hex_rgb(0x132835)
ROOF = hex_rgb(0xB3B7B5)
EQUIP = hex_rgb(0x8F979A)
DARK = hex_rgb(0x1B1D1E)
DOOR = hex_rgb(0x2A3A42)
SEAM = hex_rgb(0xD5D9DA)
SKIRT = hex_rgb(0x2B2F31)
WIND = hex_rgb(0x0F1B22)
AMBER = hex_rgb(0xF0A21A)
RED = hex_rgb(0xA11D16)
LAMP = hex_rgb(0xF2E8C8)
TAIL = hex_rgb(0xC61D18)

SIDE_PROFILE = [
    (1.08, 0.25),
    (1.21, 0.46),
    (1.24, 1.20),
    (1.23, 2.05),
    (1.19, 2.62),
    (1.09, 2.87),
    (0.82, 3.01),
    (0.0, 3.07),
]
FULL_PROFILE = SIDE_PROFILE

DOOR_CENTRES = (4.72, -0.52)
DOOR_WIDTH = 1.04
DOOR_SILL = 0.30
DOOR_HEIGHT = 2.27
DOOR_TOP = DOOR_SILL + DOOR_HEIGHT
WINDOW_Y0 = 1.38
WINDOW_Y1 = 2.28
WINDOW_SPANS = [
    (-5.18, -4.34),
    (-4.14, -3.30),
    (-3.10, -2.26),
    (-2.06, -1.22),
    (0.14, 0.98),
    (1.18, 2.04),
    (2.24, 3.10),
    (3.30, 4.06),
]
WHEEL_Z = (3.32, -3.66)
WHEEL_ARCH_RADIUS = 0.57
WHEEL_RADIUS = 0.51

CAB_SCALE_STATIONS = [
    (4.92, 1.00),
    (5.25, 0.988),
    (5.55, 0.925),
    (5.78, 0.840),
    (5.94, 0.720),
]
FRONT_Z_STATIONS = [
    (0.25, 5.62),
    (0.46, 5.76),
    (0.78, 5.84),
    (1.00, 5.88),
    (1.30, 5.90),
    (1.60, 5.88),
    (1.95, 5.82),
    (2.30, 5.77),
    (2.60, 5.65),
    (2.72, 5.58),
    (2.87, 5.48),
    (3.01, 5.38),
    (3.07, 5.26),
]
REAR_Z_STATIONS = [
    (0.25, -5.62),
    (0.46, -5.76),
    (0.78, -5.84),
    (1.00, -5.88),
    (1.30, -5.90),
    (1.60, -5.88),
    (1.95, -5.82),
    (2.30, -5.77),
    (2.60, -5.65),
    (2.72, -5.58),
    (2.87, -5.48),
    (3.01, -5.38),
    (3.07, -5.26),
]


def half_width(y: float) -> float:
    return interp_profile(FULL_PROFILE, y)


def side_x(y: float) -> float:
    return interp_profile(SIDE_PROFILE, y)


def cab_scale(z: float) -> float:
    return interp_stations(CAB_SCALE_STATIONS, z)


def front_center_z(y: float) -> float:
    return interp_stations(FRONT_Z_STATIONS, y)


def rear_center_z(y: float) -> float:
    return interp_stations(REAR_Z_STATIONS, y)


def edge_blend(y: float, y0: float, y1: float, margin: float = 0.12) -> float:
    frac = clamp((y - y0) / (y1 - y0), 0.0, 1.0)
    return smoothstep(min(frac, 1.0 - frac) / margin)


def add_side_shell(builder: MeshBuilder, side: float) -> None:
    zs = {-5.25, -5.18, -4.34, -4.14, -3.30, -3.10, -2.26, -2.06, -1.22,
          -1.04, -0.52, 0.14, 0.98, 1.18, 2.04, 2.24, 3.10, 3.30,
          3.89, 4.06, 4.72, 5.24, 5.25}
    for wheel_z in WHEEL_Z:
        zs.add(wheel_z - WHEEL_ARCH_RADIUS)
        zs.add(wheel_z + WHEEL_ARCH_RADIUS)
    z_values = sorted(zs)
    y_values = [0.25, 0.30, 0.46, 1.02, 1.20, 1.38, 1.83, 2.28, 2.57, 2.87, 3.01, 3.07]
    if side < 0:
        y_values = list(reversed(y_values))

    def skipped(z0: float, z1: float, y0: float, y1: float) -> bool:
        zm = (z0 + z1) * 0.5
        ym = (y0 + y1) * 0.5
        if side < 0:
            for zc in DOOR_CENTRES:
                if zc - DOOR_WIDTH * 0.5 - 1e-6 <= zm <= zc + DOOR_WIDTH * 0.5 + 1e-6 and DOOR_SILL < ym < DOOR_TOP:
                    return True
        for z0w, z1w in WINDOW_SPANS:
            pane_radius = 0.065
            overlaps_z = z0 < z1w - pane_radius and z1 > z0w + pane_radius
            overlaps_y = y0 < WINDOW_Y1 - pane_radius and y1 > WINDOW_Y0 + pane_radius
            if overlaps_z and overlaps_y:
                return True
        for wheel_z in WHEEL_Z:
            if abs(zm - wheel_z) <= WHEEL_ARCH_RADIUS + 1e-6 and ym < 1.06:
                return True
        return False

    def face_color(i: int, j: int):
        ym = (y_values[j] + y_values[j + 1]) * 0.5
        if ym < 0.30:
            return SKIRT
        if 1.12 <= ym <= 1.38:
            return YELLOW
        if ym > 2.62:
            return ROOF if ym > 2.90 else SILVER
        return SILVER

    rings: List[List[Vec3]] = []
    for z in z_values:
        rings.append([(side * side_x(y), y, z) for y in y_values])

    def skip(i: int, j: int) -> bool:
        return skipped(z_values[i], z_values[i + 1], y_values[j], y_values[j + 1])

    builder.add_loft(rings, SILVER, 0.0, True, close_ring=False,
                     cap_start=False, cap_end=False, skip=skip,
                     face_color=face_color)


def add_curved_window(builder: MeshBuilder, side: float, z0: float, z1: float) -> None:
    zc = (z0 + z1) * 0.5
    yc = (WINDOW_Y0 + WINDOW_Y1) * 0.5
    height = WINDOW_Y1 - WINDOW_Y0
    outer = rounded_rect_points(z1 - z0 + 0.07, height + 0.09, 0.08, 1)
    inner = rounded_rect_points(z1 - z0 - 0.055, height - 0.07, 0.065, 1)
    n = len(outer)
    frame_outer: List[Vec3] = []
    frame_inner: List[Vec3] = []
    glass: List[Vec3] = []
    for u, v in outer:
        y = yc + v
        frame_outer.append((side * (side_x(y) + 0.004), y, zc + u))
    for u, v in inner:
        y = yc + v
        frame_inner.append((side * (side_x(y) + 0.004), y, zc + u))
        glass.append((side * (side_x(y) - 0.028), y, zc + u))
    verts = frame_outer + frame_inner + glass
    faces: List[Tuple[int, ...]] = []
    for j in range(n):
        k = (j + 1) % n
        faces.append((j, k, n + k, n + j))
        # Leave the pane opening clear; the glass grid below is the only
        # surface inside the frame.
    a, b, c = verts[faces[0][0]], verts[faces[0][1]], verts[faces[0][2]]
    nx = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1])
    if nx * side < 0.0:
        faces = [(f[0], f[2], f[1], f[3]) for f in faces]
    builder.add(verts, faces, DARK, 0.0, False)

    # Curved glazing grid recessed inside the frame.
    rows = [WINDOW_Y0 + 0.04, WINDOW_Y1 - 0.04]
    cols = [z0 + 0.04, zc, z1 - 0.04]
    grid_verts: List[Vec3] = []
    for y in rows:
        for z in cols:
            grid_verts.append((side * (side_x(y) - 0.030), y, z))
    grid_faces: List[Tuple[int, ...]] = []
    for i in range(len(rows) - 1):
        for j in range(len(cols) - 1):
            a = i * len(cols) + j
            b = i * len(cols) + j + 1
            c = (i + 1) * len(cols) + j + 1
            d = (i + 1) * len(cols) + j
            grid_faces.append((a, b, c, d))
    a, b, c = grid_verts[grid_faces[0][0]], grid_verts[grid_faces[0][1]], grid_verts[grid_faces[0][2]]
    nx = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1])
    if nx * side < 0.0:
        grid_faces = [(f[0], f[3], f[2], f[1]) for f in grid_faces]
    builder.add(grid_verts, grid_faces, GLASS, 0.55, True)


def add_door_recess(builder: MeshBuilder, zc: float) -> None:
    z0 = zc - DOOR_WIDTH * 0.5
    z1 = zc + DOOR_WIDTH * 0.5
    x_outer = -1.24
    x_inner = -0.48
    # Dark interior back wall and jambs.
    builder.add_quad(
        (x_inner, DOOR_SILL, z0),
        (x_inner, DOOR_SILL, z1),
        (x_inner, DOOR_TOP, z1),
        (x_inner, DOOR_TOP, z0),
        DARK,
        desired_normal=(1.0, 0.0, 0.0),
    )
    for z_edge, normal_z in ((z0, -1.0), (z1, 1.0)):
        builder.add_quad(
            (x_inner, DOOR_SILL, z_edge),
            (x_outer, DOOR_SILL, z_edge),
            (x_outer, DOOR_TOP, z_edge),
            (x_inner, DOOR_TOP, z_edge),
            DARK,
            desired_normal=(0.0, 0.0, normal_z),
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
    # Interior low-floor step and dark side liner.
    builder.add_box(-0.68, DOOR_SILL - 0.015, zc, 0.74, 0.04, DOOR_WIDTH - 0.06, SEAM)
    builder.add_box(-0.52, DOOR_SILL + 0.17, zc, 0.34, 0.34, DOOR_WIDTH - 0.08, SKIRT)
    builder.add_box(-1.08, DOOR_TOP + 0.035, zc, 0.30, 0.07, DOOR_WIDTH + 0.12, DARK)
    for z_edge in (z0 - 0.025, z1 + 0.025):
        builder.add_box(-1.12, 1.435, z_edge, 0.22, DOOR_HEIGHT, 0.06, SEAM)


def add_wheel_well(builder: MeshBuilder, side: float) -> None:
    for zc in WHEEL_Z:
        # 20-segment tyre and concentric hub, exactly grounded at y=0.
        builder.add_cylinder("x", (side * 1.065, WHEEL_RADIUS, zc), WHEEL_RADIUS, 0.25, 20, DARK)
        builder.add_cylinder("x", (side * 1.20, WHEEL_RADIUS, zc), 0.26, 0.04, 12, EQUIP)
        builder.add_cylinder("x", (side * 1.225, WHEEL_RADIUS, zc), 0.11, 0.025, 8, SEAM)
        # Dark arch liner visible above the tyre.
        builder.add_box(side * 1.03, 1.07, zc, 0.10, 0.10, WHEEL_ARCH_RADIUS * 2.0, DARK)
        builder.add_box(side * 0.55, 0.56, zc, 0.035, 1.06, WHEEL_ARCH_RADIUS * 1.85, DARK)


def add_roof(builder: MeshBuilder) -> None:
    roof_profile = SIDE_PROFILE[5:]
    front = [(x, y, 4.92) for x, y in roof_profile]
    rear = [(x, y, -4.92) for x, y in roof_profile]
    # Traverse front-to-rear so the curved roof winding points upward.
    builder.add_loft([front, rear], ROOF, 0.0, True, close_ring=False,
                     cap_start=False, cap_end=False)
    builder.add_planar_polygon(front, ROOF, 0.0, False, (0.0, 0.0, 1.0), center_fan=True)
    builder.add_planar_polygon(rear, ROOF, 0.0, False, (0.0, 0.0, -1.0), center_fan=True)

    # One streamlined rooftop AC/hybrid shroud rising to about y=3.35.
    stations = [
        (-3.20, 0.42, 0.02),
        (-2.80, 0.70, 0.07),
        (-2.15, 0.94, 0.13),
        (-1.25, 1.00, 0.16),
        (0.15, 1.00, 0.16),
        (0.95, 0.92, 0.13),
        (1.55, 0.68, 0.07),
        (1.90, 0.38, 0.02),
    ]
    base_y = 3.04
    top_y = 3.35
    rings: List[List[Vec3]] = []
    for z, wf, hf in stations:
        w = 0.78 * wf
        ytop = base_y + (top_y - base_y) * (hf / 0.16)
        rings.append([
            (-w, base_y, z),
            (-w * 1.03, base_y + 0.025, z),
            (-w * 0.82, ytop - 0.025, z),
            (-w * 0.42, ytop, z),
            (0.0, ytop + 0.012, z),
            (w * 0.42, ytop, z),
            (w * 0.82, ytop - 0.025, z),
            (w * 1.03, base_y + 0.025, z),
            (w, base_y, z),
        ])
    builder.add_loft(rings, EQUIP, 0.0, True, close_ring=False,
                     cap_start=True, cap_end=True)
    for dx in (-0.28, 0.0, 0.28):
        builder.add_box(dx, top_y + 0.004, -0.60, 0.13, 0.012, 3.30, DARK)


def add_front_fascia(builder: MeshBuilder) -> None:
    y_rows = [0.25, 0.46, 0.78, 1.00, 1.30, 1.60, 1.95, 2.30, 2.60, 2.72, 2.87, 3.01, 3.07]
    u_cols = [-1.0, -0.72, -0.38, 0.0, 0.38, 0.72, 1.0]
    boundary_z = 5.25
    verts: List[Vec3] = []
    for y in y_rows:
        edge = edge_blend(y, 0.25, 3.07, 0.12)
        for u in u_cols:
            z = boundary_z + (front_center_z(y) - boundary_z) * (1.0 - u * u) * edge
            x = u * half_width(y) * cab_scale(z)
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
    builder.add(verts, faces, SILVER, 0.0, True)

    # Wrap-around black windshield mask and raked curved glazing.
    mask_rows = [1.18, 1.45, 1.90, 2.35, 2.69]
    mask_cols = [-0.98, -0.72, -0.38, 0.0, 0.38, 0.72, 0.98]
    mask_verts: List[Vec3] = []
    for y in mask_rows:
        edge = edge_blend(y, 0.25, 3.07, 0.12)
        for u in mask_cols:
            z = boundary_z + (front_center_z(y) - boundary_z) * (1.0 - u * u) * edge + 0.028
            x = u * half_width(y) * cab_scale(z)
            mask_verts.append((x, y, z))
    mask_faces: List[Tuple[int, ...]] = []
    for i in range(len(mask_rows) - 1):
        for j in range(len(mask_cols) - 1):
            a = i * len(mask_cols) + j
            b = a + 1
            c = (i + 1) * len(mask_cols) + j + 1
            d = (i + 1) * len(mask_cols) + j
            mask_faces.append((a, b, c, d))
    builder.add(mask_verts, mask_faces, DARK, 0.0, True)

    glass_rows = [1.30, 1.60, 1.95, 2.30, 2.60]
    glass_cols = [-0.92, -0.70, -0.46, -0.22, 0.0, 0.22, 0.46, 0.70, 0.92]
    glass_verts: List[Vec3] = []
    for y in glass_rows:
        edge = edge_blend(y, 0.25, 3.07, 0.12)
        for u in glass_cols:
            z = boundary_z + (front_center_z(y) - boundary_z) * (1.0 - u * u) * edge + 0.050
            x = u * half_width(y) * cab_scale(z)
            glass_verts.append((x, y, z))
    glass_faces: List[Tuple[int, ...]] = []
    for i in range(len(glass_rows) - 1):
        for j in range(len(glass_cols) - 1):
            a = i * len(glass_cols) + j
            b = a + 1
            c = (i + 1) * len(glass_cols) + j + 1
            d = (i + 1) * len(glass_cols) + j
            glass_faces.append((a, b, c, d))
    builder.add(glass_verts, glass_faces, GLASS, 0.55, True)

    # Curved brow and A-pillars.
    for side in (-1.0, 1.0):
        x0 = side * 0.86
        x1 = side * 0.76
        builder.add_bar((x0, 1.20, front_center_z(1.20) + 0.06),
                        (x1, 2.66, front_center_z(2.66) + 0.06), 0.05, DARK)
    builder.add_bar((-0.92, 2.69, front_center_z(2.69) + 0.06),
                    (0.92, 2.69, front_center_z(2.69) + 0.06), 0.055, DARK)
    builder.add_bar((-0.94, 1.18, front_center_z(1.18) + 0.06),
                    (0.94, 1.18, front_center_z(1.18) + 0.06), 0.05, DARK)

    # Amber destination sign housing on the front brow.
    sign_z = front_center_z(2.74) + 0.08
    builder.add_box(0.0, 2.74, sign_z - 0.015, 1.56, 0.30, 0.04, DARK)
    builder.add_box(0.0, 2.74, sign_z + 0.008, 1.48, 0.23, 0.014, AMBER, 0.85)

    # Headlight housings and glowing lenses.
    for x in (-0.90, 0.90):
        builder.add_cylinder("z", (x, 0.84, 5.91), 0.17, 0.055, 10, DARK)
        builder.add_cylinder("z", (x, 0.84, 5.95), 0.125, 0.018, 10, LAMP, 0.85)

    # Curved lower bumper reaching z=6.0.
    x_stations = [-1.08, -0.88, -0.56, 0.0, 0.56, 0.88, 1.08]
    rings: List[List[Vec3]] = []
    for x in x_stations:
        bulge = math.sqrt(max(0.0, 1.0 - (x / 1.10) ** 2))
        zc = 5.80 + 0.145 * bulge
        half_z = 0.055
        y0, y1 = 0.31, 0.59
        radius = 0.065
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


def add_rear_fascia(builder: MeshBuilder) -> None:
    y_rows = [0.25, 0.46, 0.78, 1.00, 1.30, 1.60, 1.95, 2.30, 2.60, 2.72, 2.87, 3.01, 3.07]
    u_cols = [-1.0, -0.72, -0.38, 0.0, 0.38, 0.72, 1.0]
    boundary_z = -5.25
    verts: List[Vec3] = []
    for y in y_rows:
        edge = edge_blend(y, 0.25, 3.07, 0.12)
        for u in u_cols:
            z = boundary_z + (rear_center_z(y) - boundary_z) * (1.0 - u * u) * edge
            x = u * half_width(y) * cab_scale(z)
            verts.append((x, y, z))
    cols = len(u_cols)
    faces: List[Tuple[int, ...]] = []
    for i in range(len(y_rows) - 1):
        for j in range(cols - 1):
            a = i * cols + j
            b = i * cols + j + 1
            c = (i + 1) * cols + j + 1
            d = (i + 1) * cols + j
            # Rear faces outward toward -Z.
            faces.append((a, d, c, b))
    builder.add(verts, faces, SILVER, 0.0, True)

    # Inset rear window and dark surround.
    rear_z = rear_center_z(1.98) - 0.045
    builder.add_rounded_panel_xy(rear_z + 0.015, 0.0, 1.98, 1.92, 1.02, 0.12, DARK,
                                 segments=2, normal=-1.0)
    builder.add_rounded_panel_xy(rear_z - 0.006, 0.0, 1.98, 1.72, 0.82, 0.10, GLASS,
                                 glow=0.55, segments=2, normal=-1.0)

    # Vertical rear lamp clusters.
    for x in (-1.02, 1.02):
        builder.add_rounded_panel_xy(rear_z + 0.02, x, 1.15, 0.16, 0.54, 0.05, DARK,
                                     segments=1, normal=-1.0)
        builder.add_rounded_panel_xy(rear_z - 0.005, x, 1.15, 0.09, 0.44, 0.03, TAIL,
                                     glow=0.65, segments=1, normal=-1.0)

    # Rear bumper.
    x_stations = [-1.08, -0.88, -0.56, 0.0, 0.56, 0.88, 1.08]
    rings: List[List[Vec3]] = []
    for x in x_stations:
        bulge = math.sqrt(max(0.0, 1.0 - (x / 1.10) ** 2))
        zc = -5.80 - 0.145 * bulge
        half_z = 0.055
        y0, y1 = 0.30, 0.58
        radius = 0.055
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


def add_mirrors_and_trim(builder: MeshBuilder) -> None:
    for side in (-1.0, 1.0):
        # Side destination sign panel above the passenger windows.
        builder.add_box(side * 1.13, 2.73, 2.80, 0.022, 0.25, 1.65, DARK)
        builder.add_box(side * 1.145, 2.73, 2.80, 0.008, 0.19, 1.58, AMBER, 0.75)
        # Compact mirror housing and arm, staying inside the 1.31 m half-width.
        builder.add_bar((side * 1.18, 2.00, 5.36), (side * 1.258, 2.15, 5.42), 0.035, DARK)
        builder.add_box(side * 1.262, 2.19, 5.42, 0.070, 0.25, 0.14, DARK)
        builder.add_box(side * 1.302, 2.19, 5.45, 0.010, 0.19, 0.10, GLASS, 0.25)


def add_interior_floor(builder: MeshBuilder) -> None:
    builder.add_quad(
        (-1.04, 0.25, -5.25),
        (1.04, 0.25, -5.25),
        (1.04, 0.25, 5.25),
        (-1.04, 0.25, 5.25),
        SKIRT,
        desired_normal=(0.0, -1.0, 0.0),
    )


def build_body() -> MeshBuilder:
    builder = MeshBuilder()
    add_side_shell(builder, -1.0)
    add_side_shell(builder, 1.0)
    add_roof(builder)
    add_front_fascia(builder)
    add_rear_fascia(builder)
    add_mirrors_and_trim(builder)
    add_interior_floor(builder)

    for side in (-1.0, 1.0):
        for z0, z1 in WINDOW_SPANS:
            add_curved_window(builder, side, z0, z1)
        add_wheel_well(builder, side)
    for zc in DOOR_CENTRES:
        add_door_recess(builder, zc)
    return builder


def build_door_leaf(height: float, glass_height: float, name: str) -> MeshBuilder:
    builder = MeshBuilder()
    width = DOOR_WIDTH * 0.5
    thickness = 0.018
    half_t = thickness * 0.5
    radius = 0.055
    outline = rounded_rect_points(width, height, radius, 1)
    n = len(outline)
    # Two-sided panel with center fans and perimeter edge.
    center_neg = (-half_t, 0.0, 0.0)
    center_pos = (half_t, 0.0, 0.0)
    verts = [center_neg] + [(-half_t, v, u) for u, v in outline] + [center_pos] + [(half_t, v, u) for u, v in outline]
    faces: List[Tuple[int, ...]] = []
    for j in range(n):
        k = (j + 1) % n
        faces.append((0, 1 + k, 1 + j))
        faces.append((n + 1, n + 2 + j, n + 2 + k))
        faces.append((1 + j, 1 + k, n + 2 + k, n + 2 + j))
    builder.add(verts, faces, DOOR, 0.0, False)

    glass_y = 0.30 if name == "FrontDoorLeaf" else 0.34
    glass_w = 0.42
    glass_outline = rounded_rect_points(glass_w, glass_height, 0.045, 1)
    gn = len(glass_outline)
    gv: List[Vec3] = []
    for x in (-half_t - 0.001, half_t + 0.001):
        gv.append((x, glass_y, 0.0))
        for u, v in glass_outline:
            gv.append((x, glass_y + v, u))
    gf: List[Tuple[int, ...]] = []
    for j in range(gn):
        k = (j + 1) % gn
        gf.append((0, 1 + k, 1 + j))
        gf.append((gn + 1, gn + 2 + j, gn + 2 + k))
    builder.add(gv, gf, GLASS, 0.55, False)

    # Gasket bands and lower trim on both faces.
    half_glass_h = glass_height * 0.5
    for x in (-half_t - 0.002, half_t + 0.002):
        for y in (glass_y - half_glass_h - 0.015, glass_y + half_glass_h + 0.015):
            builder.add_quad((x, y - 0.015, -glass_w * 0.5 - 0.015),
                             (x, y - 0.015, glass_w * 0.5 + 0.015),
                             (x, y + 0.015, glass_w * 0.5 + 0.015),
                             (x, y + 0.015, -glass_w * 0.5 - 0.015), DARK)
        for z in (-glass_w * 0.5 - 0.015, glass_w * 0.5 + 0.015):
            builder.add_quad((x, glass_y - half_glass_h, z - 0.015),
                             (x, glass_y - half_glass_h, z + 0.015),
                             (x, glass_y + half_glass_h, z + 0.015),
                             (x, glass_y + half_glass_h, z - 0.015), DARK)
        builder.add_quad((x, -height * 0.5 + 0.05, -0.012),
                         (x, height * 0.5 - 0.05, -0.012),
                         (x, height * 0.5 - 0.05, 0.012),
                         (x, -height * 0.5 + 0.05, 0.012), SEAM)
        builder.add_quad((x, -height * 0.5 + 0.07, -width * 0.42),
                         (x, -height * 0.5 + 0.19, -width * 0.42),
                         (x, -height * 0.5 + 0.19, width * 0.42),
                         (x, -height * 0.5 + 0.07, width * 0.42), SEAM)
    return builder


def main() -> None:
    mesh_builders = {
        "BusBody": build_body(),
        "FrontDoorLeaf": build_door_leaf(DOOR_HEIGHT, 0.84, "FrontDoorLeaf"),
        "RearDoorLeaf": build_door_leaf(DOOR_HEIGHT, 0.92, "RearDoorLeaf"),
    }
    node_specs = {
        "BusBody": {},
        "FrontDoorLeaf": {},
        "RearDoorLeaf": {},
    }
    build_and_write_glb(
        OUT_PATH,
        mesh_builders,
        node_specs,
        ["BusBody", "FrontDoorLeaf", "RearDoorLeaf"],
        "BusBody",
        "Open Brookline bus generator",
        metallic=0.31,
        roughness=0.32,
        max_bytes=MAX_BYTES,
    )
    inspect_glb(OUT_PATH, ("BusBody", "FrontDoorLeaf", "RearDoorLeaf"), MAX_BYTES,
                ("BusBody", "FrontDoorLeaf", "RearDoorLeaf"))


if __name__ == "__main__":
    main()
