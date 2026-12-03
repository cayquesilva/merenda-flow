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
  | "catalogo_qrcode"
  | "relatorios"
  | "relatorios_gerais"
  | "usuarios"
  | "percapita"
  | "almoxarifado"
  | "configuracoes"
  | "integracoes"
  | "assistente"
  | "auditoria";

// "saida": só registrar saídas de estoque (comissão de recebimento).
export type ModuleAction = "create" | "update" | "read" | "write" | "delete" | "saida";

export interface ModulePermission {
  module: ModuleName;
  actions: ModuleAction[];
}

export interface CategoryPermissions {
  label: string;
  permissions: Partial<Record<ModuleName, ModulePermission>>;
}

const TUDO: ModuleAction[] = ["read", "create", "update", "delete"];
const EDITA: ModuleAction[] = ["read", "create", "update"];

const perfil = (
  label: string,
  modulos: Partial<Record<ModuleName, ModuleAction[]>>
): CategoryPermissions => ({
  label,
  permissions: Object.fromEntries(
    Object.entries(modulos).map(([module, actions]) => [
      module,
      { module: module as ModuleName, actions: actions as ModuleAction[] },
    ])
  ),
});

// Matriz de acesso por perfil. É a mesma de back-end/permissoes.ts (PERMISSOES), que é quem
// decide de fato; aqui ela só esconde telas e botões. Altere as duas juntas.
export const USER_CATEGORIES: Partial<Record<UserCategory, CategoryPermissions>> = {
  administracao_tecnica: perfil("Administração Técnica", {
    dashboard: ["read"],
    fornecedores: TUDO,
    unidades: TUDO,
    fichas: TUDO,
    contratos: TUDO,
    empenhos: TUDO,
    percapita: TUDO,
    pedidos: TUDO,
    recibos: TUDO,
    confirmacao_recebimento: TUDO,
    confirmacao_relatorio: TUDO,
    estoque: TUDO,
    catalogo_qrcode: ["read"],
    relatorios: TUDO,
    relatorios_gerais: ["read"],
    almoxarifado: TUDO,
    assistente: ["read", "create"],
    usuarios: TUDO,
    auditoria: ["read"],
    configuracoes: ["read", "update"],
    integracoes: ["read", "update"],
  }),
  gerencia_nutricao: perfil("Gerência de Nutrição", {
    dashboard: ["read"],
    fornecedores: EDITA,
    unidades: EDITA,
    contratos: EDITA,
    // Leitura: a nutrição escolhe o empenho ao montar os pedidos.
    empenhos: ["read"],
    percapita: TUDO,
    pedidos: EDITA,
    recibos: EDITA,
    // Confirma só recibos das unidades vinculadas (o servidor confere).
    confirmacao_recebimento: EDITA,
    confirmacao_relatorio: EDITA,
    estoque: EDITA,
    catalogo_qrcode: ["read"],
    relatorios: ["read", "create"],
    relatorios_gerais: ["read"],
    assistente: ["read", "create"],
  }),
  financeiro: perfil("Financeiro", {
    dashboard: ["read"],
    fornecedores: ["read"],
    unidades: ["read"],
    fichas: TUDO,
    contratos: ["read"],
    empenhos: TUDO,
    pedidos: ["read"],
    recibos: ["read"],
    confirmacao_relatorio: ["read"],
    estoque: EDITA,
  }),
  comissao_recebimento: perfil("Comissão de Recebimento", {
    dashboard: ["read"],
    recibos: ["read"],
    confirmacao_recebimento: ["read", "create"],
    estoque: ["read", "saida"],
    catalogo_qrcode: ["read"],
    almoxarifado: ["read"],
    assistente: ["read", "create"],
  }),
  nutricionistas_externas: perfil("Nutricionistas Externas", {
    dashboard: ["read"],
    recibos: ["read"],
    estoque: EDITA,
    catalogo_qrcode: ["read"],
    relatorios: ["read"],
    assistente: ["read", "create"],
  }),
  gerencia_almoxarifado: perfil("Gerência de Almoxarifado", {
    dashboard: ["read"],
    almoxarifado: TUDO,
    relatorios: ["read", "create"],
    relatorios_gerais: ["read"],
  }),
};

// Perfis que só enxergam as unidades vinculadas ao usuário.
export const CATEGORIAS_POR_UNIDADE: UserCategory[] = [
  "comissao_recebimento",
  "nutricionistas_externas",
];
