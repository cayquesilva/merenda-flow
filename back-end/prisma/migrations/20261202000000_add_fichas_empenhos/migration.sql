-- AlterTable
ALTER TABLE "Pedido" ADD COLUMN     "empenho_id" TEXT;

-- CreateTable
CREATE TABLE "fichas_financeiras" (
    "id" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "descricao" TEXT NOT NULL,
    "fonte_recurso" TEXT NOT NULL,
    "tipo_unidade" TEXT NOT NULL,
    "valor_total" DOUBLE PRECISION NOT NULL,
    "saldo_disponivel" DOUBLE PRECISION NOT NULL,
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fichas_financeiras_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "empenhos" (
    "id" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "tipo_unidade" TEXT NOT NULL,
    "data_empenho" TIMESTAMP(3) NOT NULL,
    "valor_global" DOUBLE PRECISION NOT NULL,
    "saldo_valor" DOUBLE PRECISION NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ativo',
    "observacoes" TEXT,
    "criado_por_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "anulado_em" TIMESTAMP(3),
    "anulado_por" TEXT,
    "motivo_anulacao" TEXT,
    "contrato_id" TEXT NOT NULL,

    CONSTRAINT "empenhos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "empenho_fontes" (
    "id" TEXT NOT NULL,
    "valor" DOUBLE PRECISION NOT NULL,
    "valor_devolvido" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "empenho_id" TEXT NOT NULL,
    "ficha_id" TEXT NOT NULL,

    CONSTRAINT "empenho_fontes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "itens_empenho" (
    "id" TEXT NOT NULL,
    "quantidade" DOUBLE PRECISION NOT NULL,
    "saldo" DOUBLE PRECISION NOT NULL,
    "empenho_id" TEXT NOT NULL,
    "item_contrato_id" TEXT NOT NULL,

    CONSTRAINT "itens_empenho_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "fichas_financeiras_numero_key" ON "fichas_financeiras"("numero");

-- CreateIndex
CREATE UNIQUE INDEX "empenhos_numero_key" ON "empenhos"("numero");

-- CreateIndex
CREATE INDEX "empenhos_contrato_id_tipo_unidade_status_idx" ON "empenhos"("contrato_id", "tipo_unidade", "status");

-- CreateIndex
CREATE UNIQUE INDEX "empenho_fontes_empenho_id_ficha_id_key" ON "empenho_fontes"("empenho_id", "ficha_id");

-- CreateIndex
CREATE UNIQUE INDEX "itens_empenho_empenho_id_item_contrato_id_key" ON "itens_empenho"("empenho_id", "item_contrato_id");

-- AddForeignKey
ALTER TABLE "Pedido" ADD CONSTRAINT "Pedido_empenho_id_fkey" FOREIGN KEY ("empenho_id") REFERENCES "empenhos"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "empenhos" ADD CONSTRAINT "empenhos_contrato_id_fkey" FOREIGN KEY ("contrato_id") REFERENCES "Contrato"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "empenho_fontes" ADD CONSTRAINT "empenho_fontes_empenho_id_fkey" FOREIGN KEY ("empenho_id") REFERENCES "empenhos"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "empenho_fontes" ADD CONSTRAINT "empenho_fontes_ficha_id_fkey" FOREIGN KEY ("ficha_id") REFERENCES "fichas_financeiras"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "itens_empenho" ADD CONSTRAINT "itens_empenho_empenho_id_fkey" FOREIGN KEY ("empenho_id") REFERENCES "empenhos"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "itens_empenho" ADD CONSTRAINT "itens_empenho_item_contrato_id_fkey" FOREIGN KEY ("item_contrato_id") REFERENCES "ItemContrato"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Dados existentes: saldo_atual passa a significar "saldo a empenhar".
-- Pedidos antigos podem ter deixado saldo negativo; o saldo a empenhar nunca fica abaixo de zero.
UPDATE "ItemContrato" SET "saldo_atual" = 0 WHERE "saldo_atual" < 0;
