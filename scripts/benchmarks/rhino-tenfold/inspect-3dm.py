#!/usr/bin/env python3
"""Independent native-file observations; no model plan is an input to inspect_3dm.

API: https://mcneel.github.io/rhino3dm/python/api/Brep.html
     https://mcneel.github.io/rhino3dm/python/api/File3dm.html
A separate compare_expected step can compare the *complete* observed inventory with a
frozen external manifest. A native file alone cannot identify an otherwise valid extra box.
"""
import argparse
import hashlib
import itertools
import json
import math
import pathlib
import platform
import sys
import uuid

import rhino3dm as rhino

PINNED_READER_VERSION = "8.17.0"
PROOF_EPSILON = 1e-7  # independent of a possibly hostile document tolerance
MAX_FILE_BYTES = 512 * 1024 * 1024


def point(p):
    result = [float(p.X), float(p.Y), float(p.Z)]
    if not all(math.isfinite(x) for x in result):
        raise ValueError("nonfinite native coordinate")
    return result


def close(a, b):
    return (len(a) == len(b) == 3 and all(math.isfinite(x) and math.isfinite(y) and abs(x - y) <= PROOF_EPSILON for x, y in zip(a, b)))


def bounds(geometry):
    box = geometry.GetBoundingBox()
    return {"min": point(box.Min), "max": point(box.Max)}


def prove_axis_aligned_box(brep):
    """Conservative topology + actual boundary proof, never bbox-only recognition."""
    result = {"proven": False, "epsilon": PROOF_EPSILON,
              "method": "native vertices, linear edges, duplicated planar face boundaries",
              "vertexCount": len(brep.Vertices), "edgeCount": len(brep.Edges),
              "faceCount": len(brep.Faces), "reason": None}
    if not (brep.IsValid and brep.IsSolid and brep.IsManifold):
        result["reason"] = "not a valid closed manifold Brep"
        return result
    if (len(brep.Vertices), len(brep.Edges), len(brep.Faces)) != (8, 12, 6):
        result["reason"] = "topology is not 8 vertices / 12 edges / 6 faces"
        return result
    vertices = [point(v.Location) for v in brep.Vertices]
    low = [min(v[a] for v in vertices) for a in range(3)]
    high = [max(v[a] for v in vertices) for a in range(3)]
    sizes = [b - a for a, b in zip(low, high)]
    if any(not math.isfinite(s) or s <= PROOF_EPSILON for s in sizes):
        result["reason"] = "degenerate observed extent"
        return result
    corners = list(itertools.product(*zip(low, high)))

    def corner_index(p):
        matches = [i for i, corner in enumerate(corners) if close(p, corner)]
        if len(matches) != 1:
            raise ValueError("native point is not a unique axis-aligned corner")
        return matches[0]

    def edge_pair(edge):
        if not edge.IsLinear(PROOF_EPSILON):
            raise ValueError("nonlinear native edge")
        a, b = corner_index(point(edge.PointAtStart)), corner_index(point(edge.PointAtEnd))
        if a == b or sum(x != y for x, y in zip(corners[a], corners[b])) != 1:
            raise ValueError("edge is not a box boundary segment")
        return tuple(sorted((a, b)))

    try:
        if len({corner_index(v) for v in vertices}) != 8:
            raise ValueError("duplicate or missing native corner")
        expected_edges = {tuple((i, j)) for i in range(8) for j in range(i + 1, 8)
                          if sum(x != y for x, y in zip(corners[i], corners[j])) == 1}
        actual_edges = [edge_pair(e) for e in brep.Edges]
        if len(set(actual_edges)) != 12 or set(actual_edges) != expected_edges:
            raise ValueError("missing, duplicate or disconnected boundary edges")
        faces = []
        plane_sides = []
        for face in brep.Faces:
            if not face.IsPlanar(PROOF_EPSILON):
                raise ValueError("nonplanar native face")
            fragment = face.DuplicateFace(False)
            if fragment is None or not fragment.IsValid or len(fragment.Vertices) != 4 or len(fragment.Edges) != 4:
                raise ValueError("face does not have one four-edge rectangular boundary")
            indices = {corner_index(point(v.Location)) for v in fragment.Vertices}
            fixed = [(axis, side) for axis in range(3) for side in (low[axis], high[axis])
                     if all(abs(corners[i][axis] - side) <= PROOF_EPSILON for i in indices)]
            if len(indices) != 4 or len(fixed) != 1:
                raise ValueError("native face corners do not span exactly one box side")
            axis, side = fixed[0]
            wanted = {i for i, v in enumerate(corners) if abs(v[axis] - side) <= PROOF_EPSILON}
            face_edges = [edge_pair(e) for e in fragment.Edges]
            expected_face_edges = {e for e in expected_edges if set(e) <= indices}
            if indices != wanted or len(set(face_edges)) != 4 or set(face_edges) != expected_face_edges:
                raise ValueError("face boundary is not the exact observed rectangle")
            plane_sides.append((axis, side))
            faces.append({"axis": axis, "coordinate": side, "corners": sorted(indices),
                          "linearBoundaryEdges": [list(e) for e in face_edges]})
        if len(set(plane_sides)) != 6:
            raise ValueError("duplicate or missing box side")
        measured = bounds(brep)
        if not close(measured["min"], low) or not close(measured["max"], high):
            raise ValueError("geometry bounds disagree with observed vertices")
    except ValueError as error:
        result["reason"] = str(error)
        return result
    result.update({"proven": True, "reason": None, "vertices": vertices,
                   "edges": [list(e) for e in actual_edges], "faces": faces,
                   "min": low, "max": high, "dimensions": sizes,
                   "connectedComponents": 1,
                   "componentMethod": "complete connected eight-corner twelve-edge box graph"})
    return result


def inspect_3dm(native_file):
    if rhino.__version__ != PINNED_READER_VERSION:
        raise ValueError("reader version must be exactly " + PINNED_READER_VERSION)
    path = pathlib.Path(native_file)
    # Parse the exact same captured bytes that are hashed; never reopen a mutable pathname.
    with path.open("rb") as stream:
        data = stream.read(MAX_FILE_BYTES + 1)
    if not data or len(data) > MAX_FILE_BYTES:
        raise ValueError("empty or oversized native file")
    model = rhino.File3dm.FromByteArray(data)
    if model is None:
        raise ValueError("native file could not be decoded")
    layer_list = [{"index": layer.Index, "id": str(layer.Id), "name": layer.Name,
                   "fullPath": layer.FullPath, "parentId": str(layer.ParentLayerId),
                   "visible": bool(layer.Visible), "locked": bool(layer.Locked)} for layer in model.Layers]
    layers = {layer["index"]: layer for layer in layer_list}
    by_id = {layer["id"]: layer for layer in layer_list}

    def visible_layer(index):
        layer = layers.get(index)
        if layer is None:
            return None
        visited = set()
        while layer:
            if layer["id"] in visited:
                return None
            visited.add(layer["id"])
            if not layer["visible"]:
                return False
            parent = layer["parentId"]
            if parent == str(uuid.UUID(int=0)):
                return True
            layer = by_id.get(parent)
            if layer is None:
                return None
        return None

    objects = []
    for item in model.Objects:
        geometry, attrs = item.Geometry, item.Attributes
        mode = str(attrs.Mode).split(".")[-1]
        layer_visible = visible_layer(attrs.LayerIndex)
        record = {"id": str(attrs.Id), "name": attrs.Name, "geometryType": type(geometry).__name__,
                  "mode": mode, "visible": bool(attrs.Visible),
                  "hidden": mode == "Hidden" or not attrs.Visible or layer_visible is False,
                  "layerIndex": attrs.LayerIndex, "layerId": layers.get(attrs.LayerIndex, {}).get("id"),
                  "effectiveLayerVisible": layer_visible,
                  "instanceDefinitionObject": bool(attrs.IsInstanceDefinitionObject),
                  "attributesValid": bool(attrs.IsValid), "geometryValid": bool(geometry.IsValid),
                  "bounds": bounds(geometry), "brep": None,
                  "area": None, "volume": None, "massPropertiesSource": "unknown: reader has no mass-properties API"}
        brep = geometry if isinstance(geometry, rhino.Brep) else None
        # Supported native extrusion forms can be independently converted, never synthesized from bounds.
        if brep is None and isinstance(geometry, rhino.Extrusion):
            brep = geometry.ToBrep()
        if brep is not None:
            proof = prove_axis_aligned_box(brep)
            record["brep"] = {"isValid": bool(brep.IsValid), "isSolid": bool(brep.IsSolid),
                              "isManifold": bool(brep.IsManifold), "boxProof": proof}
            if proof["proven"]:
                x, y, z = proof["dimensions"]
                record.update({"area": 2 * (x*y + y*z + z*x), "volume": x*y*z,
                               "massPropertiesSource": "derived from independently proven native axis-aligned box vertices; not a mass-properties API"})
        objects.append(record)
    ids = [obj["id"] for obj in objects]
    zero = str(uuid.UUID(int=0))
    failures = []
    units = str(model.Settings.ModelUnitSystem).split(".")[-1]
    tolerance = model.Settings.ModelAbsoluteTolerance
    if units != "Meters":
        failures.append("document units are not Meters")
    if not math.isfinite(tolerance) or abs(tolerance - 0.001) > 1e-12:
        failures.append("document absolute tolerance is not 0.001")
    if not objects:
        failures.append("empty object inventory")
    if len(set(ids)) != len(ids) or zero in ids:
        failures.append("duplicate or zero native object GUID")
    for obj in objects:
        if obj["hidden"] or obj["effectiveLayerVisible"] is not True:
            failures.append("hidden or unresolved visibility object: " + obj["id"])
        if obj["instanceDefinitionObject"]:
            failures.append("instance-definition geometry is not a delivered separate box: " + obj["id"])
        if not obj["attributesValid"] or not obj["geometryValid"] or not obj["brep"] or not obj["brep"]["boxProof"]["proven"]:
            failures.append("object is not independently proven valid axis-aligned box: " + obj["id"])
    return {"schemaVersion": 1, "reader": {"name": "rhino3dm", "version": rhino.__version__,
                                           "pythonVersion": platform.python_version(),
                                           "scriptSha256": hashlib.sha256(pathlib.Path(__file__).read_bytes()).hexdigest()},
            "file": {"sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data),
                     "archiveVersion": model.ArchiveVersion},
            "units": units, "absoluteTolerance": tolerance, "objectCount": len(objects),
            "layers": layer_list, "objects": objects,
            "boundedGeometryEligible": not failures, "failures": failures,
            "expectedInventoryChecked": False,
            "extraObjectStatus": "unknown until separate complete frozen-manifest comparison",
            "nativeAcceptanceEstablished": False, "fullE2eAccepted": False}


def compare_expected(facts, expected):
    """Separate evaluation only; never supplies or replaces observed native facts.

    expected is a complete list of {name, min, max}, optionally containing exact `id`.
    Extra boxes and extra nonbox objects remain in the comparison denominator.
    """
    errors = list(facts["failures"])
    observed = facts["objects"]
    if len(observed) != len(expected):
        errors.append("complete object count mismatch (extra or missing objects)")
    names = [row["name"] for row in observed]
    expected_names = [row["name"] for row in expected]
    if len(set(names)) != len(names) or len(set(expected_names)) != len(expected_names) or set(names) != set(expected_names):
        errors.append("complete object name inventory mismatch or duplicates")
    lookup = {row["name"]: row for row in observed}
    for want in expected:
        actual = lookup.get(want["name"])
        if not actual:
            continue
        if "id" in want and actual["id"] != want["id"]:
            errors.append("object GUID mismatch: " + want["name"])
        if not close(actual["bounds"]["min"], want["min"]) or not close(actual["bounds"]["max"], want["max"]):
            errors.append("observed bounds mismatch: " + want["name"])
    return {"completeInventoryChecked": True, "passed": not errors, "failures": errors,
            "nativeAcceptanceEstablished": False, "fullE2eAccepted": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("native_file")
    args = parser.parse_args()
    try:
        facts = inspect_3dm(args.native_file)
        print(json.dumps(facts, indent=2, allow_nan=False))
        return 0 if facts["boundedGeometryEligible"] else 1
    except (ValueError, RuntimeError, OSError) as error:
        print(json.dumps({"error": str(error), "nativeAcceptanceEstablished": False}), file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
