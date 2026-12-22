"""Metadata and clause parsing adapted from Medix import_hardcoded_data.py.

No directory scan or destructive collection rebuild is performed here.
"""
import re
import yaml
from knowledge_index import KnowledgeError

CLAUSE_PATTERN = re.compile(r"^## 条文 ([0-9]+(?:\.[0-9]+)*)$", re.MULTILINE)
FRONTMATTER_PATTERN = re.compile(r"^---\r?\n(.*?)\r?\n---\r?\n(.*)$", re.DOTALL)


def split_clauses(body: str) -> list[tuple[str, str]]:
    matches = list(CLAUSE_PATTERN.finditer(body))
    return [(match.group(1), body[match.end():matches[i + 1].start() if i + 1 < len(matches) else len(body)].strip())
            for i, match in enumerate(matches)]


def parse_document(text: str) -> dict:
    if not isinstance(text, str) or len(text.encode()) > 1024 * 1024:
        raise KnowledgeError("knowledge_document_invalid")
    match = FRONTMATTER_PATTERN.match(text)
    metadata = yaml.safe_load(match.group(1)) if match else {}
    if metadata is None:
        metadata = {}
    if not isinstance(metadata, dict):
        raise KnowledgeError("knowledge_metadata_invalid")
    # Provenance authority comes from Cloud, not from an uploaded frontmatter flag.
    allowed = {key: str(metadata[key]) for key in ["title", "source", "source_url", "publisher", "jurisdiction", "effective_date", "standard_code"] if key in metadata}
    allowed["normative"] = False
    body = match.group(2) if match else text
    return {"content": body, "metadata": allowed, "clauses": [{"clauseId": key, "content": value} for key, value in split_clauses(body)]}
