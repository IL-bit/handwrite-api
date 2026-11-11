# Compiler and renderer operations

Before enablement, verify the exact LibreOffice binary/fonts on Railway, golden DOCX page counts, approved handwriting asset, compiler configuration checksum, representative memory/temp usage and timeout cleanup.

On `RENDERER_UNAVAILABLE`, timeout, missing glyph, unsupported feature or checksum mismatch: keep the job failed/retryable according to its durable state, preserve the source, and do not substitute an estimated page count or a different asset. Disable compiler intake if failures repeat. Retry only after correcting the dependency/configuration; compare the new immutable compilation and artifact checksums.

NC is not a compiler base artifact. Generate it only through Production with a verified plotter profile and independent workspace/G-code validation.
