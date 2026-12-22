"""Medix knowledge/milvus_kb.py adapted for an explicit profile and scoped, idempotent writes.

Source: han/medix-agent-swarm @ 81bffb44dc7f1041277567061878d7cdeb1411f5.
Cloud owns authorization, active source manifests and jobs; this process owns a derived index.
"""
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol
import hashlib
import json
import math
import fcntl


class KnowledgeError(Exception):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class EmbeddingProfile:
    model: str
    revision: str
    dimension: int
    chunk_size: int = 1024
    overlap: int = 100

    def __post_init__(self):
        if not self.model or not self.revision or self.dimension < 1:
            raise KnowledgeError("embedding_profile_invalid")
        if not 0 <= self.overlap < self.chunk_size <= 8192:
            raise KnowledgeError("chunk_profile_invalid")

    @property
    def identity(self) -> str:
        return hashlib.sha256(json.dumps(self.__dict__, sort_keys=True).encode()).hexdigest()


class Encoder(Protocol):
    def encode(self, texts: list[str]) -> Any: ...


class SentenceEncoder:
    def __init__(self, profile: EmbeddingProfile, cache: str, allow_download: bool = False):
        from sentence_transformers import SentenceTransformer
        # Never substitute whatever BGE snapshot happens to be in HOME for the requested model.
        self.model = SentenceTransformer(profile.model, revision=profile.revision,
                                         cache_folder=cache, local_files_only=not allow_download, device="cpu")
        if self.model.get_sentence_embedding_dimension() != profile.dimension:
            raise KnowledgeError("embedding_dimension_mismatch")

    def encode(self, texts: list[str]):
        return self.model.encode(texts, show_progress_bar=False, normalize_embeddings=True)


def chunks(text: str, size: int = 1024, overlap: int = 100) -> list[dict]:
    """Medix character-window chunking, with validated progress and recorded offsets."""
    if not 0 <= overlap < size <= 8192:
        raise KnowledgeError("chunk_profile_invalid")
    output = []
    start = 0
    while start < len(text):
        end = min(start + size, len(text))
        output.append({"index": len(output), "start": start, "end": end, "content": text[start:end]})
        if end == len(text):
            break
        start = end - overlap
    return output


def identifier(value: Any) -> str:
    if not isinstance(value, str) or not value or len(value) > 256:
        raise KnowledgeError("index_identifier_invalid")
    return value


class KnowledgeIndex:
    def __init__(self, path: str, profile: EmbeddingProfile, encoder: Encoder):
        from pymilvus import MilvusClient
        self.profile, self.encoder = profile, encoder
        target = Path(path).resolve()
        target.parent.mkdir(parents=True, exist_ok=True)
        self.lock = open(str(target) + ".owner", "a+")
        try:
            fcntl.flock(self.lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            self.lock.close()
            raise KnowledgeError("knowledge_index_owned") from None
        try:
            self.client = MilvusClient(str(target))
        except Exception:
            self.lock.close()
            raise KnowledgeError("knowledge_backend_unavailable") from None
        self.collections: set[str] = set()

    def collection(self, project_id: str) -> str:
        from pymilvus import DataType
        project_id = identifier(project_id)
        name = "aimo_" + hashlib.sha256((project_id + ":" + self.profile.identity).encode()).hexdigest()[:40]
        if name in self.collections:
            return name
        if not self.client.has_collection(name):
            schema = self.client.create_schema(auto_id=False, enable_dynamic_field=False)
            schema.add_field("id", DataType.VARCHAR, is_primary=True, max_length=64)
            schema.add_field("vector", DataType.FLOAT_VECTOR, dim=self.profile.dimension)
            schema.add_field("source_id", DataType.VARCHAR, max_length=256)
            schema.add_field("generation", DataType.VARCHAR, max_length=256)
            schema.add_field("content", DataType.VARCHAR, max_length=65535)
            schema.add_field("metadata", DataType.JSON)
            indexes = self.client.prepare_index_params()
            indexes.add_index(field_name="vector", index_type="FLAT", metric_type="COSINE")
            self.client.create_collection(collection_name=name, schema=schema, index_params=indexes)
        else:
            # Milvus Lite releases persisted collections when the owning process exits.
            # Reopening the database must restore the collection before search/delete.
            self.client.load_collection(collection_name=name)
        self.collections.add(name)
        return name

    def upsert(self, project_id: str, source_id: str, generation: str, entries: list[dict]) -> dict:
        source_id, generation = identifier(source_id), identifier(generation)
        if not isinstance(entries, list) or len(entries) > 64:
            raise KnowledgeError("index_batch_invalid")
        if not entries:
            return {"count": 0, "profile": self.profile.identity}
        for entry in entries:
            if not isinstance(entry, dict) or not isinstance(entry.get("content"), str) or len(entry["content"].encode()) > 65535:
                raise KnowledgeError("index_chunk_invalid")
            if not isinstance(entry.get("index"), int) or entry["index"] < 0:
                raise KnowledgeError("index_chunk_invalid")
        vectors = self.encoder.encode([entry["content"] for entry in entries])
        rows = []
        for entry, vector in zip(entries, vectors, strict=True):
            values = vector.tolist() if hasattr(vector, "tolist") else list(vector)
            if len(values) != self.profile.dimension or not all(math.isfinite(v) for v in values):
                raise KnowledgeError("embedding_vector_invalid")
            key = hashlib.sha256(f"{project_id}\0{source_id}\0{generation}\0{entry['index']}\0{self.profile.identity}".encode()).hexdigest()
            rows.append({"id": key, "source_id": source_id, "generation": generation,
                         "content": entry["content"], "vector": values,
                         "metadata": {**entry.get("metadata", {}), "chunk_id": entry["index"],
                                      "start": entry.get("start"), "end": entry.get("end"), "profile": self.profile.identity}})
        self.client.upsert(collection_name=self.collection(project_id), data=rows)
        return {"count": len(rows), "profile": self.profile.identity}

    def search(self, project_id: str, query: str, active: list[dict], top_k: int = 5) -> dict:
        if not isinstance(query, str) or not query.strip() or len(query) > 8192 or not isinstance(top_k, int) or not 1 <= top_k <= 20:
            raise KnowledgeError("knowledge_query_invalid")
        if not isinstance(active, list) or len(active) > 512:
            raise KnowledgeError("knowledge_scope_invalid")
        filters = []
        for source in active:
            sid, generation = identifier(source["sourceId"]), identifier(source["generation"])
            filters.append(f"(source_id == {json.dumps(sid)} and generation == {json.dumps(generation)})")
        if not filters:
            return {"status": "empty", "results": [], "profile": self.profile.identity}
        vector = self.encoder.encode([query])[0]
        values = vector.tolist() if hasattr(vector, "tolist") else list(vector)
        if len(values) != self.profile.dimension or not all(math.isfinite(v) for v in values):
            raise KnowledgeError("embedding_vector_invalid")
        hits = self.client.search(collection_name=self.collection(project_id), data=[values], limit=top_k,
                                  filter=" or ".join(filters), output_fields=["source_id", "generation", "content", "metadata"])
        results = []
        for group in hits:
            for hit in group:
                score = float(hit["distance"])
                if not math.isfinite(score):
                    raise KnowledgeError("knowledge_score_invalid")
                entry = hit["entity"]
                results.append({"sourceId": entry["source_id"], "generation": entry["generation"],
                                "content": entry["content"], "metadata": entry["metadata"], "score": score})
        results.sort(key=lambda row: row["score"], reverse=True)
        return {"status": "found" if results else "empty", "results": results, "profile": self.profile.identity}

    def delete(self, project_id: str, source_id: str, generation: str | None = None) -> dict:
        expression = "source_id == " + json.dumps(identifier(source_id))
        if generation is not None:
            expression += " and generation == " + json.dumps(identifier(generation))
        self.client.delete(collection_name=self.collection(project_id), filter=expression)
        return {"deleted": True}

    def close(self):
        try:
            self.client.close()
        finally:
            fcntl.flock(self.lock, fcntl.LOCK_UN)
            self.lock.close()
