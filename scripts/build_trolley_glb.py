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
    rounded_rect_points,
)

OUT_PATH = ROOT / "public" / "models" / "blender" / "trolley.glb"
MAX_BYTES = 420 * 1024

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
BELLOWS_A = hex_rgb(0x26292B)
BELLOWS_B = hex_rgb(0x34383A)
PANTO = hex_rgb(0x33383A)
AMBER = hex_rgb(0xF0A21A)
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
# Sample an elliptical crown from the shoulder to the roof centre.
CROWN = [(.98 * math.cos(i * math.pi / 24), 2.93 + .29 * math.sin(i * math.pi / 24))
         for i in range(13)]
ROOF_PROFILE = [(-x, y) for x, y in CROWN[:-1]] + CROWN[::-1]
FULL_PROFILE = SIDE_PROFILE + CROWN[1:]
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
    (3.12, 10.68), (3.19, 10.40),
    (3.22, 9.95),
]


def side_x(y: float) -> float:
    return interp_profile(SIDE_PROFILE, y)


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
    y_values = sorted(set(y_values) | {y for _, y in SIDE_PROFILE})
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
            desired_normal=(0.0, 0.0, 1.0 if z_edge == z0 else -1.0),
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
    ring_start = [(x, y, SECTION_START) for x, y in ROOF_PROFILE]
    builder.add_loft([ring_a, ring_start], ROOF, close_ring=False)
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
        rings.append([(-w * math.cos(t), base_y + (top_y - base_y) * math.sin(t), zc + dz)
                      for t in (math.pi * i / 16 for i in range(17))])
    builder.add_loft(rings[::-1], EQUIP, 0.0, True, close_ring=False, cap_start=True, cap_end=True)
    for dx in (-.18, 0, .18):
        builder.add_box(dx, top - .012, zc, .10, .035, length * .35, DARK)


def add_nose(builder, glass):
    rounded_end(builder, glass, FULL_PROFILE, FRONT_Z_STATIONS, 9.95,
                (1.47, 2.32), SILVER, DARK, GLASS, GREEN, 11.21, (2.66, 10.9, AMBER), cab_sides=True)
    for side in (-1, 1):
        lamp_cluster(builder, side * .72, .92, 10.80, side * .70, DARK, LAMP)

    # Coupler tip at Z=11.30.
    builder.add_box(0.0, 0.55, 11.19, 0.34, 0.20, 0.16, DARK)
    builder.add_box(0.0, 0.55, 11.27, 0.22, 0.10, 0.06, EQUIP)


def add_side_details(builder: MeshBuilder) -> None:
    for side in (-1.0, 1.0):
        # Side destination sign housing.
        builder.add_box(side * 1.022, 2.68, 5.60, 0.084, 0.28, 1.74, DARK)
        builder.add_box(side * 1.065, 2.68, 5.60, 0.004, 0.22, 1.70, AMBER, 0.75)


def build_section(glass) -> MeshBuilder:
    builder = MeshBuilder()
    add_side_shell(builder, -1.0)
    add_side_shell(builder, 1.0)
    add_roof_crown(builder)
    for zc in (3.3, 6.0, 8.5):
        add_fairing(builder, zc, 1.72, 1.32, 3.37)
    add_nose(builder, glass)
    cabin(builder, WINDOW_SPANS, .51, .39, 2.46)
    add_side_details(builder)

    for side in (-1.0, 1.0):
        for z0, z1 in WINDOW_SPANS:
            recessed_window(builder, glass, side, side_x, (z0, z1), 1.42, 2.37, DARK, GLASS)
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
    core_profile = rounded_rect_points(2.04, 2.52, 0.09, 4)
    core_zs = [-0.86, -0.64, -0.40, -0.20, 0.0, 0.20, 0.40, 0.64, 0.86]
    core_rings = [[(u, 1.68 + v, z) for u, v in core_profile] for z in core_zs]
    builder.add_loft(core_rings, DARK, 0.0, True, close_ring=True, cap_start=True, cap_end=True)

    # Each fold rolls back into the core, with no exposed rib ends.
    for i in range(7):
        z = (i - 3) * .135
        rings = []
        for dz, bulge in [(-.065, 0), (-.022, .08), (.022, .08), (.065, 0)]:
            outline = rounded_rect_points(2.02 + 2 * bulge, 2.50 + 2 * bulge, .12, 3)
            rings.append([(u, 1.68 + v, z + dz) for u, v in outline])
        builder.add_loft(rings, BELLOWS_A if i % 2 == 0 else BELLOWS_B)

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


def main() -> None:
    glass, leaf, pane = MeshBuilder(), MeshBuilder(), MeshBuilder()
    glazed_leaf(leaf, pane, DOOR_WIDTH / 2, DOOR_HEIGHT, .32, .47, .78, DOOR, DARK, GLASS)
    mesh_builders = {
        "Section": build_section(glass), "Joint": build_joint(), "DoorLeaf": leaf,
        "Glass": glass, "DoorGlass": pane,
    }
    node_specs = {name: {} for name in mesh_builders}
    node_specs["Section"]["children"] = ["DoorLeaf", "Glass"]
    node_specs["DoorLeaf"]["children"] = ["DoorGlass"]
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
    inspect_glb(OUT_PATH, tuple(mesh_builders), MAX_BYTES, ("Section", "Joint"))


if __name__ == "__main__":
    main()
