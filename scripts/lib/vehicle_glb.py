"""Shared geometry and GLB-writing helpers for Open Brookline vehicles.

The module has no third-party dependencies. Geometry is authored in runtime
coordinates (+Y up, +Z forward, -X vehicle right), converted to Blender with
to_blender(), and written to glTF with the exact attribute contract used by the
viewer: float32 POSITION/NORMAL, normalized uint8 COLOR_0, explicit float32
_GLOW, and uint16 indices.
"""
from __future__ import annotations

import json
import math
import struct
from array import array
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Iterable, List, Optional, Sequence, Tuple


Vec3 = Tuple[float, float, float]
Vec2 = Tuple[float, float]
Color = Tuple[float, float, float]


def to_blender(x: float, y: float, z: float) -> Vec3:
    return (x, -z, y)


def srgb_to_linear(value: int) -> float:
    c = value / 255.0
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_rgb(value: int) -> Color:
    return (
        srgb_to_linear((value >> 16) & 255),
        srgb_to_linear((value >> 8) & 255),
        srgb_to_linear(value & 255),
    )


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def smoothstep(t: float) -> float:
    t = clamp(t, 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def interp_profile(profile: Sequence[Tuple[float, float]], y: float) -> float:
    """Linearly interpolate the half-width at height y in an (x, y) profile."""
    if y <= profile[0][1]:
        return profile[0][0]
    for (x0, y0), (x1, y1) in zip(profile, profile[1:]):
        if y <= y1:
            t = 0.0 if abs(y1 - y0) < 1e-12 else (y - y0) / (y1 - y0)
            return lerp(x0, x1, t)
    return profile[-1][0]


def interp_stations(stations: Sequence[Tuple[float, float]], z: float) -> float:
    if z <= stations[0][0]:
        return stations[0][1]
    for (z0, v0), (z1, v1) in zip(stations, stations[1:]):
        if z <= z1:
            t = 0.0 if abs(z1 - z0) < 1e-12 else (z - z0) / (z1 - z0)
            return lerp(v0, v1, t)
    return stations[-1][1]


def _cross(a: Vec3, b: Vec3) -> Vec3:
    return (
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    )


def _sub(a: Vec3, b: Vec3) -> Vec3:
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _add(a: Vec3, b: Vec3) -> Vec3:
    return (a[0] + b[0], a[1] + b[1], a[2] + b[2])


def _mul(a: Vec3, scale: float) -> Vec3:
    return (a[0] * scale, a[1] * scale, a[2] * scale)


def _dot(a: Vec3, b: Vec3) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _length(a: Vec3) -> float:
    return math.sqrt(_dot(a, a))


def _normalize(a: Vec3) -> Vec3:
    length = _length(a)
    return (0.0, 1.0, 0.0) if length < 1e-12 else (a[0] / length, a[1] / length, a[2] / length)


def _signed_area_2d(points: Sequence[Vec2]) -> float:
    area = 0.0
    for i, (x0, y0) in enumerate(points):
        x1, y1 = points[(i + 1) % len(points)]
        area += x0 * y1 - x1 * y0
    return area * 0.5


def _point_in_triangle_2d(point: Vec2, a: Vec2, b: Vec2, c: Vec2) -> bool:
    px, py = point
    ax, ay = a
    bx, by = b
    cx, cy = c
    d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by)
    d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy)
    d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay)
    has_neg = d1 < -1e-10 or d2 < -1e-10 or d3 < -1e-10
    has_pos = d1 > 1e-10 or d2 > 1e-10 or d3 > 1e-10
    return not (has_neg and has_pos)


def triangulate_polygon(points: Sequence[Vec2]) -> List[Tuple[int, int, int]]:
    """Triangulate a simple polygon with ear clipping, preserving winding."""
    count = len(points)
    if count < 3:
        return []
    if count == 3:
        return [(0, 1, 2)]
    area = _signed_area_2d(points)
    order = list(range(count)) if area >= 0.0 else list(reversed(range(count)))
    triangles: List[Tuple[int, int, int]] = []
    guard = 0
    while len(order) > 3 and guard < count * count * 4:
        guard += 1
        clipped = False
        for index in range(len(order)):
            i0 = order[(index - 1) % len(order)]
            i1 = order[index]
            i2 = order[(index + 1) % len(order)]
            a, b, c = points[i0], points[i1], points[i2]
            cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
            if cross <= 1e-11:
                continue
            contains = False
            for other in order:
                if other in (i0, i1, i2):
                    continue
                if _point_in_triangle_2d(points[other], a, b, c):
                    contains = True
                    break
            if contains:
                continue
            triangles.append((i0, i1, i2))
            order.pop(index)
            clipped = True
            break
        if not clipped:
            break
    if len(order) == 3:
        triangles.append((order[0], order[1], order[2]))
    elif len(order) > 3:
        for index in range(1, len(order) - 1):
            triangles.append((order[0], order[index], order[index + 1]))
    if area < 0.0:
        triangles = [(a, c, b) for a, b, c in triangles]
    return triangles


def rounded_rect_points(width: float, height: float, radius: float,
                        segments: int = 3) -> List[Vec2]:
    """Return CCW perimeter points for a rounded rectangle centred at (0, 0)."""
    half_w, half_h = width * 0.5, height * 0.5
    radius = clamp(radius, 0.0, min(half_w, half_h))
    if radius < 1e-6:
        return [(-half_w, -half_h), (half_w, -half_h), (half_w, half_h), (-half_w, half_h)]
    points: List[Vec2] = []
    corners = [
        (half_w - radius, -half_h + radius, -math.pi * 0.5, 0.0),
        (half_w - radius, half_h - radius, 0.0, math.pi * 0.5),
        (-half_w + radius, half_h - radius, math.pi * 0.5, math.pi),
        (-half_w + radius, -half_h + radius, math.pi, math.pi * 1.5),
    ]
    for cx, cy, a0, a1 in corners:
        for step in range(segments + 1):
            angle = lerp(a0, a1, step / segments)
            points.append((cx + math.cos(angle) * radius, cy + math.sin(angle) * radius))
    return points


def arc_points(radius: float, start_angle: float, end_angle: float,
               segments: int) -> List[Vec2]:
    return [
        (math.cos(lerp(start_angle, end_angle, i / segments)) * radius,
         math.sin(lerp(start_angle, end_angle, i / segments)) * radius)
        for i in range(segments + 1)
    ]


@dataclass
class Part:
    verts: List[Vec3]
    faces: List[Tuple[int, ...]]
    color: Color
    glow: float = 0.0
    smooth: bool = True


@dataclass
class MeshBuilder:
    parts: List[Part] = field(default_factory=list)

    def add(self, verts: Sequence[Vec3], faces: Sequence[Sequence[int]], color: Color,
            glow: float = 0.0, smooth: bool = True) -> None:
        self.parts.append(Part([tuple(v) for v in verts], [tuple(f) for f in faces], color, glow, smooth))

    def add_triangle(self, a: Vec3, b: Vec3, c: Vec3, color: Color,
                     glow: float = 0.0, smooth: bool = False) -> None:
        self.add([a, b, c], [(0, 1, 2)], color, glow, smooth)

    def add_quad(self, a: Vec3, b: Vec3, c: Vec3, d: Vec3, color: Color,
                 glow: float = 0.0, smooth: bool = False,
                 desired_normal: Optional[Vec3] = None) -> None:
        if desired_normal is not None:
            normal = _cross(_sub(b, a), _sub(c, a))
            if _dot(normal, desired_normal) < 0.0:
                b, d = d, b
        self.add([a, b, c, d], [(0, 1, 2, 3)], color, glow, smooth)

    def add_box(self, x: float, y: float, z: float, w: float, h: float, d: float,
                color: Color, glow: float = 0.0, smooth: bool = False) -> None:
        hx, hy, hz = w * 0.5, h * 0.5, d * 0.5
        verts = [
            (x - hx, y - hy, z - hz), (x + hx, y - hy, z - hz),
            (x + hx, y + hy, z - hz), (x - hx, y + hy, z - hz),
            (x - hx, y - hy, z + hz), (x + hx, y - hy, z + hz),
            (x + hx, y + hy, z + hz), (x - hx, y + hy, z + hz),
        ]
        faces = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
        self.add(verts, faces, color, glow, smooth)

    def add_bar(self, a: Vec3, b: Vec3, thickness: float, color: Color,
                glow: float = 0.0, smooth: bool = False) -> None:
        direction = _sub(b, a)
        length = _length(direction)
        if length < 1e-8:
            return
        u = _mul(direction, 1.0 / length)
        ref = (0.0, 1.0, 0.0) if abs(u[1]) < 0.92 else (1.0, 0.0, 0.0)
        s = _normalize(_cross(u, ref))
        t = _normalize(_cross(u, s))
        half = thickness * 0.5
        verts: List[Vec3] = []
        for along in (0.0, length):
            for ss, tt in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                verts.append(_add(_add(_add(a, _mul(u, along)), _mul(s, half * ss)), _mul(t, half * tt)))
        faces = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
        self.add(verts, faces, color, glow, smooth)

    def add_cylinder(self, axis: str, center: Vec3, radius: float, length: float,
                     segments: int, color: Color, glow: float = 0.0,
                     caps: bool = True) -> None:
        cx, cy, cz = center
        half = length * 0.5
        side_verts: List[Vec3] = []
        for side in (-half, half):
            for i in range(segments):
                angle = 2.0 * math.pi * i / segments
                ca, sa = math.cos(angle), math.sin(angle)
                if axis == "x":
                    side_verts.append((cx + side, cy + ca * radius, cz + sa * radius))
                elif axis == "y":
                    side_verts.append((cx + ca * radius, cy + side, cz + sa * radius))
                else:
                    side_verts.append((cx + ca * radius, cy + sa * radius, cz + side))
        faces: List[Tuple[int, ...]] = []
        for i in range(segments):
            j = (i + 1) % segments
            faces.append((i, j, segments + j, segments + i))
        self.add(side_verts, faces, color, glow, True)
        if caps:
            cap_verts = side_verts[:segments] + side_verts[segments:]
            cap_faces = [tuple(range(segments - 1, -1, -1)), tuple(range(segments, segments * 2))]
            self.add(cap_verts, cap_faces, color, glow, False)

    def add_planar_polygon(self, points: Sequence[Vec3], color: Color,
                           glow: float = 0.0, smooth: bool = False,
                           desired_normal: Optional[Vec3] = None,
                           center_fan: bool = False) -> None:
        if len(points) < 3:
            return
        if center_fan:
            center = (
                sum(p[0] for p in points) / len(points),
                sum(p[1] for p in points) / len(points),
                sum(p[2] for p in points) / len(points),
            )
            verts = [center] + list(points)
            faces = [(0, i + 1, ((i + 1) % len(points)) + 1) for i in range(len(points))]
        else:
            verts = list(points)
            faces = []
            axis_u = _sub(points[1], points[0])
            ref = (1.0, 0.0, 0.0) if abs(axis_u[0]) < 0.8 else (0.0, 1.0, 0.0)
            v = _normalize(_cross(axis_u, ref))
            u = _normalize(_cross(v, axis_u))
            origin = points[0]
            flat = [(_dot(_sub(p, origin), u), _dot(_sub(p, origin), v)) for p in points]
            faces = triangulate_polygon(flat)
        if desired_normal is not None:
            n = _cross(_sub(verts[faces[0][1]], verts[faces[0][0]]),
                       _sub(verts[faces[0][2]], verts[faces[0][0]]))
            if _dot(n, desired_normal) < 0.0:
                faces = [(f[0], f[2], f[1]) for f in faces]
        self.add(verts, faces, color, glow, smooth)

    def add_rounded_panel_yz(self, side: float, x: float, zc: float, yc: float,
                             width: float, height: float, radius: float, color: Color,
                             glow: float = 0.0, segments: int = 2,
                             center_fan: bool = True) -> None:
        outline = rounded_rect_points(width, height, radius, segments)
        points = [(x, yc + v, zc + u) for u, v in outline]
        self.add_planar_polygon(points, color, glow, False, (side, 0.0, 0.0), center_fan)

    def add_rounded_panel_xy(self, z: float, xc: float, yc: float,
                             width: float, height: float, radius: float, color: Color,
                             glow: float = 0.0, segments: int = 2,
                             center_fan: bool = True, normal: float = 1.0) -> None:
        outline = rounded_rect_points(width, height, radius, segments)
        points = [(xc + u, yc + v, z) for u, v in outline]
        self.add_planar_polygon(points, color, glow, False, (0.0, 0.0, normal), center_fan)

    def add_rounded_frame_yz(self, side: float, x_surface: float, zc: float, yc: float,
                             width: float, height: float, radius: float, frame: float,
                             depth: float, color: Color, glow: float = 0.0,
                             segments: int = 2) -> None:
        outer = rounded_rect_points(width, height, radius, segments)
        inner = rounded_rect_points(width - frame * 2.0, height - frame * 2.0,
                                    max(0.0, radius - frame), segments)
        x_in = x_surface - depth
        x_out = x_surface
        verts: List[Vec3] = []
        for xx in (x_in, x_out):
            for u, v in outer:
                verts.append((xx, yc + v, zc + u))
            for u, v in inner:
                verts.append((xx, yc + v, zc + u))
        n = len(outer)
        o0, i0, o1, i1 = 0, n, 2 * n, 3 * n
        faces: List[Tuple[int, ...]] = []
        for j in range(n):
            k = (j + 1) % n
            faces.append((o1 + j, o1 + k, i1 + k, i1 + j))
            faces.append((o0 + j, o0 + k, o1 + k, o1 + j))
        # Orient the whole ring toward the requested side.
        normal = _cross(_sub(verts[faces[0][1]], verts[faces[0][0]]),
                        _sub(verts[faces[0][2]], verts[faces[0][0]]))
        if _dot(normal, (side, 0.0, 0.0)) < 0.0:
            faces = [(f[0], f[2], f[1], f[3]) if len(f) == 4 else (f[0], f[2], f[1]) for f in faces]
        self.add(verts, faces, color, glow, False)

    def add_loft(self, rings: Sequence[Sequence[Vec3]], color: Color,
                 glow: float = 0.0, smooth: bool = True,
                 close_ring: bool = True, cap_start: bool = False,
                 cap_end: bool = False, skip: Optional[Callable[[int, int], bool]] = None,
                 face_color: Optional[Callable[[int, int], Optional[Color]]] = None,
                 face_glow: Optional[Callable[[int, int], Optional[float]]] = None) -> None:
        if len(rings) < 2 or not rings[0]:
            return
        ring_len = len(rings[0])
        verts: List[Vec3] = []
        for ring in rings:
            if len(ring) != ring_len:
                raise ValueError("loft rings must have equal length")
            verts.extend(ring)
        grouped: dict[Tuple[Color, float], List[Tuple[int, ...]]] = {}
        segments = ring_len if close_ring else ring_len - 1
        for i in range(len(rings) - 1):
            for j in range(segments):
                if skip is not None and skip(i, j):
                    continue
                k = (j + 1) % ring_len
                a = i * ring_len + j
                b = i * ring_len + k
                c = (i + 1) * ring_len + k
                d = (i + 1) * ring_len + j
                color_for_face = color
                glow_for_face = glow
                if face_color is not None:
                    chosen = face_color(i, j)
                    if chosen is not None:
                        color_for_face = chosen
                if face_glow is not None:
                    chosen_glow = face_glow(i, j)
                    if chosen_glow is not None:
                        glow_for_face = chosen_glow
                grouped.setdefault((color_for_face, glow_for_face), []).append((a, b, c, d))
        for (face_color_value, face_glow), faces in grouped.items():
            self.add(verts, faces, face_color_value, face_glow, smooth)
        if cap_start:
            cap_verts = list(rings[0])
            center = (
                sum(p[0] for p in cap_verts) / ring_len,
                sum(p[1] for p in cap_verts) / ring_len,
                sum(p[2] for p in cap_verts) / ring_len,
            )
            cap_all = [center] + cap_verts
            cap_faces = [(0, ((j + 1) % ring_len) + 1, j + 1) for j in range(ring_len)]
            self.add(cap_all, cap_faces, color, glow, False)
        if cap_end:
            cap_verts = list(rings[-1])
            center = (
                sum(p[0] for p in cap_verts) / ring_len,
                sum(p[1] for p in cap_verts) / ring_len,
                sum(p[2] for p in cap_verts) / ring_len,
            )
            cap_all = [center] + cap_verts
            cap_faces = [(0, j + 1, ((j + 1) % ring_len) + 1) for j in range(ring_len)]
            self.add(cap_all, cap_faces, color, glow, False)

    def add_loft_rounded_rect(self, stations: Sequence[Tuple[float, float, float, float, float, float]],
                              color: Color, glow: float = 0.0, segments: int = 2,
                              smooth: bool = True, cap_start: bool = True,
                              cap_end: bool = True) -> None:
        """stations: (z, half_width, y_bottom, y_top, corner_radius, half_width_y_scale)."""
        rings: List[List[Vec3]] = []
        for z, half_width, y_bottom, y_top, radius, _ in stations:
            height = y_top - y_bottom
            outline = rounded_rect_points(half_width * 2.0, height, radius, segments)
            yc = (y_bottom + y_top) * 0.5
            rings.append([(u, yc + v, z) for u, v in outline])
        self.add_loft(rings, color, glow, smooth, True, cap_start, cap_end)


def _triangles_for_face(face: Sequence[int], points: Sequence[Vec3]) -> List[Tuple[int, int, int]]:
    if len(face) == 3:
        return [(face[0], face[1], face[2])]
    if len(face) == 4:
        return [(face[0], face[1], face[2]), (face[0], face[2], face[3])]
    axis_u = _sub(points[face[1]], points[face[0]])
    ref = (1.0, 0.0, 0.0) if abs(axis_u[0]) < 0.8 else (0.0, 1.0, 0.0)
    v = _normalize(_cross(axis_u, ref))
    u = _normalize(_cross(v, axis_u))
    origin = points[face[0]]
    flat = [(_dot(_sub(points[idx], origin), u), _dot(_sub(points[idx], origin), v)) for idx in face]
    return [(face[a], face[b], face[c]) for a, b, c in triangulate_polygon(flat)]


def assemble_mesh(mesh: MeshBuilder) -> dict:
    """Build deduplicated indexed arrays with smooth or flat normals."""
    positions: List[Vec3] = []
    normals: List[Vec3] = []
    colors: List[Tuple[int, int, int, int]] = []
    glows: List[float] = []
    indices: List[int] = []
    vertex_cache: dict[Tuple, int] = {}

    for part in mesh.parts:
        triangles: List[Tuple[int, int, int]] = []
        for face in part.faces:
            if len(face) < 3:
                continue
            triangles.extend(_triangles_for_face(face, part.verts))
        if not triangles:
            continue
        accum: List[Vec3] = [(0.0, 0.0, 0.0)] * len(part.verts)
        face_normals: List[Vec3] = []
        for ia, ib, ic in triangles:
            normal = _cross(_sub(part.verts[ib], part.verts[ia]), _sub(part.verts[ic], part.verts[ia]))
            face_normals.append(normal)
            if part.smooth:
                accum[ia] = _add(accum[ia], normal)
                accum[ib] = _add(accum[ib], normal)
                accum[ic] = _add(accum[ic], normal)
        if part.smooth:
            smooth_normals = [_normalize(n) for n in accum]
        else:
            smooth_normals = []
        color_u8 = tuple(max(0, min(255, int(round(c * 255.0)))) for c in part.color) + (255,)
        glow_f32 = struct.unpack("<f", struct.pack("<f", float(part.glow)))[0]
        for triangle_index, (ia, ib, ic) in enumerate(triangles):
            face_normal = _normalize(face_normals[triangle_index])
            for raw_index in (ia, ib, ic):
                normal = smooth_normals[raw_index] if part.smooth else face_normal
                position = part.verts[raw_index]
                key = (
                    round(position[0], 5), round(position[1], 5), round(position[2], 5),
                    round(normal[0], 4), round(normal[1], 4), round(normal[2], 4),
                    color_u8, glow_f32,
                )
                vertex_index = vertex_cache.get(key)
                if vertex_index is None:
                    vertex_index = len(positions)
                    vertex_cache[key] = vertex_index
                    positions.append(position)
                    normals.append(normal)
                    colors.append(color_u8)
                    glows.append(glow_f32)
                indices.append(vertex_index)
    if len(positions) > 65535:
        raise ValueError(f"mesh has {len(positions)} vertices, exceeding uint16 index capacity")
    return {
        "positions": positions,
        "normals": normals,
        "colors": colors,
        "glows": glows,
        "indices": indices,
    }


def _append_view(chunks: List[bytes], byte_length: int, data: bytes,
                 target: Optional[int] = None) -> Tuple[int, int, int]:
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
    return byte_length, offset, len(chunks) - 1


def _write_glb_arrays(out_path: Path, mesh_arrays: dict, mesh_names: Sequence[str],
                      node_specs: dict, scene_nodes: Sequence[str], material_name: str,
                      generator: str, metallic: float, roughness: float,
                      max_bytes: Optional[int]) -> None:
    """Write prepared vertex/index arrays with the canonical glTF contract."""
    gltf = {
        "asset": {"version": "2.0", "generator": generator},
        "scene": 0,
        "scenes": [{"name": "VehicleScene", "nodes": []}],
        "nodes": [],
        "materials": [{
            "name": material_name,
            "doubleSided": True,
            "pbrMetallicRoughness": {
                "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
                "metallicFactor": metallic,
                "roughnessFactor": roughness,
            },
            "extras": {"vertexColor": "Color", "roughness": roughness, "metallic": metallic},
        }],
        "meshes": [],
        "buffers": [{"byteLength": 0}],
        "bufferViews": [],
        "accessors": [],
    }
    chunks: List[bytes] = []
    byte_length = 0

    def add_view(data: bytes, target: Optional[int] = None) -> int:
        nonlocal byte_length
        byte_length, _, view_index = _append_view(chunks, byte_length, data, target)
        view = {"buffer": 0, "byteOffset": 0, "byteLength": len(data)}
        # Recover the offset from the appended view state.
        view["byteOffset"] = byte_length - len(data)
        if target is not None:
            view["target"] = target
        gltf["bufferViews"].append(view)
        return len(gltf["bufferViews"]) - 1

    def add_accessor(view: int, component: int, count: int, typ: str,
                     minmax: Optional[List[List[float]]] = None,
                     normalized: bool = False) -> int:
        accessor = {
            "bufferView": view,
            "componentType": component,
            "count": count,
            "type": typ,
        }
        if minmax is not None:
            accessor["min"], accessor["max"] = minmax
        if normalized:
            accessor["normalized"] = True
        gltf["accessors"].append(accessor)
        return len(gltf["accessors"]) - 1

    mesh_index_by_name: dict[str, int] = {}
    for name in mesh_names:
        data = mesh_arrays[name]
        positions = data["positions"]
        normals = data["normals"]
        colors = data["colors"]
        glows = data["glows"]
        indices = data["indices"]
        pos_arr = array("f", (component for point in positions for component in point))
        nor_arr = array("f", (component for normal in normals for component in normal))
        col_arr = array("B", (component for color in colors for component in color))
        glow_arr = array("f", glows)
        idx_arr = array("H", indices)
        pos_view = add_view(pos_arr.tobytes(), 34962)
        nor_view = add_view(nor_arr.tobytes(), 34962)
        col_view = add_view(col_arr.tobytes(), 34962)
        glow_view = add_view(glow_arr.tobytes(), 34962)
        idx_view = add_view(idx_arr.tobytes(), 34963)
        mins = [min(point[axis] for point in positions) for axis in range(3)]
        maxs = [max(point[axis] for point in positions) for axis in range(3)]
        pos_acc = add_accessor(pos_view, 5126, len(positions), "VEC3", [mins, maxs])
        nor_acc = add_accessor(nor_view, 5126, len(normals), "VEC3")
        col_acc = add_accessor(col_view, 5121, len(colors), "VEC4", normalized=True)
        glow_acc = add_accessor(glow_view, 5126, len(glows), "SCALAR")
        idx_acc = add_accessor(idx_view, 5123, len(indices), "SCALAR")
        gltf["meshes"].append({
            "name": name + "Mesh",
            "primitives": [{
                "attributes": {
                    "POSITION": pos_acc,
                    "NORMAL": nor_acc,
                    "COLOR_0": col_acc,
                    "_GLOW": glow_acc,
                },
                "indices": idx_acc,
                "material": 0,
                "mode": 4,
            }],
        })
        mesh_index_by_name[name] = len(gltf["meshes"]) - 1

    node_index_by_name: dict[str, int] = {}
    for name in node_specs:
        node = {"name": name, "mesh": mesh_index_by_name[name]}
        spec = node_specs[name]
        if spec.get("translation") is not None:
            node["translation"] = list(spec["translation"])
        if spec.get("rotation") is not None:
            node["rotation"] = list(spec["rotation"])
        gltf["nodes"].append(node)
        node_index_by_name[name] = len(gltf["nodes"]) - 1
    for name, spec in node_specs.items():
        children = spec.get("children") or []
        if children:
            gltf["nodes"][node_index_by_name[name]]["children"] = [node_index_by_name[child] for child in children]
    gltf["scenes"][0]["nodes"] = [node_index_by_name[name] for name in scene_nodes]
    gltf["buffers"][0]["byteLength"] = byte_length
    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    json_bytes += b" " * ((-len(json_bytes)) % 4)
    bin_bytes = b"".join(chunks) + b"\x00" * ((-byte_length) % 4)
    total = 12 + 8 + len(json_bytes) + 8 + len(bin_bytes)
    if max_bytes is not None and total > max_bytes:
        raise RuntimeError(f"GLB size {total} exceeds {max_bytes} bytes")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with out_path.open("wb") as handle:
        handle.write(struct.pack("<4sII", b"glTF", 2, total))
        handle.write(struct.pack("<I4s", len(json_bytes), b"JSON"))
        handle.write(json_bytes)
        handle.write(struct.pack("<I4s", len(bin_bytes), b"BIN\x00"))
        handle.write(bin_bytes)


def write_glb(out_path: Path, mesh_builders: dict, node_specs: dict,
              scene_nodes: Sequence[str], material_name: str,
              generator: str = "Open Brookline vehicle generator",
              metallic: float = 0.25, roughness: float = 0.34,
              max_bytes: Optional[int] = None) -> None:
    """Write one shared vertex-colour material and one indexed primitive per mesh."""
    mesh_names = list(mesh_builders.keys())
    mesh_arrays = {name: assemble_mesh(mesh_builders[name]) for name in mesh_names}
    _write_glb_arrays(out_path, mesh_arrays, mesh_names, node_specs, scene_nodes,
                      material_name, generator, metallic, roughness, max_bytes)


def _read_glb_accessor(doc: dict, binary: bytes, index: int) -> List[Tuple[float, ...]]:
    accessor = doc["accessors"][index]
    view = doc["bufferViews"][accessor["bufferView"]]
    component_type = accessor["componentType"]
    component_size = {5121: 1, 5123: 2, 5125: 4, 5126: 4}[component_type]
    components = {"SCALAR": 1, "VEC3": 3, "VEC4": 4}[accessor["type"]]
    stride = view.get("byteStride", component_size * components)
    offset = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
    count = accessor["count"]
    normalized = bool(accessor.get("normalized"))
    output: List[Tuple[float, ...]] = []
    for row in range(count):
        values: List[float] = []
        base = offset + row * stride
        for component in range(components):
            at = base + component * component_size
            if component_type == 5126:
                values.append(struct.unpack_from("<f", binary, at)[0])
            elif component_type == 5121:
                value = binary[at]
                values.append(value / 255.0 if normalized else float(value))
            elif component_type == 5123:
                value = struct.unpack_from("<H", binary, at)[0]
                values.append(value / 65535.0 if normalized else float(value))
            elif component_type == 5125:
                values.append(float(struct.unpack_from("<I", binary, at)[0]))
            else:
                raise ValueError(f"unsupported GLB accessor component {component_type}")
        output.append(tuple(values))
    return output


def normalize_blender_glb(raw_path: Path, out_path: Path, node_specs: dict,
                          scene_nodes: Sequence[str], material_name: str,
                          generator: str, metallic: float, roughness: float,
                          max_bytes: Optional[int] = None) -> None:
    """Normalize an actual Blender GLB export to the shared attribute contract.

    Blender writes COLOR_0 as normalized uint16 and may preserve other
    exporter-specific details.  This reads the exported geometry and emits the
    exact uint8/float32/aligned accessors required by the viewer and verifiers.
    """
    data = raw_path.read_bytes()
    json_length = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20:20 + json_length].decode("utf-8"))
    bin_start = 20 + json_length
    bin_length = struct.unpack_from("<I", data, bin_start)[0]
    binary = data[bin_start + 8:bin_start + 8 + bin_length]
    old_nodes = doc.get("nodes", [])
    old_meshes = doc.get("meshes", [])
    old_node_by_name = {node.get("name"): node for node in old_nodes}
    mesh_arrays: dict[str, dict] = {}
    mesh_names = list(node_specs.keys())
    for name in mesh_names:
        old_node = old_node_by_name.get(name)
        if old_node is None or "mesh" not in old_node:
            raise ValueError(f"Blender export lacks mesh node {name}")
        old_mesh = old_meshes[old_node["mesh"]]
        primitives = old_mesh.get("primitives", [])
        if len(primitives) != 1:
            raise ValueError(f"Blender export {name} must have one primitive")
        primitive = primitives[0]
        attributes = primitive.get("attributes", {})
        positions = _read_glb_accessor(doc, binary, attributes["POSITION"])
        normals = _read_glb_accessor(doc, binary, attributes["NORMAL"])
        colors_raw = _read_glb_accessor(doc, binary, attributes["COLOR_0"])
        glow_key = "_GLOW" if "_GLOW" in attributes else "_glow"
        glows = _read_glb_accessor(doc, binary, attributes[glow_key])
        indices_raw = _read_glb_accessor(doc, binary, primitive["indices"])
        indices = [int(round(value[0])) for value in indices_raw]
        colors = [
            tuple(max(0, min(255, int(round(component * 255.0)))) for component in color[:3]) + (255,)
            for color in colors_raw
        ]
        mesh_arrays[name] = {
            "positions": [tuple(point) for point in positions],
            "normals": [tuple(normal) for normal in normals],
            "colors": colors,
            "glows": [float(glow[0]) for glow in glows],
            "indices": indices,
        }
    _write_glb_arrays(out_path, mesh_arrays, mesh_names, node_specs, scene_nodes,
                      material_name, generator, metallic, roughness, max_bytes)


def _create_blender_scene(mesh_builders: dict, node_specs: dict, material_name: str,
                          metallic: float, roughness: float) -> bool:
    try:
        import bpy
        import bmesh  # noqa: F401
        _ = bpy.data
    except Exception:
        return False
    try:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        material = bpy.data.materials.new(material_name)
        material.use_nodes = True
        nodes = material.node_tree.nodes
        links = material.node_tree.links
        bsdf = nodes.get("Principled BSDF")
        if bsdf is not None:
            bsdf.inputs["Roughness"].default_value = roughness
            bsdf.inputs["Metallic"].default_value = metallic
            color_node = nodes.new("ShaderNodeVertexColor")
            color_node.layer_name = "Color"
            links.new(color_node.outputs["Color"], bsdf.inputs["Base Color"])

        objects = {}
        for name, builder in mesh_builders.items():
            mesh = bpy.data.meshes.new(name + "Mesh")
            obj = bpy.data.objects.new(name, mesh)
            bpy.context.collection.objects.link(obj)
            bm = bmesh.new()
            part_by_vertex: List[Tuple[Color, float]] = []
            for part in builder.parts:
                base = len(bm.verts)
                for vertex in part.verts:
                    bm.verts.new(to_blender(*vertex))
                bm.verts.ensure_lookup_table()
                for face in part.faces:
                    try:
                        bm_face = bm.faces.new([bm.verts[base + idx] for idx in face])
                        bm_face.smooth = part.smooth
                    except ValueError:
                        pass
                part_by_vertex.extend([(part.color, part.glow)] * len(part.verts))
            bm.normal_update()
            bm.to_mesh(mesh)
            bm.free()
            mesh.update()
            color_attr = mesh.color_attributes.new(name="Color", type="FLOAT_COLOR", domain="CORNER")
            try:
                mesh.color_attributes.active_color = color_attr
            except Exception:
                pass
            glow_attr = mesh.attributes.new(name="_GLOW", type="FLOAT", domain="CORNER")
            colors: List[float] = []
            glows: List[float] = []
            for polygon in mesh.polygons:
                for loop_index in polygon.loop_indices:
                    vertex_index = mesh.loops[loop_index].vertex_index
                    color, glow = part_by_vertex[vertex_index]
                    colors.extend((color[0], color[1], color[2], 1.0))
                    glows.append(glow)
            color_attr.data.foreach_set("color", colors)
            glow_attr.data.foreach_set("value", glows)
            mesh.materials.append(material)
            objects[name] = obj
        for name, spec in node_specs.items():
            obj = objects[name]
            for child in spec.get("children") or []:
                objects[child].parent = obj
        return True
    except Exception as exc:
        print(f"Blender scene setup skipped ({exc}); using canonical fallback writer")
        return False


def build_and_write_glb(out_path: Path, mesh_builders: dict, node_specs: dict,
                        scene_nodes: Sequence[str], material_name: str,
                        generator: str, metallic: float = 0.25,
                        roughness: float = 0.34,
                        max_bytes: Optional[int] = None) -> None:
    """Create the Blender scene when available, then write the canonical GLB."""
    in_blender = _create_blender_scene(mesh_builders, node_specs, material_name, metallic, roughness)
    if in_blender:
        try:
            import bpy
            temp_path = out_path.with_suffix(".blender-tmp.glb")
            out_path.parent.mkdir(parents=True, exist_ok=True)
            bpy.ops.export_scene.gltf(
                filepath=str(temp_path),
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
            normalize_blender_glb(
                temp_path, out_path, node_specs, scene_nodes, material_name,
                generator, metallic, roughness, max_bytes,
            )
            temp_path.unlink(missing_ok=True)
            return
        except Exception as exc:
            temp_path = out_path.with_suffix(".blender-tmp.glb")
            temp_path.unlink(missing_ok=True)
            print(f"Blender glTF export skipped ({exc}); using canonical writer")
    write_glb(out_path, mesh_builders, node_specs, scene_nodes, material_name,
              generator, metallic, roughness, max_bytes)


def inspect_glb(path: Path, expected_meshes: Sequence[str], max_bytes: int,
                expected_top_nodes: Optional[Sequence[str]] = None) -> dict:
    data = path.read_bytes()
    if len(data) > max_bytes:
        raise RuntimeError(f"GLB size {len(data)} exceeds {max_bytes} bytes")
    magic, version, total = struct.unpack_from("<4sII", data, 0)
    if magic != b"glTF" or version != 2 or total != len(data):
        raise RuntimeError("invalid GLB header")
    json_length, json_type = struct.unpack_from("<I4s", data, 12)
    if json_type != b"JSON":
        raise RuntimeError("missing JSON chunk")
    doc = json.loads(data[20:20 + json_length].decode("utf-8"))
    bin_start = 20 + json_length
    bin_length, bin_type = struct.unpack_from("<I4s", data, bin_start)
    if bin_type != b"BIN\x00":
        raise RuntimeError("missing BIN chunk")
    binary = data[bin_start + 8:bin_start + 8 + bin_length]
    accessors = doc.get("accessors", [])
    views = doc.get("bufferViews", [])
    nodes = doc.get("nodes", [])
    meshes = doc.get("meshes", [])
    node_by_name = {node.get("name"): node for node in nodes}
    if expected_top_nodes is not None:
        top = [nodes[index].get("name") for index in doc.get("scenes", [{}])[0].get("nodes", [])]
        if sorted(top) != sorted(expected_top_nodes):
            raise RuntimeError(f"unexpected top-level nodes {top}")
    component_size = {5121: 1, 5123: 2, 5125: 4, 5126: 4}
    component_count = {"SCALAR": 1, "VEC3": 3, "VEC4": 4}
    report = {}
    for name in expected_meshes:
        node = node_by_name.get(name)
        if node is None:
            raise RuntimeError(f"missing node {name}")
        mesh = meshes[node["mesh"]]
        primitives = mesh.get("primitives", [])
        if len(primitives) != 1:
            raise RuntimeError(f"{name} must have one primitive")
        primitive = primitives[0]
        attributes = primitive.get("attributes", {})
        for required in ("POSITION", "NORMAL", "COLOR_0", "_GLOW"):
            if required not in attributes:
                raise RuntimeError(f"{name} missing {required}")
        for attr, component_type, typ in (
            ("POSITION", 5126, "VEC3"),
            ("NORMAL", 5126, "VEC3"),
            ("COLOR_0", 5121, "VEC4"),
            ("_GLOW", 5126, "SCALAR"),
        ):
            accessor = accessors[attributes[attr]]
            if accessor["componentType"] != component_type or accessor["type"] != typ:
                raise RuntimeError(f"{name} {attr} has wrong accessor format")
            view = views[accessor["bufferView"]]
            offset = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
            stride = view.get("byteStride", component_size[component_type] * component_count[typ])
            if attr == "_GLOW" and (offset % 4 != 0 or stride % 4 != 0):
                raise RuntimeError(f"{name} _GLOW is not 4-byte aligned")
        index_accessor = accessors[primitive["indices"]]
        if index_accessor["componentType"] != 5123 or index_accessor["type"] != "SCALAR":
            raise RuntimeError(f"{name} indices must be uint16 SCALAR")
        position_accessor = accessors[attributes["POSITION"]]
        report[name] = {
            "vertices": position_accessor["count"],
            "triangles": index_accessor["count"] // 3,
            "bounds_min": [round(v, 4) for v in position_accessor["min"]],
            "bounds_max": [round(v, 4) for v in position_accessor["max"]],
        }
    report["bytes"] = len(data)
    print(json.dumps(report, sort_keys=True))
    return report


def recessed_window(body, glass, side, profile, span, bottom, top, trim, tint):
    """Join a rounded gasket to its pane with a continuous recessed reveal."""
    a, b = span
    z, y = (a + b) / 2, (bottom + top) / 2

    def loop(pad, depth):
        outline = rounded_rect_points(b - a + pad, top - bottom + pad, .064, 3)
        return [(side * (profile(y + v) + depth), y + v, z + u) for u, v in outline]

    rim = loop(-.065, .005)
    # A flat pane follows the average rake. Sampling the curved body at each
    # corner would kink reflections along the fan's triangle boundaries.
    x0, x1 = profile(bottom + .0325), profile(top - .0325)
    pane = [(side * (lerp(x0, x1, (v - bottom - .0325) / (top - bottom - .065)) - .026), v, u)
            for _, v, u in rim]
    rings = [loop(.074, .005), rim, pane]
    if side > 0:
        rings = [ring[::-1] for ring in rings]
    body.add_loft(rings, trim, cap_start=False, cap_end=False)
    glass.add_planar_polygon(pane, tint, smooth=True, desired_normal=(side, 0, 0), center_fan=True)


def cabin(body, spans, width, floor, ceiling):
    """Illustrative recessed lining, seat backs and overhead lighting."""
    a, b = spans[0][0] - .08, spans[-1][1] + .08
    lining, seat = hex_rgb(0x242934), hex_rgb(0x25394A)
    for y, glow, ny in [(floor, .04, 1), (ceiling, .42, -1)]:
        body.add_quad((-width, y, a), (width, y, a), (width, y, b), (-width, y, b),
                      lining, glow, desired_normal=(0, ny, 0))
    for side in (-1, 1):
        x = side * width
        for i, (lo, hi) in enumerate(spans):
            # Carry the liner behind mullions, stopping short of vestibules.
            start = (spans[i - 1][1] + lo) / 2 if i and lo - spans[i - 1][1] < .4 else lo - .09
            end = (spans[i + 1][0] + hi) / 2 if i + 1 < len(spans) and spans[i + 1][0] - hi < .4 else hi + .09
            for y0, y1, glow in [(1.1, 2.14, .54), (2.14, ceiling, .95)]:
                body.add_quad((x, y0, start), (x, y1, start), (x, y1, end), (x, y0, end),
                              lining, glow, desired_normal=(side, 0, 0))
            body.add_box(x + side * .18, 1.23, lo + .23, .36, .86, .09, seat, .035)


def glazed_leaf(body, glass, width, height, cy, w, h, paint, trim, tint):
    """Thin framed door with an open aperture and one two-sided pane."""
    outer = rounded_rect_points(width, height, .045, 3)
    inner = [(u, cy + v) for u, v in rounded_rect_points(w, h, .045, 3)]
    def ring(x, outline):
        return [(x, v, u) for u, v in outline]
    for side in (-1, 1):
        loops = [ring(side * .009, outer), ring(side * .009, inner)]
        body.add_loft(loops if side < 0 else loops[::-1], paint, cap_start=False, cap_end=False)
    body.add_loft([ring(.009, outer), ring(-.009, outer)], trim, cap_start=False, cap_end=False)
    body.add_loft([ring(-.009, inner), ring(.009, inner)], trim, cap_start=False, cap_end=False)
    glass.add_planar_polygon(ring(0, inner), tint, desired_normal=(-1, 0, 0), center_fan=True)


def rounded_end(body, glass, profile, stations, seam, bounds, paint, trim, tint, stripe, bumper, sign=None, cab_sides=False):
    """One elliptical skin. Glass, rubber, bumper and paint share boundary vertices."""
    direction = 1 if seam > 0 else -1
    low, high = bounds
    rows = sorted({y for y, _ in stations} | {y for _, y in profile}
                  | {low - .065, low, high, high + .065, .31, .35, .56, .60, 1.12})
    if sign:
        cy, cz, amber = sign
        rows = sorted(set(rows) | {cy + h for h in (-.16, -.13, .13, .16)})
    rows = sorted({round(y, 6) for y in rows})
    columns = 24
    layers = {}
    for y in rows:
        radius = interp_profile(profile, y)
        depth = interp_stations(stations, y) - abs(seam)
        if .35 <= y <= .56:
            depth = bumper - abs(seam)
        layers[y] = [(radius * math.sin(t), y, seam + direction * depth * math.cos(t))
                     for t in [(i - columns / 2) * math.pi / columns for i in range(columns + 1)]]
        # The display is part of the same skin. Match the texture grid in transitSign.
        if sign and abs(y - cy) <= .16001:
            for j in range(-6, 7):
                x = j * .125
                layers[y][12 + j] = (x, y, cz - .23 * x * x - .25 * (y - cy))
    groups = {}
    for i, (y0, y1) in enumerate(zip(rows, rows[1:])):
        y = (y0 + y1) / 2
        for j in range(columns):
            u = abs(j + .5 - columns / 2)
            color = paint
            if sign and abs(y - cy) < .16 and u < 7:
                color = amber if abs(y - cy) < .13 and u < 6 else trim
            elif low < y < high and (u < 7 or (cab_sides and 8 < u < 11)):
                color = tint
            elif (low - .065 < y < high + .065 and (u < 8 or cab_sides)) or .31 < y < .60:
                color = trim
            elif 1.12 < y < low - .065:
                color = stripe
            k = i * (columns + 1) + j
            face = (k, k + 1, k + columns + 2, k + columns + 1)
            if y1 == rows[-1]:
                face = face[:3]  # all meridians meet at the crown
            groups.setdefault(color, []).append(face if direction > 0 else face[::-1])
    verts = [v for row in layers.values() for v in row]
    for color, faces in groups.items():
        (glass if color == tint else body).add(verts, faces, color)
    # Recessed, curved lining closes off the cab even at oblique view angles.
    lining = []
    for y in (low - .18, low, high, high + .18):
        row = layers[clamp(y, low, high)]
        lining.append([(.92 * x, y, seam + (z - seam) * .66) for x, _, z in row])
    body.add_loft(lining if direction > 0 else lining[::-1], trim,
                  .18 if direction < 0 else 0, close_ring=False)


def lamp_cluster(body, x, y, z, angle, trim, lens):
    """Set the bezel tangent to the nose at the centre of the lens."""
    start = len(body.parts)
    body.add_cylinder("z", (0, 0, -.034), .155, .086, 20, trim)
    body.add_cylinder("z", (0, 0, .012), .121, .01, 20, lens, .85)
    c, s = math.cos(angle), math.sin(angle)
    for part in body.parts[start:]:
        part.verts = [(x + u * c + w * s, y + v, z - u * s + w * c)
                      for u, v, w in part.verts]
