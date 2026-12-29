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
from typing import List

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts" / "lib"))

from vehicle_glb import (  # noqa: E402
    MeshBuilder, cabin, glazed_leaf, lamp_cluster, recessed_window, rounded_end,
    Vec3,
    build_and_write_glb,
    hex_rgb,
    inspect_glb,
    interp_profile,
)

OUT_PATH = ROOT / "public" / "models" / "blender" / "bus.glb"
MAX_BYTES = 350 * 1024

BUS_HALF_LENGTH = 6.0

SILVER = hex_rgb(0xD9DCDC)
YELLOW = hex_rgb(0xFFC72C)
GLASS = hex_rgb(0x132835)
ROOF = hex_rgb(0xB3B7B5)
EQUIP = hex_rgb(0x8F979A)
DARK = hex_rgb(0x1B1D1E)
DOOR = hex_rgb(0x2A3A42)
SEAM = hex_rgb(0xD5D9DA)
SKIRT = hex_rgb(0x2B2F31)
AMBER = hex_rgb(0xF0A21A)
LAMP = hex_rgb(0xF2E8C8)
TAIL = hex_rgb(0xC61D18)

SIDE_PROFILE = [
    (1.08, 0.25),
    (1.21, 0.46),
    (1.24, 1.20),
    (1.23, 2.05),
    (1.19, 2.62),
    (1.09, 2.87),
    (1.00, 2.94), (0.91, 2.98), (0.82, 3.01),
    (0.61, 3.045), (0.33, 3.064),
    (0.0, 3.07),
]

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
    (3.07, 5.25),
]
def side_x(y: float) -> float:
    return interp_profile(SIDE_PROFILE, y)


def add_side_shell(builder: MeshBuilder, side: float) -> None:
    zs = {-5.25, -5.18, -4.34, -4.14, -3.30, -3.10, -2.26, -2.06, -1.22,
          -1.04, -0.52, 0.14, 0.98, 1.18, 2.04, 2.24, 3.10, 3.30,
          0.0, 4.20, 3.89, 4.06, 4.72, 5.24, 5.25}
    for wheel_z in WHEEL_Z:
        zs.add(wheel_z - WHEEL_ARCH_RADIUS)
        zs.add(wheel_z + WHEEL_ARCH_RADIUS)
    z_values = sorted(zs)
    y_values = [0.25, 0.30, 0.46, 1.10, 1.12, 1.20, 1.38, 1.83, 2.28, 2.57, 2.87, 3.01, 3.07]
    y_values = sorted(set(y_values) | {y for _, y in SIDE_PROFILE})
    if side < 0:
        y_values = list(reversed(y_values))

    def skipped(z0: float, z1: float, y0: float, y1: float) -> bool:
        zm = (z0 + z1) * 0.5
        ym = (y0 + y1) * 0.5
        if side < 0:
            for zc in DOOR_CENTRES:
                if zc - DOOR_WIDTH * 0.5 - 1e-6 <= zm <= zc + DOOR_WIDTH * 0.5 + 1e-6 and DOOR_SILL < ym < DOOR_TOP:
                    return True
        if WINDOW_Y0 < ym < WINDOW_Y1 and any(a < zm < b for a, b in WINDOW_SPANS):
            return True
        for wheel_z in WHEEL_Z:
            if abs(zm - wheel_z) <= WHEEL_ARCH_RADIUS + 1e-6 and ym < 1.10:
                return True
        return False

    def face_color(i: int, j: int):
        ym = (y_values[j] + y_values[j + 1]) * 0.5
        if ym < 0.46:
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
        desired_normal=(-1.0, 0.0, 0.0),
    )
    for z_edge, normal_z in ((z0, 1.0), (z1, -1.0)):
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
        # 32-segment tyre and concentric hub, exactly grounded at y=0.
        builder.add_cylinder("x", (side * 1.065, WHEEL_RADIUS, zc), WHEEL_RADIUS, 0.25, 32, DARK)
        builder.add_cylinder("x", (side * 1.20, WHEEL_RADIUS, zc), 0.26, 0.04, 12, EQUIP)
        builder.add_cylinder("x", (side * 1.225, WHEEL_RADIUS, zc), 0.11, 0.025, 8, SEAM)
        # Arched fender and return into the wheel well.
        rings = []
        for i in range(25):
            t = math.pi * i / 24
            z = zc + .57 * math.cos(t)
            y = .51 + .57 * math.sin(t)
            rings.append([(side * side_x(1.10), 1.10, z), (side * side_x(y), y, z),
                          (side * 1.02, y, z)])
        builder.add_loft(rings if side > 0 else rings[::-1], SILVER, close_ring=False)
        # Dark arch liner visible above the tyre.
        builder.add_box(side * 1.03, 1.07, zc, 0.10, 0.10, WHEEL_ARCH_RADIUS * 2.0, DARK)
        builder.add_box(side * 0.55, 0.56, zc, 0.035, 1.06, WHEEL_ARCH_RADIUS * 1.85, DARK)


def add_roof(builder: MeshBuilder) -> None:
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
    builder.add_loft(rings[::-1], EQUIP, 0.0, True, close_ring=False,
                     cap_start=True, cap_end=True)
    for dx in (-0.28, 0.0, 0.28):
        builder.add_box(dx, top_y, -0.60, 0.13, 0.028, 1.70, DARK)


def add_ends(builder, glass):
    rounded_end(builder, glass, SIDE_PROFILE, FRONT_Z_STATIONS, 5.25,
                (1.30, 2.54), SILVER, DARK, GLASS, YELLOW, BUS_HALF_LENGTH, (2.72, 5.63, AMBER))
    rounded_end(builder, glass, SIDE_PROFILE, FRONT_Z_STATIONS, -5.25,
                (1.54, 2.36), SILVER, DARK, GLASS, YELLOW, BUS_HALF_LENGTH)
    for side in (-1, 1):
        lamp_cluster(builder, side * .90, .84, 5.675, side * .49, DARK, LAMP)
        lamp_cluster(builder, side * 1.02, 1.15, -5.625, side * (math.pi - .65), DARK, TAIL)


def add_mirrors_and_trim(builder: MeshBuilder) -> None:
    for side in (-1.0, 1.0):
        # Side destination sign panel above the passenger windows.
        builder.add_box(side * 1.15, 2.72, 2.80, .10, .26, 1.56, DARK)
        builder.add_box(side * 1.201, 2.72, 2.80, .004, .21, 1.49, AMBER, 0.75)
        # Compact mirror housing and arm, staying inside the 1.31 m half-width.
        builder.add_bar((side * 1.18, 2.00, 5.36), (side * 1.258, 2.15, 5.42), 0.035, DARK)
        builder.add_box(side * 1.262, 2.19, 5.42, 0.070, 0.25, 0.14, DARK)
        builder.add_box(side * 1.302, 2.19, 5.45, 0.010, 0.19, 0.10, GLASS)


def add_interior_floor(builder: MeshBuilder) -> None:
    builder.add_quad(
        (-1.04, 0.25, -5.25),
        (1.04, 0.25, -5.25),
        (1.04, 0.25, 5.25),
        (-1.04, 0.25, 5.25),
        SKIRT,
        desired_normal=(0.0, -1.0, 0.0),
    )


def build_body(glass) -> MeshBuilder:
    builder = MeshBuilder()
    add_side_shell(builder, -1.0)
    add_side_shell(builder, 1.0)
    add_roof(builder)
    add_ends(builder, glass)
    cabin(builder, WINDOW_SPANS, .59, .31, 2.48)
    add_mirrors_and_trim(builder)
    add_interior_floor(builder)

    for side in (-1.0, 1.0):
        for z0, z1 in WINDOW_SPANS:
            recessed_window(builder, glass, side, side_x, (z0, z1), WINDOW_Y0, WINDOW_Y1, DARK, GLASS)
        add_wheel_well(builder, side)
    for zc in DOOR_CENTRES:
        add_door_recess(builder, zc)
    return builder


def main() -> None:
    glass = MeshBuilder()
    mesh_builders = {"BusBody": build_body(glass), "BusGlass": glass}
    for name, cy, height in [("Front", .30, .84), ("Rear", .34, .92)]:
        leaf, pane = MeshBuilder(), MeshBuilder()
        glazed_leaf(leaf, pane, DOOR_WIDTH / 2, DOOR_HEIGHT, cy, .42, height, DOOR, DARK, GLASS)
        mesh_builders[name + "DoorLeaf"] = leaf
        mesh_builders[name + "DoorGlass"] = pane
    node_specs = {name: {} for name in mesh_builders}
    build_and_write_glb(
        OUT_PATH,
        mesh_builders,
        node_specs,
        list(mesh_builders),
        "BusBody",
        "Open Brookline bus generator",
        metallic=0.31,
        roughness=0.32,
        max_bytes=MAX_BYTES,
    )
    inspect_glb(OUT_PATH, tuple(mesh_builders), MAX_BYTES,
                tuple(mesh_builders))


if __name__ == "__main__":
    main()
