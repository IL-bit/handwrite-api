# Privacy and retention

Owner/legal retention decisions are not approved; therefore automatic deletion is enabled only for the implemented 48-hour downloaded ZIP rule. Financial/audit history and handwriting assets are never silently deleted with an order.

| Data                      | Purpose/location/access                   | Current retention/deletion                    | Owner decision     |
| ------------------------- | ----------------------------------------- | --------------------------------------------- | ------------------ |
| Telegram profile          | PostgreSQL; owner/admin and user flow     | no approved anonymization job                 | MISSING            |
| source DOCX/analysis      | private S3 + PostgreSQL; owner/admin      | cleanup policy incomplete                     | MISSING            |
| receipt/TXID              | private S3 + PostgreSQL; admin            | receipt upload disabled                       | MISSING            |
| quote/invoice/payment     | PostgreSQL; admin/user ownership          | immutable financial history                   | legal term MISSING |
| handwriting assets        | PostgreSQL/private artifacts; owner/admin | independent from order deletion               | MISSING            |
| handwriting client PDF    | private object storage; owner/admin only  | no automatic delete until term is approved    | legal term MISSING |
| operator TTF source       | private object storage; admin only        | versioned; no automatic delete until approval | legal term MISSING |
| derived handwriting asset | PostgreSQL; compiler/admin                | immutable versions used by compilations       | legal term MISSING |
| support conversation      | PostgreSQL; ticket owner/admin            | no approved anonymization/deletion job        | legal term MISSING |
| SVG/NC/compiler artifacts | private S3 + PostgreSQL; authorized flows | no approved long-term term                    | MISSING            |
| ZIP archive               | private S3; admin                         | delete 48h after explicit first confirmation  | READY              |
| delivery location/message | PostgreSQL; owner/admin                   | no approved anonymization job                 | MISSING            |
| order/audit/device events | PostgreSQL; restricted operators          | retained for audit/safety                     | legal term MISSING |
| local agent journal/logs  | dedicated laptop directory/operator       | required through reconciliation               | MISSING            |

Deletion request procedure: authenticate requester, inventory owned data, place legal/financial/safety records on documented exception, disable future processing, delete or anonymize only approved exact records/objects, run reconciliation, record audit evidence and document backup expiry. Never promise immediate removal from immutable backups; state the actual backup retention.

Handwriting PDF and TTF storage keys, contents and signed URLs must never enter logs or audit metadata. Download is limited to the profile owner flow (template/upload) and the configured administrator (operator workflow). External conversion is prohibited until the owner approves the processor, data location, deletion terms and a service policy that does not permit training on samples.
