# Compiler and renderer operations

Before enablement, verify the exact LibreOffice binary/fonts on Railway, golden DOCX page counts, approved handwriting asset, compiler configuration checksum, representative memory/temp usage and timeout cleanup.

On `RENDERER_UNAVAILABLE`, timeout, missing glyph, unsupported feature or checksum mismatch: keep the job failed/retryable according to its durable state, preserve the source, and do not substitute an estimated page count or a different asset. Disable compiler intake if failures repeat. Retry only after correcting the dependency/configuration; compare the new immutable compilation and artifact checksums.

NC is not a compiler base artifact. Generate it only through Production with a verified plotter profile and independent workspace/G-code validation.

## Custom font fulfillment

Client PDF, operator TTF and derived `HandwritingAsset` are separate artifacts. A valid TTF proves only that the font container and required Unicode coverage are readable; it does not prove safe single-stroke geometry. Current automatic TTF-to-stroke conversion is intentionally disabled.

Operator sequence:

1. Download the private client PDF from the custom profile card.
2. Prepare TTF only with an approved local tool and upload it through the one-time admin session.
3. Resolve missing glyphs reported by the server.
4. Produce and visually/hardware-review an internal stroke asset; import it through the closed engineering action.
5. Confirm profile `COMPLETED/ACTIVE`, asset checksum/version and the release of `HANDWRITING_NOT_READY` holds.

Never mark a profile ready from TTF alone. Compilation returns stable code `HANDWRITING_NOT_READY`, creates no compilation job and therefore cannot create NC while the hold is present. Releasing the hold moves an already paid order back to `PAID`; it does not queue production or start a plotter automatically.
