# Предварительный Prisma schema sketch

Схема нужна для ревью связей и ограничений. Она не является готовой миграцией: enum-переходы, SQL check constraints, partial indexes и окончательные денежные масштабы уточняются после решений владельца.

```prisma
enum UserRole { CLIENT ADMIN }
enum OrderStatus {
  CREATED CONFIGURING AWAITING_PAYMENT PAID QUEUED
  IN_PRODUCTION READY COMPLETED CANCELLED EXPIRED
}
enum InvoiceStatus { ISSUED PAID EXPIRED CANCELLED }
enum InvoiceKind { INITIAL SURCHARGE }
enum PaymentMethod { BANK_CARD USDT_TRC20 }
enum PaymentStatus { SUBMITTED UNDER_REVIEW CONFIRMED REJECTED REFUNDED }
enum FileStatus { PENDING READY QUARANTINED DELETED FAILED }
enum CompilationStatus { QUEUED RUNNING COMPLETED FAILED }
enum ProductionStatus { QUEUED COMPILING READY_TO_PRINT PRINTING FINISHED FAILED CANCELLED }

model User {
  id           String   @id @default(cuid())
  telegramId   BigInt   @unique
  username     String?
  firstName    String?
  lastName     String?
  role         UserRole @default(CLIENT)
  orders       Order[]
  handwritings HandwritingProfile[]
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt
}

model Order {
  id                   String      @id @default(cuid())
  publicId             String      @unique
  userId               String
  user                 User        @relation(fields: [userId], references: [id])
  status               OrderStatus @default(CREATED)
  tariffVersionId      String?
  tariffVersion        TariffVersion? @relation(fields: [tariffVersionId], references: [id])
  handwritingProfileId String?
  handwritingProfile   HandwritingProfile? @relation(fields: [handwritingProfileId], references: [id])
  requestedDeadline    DateTime?
  urgency              String?
  mediaTypeCode        String?
  pageCount             Int?
  a3RiskAcceptedAt     DateTime?
  a3RiskAcceptedById   String?
  version              Int         @default(0)
  files                OrderFile[]
  events               OrderEvent[]
  quotes               PriceQuote[]
  invoices             Invoice[]
  toolSelections       OrderToolSelection[]
  compilations         Compilation[]
  productionJobs       ProductionJob[]
  deliveryProposals    DeliveryProposal[]
  delivery             Delivery?
  archives             Archive[]
  createdAt            DateTime    @default(now())
  updatedAt            DateTime    @updatedAt

  @@index([userId, createdAt])
  @@index([status, createdAt])
}

model OrderFile {
  id           String     @id @default(cuid())
  orderId      String
  order        Order      @relation(fields: [orderId], references: [id])
  type         String
  originalName String
  mimeType     String
  sizeBytes    BigInt
  sha256       String
  storageKey   String     @unique
  status       FileStatus @default(PENDING)
  createdAt    DateTime   @default(now())
  deletedAt    DateTime?

  @@index([orderId, type])
}

model OrderEvent {
  id             String   @id @default(cuid())
  orderId        String
  order          Order    @relation(fields: [orderId], references: [id])
  type           String
  actorUserId    String?
  actorKind      String
  correlationId  String?
  idempotencyKey String?  @unique
  metadata       Json?
  createdAt      DateTime @default(now())

  @@index([orderId, createdAt])
}

model Tariff {
  id        String          @id @default(cuid())
  code      String          @unique
  isActive  Boolean         @default(true)
  versions  TariffVersion[]
  createdAt DateTime        @default(now())
  updatedAt DateTime        @updatedAt
}

model TariffVersion {
  id               String   @id @default(cuid())
  tariffId         String
  tariff           Tariff   @relation(fields: [tariffId], references: [id])
  version          Int
  name             String
  pricePerPageKgs  Decimal  @db.Decimal(18, 2)
  includedDrawings Int
  rules            Json
  validFrom        DateTime
  validTo          DateTime?
  orders           Order[]

  @@unique([tariffId, version])
}

model PricingConfigurationVersion {
  id          String       @id @default(cuid())
  version     Int          @unique
  rules       Json
  publishedAt DateTime
  quotes      PriceQuote[]
}

model PriceQuote {
  id                          String   @id @default(cuid())
  orderId                     String
  order                       Order    @relation(fields: [orderId], references: [id])
  pricingConfigurationVersionId String
  pricingConfigurationVersion PricingConfigurationVersion @relation(fields: [pricingConfigurationVersionId], references: [id])
  inputs                      Json
  breakdown                   Json
  totalKgs                    Decimal  @db.Decimal(18, 2)
  expiresAt                   DateTime?
  createdAt                   DateTime @default(now())
  invoices                    Invoice[]
}

model Invoice {
  id             String        @id @default(cuid())
  publicId       String        @unique
  orderId        String
  order          Order         @relation(fields: [orderId], references: [id])
  quoteId        String?
  quote          PriceQuote?   @relation(fields: [quoteId], references: [id])
  kind           InvoiceKind
  status         InvoiceStatus @default(ISSUED)
  amountKgs      Decimal       @db.Decimal(18, 2)
  amountUsdt     Decimal?      @db.Decimal(24, 8)
  exchangeRate   Decimal?      @db.Decimal(24, 8)
  exchangeSource String?
  rateFixedAt    DateTime?
  priceSnapshot  Json
  paymentDetails Json
  issuedAt       DateTime      @default(now())
  expiresAt      DateTime
  paidAt         DateTime?
  attempts       PaymentAttempt[]

  @@index([status, expiresAt])
  @@index([orderId, issuedAt])
}

model PaymentAttempt {
  id               String        @id @default(cuid())
  invoiceId        String
  invoice          Invoice       @relation(fields: [invoiceId], references: [id])
  method           PaymentMethod
  status           PaymentStatus @default(SUBMITTED)
  receiptFileId    String?
  transactionHash  String?
  submittedAmount  Decimal?      @db.Decimal(24, 8)
  reviewedByUserId String?
  rejectionCode    String?
  rejectionMessage String?
  submittedAt      DateTime      @default(now())
  reviewedAt       DateTime?

  @@index([status, submittedAt])
  @@index([invoiceId, submittedAt])
}

model HandwritingProfile {
  id                 String   @id @default(cuid())
  ownerId            String?
  owner              User?    @relation(fields: [ownerId], references: [id])
  type               String
  name               String
  status             String
  formatVersion      Int
  pricingCoefficient Decimal  @db.Decimal(10, 4)
  assets             HandwritingAsset[]
  orders             Order[]
  createdAt          DateTime @default(now())
  updatedAt          DateTime @updatedAt
}

model HandwritingAsset {
  id                   String @id @default(cuid())
  handwritingProfileId String
  handwritingProfile   HandwritingProfile @relation(fields: [handwritingProfileId], references: [id])
  kind                 String
  storageKey           String @unique
  sha256               String
  metadata             Json
}

model Tool {
  id              String @id @default(cuid())
  code            String @unique
  name            String
  color           String
  type            String
  isActive        Boolean @default(true)
  orderSelections OrderToolSelection[]
  artifacts       CompilationArtifact[]
}

model OrderToolSelection {
  id       String @id @default(cuid())
  orderId  String
  order    Order  @relation(fields: [orderId], references: [id])
  category String
  toolId   String
  tool     Tool   @relation(fields: [toolId], references: [id])

  @@unique([orderId, category])
}

model Compilation {
  id                  String            @id @default(cuid())
  orderId             String
  order               Order             @relation(fields: [orderId], references: [id])
  sourceFileId        String
  sourceSha256        String
  compilerVersion     String
  configuration       Json
  plotterProfileVersion String?
  status              CompilationStatus @default(QUEUED)
  statistics          Json?
  workspaceValidation Json?
  warnings            Json?
  errorCode           String?
  artifacts           CompilationArtifact[]
  productionJobs      ProductionJob[]
  createdAt           DateTime          @default(now())
  completedAt         DateTime?

  @@index([orderId, createdAt])
}

model CompilationArtifact {
  id            String      @id @default(cuid())
  compilationId String
  compilation   Compilation @relation(fields: [compilationId], references: [id])
  pageNumber    Int?
  toolId        String?
  tool          Tool?       @relation(fields: [toolId], references: [id])
  kind          String
  storageKey    String      @unique
  sha256        String
  sizeBytes     BigInt
}

model ProductionJob {
  id                String           @id @default(cuid())
  orderId           String
  order             Order            @relation(fields: [orderId], references: [id])
  compilationId     String?
  compilation       Compilation?     @relation(fields: [compilationId], references: [id])
  status            ProductionStatus @default(QUEUED)
  estimatedSeconds  Int?
  deadline          DateTime?
  serviceClass      String
  manualRank        Int?
  manualRankReason  String?
  queuedAt          DateTime         @default(now())
  startedAt         DateTime?
  completedAt       DateTime?
  lastErrorCode     String?

  @@index([status, queuedAt])
}

model DeliveryProposal {
  id            String   @id @default(cuid())
  orderId       String
  order         Order    @relation(fields: [orderId], references: [id])
  appointmentType String
  location      String
  startsAt      DateTime
  endsAt        DateTime
  status        String
  clientMessage String?
  createdById   String
  createdAt     DateTime @default(now())
}

model Delivery {
  id                 String   @id @default(cuid())
  orderId            String   @unique
  order              Order    @relation(fields: [orderId], references: [id])
  acceptedProposalId String?
  status             String
  handedOverAt       DateTime?
  adminConfirmedAt   DateTime?
  clientConfirmedAt  DateTime?
}

model Archive {
  id           String   @id @default(cuid())
  orderId      String
  order        Order    @relation(fields: [orderId], references: [id])
  version      Int
  status       String
  storageKey   String?  @unique
  sha256       String?
  downloadedAt DateTime?
  deleteAfter  DateTime?
  createdAt    DateTime @default(now())

  @@unique([orderId, version])
  @@index([status, deleteAfter])
}

model OutboxMessage {
  id            String   @id @default(cuid())
  type          String
  aggregateId   String
  payload       Json
  correlationId String?
  availableAt   DateTime @default(now())
  attempts      Int      @default(0)
  processedAt   DateTime?
  lastErrorCode String?

  @@index([processedAt, availableAt])
}

model Job {
  id             String   @id @default(cuid())
  type           String
  payload        Json
  idempotencyKey String   @unique
  status         String
  runAt          DateTime
  lockedBy       String?
  lockedUntil    DateTime?
  attempts       Int      @default(0)
  maxAttempts    Int
  lastErrorCode  String?

  @@index([status, runAt])
}
```

## Способы оплаты и ручной курс USDT (миграция `20261116090000_admin_payment_methods_settings`)

```prisma
enum PaymentMethodConfigStatus { ACTIVE SUPERSEDED }

model PaymentMethodConfig {         // payment_method_configs
  id, method PaymentMethod, version Int, status, enabled Boolean,
  cardNumber VarChar(19)?, cardRecipient VarChar(100)?, cardBankName VarChar(100)?,
  walletAddress VarChar(34)?, network VarChar(16)?, clientNote VarChar(500)?,
  createdByUserId → User (Restrict), createdAt
  @@unique([method, version]) @@index([method, status])
}

model ManualExchangeRate {          // manual_exchange_rates
  id, convention ExchangeRateConvention, rate Decimal(24,8),
  validFrom, validUntil, note VarChar(200)?,
  createdByUserId → User, revokedAt?, revokedByUserId? → User, createdAt
  @@index([validUntil]) @@index([createdAt])
}
```

- Записи обеих таблиц неизменяемы. Изменение реквизитов создаёт новую версию `ACTIVE`, предыдущая становится `SUPERSEDED`.
- Частичный уникальный индекс `payment_method_configs_one_active_per_method` (`WHERE status = 'ACTIVE'`).
- CHECK: включённая карта требует `card_number` (12–19 цифр), включённый USDT требует `wallet_address` и `network = 'TRC20'`, поля другого метода пустые. Курс в диапазоне 1–1000, `valid_until > valid_from`, `revoked_at` и `revoked_by_user_id` заполняются вместе.
- `payment_attempts_live_transaction_hash_key`: частичный уникальный индекс по `transaction_hash` для `UNDER_REVIEW`/`CONFIRMED`.
- `User.paymentTermsVersion` / `paymentTermsAcceptedAt` — принятая версия правил оплаты.
- `OrderFileType.PAYMENT_SCREENSHOT` — скриншот USDT-перевода, хранится в `PaymentAttempt.receiptFileId` с тем же retention, что PDF-чеки.
- Новые `BotSessionState`: `ADMIN_AWAITING_PAYMENT_CARD_NUMBER`, `…_CARD_RECIPIENT`, `…_CARD_BANK`, `…_USDT_WALLET`, `…_NOTE`, `ADMIN_AWAITING_USDT_RATE`, `ADMIN_AWAITING_USDT_RATE_NOTE`, `ADMIN_PAYMENT_CONFIG_CONFIRMATION`.

## До миграции обязательно уточнить

- FK для reviewer/actor/accepted proposal и политика удаления;
- enum вместо строк после утверждения полного набора состояний;
- check constraints для сумм, времён и совместного заполнения USDT-полей;
- partial unique для активной версии конфигурации и непустого TXID;
- формат публичных ID и правила нумерации;
- шифрование/маскирование мест встречи и платёжных реквизитов;
- нужна ли отдельная `MediaType` таблица либо достаточно versioned catalog JSON в MVP.
