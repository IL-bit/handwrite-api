CREATE TYPE "UserRole" AS ENUM ('CLIENT', 'ADMIN');
CREATE TYPE "TelegramUpdateStatus" AS ENUM ('PROCESSING', 'PROCESSED', 'FAILED');

CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "telegram_id" BIGINT NOT NULL,
    "username" VARCHAR(32),
    "first_name" VARCHAR(64),
    "last_name" VARCHAR(64),
    "language_code" VARCHAR(35),
    "role" "UserRole" NOT NULL DEFAULT 'CLIENT',
    "is_blocked" BOOLEAN NOT NULL DEFAULT false,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "users_telegram_id_positive" CHECK ("telegram_id" > 0)
);

CREATE TABLE "processed_telegram_updates" (
    "update_id" BIGINT NOT NULL,
    "status" "TelegramUpdateStatus" NOT NULL DEFAULT 'PROCESSING',
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "last_error_code" VARCHAR(64),
    "processed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "processed_telegram_updates_pkey" PRIMARY KEY ("update_id"),
    CONSTRAINT "processed_telegram_updates_update_id_nonnegative" CHECK ("update_id" >= 0),
    CONSTRAINT "processed_telegram_updates_attempts_positive" CHECK ("attempts" > 0)
);

CREATE UNIQUE INDEX "users_telegram_id_key" ON "users"("telegram_id");
