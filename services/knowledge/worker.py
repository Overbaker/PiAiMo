"""Private bounded JSONL process. Cloud sends authorized scope; stdout is protocol only."""
import argparse
import json
import queue
import sys
import threading
import contextlib
from knowledge_index import EmbeddingProfile, KnowledgeIndex, SentenceEncoder, KnowledgeError, chunks
from documents import parse_document

MAX_LINE = 5 * 1024 * 1024


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--database", required=True)
    parser.add_argument("--model", required=True)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--dimension", required=True, type=int)
    parser.add_argument("--cache", required=True)
    args = parser.parse_args()
    profile = EmbeddingProfile(args.model, args.revision, args.dimension)
    work = queue.PriorityQueue(maxsize=64)
    output_lock = threading.Lock()
    protocol_out = sys.stdout

    def respond(request_id, result=None, error=None):
        encoded = json.dumps({"id": request_id, "result": result, "error": error}, ensure_ascii=False, allow_nan=False)
        if len(encoded.encode()) > MAX_LINE:
            encoded = json.dumps({"id": request_id, "error": "knowledge_response_too_large"})
        with output_lock:
            protocol_out.write(encoded + "\n")
            protocol_out.flush()

    def read_requests():
        count = 0
        while True:
            line = sys.stdin.buffer.readline(MAX_LINE + 1)
            if not line:
                break
            if len(line) > MAX_LINE:
                respond(None, error="knowledge_request_too_large")
                # Closing the private stream avoids parsing fragments as independent requests.
                break
            try:
                request = json.loads(line)
                if not isinstance(request.get("id"), str) or len(request["id"]) > 128:
                    raise KnowledgeError("knowledge_request_invalid")
                count += 1
                work.put_nowait((0 if request.get("action") in ["search", "ping"] else 1, count, request))
            except queue.Full:
                respond(request.get("id"), error="knowledge_queue_full")
            except Exception:
                respond(None, error="knowledge_request_invalid")
        work.put((2, count + 1, None))

    thread = threading.Thread(target=read_requests, daemon=True)
    thread.start()
    index = None
    try:
        while True:
            _, _, request = work.get()
            if request is None:
                break
            try:
                action, payload = request.get("action"), request.get("payload", {})
                if action == "ping":
                    result = {"ready": True, "modelLoaded": index is not None, "profile": profile.identity}
                elif action == "prepare":
                    doc = parse_document(payload["content"])
                    result = {**doc, "chunks": chunks(doc["content"], profile.chunk_size, profile.overlap), "profile": profile.identity}
                else:
                    if index is None:
                        with contextlib.redirect_stdout(sys.stderr):
                            index = KnowledgeIndex(args.database, profile, SentenceEncoder(profile, args.cache))
                    if action == "upsert":
                        result = index.upsert(payload["projectId"], payload["sourceId"], payload["generation"], payload["chunks"])
                    elif action == "search":
                        result = index.search(payload["projectId"], payload["query"], payload["active"], payload.get("topK", 5))
                    elif action == "delete":
                        result = index.delete(payload["projectId"], payload["sourceId"], payload.get("generation"))
                    else:
                        raise KnowledgeError("knowledge_action_invalid")
                respond(request["id"], result=result)
            except KnowledgeError as error:
                respond(request["id"], error=error.code)
            except Exception as error:
                print(type(error).__name__ + ": knowledge worker request failed", file=sys.stderr)
                respond(request["id"], error="knowledge_backend_unavailable")
    finally:
        if index:
            index.close()


if __name__ == "__main__":
    main()
