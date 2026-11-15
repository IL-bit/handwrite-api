-- Admin-managed payment details, manual USDT rate and client payment terms.
-- docs/development/admin-payment-methods-settings.md

-- CreateEnum
CREATE TYPE "PaymentMethodConfigStatus" AS ENUM ('ACTIVE', 'SUPERSEDED');

-- AlterEnum (new values are not used inside this migration)
ALTER TYPE "BotSessionState" ADD VALUE 'ADMIN_AWAITING_PAYMENT_CARD_NUMBER';
ALTER TYPE "BotSessionState" ADD VALUE 'ADMIN_AWAITING_PAYMENT_CARD_RECIPIENT';
ALTER TYPE "BotSessionState" ADD VALUE 'ADMIN_AWAITING_PAYMENT_CARD_BANK';
ALTER TYPE "BotSessionState" ADD VALUE 'ADMIN_AWAITING_PAYMENT_USDT_WALLET';
ALTER TYPE "BotSessionState" ADD VALUE 'ADMIN_AWAITING_PAYMENT_NOTE';
ALTER TYPE "BotSessionState" ADD VALUE 'ADMIN_AWAITING_USDT_RATE';
ALTER TYPE "BotSessionState" ADD VALUE 'ADMIN_AWAITING_USDT_RATE_NOTE';
ALTER TYPE "BotSessionState" ADD VALUE 'ADMIN_PAYMENT_CONFIG_CONFIRMATION';

-- AlterEnum
ALTER TYPE "OrderFileType" ADD VALUE 'PAYMENT_SCREENSHOT';

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "payment_terms_accepted_at" TIMESTAMP(3),
ADD COLUMN     "payment_terms_version" INTEGER;

-- CreateTable
CREATE TABLE "payment_method_configs" (
    "id" TEXT NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "PaymentMethodConfigStatus" NOT NULL DEFAULT 'ACTIVE',
    "enabled" BOOLEAN NOT NULL,
    "card_number" VARCHAR(19),
    "card_recipient" VARCHAR(100),
    "card_bank_name" VARCHAR(100),
    "wallet_address" VARCHAR(34),
    "network" VARCHAR(16),
    "client_note" VARCHAR(500),
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_method_configs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payment_method_configs_version_positive" CHECK ("version" >= 1),
    CONSTRAINT "payment_method_configs_card_required" CHECK (
        "method" <> 'BANK_CARD' OR "enabled" = false OR "card_number" IS NOT NULL
    ),
    CONSTRAINT "payment_method_configs_card_digits" CHECK (
        "card_number" IS NULL OR "card_number" ~ '^[0-9]{12,19}$'
    ),
    CONSTRAINT "payment_method_configs_wallet_required" CHECK (
        "method" <> 'USDT_TRC20' OR "enabled" = false
        OR ("wallet_address" IS NOT NULL AND "network" = 'TRC20')
    ),
    CONSTRAINT "payment_method_configs_method_fields" CHECK (
        ("method" = 'BANK_CARD' AND "wallet_address" IS NULL AND "network" IS NULL)
        OR ("method" = 'USDT_TRC20' AND "card_number" IS NULL
            AND "card_recipient" IS NULL AND "card_bank_name" IS NULL)
    )
);

-- CreateTable
CREATE TABLE "manual_exchange_rates" (
    "id" TEXT NOT NULL,
    "convention" "ExchangeRateConvention" NOT NULL,
    "rate" DECIMAL(24,8) NOT NULL,
    "valid_from" TIMESTAMP(3) NOT NULL,
    "valid_until" TIMESTAMP(3) NOT NULL,
    "note" VARCHAR(200),
    "created_by_user_id" TEXT NOT NULL,
    "revoked_at" TIMESTAMP(3),
    "revoked_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "manual_exchange_rates_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "manual_exchange_rates_rate_range" CHECK ("rate" >= 1 AND "rate" <= 1000),
    CONSTRAINT "manual_exchange_rates_window" CHECK ("valid_until" > "valid_from"),
    CONSTRAINT "manual_exchange_rates_revocation" CHECK (
        ("revoked_at" IS NULL) = ("revoked_by_user_id" IS NULL)
    )
);

-- CreateIndex
CREATE INDEX "payment_method_configs_method_status_idx" ON "payment_method_configs"("method", "status");

-- CreateIndex
CREATE UNIQUE INDEX "payment_method_configs_method_version_key" ON "payment_method_configs"("method", "version");

-- At most one ACTIVE version per method (double submit / two admins).
CREATE UNIQUE INDEX "payment_method_configs_one_active_per_method"
    ON "payment_method_configs"("method") WHERE "status" = 'ACTIVE';

-- CreateIndex
CREATE INDEX "manual_exchange_rates_valid_until_idx" ON "manual_exchange_rates"("valid_until");

-- CreateIndex
CREATE INDEX "manual_exchange_rates_created_at_idx" ON "manual_exchange_rates"("created_at");

-- A TRC20 transaction can back only one live or confirmed payment attempt.
CREATE UNIQUE INDEX "payment_attempts_live_transaction_hash_key"
    ON "payment_attempts"("transaction_hash")
    WHERE "transaction_hash" IS NOT NULL
      AND "status" IN ('UNDER_REVIEW', 'CONFIRMED');

-- AddForeignKey
ALTER TABLE "payment_method_configs" ADD CONSTRAINT "payment_method_configs_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "manual_exchange_rates" ADD CONSTRAINT "manual_exchange_rates_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "manual_exchange_rates" ADD CONSTRAINT "manual_exchange_rates_revoked_by_user_id_fkey" FOREIGN KEY ("revoked_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
