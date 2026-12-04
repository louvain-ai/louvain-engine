# @louvain/netguard

The one rule for a request made on someone else's say-so, such as a URL a document or a person named: which addresses
it may reach, and how to connect to exactly the address that was checked.

```ts
import { fetchPublic, readCapped } from "@louvain/netguard";

const fetched = await fetchPublic(url, { accept: "text/html", signal: AbortSignal.timeout(10_000) });
if (!fetched.ok) throw new Error(`not fetched: ${fetched.reason}`);
const { bytes, complete } = await readCapped(fetched.response, 5_000_000);
```

- `publicUrl` takes an `https` URL to a public host name, with no credential in it, no IP literal and no internal
  name, on the ports the caller allows.
- `privateAddress` says whether an address is loopback, private, link-local, reserved or a mapped form of one, in both
  families.
- `fetchPublic` resolves the name once, refuses it when any address is private, and connects to the address that
  passed, so a name that resolves differently a moment later cannot move the socket. It reaches port 443 unless the
  caller names others, and checks every redirect again the same way, at most three by default.
- `readCapped` reads a body under a byte cap and says whether it got all of it.

A refusal is a value (`{ ok: false, reason }`), never a thrown error. Node only: it resolves names and opens sockets.

`@louvain/netguard/hybrid-tls` makes every TLS client in the process offer hybrid post-quantum key exchange
(X25519MLKEM768) first, falling back to classical groups for servers that do not speak it. Call it once, before any
client is made:

```ts
import { preferHybridKeyExchange } from "@louvain/netguard/hybrid-tls";

if (preferHybridKeyExchange() === "classical") console.warn("this runtime's OpenSSL cannot offer ML-KEM");
```

Licensed under Apache-2.0.
