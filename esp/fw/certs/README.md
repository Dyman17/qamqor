# Trust roots of the base (esp/fw/certs)

Status: draft. No certificate is committed here yet.

The base pins the roots of the CAs that sign the server's certificate (plan 4.6). The roots MUST come from the official sites of the CAs
(not from a third-party mirror, not from a browser export of unknown origin) and MUST be checked by content-guard before they are committed:
subject, SHA-256 fingerprint, validity dates, and the fact that the chain of the real server (qamqor.app, domain and VPS not decided yet,
owner decision) ends in one of them. [ПРОВЕРИТЬ]

How to add a root (when the server's CA is known):
1. Put the CA's official PEM here as `<name>.pem` (public certificate only; a PEM with a private key is refused by the tool).
2. Add a row to `FINGERPRINTS.md` for it (file, subject, SHA-256, valid until, WHO checked it against the CA's published value); `build-roots` refuses a root that is not listed, a row without a root, and a row that names nobody. It warns when a root expires in less than 12 months.
3. `node esp/tools/trust/build-roots.mjs esp/fw/certs esp/fw/src/platform/esp32/trust_roots_der.h esp/fw/src/platform/esp32/trust_roots_pem.h` writes the headers (the PEM one is what `http_client.cpp` pins; without it every https request fails closed) and validates every root (is a CA, valid today,
   key not weaker than EC P-256 / RSA 2048, no duplicates) and prints the SHA-256 fingerprints. Have content-guard compare the printed fingerprints with the CA's published values.
4. `node esp/tools/trust/check-chain.mjs <server-host> 443 esp/fw/certs` connects with ONLY these roots and must print `ok`.
5. A release build must refuse without roots: `base_release` has an `#error` when `trust_roots_pem.h` does not exist, and build-roots exits 1 on zero roots.

The tests of the tools (`node --test esp/tools/trust/trust.test.mjs`) use a root generated in memory at run time, with a local TLS server;
no key and no certificate of anything real is used or stored.

A root has an expiry date: put the earliest `validTo` of the pinned roots into the release checklist, and ship the next root before it.
