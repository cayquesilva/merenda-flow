-- O assistente de voz só aparece para os usuários depois que o administrador o ativa
-- na página de Integrações.
ALTER TABLE "configuracoes" ADD COLUMN "assistente_ativo" BOOLEAN NOT NULL DEFAULT false;
