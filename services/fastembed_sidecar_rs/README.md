# FastEmbed model reuse

The Rust sidecar preloads the configured default before serving requests.
Use `GET /health` to see the configured model and the models loaded in
this process. Each model has one entry in `loadedModels` under the first
accepted spelling for that load.

For example, `BAAI/bge-small-en-v1.5` and `bge-small-en-v1.5` share one
model. The `POST /embed` response keeps the requested label. Unknown names
fail before taking a cache slot. A failed load reports the same error to
its current callers. A later request can retry.

Requests for a busy model wait asynchronously. A canceled waiter releases
its place in line. Work already submitted runs to completion and holds
exclusive use of the model until it exits. Each distinct supported model
can stay resident for the life of the process. This does not impose a
global queue limit.

## Verification

In this crate, run `cargo fmt --check` and
`cargo test --locked --jobs 1 -- --test-threads=1`. The tests use a
controlled loader and a single blocking worker. They cover alias reuse,
invalid names, shared failure, retry, and cancellation.

For an integration check, use a local model cache and an isolated instance.
Send the same two texts with the full name, short name and a case variant.
Check response labels, vector count, dimensions and values in input order.
Confirm the health list still contains one loaded identity. Check that an
invalid name adds no entry. Compare the same weights and runtime on both
builds before attributing a difference to model reuse.
