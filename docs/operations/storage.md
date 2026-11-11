# Object storage operations

Production requires a private S3-compatible bucket with encryption at rest, bucket-scoped credentials, blocked public access and lifecycle rules that do not race application retention. Verify upload/read/range/stat/delete, multipart cleanup, checksum metadata and provider recovery in staging.

After build, run `npm run storage:reconcile` with production configuration from an authorized maintenance context. It is dry-run only: it checks DB-owned files/artifacts/archives for existence, size and SHA-256, lists objects, and reports orphan key hashes without exposing keys. Exit code `2` means findings. Review DB state, application logs and retention before any exact-key cleanup; the command never deletes.

For an outage, disable new uploads/compiler/archive workers, preserve durable jobs, verify provider status and credentials, then restore connectivity and run reconciliation. For accidental deletion, recover only the exact test/object version supported by the provider and re-check checksum. Never run prefix-wide or bucket-wide delete commands.
