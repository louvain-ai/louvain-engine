# Schema upgrades

A release that changes the schema adds its upgrades here, each an idempotent SQL file, and `./engine reindex`
applies them in name order in one transaction (see Reindex in the operations guide). Each takes a database the
release before made to this release's schema:

- `001-passage-instruction-marker.sql`: `passage.instruction_marker`, added empty.
- `002-fence-sets.sql`: `fence_set` and `fence_set_member`, where a reader's readable set is kept under its digest,
  and the functions `fence_set_digest` and `fence_set_held`; added empty.
- `003-readable-set.sql`: `readable_set(org, reader)`, the relation the engine's own host answers with.
