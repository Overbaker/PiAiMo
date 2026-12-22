# Cloud / Connector contract integration

Run from the repository root after the locked workspace dependencies and contracts are built:

```sh
node --import tsx --test tests/integration/*.test.ts
```

The suite uses actual `CloudHttp`, `AiMoSessionService`, `DeviceGateway`, `DeviceSession`, `ConnectorEngine`, `RouterAdapter`, `CloudArtifacts`, cloud SQLite and Connector SQLite journal. Only model behavior (`PiFactory`) and the Windows host transport (`RouterPort`) are fixtures. The real Pi SDK construction is separately tested by `@aimo/cloud`.

The four tests cover:

1. Login, project creation, pairing, authenticated WebSocket hello/welcome, real catalog discovery, frozen Router-local target, bound GH input upload/download, two canonical Router requests, browser SSE disconnect between tool calls, PNG/JSON result transfers, task submission deduplication, sanitized report retrieval, file hashes and stable execution/Router/request identities.
2. Model cancellation before dispatch leaves no Connector execution or Router call.
3. A long Router response remains gated while its independent cancellation method receives the original RunId; cancellation ACK leaves the result unknown, and the later successful host report remains successful even when the product run becomes cancelled.
4. Lost cloud result ACK followed by authenticated reconnect retransmits the original saved result. Router dispatch count, Pi prompt count, immutable IDs and product event cursor do not increase.

A logical HTTPS origin is mapped to the real local HTTP listener only through `CloudArtifacts`' explicit injected fetch function. `DeviceSession` is attached directly to a real authenticated test WebSocket. Production TLS validation and Windows-only entrypoints are not bypassed or modified.

Each test has a ten-second timeout and bounded polling. Teardown releases fixture gates, drains pending Connector work, closes sockets and servers, then closes/removes both temporary databases. No model-provider call, Windows machine, Rhino/Grasshopper process, P0 host fence or actual deployment is exercised; these tests do not satisfy the corresponding live acceptance items.
