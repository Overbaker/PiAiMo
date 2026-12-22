"""Real Milvus Lite tests. Deterministic vectors isolate persistence from model quality."""
import tempfile
import unittest
from pathlib import Path
from knowledge_index import KnowledgeIndex, EmbeddingProfile, KnowledgeError, chunks
from documents import parse_document


class Encoder:
    def encode(self, texts):
        return [[1.0, 0.0, 0.0] if "facade" in text else [-1.0, 0.0, 0.0] for text in texts]


class IndexTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix="aimo-milvus-test-")
        self.path = str(Path(self.directory.name) / "index.db")
        self.profile = EmbeddingProfile("fixture", "v1", 3)
        self.index = KnowledgeIndex(self.path, self.profile, Encoder())

    def tearDown(self):
        self.index.close()
        self.directory.cleanup()

    def test_upsert_scope_generation_and_deletion(self):
        rows = chunks("facade design")
        self.index.upsert("project-a", "source", "one", rows)
        self.index.upsert("project-a", "source", "one", rows)
        first = self.index.search("project-a", "facade", [{"sourceId": "source", "generation": "one"}])
        self.assertEqual(len(first["results"]), 1)
        self.assertEqual(first["results"][0]["content"], "facade design")
        self.index.upsert("project-a", "source", "two", chunks("updated facade"))
        old = self.index.search("project-a", "facade", [{"sourceId": "source", "generation": "one"}])
        self.assertEqual(old["results"][0]["content"], "facade design", "unpublished generation stays invisible")
        self.assertEqual(self.index.search("project-b", "facade", [{"sourceId": "source", "generation": "one"}])["status"], "empty")
        self.index.delete("project-a", "source", "one")
        self.assertEqual(self.index.search("project-a", "facade", [{"sourceId": "source", "generation": "one"}])["status"], "empty")
        self.assertEqual(len(self.index.search("project-a", "facade", [{"sourceId": "source", "generation": "two"}])["results"]), 1)

    def test_owner_lock_and_profile_separation(self):
        with self.assertRaisesRegex(KnowledgeError, "owned"):
            KnowledgeIndex(self.path, self.profile, Encoder())
        self.index.upsert("project", "source", "one", chunks("facade"))
        self.index.close()
        self.index = KnowledgeIndex(self.path, EmbeddingProfile("fixture", "v2", 3), Encoder())
        self.assertEqual(self.index.search("project", "facade", [{"sourceId": "source", "generation": "one"}])["status"], "empty")

    def test_same_profile_restart_loads_persisted_collection(self):
        self.index.upsert("project", "source", "one", chunks("facade after restart"))
        self.index.close()
        self.index = KnowledgeIndex(self.path, self.profile, Encoder())
        result = self.index.search("project", "facade", [{"sourceId": "source", "generation": "one"}])
        self.assertEqual(result["results"][0]["content"], "facade after restart")

    def test_negative_cosine_is_not_collapsed_to_zero(self):
        self.index.upsert("project", "source", "one", chunks("opposite"))
        result = self.index.search("project", "facade", [{"sourceId": "source", "generation": "one"}])
        self.assertLess(result["results"][0]["score"], 0)


class ParserTests(unittest.TestCase):
    def test_chunk_progress_and_offsets(self):
        with self.assertRaises(KnowledgeError):
            chunks("never loop", 10, 10)
        text = "a" * 1500
        result = chunks(text)
        self.assertEqual([(r["start"], r["end"]) for r in result], [(0, 1024), (924, 1500)])
        self.assertTrue(all(r["content"] == text[r["start"]:r["end"]] for r in result))

    def test_uploaded_normative_flag_cannot_grant_authority(self):
        doc = parse_document("---\ntitle: example\nnormative: true\nstandard_code: SAMPLE\n---\n## 条文 1.2\n示例原文")
        self.assertFalse(doc["metadata"]["normative"])
        self.assertEqual(doc["clauses"], [{"clauseId": "1.2", "content": "示例原文"}])


if __name__ == "__main__":
    unittest.main()
