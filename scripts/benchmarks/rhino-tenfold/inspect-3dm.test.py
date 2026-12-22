#!/usr/bin/env python3
"""Synthetic native-file fixtures exercise the reader, never real Rhino acceptance."""
import importlib.util
import hashlib
import json
import math
import pathlib
import subprocess
import sys
import tempfile
import unittest
import uuid

import rhino3dm as rhino

HERE = pathlib.Path(__file__).parent
spec = importlib.util.spec_from_file_location("native_reader", HERE / "inspect-3dm.py")
reader = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reader)


class ReaderTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix="3dm-reader-fixture-")
        self.addCleanup(self.directory.cleanup)
        self.path = pathlib.Path(self.directory.name) / "synthetic.3dm"
        self.model = rhino.File3dm()
        self.model.Settings.ModelUnitSystem = rhino.UnitSystem.Meters
        self.model.Settings.ModelAbsoluteTolerance = 0.001
        layer = rhino.Layer()
        layer.Name = "fixture"
        self.model.Layers.Add(layer)

    def box(self, name="box", low=(0, 0, 0), high=(2, 3, 4), visible=True, layer=0, geometry=None):
        attrs = rhino.ObjectAttributes()
        attrs.Id = uuid.uuid4()
        attrs.Name = name
        attrs.LayerIndex = layer
        attrs.Visible = visible
        geometry = geometry or rhino.Brep.CreateFromBoundingBox(rhino.BoundingBox(*low, *high))
        self.model.Objects.AddBrep(geometry, attrs)
        return str(attrs.Id)

    def read(self):
        self.assertTrue(self.model.Write(str(self.path), 8))
        return reader.inspect_3dm(self.path)

    def test_three_frozen_task_shapes_are_observed_not_fabricated(self):
        freeze = json.loads((HERE / "freeze.json").read_text())
        for task in freeze["tasks"]:
            with self.subTest(task=task["id"]):
                while len(self.model.Objects):
                    self.model.Objects.Delete(self.model.Objects[0].Attributes.Id)
                for box in task["boxes"]:
                    self.box(box["name"], box["min"], box["max"])
                facts = self.read()
                self.assertTrue(facts["boundedGeometryEligible"], facts["failures"])
                self.assertTrue(reader.compare_expected(facts, task["boxes"])["passed"])
                self.assertEqual(facts["objectCount"], len(task["boxes"]))
                self.assertFalse(facts["nativeAcceptanceEstablished"])
                self.assertFalse(facts["expectedInventoryChecked"])
                self.assertEqual(facts["file"]["sha256"], hashlib.sha256(self.path.read_bytes()).hexdigest())
                self.assertTrue(all(obj["brep"]["boxProof"]["proven"] for obj in facts["objects"]))

    def test_mass_is_explicitly_derived_only_after_observed_boundary_proof(self):
        object_id = self.box()
        facts = self.read()
        obj = facts["objects"][0]
        self.assertEqual(obj["id"], object_id)
        self.assertEqual(obj["area"], 52)
        self.assertEqual(obj["volume"], 24)
        self.assertIn("derived", obj["massPropertiesSource"])
        proof = obj["brep"]["boxProof"]
        self.assertEqual((len(proof["vertices"]), len(proof["edges"]), len(proof["faces"])), (8, 12, 6))
        self.assertTrue(all(len(face["corners"]) == 4 for face in proof["faces"]))

    def test_rotated_solid_with_correct_counts_is_not_axis_aligned_box(self):
        b = rhino.Brep.CreateFromBoundingBox(rhino.BoundingBox(0, 0, 0, 2, 3, 4))
        b.Rotate(math.pi / 6, rhino.Vector3d(0, 0, 1), rhino.Point3d(0, 0, 0))
        self.box(geometry=b)
        facts = self.read()
        obj = facts["objects"][0]
        self.assertTrue(obj["brep"]["isSolid"])
        self.assertFalse(obj["brep"]["boxProof"]["proven"])
        self.assertIsNone(obj["area"])
        self.assertIsNone(obj["volume"])
        self.assertFalse(facts["boundedGeometryEligible"])

    def test_slanted_six_face_eight_vertex_brep_fails_actual_corner_test(self):
        b = rhino.Brep.CreateFromBoundingBox(rhino.BoundingBox(0, 0, 0, 2, 3, 4))
        transform = rhino.Transform.Identity()
        transform.M02 = 0.25
        self.assertTrue(b.Transform(transform))
        self.box(geometry=b)
        facts = self.read()
        proof = facts["objects"][0]["brep"]["boxProof"]
        self.assertEqual((proof["vertexCount"], proof["edgeCount"], proof["faceCount"]), (8, 12, 6))
        self.assertFalse(proof["proven"])
        self.assertIsNone(facts["objects"][0]["volume"])

    def test_sphere_has_bounds_but_mass_stays_unknown(self):
        self.box(geometry=rhino.Brep.CreateFromSphere(rhino.Sphere(rhino.Point3d(0, 0, 0), 2)))
        facts = self.read()
        obj = facts["objects"][0]
        self.assertTrue(obj["brep"]["isSolid"])
        self.assertIsNone(obj["volume"])
        self.assertIsNone(obj["area"])
        self.assertIn("unknown", obj["massPropertiesSource"])
        self.assertFalse(facts["boundedGeometryEligible"])

    def test_single_open_face_is_not_a_closed_box(self):
        b = rhino.Brep.CreateFromBoundingBox(rhino.BoundingBox(0, 0, 0, 2, 3, 4))
        self.box(geometry=b.Faces[0].DuplicateFace(False))
        facts = self.read()
        self.assertFalse(facts["objects"][0]["brep"]["isSolid"])
        self.assertFalse(facts["boundedGeometryEligible"])

    def test_hidden_extra_box_is_retained_and_rejected(self):
        self.box()
        hidden = self.box("hidden-extra", (10, 0, 0), (12, 3, 4), visible=False)
        facts = self.read()
        self.assertEqual(facts["objectCount"], 2)
        self.assertTrue(next(obj for obj in facts["objects"] if obj["id"] == hidden)["hidden"])
        self.assertFalse(facts["boundedGeometryEligible"])
        self.assertFalse(reader.compare_expected(facts, [{"name": "box", "min": [0, 0, 0], "max": [2, 3, 4]}])["passed"])

    def test_visible_extra_box_rejected_by_separate_complete_inventory_comparison(self):
        self.box()
        self.box("extra", (10, 0, 0), (12, 3, 4))
        facts = self.read()
        self.assertTrue(facts["boundedGeometryEligible"])
        self.assertIn("unknown", facts["extraObjectStatus"])
        verdict = reader.compare_expected(facts, [{"name": "box", "min": [0, 0, 0], "max": [2, 3, 4]}])
        self.assertFalse(verdict["passed"])
        self.assertTrue(any("count" in reason for reason in verdict["failures"]))

    def test_extra_point_is_not_filtered_out_of_document_inventory(self):
        self.box()
        a = rhino.ObjectAttributes()
        a.Name = "unreported point"
        a.LayerIndex = 0
        self.model.Objects.AddPoint(rhino.Point3d(50, 50, 50), a)
        facts = self.read()
        self.assertEqual(facts["objectCount"], 2)
        self.assertEqual(facts["objects"][1]["geometryType"], "Point")
        self.assertFalse(facts["boundedGeometryEligible"])

    def test_hidden_ancestor_layer_cannot_be_bypassed_by_visible_child(self):
        parent = rhino.Layer()
        parent.Name = "hidden parent"
        parent.Visible = False
        parent_index = self.model.Layers.Add(parent)
        parent_id = self.model.Layers[parent_index].Id
        child = rhino.Layer()
        child.Name = "visible child"
        child.ParentLayerId = parent_id
        child.Visible = True
        self.model.Layers.Add(child)
        self.box(layer=2)
        facts = self.read()
        self.assertFalse(facts["objects"][0]["effectiveLayerVisible"])
        self.assertFalse(facts["boundedGeometryEligible"])

    def test_model_units_and_tolerance_cannot_relax_reader_shape_proof(self):
        self.box()
        self.model.Settings.ModelUnitSystem = rhino.UnitSystem.Millimeters
        self.model.Settings.ModelAbsoluteTolerance = 1000
        facts = self.read()
        self.assertFalse(facts["boundedGeometryEligible"])
        self.assertTrue(any("units" in error for error in facts["failures"]))
        self.assertTrue(any("tolerance" in error for error in facts["failures"]))
        self.assertEqual(facts["objects"][0]["brep"]["boxProof"]["epsilon"], 1e-7)

    def test_guid_mismatch_and_duplicate_names_fail_separate_evaluation(self):
        self.box("same")
        self.box("same", (10, 0, 0), (12, 3, 4))
        facts = self.read()
        verdict = reader.compare_expected(facts, [{"name": "same", "id": str(uuid.uuid4()), "min": [0, 0, 0], "max": [2, 3, 4]}])
        self.assertFalse(verdict["passed"])
        self.assertTrue(any("GUID" in error for error in verdict["failures"]))
        self.assertTrue(any("duplicates" in error for error in verdict["failures"]))

    def test_corrupt_or_empty_file_cannot_produce_success_facts(self):
        for data in (b"", b"not a native file"):
            self.path.write_bytes(data)
            with self.assertRaises(ValueError):
                reader.inspect_3dm(self.path)

    def test_cli_uses_only_native_file_and_does_not_mutate_it(self):
        self.box()
        self.read()
        before = self.path.read_bytes()
        result = subprocess.run([sys.executable, str(HERE / "inspect-3dm.py"), str(self.path)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        facts = json.loads(result.stdout)
        self.assertEqual(facts["reader"]["version"], "8.17.0")
        self.assertEqual(self.path.read_bytes(), before)
        self.assertFalse(facts["nativeAcceptanceEstablished"])


if __name__ == "__main__":
    unittest.main()
