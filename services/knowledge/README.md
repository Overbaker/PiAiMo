# AiMo project knowledge worker

This is a bounded private JSONL process, not an LLM agent or public API. It adapts Medix's SentenceTransformer/Milvus Lite and metadata/chunking code; see SOURCE-MANIFEST.json. Cloud owns source artifacts, authorization, index jobs and active manifests. The vector database is a derived index.

Tested with Python 3.12.14 on Linux x86_64. Create a dedicated environment and install `requirements.lock`, using the PyTorch CPU package index for the pinned CPU wheel:

```sh
uv venv --python 3.12 /path/to/knowledge-venv
uv pip sync services/knowledge/requirements.lock --python /path/to/knowledge-venv/bin/python --extra-index-url https://download.pytorch.org/whl/cpu --index-strategy unsafe-best-match
```

Provision the configured embedding model into its cache before starting the service. The worker sets offline mode and never downloads models at startup. Initial validated profile: `BAAI/bge-small-zh-v1.5`, revision `7999e1d3359715c523056ef9478215996d62a620`, dimension 512. Changing the model/revision/dimension creates a different profile and collection.

One owner holds the Lite file. Search requests are prioritized ahead of bounded batches; database writes are serialized. Documents are currently bounded to 1 MiB of UTF-8 text. PDF/images require an existing authorized extracted-text artifact. The source artifact is preserved on knowledge removal. No Medix demonstration database, account credentials or global memory is imported.

```sh
/path/to/knowledge-venv/bin/python -m unittest discover -s services/knowledge -p 'test_*.py' -v
```

The Python persistence tests use explicit deterministic vectors to isolate database behavior. `apps/cloud/test/knowledge.test.ts` additionally exercises the real local embedding model when the provisioned development environment/cache are present; a missing environment is reported as a skip, never as actual embedding validation.
