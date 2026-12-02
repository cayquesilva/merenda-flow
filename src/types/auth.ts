export interface UnidadeEducacional {
  id: string;
  nome: string;
  codigo: string;
}

export interface User {
  id: string;
  nome: string;
  email: string;
  categoria: UserCategory;
  ativo: boolean;
  createdAt: string;
  unidadesEducacionais?: UnidadeEducacional[];
  // ID do administrador quando a sessão atual é uma impersonação.
  impersonatedBy?: string | null;
}

export type UserCategory =
  | "administracao_tecnica"
  | "gerencia_nutricao"
  | "comissao_recebimento"
  | "nutricionistas_externas"
  | "gerencia_almoxarifado"
  | "financeiro";

export interface Permission {
  module: string;
  actions: string[];
}

export interface UserPermissions {
  [key: string]: Permission;
}

export type ModuleName =
  | "dashboard"
  | "contratos"
  | "fichas"
  | "empenhos"
  | "fornecedores"
  | "unidades"
  | "pedidos"
  | "recibos"
  | "confirmacao_recebimento"
  | "confirmacao_relatorio"
  | "estoque"
  | "relatorios"
  | "usuarios"
  | "percapita"
  | "almoxarifado"
  | "configuracoes"
  | "assistente"
  | "auditoria";

export type ModuleAction = "create" | "update" | "read" | "write" | "delete"; // ou qualquer outro conjunto que você usa

export interface ModulePermission {
  module: ModuleName;
  actions: ModuleAction[];
}

export interface CategoryPermissions {
  label: string;
  permissions: Partial<Record<ModuleName, ModulePermission>>;
}

export const USER_CATEGORIES: Partial<
  Record<UserCategory, CategoryPermissions>
> = {
  administracao_tecnica: {
    label: "Administração Técnica",
    permissions: {
      dashboard: { module: "dashboard", actions: ["read"] },
      contratos: {
        module: "contratos",
        actions: ["read", "create", "update", "delete"],
      },
      fichas: {
        module: "fichas",
        actions: ["read", "create", "update", "delete"],
      },
      empenhos: {
        module: "empenhos",
        actions: ["read", "create", "update", "delete"],
      },
      fornecedores: {
        module: "fornecedores",
        actions: ["read", "create", "update", "delete"],
      },
      unidades: {
        module: "unidades",
        actions: ["read", "create", "update", "delete"],
      },
      pedidos: {
        module: "pedidos",
        actions: ["read", "create", "update", "delete"],
      },
      recibos: {
        module: "recibos",
        actions: ["read", "create", "update", "delete"],
      },
      confirmacao_recebimento: {
        module: "confirmacao_recebimento",
        actions: ["read", "create", "update", "delete"],
      },
      confirmacao_relatorio: {
        module: "confirmacao_relatorio",
        actions: ["read", "create", "update", "delete"],
      },
      estoque: {
        module: "estoque",
        actions: ["read", "create", "update", "delete"],
      },
      relatorios: {
        module: "relatorios",
        actions: ["read", "create", "update", "delete"],
      },
      usuarios: {
        module: "usuarios",
        actions: ["read", "create", "update", "delete"],
      },
      percapita: {
        module: "percapita",
        actions: ["read", "create", "update", "delete"],
      },
      almoxarifado: {
        module: "almoxarifado",
        actions: ["read", "create", "update", "delete"],
      },
      configuracoes: {
        module: "configuracoes",
        actions: ["read", "update"],
      },
      assistente: { module: "assistente", actions: ["read", "create"] },
      auditoria: { module: "auditoria", actions: ["read"] },
    },
  },
  gerencia_nutricao: {
    label: "Gerência de Nutrição",
    permissions: {
      dashboard: { module: "dashboard", actions: ["read"] },
      contratos: { module: "contratos", actions: ["read", "create", "update"] },
      // Leitura: a nutrição escolhe o empenho ao montar os pedidos.
      empenhos: { module: "empenhos", actions: ["read"] },
      fornecedores: {
        module: "fornecedores",
        actions: ["read", "create", "update"],
      },
      unidades: { module: "unidades", actions: ["read", "create", "update"] },
      pedidos: { module: "pedidos", actions: ["read", "create", "update"] },
      recibos: { module: "recibos", actions: ["read", "create", "update"] },
      confirmacao_recebimento: {
        module: "confirmacao_recebimento",
        actions: ["read", "create", "update"],
      },
      confirmacao_relatorio: {
        module: "confirmacao_relatorio",
        actions: ["read", "create", "update"],
      },
      estoque: { module: "estoque", actions: ["read", "update"] },
      assistente: { module: "assistente", actions: ["read", "create"] },
      relatorios: { module: "relatorios", actions: ["read", "create"] },
      percapita: {
        module: "percapita",
        actions: ["read", "create", "update", "delete"],
      },
    },
  },
  gerencia_almoxarifado: {
    label: "Gerência de Almoxarifado",
    permissions: {
      dashboard: { module: "dashboard", actions: ["read"] },
      almoxarifado: {
        module: "almoxarifado",
        actions: ["read", "create", "update", "delete"],
      },
      fornecedores: { module: "fornecedores", actions: ["read"] },
      unidades: { module: "unidades", actions: ["read"] },
      relatorios: { module: "relatorios", actions: ["read", "create"] },
    },
  },
  financeiro: {
    label: "Financeiro",
    permissions: {
      dashboard: { module: "dashboard", actions: ["read"] },
      fichas: {
        module: "fichas",
        actions: ["read", "create", "update", "delete"],
      },
      contratos: { module: "contratos", actions: ["read"] },
      empenhos: {
        module: "empenhos",
        actions: ["read", "create", "update", "delete"],
      },
      fornecedores: { module: "fornecedores", actions: ["read"] },
    },
  },
  comissao_recebimento: {
    label: "Comissão de Recebimento",
    permissions: {
      recibos: { module: "recibos", actions: ["read"] },
      estoque: { module: "estoque", actions: ["read"] },
      confirmacao_recebimento: {
        module: "confirmacao_recebimento",
        actions: ["read", "create"],
      },
      almoxarifado: { module: "almoxarifado", actions: ["read"] },
      assistente: { module: "assistente", actions: ["read", "create"] },
    },
  },
  // NOVO: Adicionada a categoria 'nutricionistas_externas' com suas permissões específicas.
  nutricionistas_externas: {
    label: "Nutricionistas Externas",
    permissions: {
      recibos: { module: "recibos", actions: ["read"] },
      estoque: { module: "estoque", actions: ["read", "create", "update"] }, // create/update para movimentações
      assistente: { module: "assistente", actions: ["read", "create"] },
      relatorios: { module: "relatorios", actions: ["read"] },
    },
  },
} as const;
