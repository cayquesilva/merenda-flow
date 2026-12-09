import { Request, RequestHandler, Response } from "express";

// ===================================================================
// Matriz de acesso por perfil e portão único da API.
//
// Toda rota em /api exige login, menos as de ROTAS_PUBLICAS. Depois do
// login, a rota precisa casar com uma regra de REGRAS e o perfil precisa
// ter a ação no módulo da regra. Rota sem regra é recusada (403): uma
// rota nova só abre depois de entrar aqui.
//
// A mesma matriz existe no front-end (src/types/auth.ts, USER_CATEGORIES),
// que só esconde telas e botões; quem decide é este arquivo.
// ===================================================================

export type Modulo =
  | "dashboard"
  | "fornecedores"
  | "unidades"
  | "fichas"
  | "contratos"
  | "empenhos"
  | "percapita"
  | "pedidos"
  | "recibos"
  | "confirmacao_recebimento"
  | "confirmacao_relatorio"
  | "estoque"
  | "catalogo_qrcode"
  | "relatorios"
  // Relatórios da rede toda (consolidado, entregas, conformidade, gastos por fornecedor):
  // fora do alcance dos perfis presos a unidades.
  | "relatorios_gerais"
  | "almoxarifado"
  | "assistente"
  | "usuarios"
  | "auditoria"
  | "configuracoes"
  | "integracoes";

// "saida": só registrar saídas de estoque (comissão de recebimento).
export type Acao = "read" | "create" | "update" | "delete" | "saida";

const TUDO: Acao[] = ["read", "create", "update", "delete"];
const EDITA: Acao[] = ["read", "create", "update"];

export const PERMISSOES: Record<string, Partial<Record<Modulo, Acao[]>>> = {
  administracao_tecnica: {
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
  },
  gerencia_nutricao: {
    dashboard: ["read"],
    fornecedores: EDITA,
    unidades: EDITA,
    contratos: EDITA,
    // Leitura: a nutrição escolhe o empenho ao montar os pedidos.
    empenhos: ["read"],
    percapita: TUDO,
    pedidos: EDITA,
    recibos: EDITA,
    // Confirma só recibos das unidades vinculadas (conferido na própria rota).
    confirmacao_recebimento: EDITA,
    confirmacao_relatorio: EDITA,
    estoque: EDITA,
    catalogo_qrcode: ["read"],
    relatorios: ["read", "create"],
    relatorios_gerais: ["read"],
    assistente: ["read", "create"],
  },
  financeiro: {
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
  },
  comissao_recebimento: {
    dashboard: ["read"],
    recibos: ["read"],
    confirmacao_recebimento: ["read", "create"],
    estoque: ["read", "saida"],
    catalogo_qrcode: ["read"],
    almoxarifado: ["read"],
    assistente: ["read", "create"],
  },
  nutricionistas_externas: {
    dashboard: ["read"],
    recibos: ["read"],
    estoque: EDITA,
    catalogo_qrcode: ["read"],
    relatorios: ["read"],
    assistente: ["read", "create"],
  },
  gerencia_almoxarifado: {
    dashboard: ["read"],
    almoxarifado: TUDO,
    relatorios: ["read", "create"],
    relatorios_gerais: ["read"],
  },
};

// Perfis que só enxergam as unidades vinculadas ao usuário.
export const CATEGORIAS_POR_UNIDADE = ["comissao_recebimento", "nutricionistas_externas"];

export const temPermissao = (categoria: string | undefined, modulo: Modulo, acao: Acao) =>
  !!categoria && !!PERMISSOES[categoria]?.[modulo]?.includes(acao);

type Metodo = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type ReqComBody = Request & { body?: Record<string, unknown> };

interface Regra {
  metodo?: Metodo;
  caminho: RegExp;
  // Basta ter a ação em um dos módulos.
  modulos?: Modulo[];
  // Padrão: GET lê, POST cria, PUT/PATCH altera, DELETE apaga.
  acao?: Acao | Acao[] | ((req: ReqComBody) => Acao[]);
  // Qualquer usuário logado.
  logado?: true;
}

// Rotas que respondem sem login: só o login e a marca da tela de login.
export const ROTAS_PUBLICAS: { metodo: Metodo; caminho: RegExp }[] = [
  { metodo: "POST", caminho: /^\/api\/auth\/login\/?$/ },
  { metodo: "GET", caminho: /^\/api\/configuracoes\/branding\/?$/ },
];

const r = (metodo: Metodo | undefined, caminho: RegExp, modulos: Modulo[], acao?: Regra["acao"]): Regra => ({
  metodo,
  caminho,
  modulos,
  acao,
});

// A primeira regra que casa decide.
export const REGRAS: Regra[] = [
  { metodo: "GET", caminho: /^\/api\/auth\/me\/?$/, logado: true },
  { metodo: "GET", caminho: /^\/api\/test-db\/?$/, logado: true },
  { metodo: "GET", caminho: /^\/api\/unidades-medida\/?$/, logado: true },
  r(undefined, /^\/api\/auth\/impersonate\//, ["usuarios"]),
  r("GET", /^\/api\/auth\/impersonacoes\/?$/, ["usuarios", "auditoria"]),
  r(undefined, /^\/api\/configuracoes\/branding\/?$/, ["configuracoes"], "update"),
  r("GET", /^\/api\/configuracoes\/assistente\/?$/, ["integracoes"]),
  r(undefined, /^\/api\/configuracoes\/assistente(\/testar)?\/?$/, ["integracoes"], "update"),
  r(undefined, /^\/api\/usuarios(\/|$)/, ["usuarios"]),

  r("GET", /^\/api\/fornecedores\/lista\/?$/, ["fornecedores", "contratos", "almoxarifado", "relatorios_gerais"]),
  r(undefined, /^\/api\/fornecedores(\/|$)/, ["fornecedores"]),

  r("GET", /^\/api\/contratos-ativos\/?$/, ["contratos", "empenhos", "pedidos", "percapita"]),
  r("GET", /^\/api\/contratos\/template\/?$/, ["contratos"]),
  r("GET", /^\/api\/contratos\/exportar-dados\/?$/, ["contratos"]),
  r("POST", /^\/api\/contratos\/importar-dados\/?$/, ["contratos"]),
  r("GET", /^\/api\/contratos\/?$/, ["contratos", "empenhos", "pedidos", "relatorios_gerais"]),
  r("GET", /^\/api\/contratos\/[^/]+\/?$/, ["contratos", "empenhos", "pedidos"]),
  r(undefined, /^\/api\/contratos(\/|$)/, ["contratos"]),

  // Listas de unidades para filtros e formulários; perfis por unidade recebem só as suas.
  r(
    "GET",
    /^\/api\/(unidades-ativas|unidades-ativas-detalhes|unidades-com-tipo-estoque)\/?$/,
    ["unidades", "pedidos", "estoque", "relatorios", "usuarios", "almoxarifado", "catalogo_qrcode", "confirmacao_relatorio"]
  ),
  r(undefined, /^\/api\/unidades(\/|$)/, ["unidades"]),

  r(undefined, /^\/api\/almoxarifado(\/|$)/, ["almoxarifado"]),

  r("POST", /^\/api\/pedidos\/(analisar-planilha|alimentar-formulario|importar)\/?$/, ["pedidos"]),
  r("GET", /^\/api\/pedidos(\/|$)/, ["pedidos", "confirmacao_relatorio"]),
  r(undefined, /^\/api\/pedidos(\/|$)/, ["pedidos"]),
  r("GET", /^\/api\/pedidos-para-recibo\/?$/, ["pedidos", "confirmacao_relatorio"]),

  r("GET", /^\/api\/recibos\/confirmacao\/[^/]+\/?$/, ["confirmacao_recebimento", "confirmacao_relatorio"]),
  r("POST", /^\/api\/recibos\/confirmacao\/[^/]+\/?$/, ["confirmacao_recebimento"]),
  r("GET", /^\/api\/recibos\/ajuste\/[^/]+\/?$/, ["confirmacao_relatorio"]),
  r("POST", /^\/api\/recibos\/ajuste\/[^/]+\/?$/, ["confirmacao_relatorio"], "update"),
  r("GET", /^\/api\/recibos\/imprimir(-pedido)?\/[^/]+\/?$/, [
    "recibos",
    "pedidos",
    "confirmacao_relatorio",
    "confirmacao_recebimento",
  ]),
  r("GET", /^\/api\/recibos(\/|$)/, ["recibos", "confirmacao_relatorio", "confirmacao_recebimento"]),
  r("POST", /^\/api\/recibos\/?$/, ["pedidos", "confirmacao_relatorio"]),
  r("GET", /^\/api\/confirmacoes\/?$/, ["confirmacao_relatorio"]),

  // Saídas: a comissão só tem "saida"; os demais perfis com estoque têm "create".
  r("POST", /^\/api\/estoque\/movimentacao\/?$/, ["estoque"], (req) =>
    req.body?.tipo === "saida" ? ["create", "saida"] : ["create"]
  ),
  r("POST", /^\/api\/estoque\/saida-qrcode\/[^/]+\/?$/, ["estoque"], ["create", "saida"]),
  r("PUT", /^\/api\/estoque\/[^/]+\/quantidade-minima\/?$/, ["estoque"], "update"),
  r("GET", /^\/api\/estoque\/catalogo-qrcode\/[^/]+\/?$/, ["catalogo_qrcode"]),
  r("GET", /^\/api\/estoque(\/|$)/, ["estoque"]),
  r("GET", /^\/api\/movimentacoes\/responsaveis\/?$/, ["relatorios", "estoque"]),
  // Os PDFs são POST, mas só leem.
  r(
    undefined,
    /^\/api\/relatorios\/(consolidado-pedidos|entregas|conformidade|gastos-fornecedor)/,
    ["relatorios_gerais"],
    "read"
  ),
  r(undefined, /^\/api\/relatorios\//, ["relatorios"], "read"),

  r("GET", /^\/api\/tipos-estudante\/?$/, ["percapita", "pedidos", "unidades"]),
  r("GET", /^\/api\/percapita\/itens-por-contrato\/[^/]+\/?$/, ["percapita", "pedidos"]),
  r("GET", /^\/api\/percapita\/itens-contrato-ativos\/?$/, ["percapita", "relatorios"]),
  r("POST", /^\/api\/percapita\/(create-batch|importar)\/?$/, ["percapita"]),
  r(undefined, /^\/api\/percapita(\/|$)/, ["percapita"]),

  r("GET", /^\/api\/dashboard-data\/?$/, ["dashboard"]),

  r(undefined, /^\/api\/fichas(\/|$)/, ["fichas"]),
  r("GET", /^\/api\/empenhos(\/|$)/, ["empenhos", "pedidos"]),
  r("POST", /^\/api\/empenhos\/[^/]+\/anular\/?$/, ["empenhos"], "update"),
  r(undefined, /^\/api\/empenhos(\/|$)/, ["empenhos"]),

  r(undefined, /^\/api\/assistente\//, ["assistente"], "create"),
  r("GET", /^\/api\/auditoria\//, ["auditoria"]),
];

const ACAO_DO_METODO: Record<string, Acao> = {
  GET: "read",
  HEAD: "read",
  POST: "create",
  PUT: "update",
  PATCH: "update",
  DELETE: "delete",
};

export const rotaPublica = (metodo: string, caminho: string) =>
  ROTAS_PUBLICAS.some((p) => p.metodo === metodo && p.caminho.test(caminho));

export const encontrarRegra = (metodo: string, caminho: string) =>
  REGRAS.find((regra) => (!regra.metodo || regra.metodo === metodo) && regra.caminho.test(caminho));

// Decide se a categoria pode usar a rota. Exportado para o teste de perfis.
export function podeAcessar(categoria: string | undefined, metodo: string, caminho: string, req?: ReqComBody) {
  const regra = encontrarRegra(metodo, caminho);
  if (!regra) return { ok: false, motivo: "sem-regra" as const };
  if (regra.logado) return { ok: true };

  const acoes =
    typeof regra.acao === "function"
      ? regra.acao(req ?? ({ body: {} } as ReqComBody))
      : Array.isArray(regra.acao)
        ? regra.acao
        : [regra.acao ?? ACAO_DO_METODO[metodo] ?? "read"];

  const ok = (regra.modulos ?? []).some((m) => acoes.some((a) => temPermissao(categoria, m, a)));
  return ok ? { ok: true } : { ok: false, motivo: "perfil" as const };
}

type ReqAutenticada = ReqComBody & { user?: { categoria: string } };

// Portão da API: login obrigatório e permissão do perfil em toda rota de /api.
export function criarPortaoDeAcesso(authenticateToken: RequestHandler): RequestHandler {
  return (req, res, next) => {
    const caminho = req.baseUrl + req.path;
    if (req.method === "OPTIONS" || rotaPublica(req.method, caminho)) return next();

    authenticateToken(req, res, (erro?: unknown) => {
      if (erro) return next(erro);
      const r2 = req as ReqAutenticada;
      const decisao = podeAcessar(r2.user?.categoria, req.method, caminho, r2);
      if (decisao.ok) return next();
      if (decisao.motivo === "sem-regra") {
        console.warn(`[ACESSO] Rota sem regra de acesso: ${req.method} ${caminho}`);
      }
      return (res as Response)
        .status(403)
        .json({ error: "Você não tem permissão para realizar esta ação." });
    });
  };
}

// Limite de tentativas de login por e-mail e por IP, em memória.
// O limite por IP é mais alto: escolas e secretarias saem para a internet por um IP só,
// e um usuário errando a senha não pode travar o login de todos ali.
// Com mais de uma réplica cada uma conta à parte (o limite efetivo multiplica).
export function criarLimiteLogin({ maxPorEmail = 10, maxPorIp = 50, janelaMs = 15 * 60_000 } = {}) {
  const falhas = new Map<string, number[]>();
  const recentes = (chave: string, agora: number) =>
    (falhas.get(chave) ?? []).filter((t) => agora - t < janelaMs);

  const chaves = (req: Request) => {
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    return [`ip:${req.ip}`, ...(email ? [`email:${email}`] : [])];
  };

  const bloquear: RequestHandler = (req, res, next) => {
    const agora = Date.now();
    const limite = (c: string) => (c.startsWith("ip:") ? maxPorIp : maxPorEmail);
    const excedida = chaves(req).find((c) => recentes(c, agora).length >= limite(c));
    if (excedida) {
      const maisAntiga = Math.min(...recentes(excedida, agora));
      const segundos = Math.ceil((maisAntiga + janelaMs - agora) / 1000);
      res.setHeader("Retry-After", String(segundos));
      return res.status(429).json({
        error: `Muitas tentativas de login. Tente de novo em ${Math.ceil(segundos / 60)} minuto(s).`,
      });
    }
    next();
  };

  const registrarFalha = (req: Request) => {
    const agora = Date.now();
    for (const c of chaves(req)) falhas.set(c, [...recentes(c, agora), agora]);
  };

  const limpar = (req: Request) => {
    for (const c of chaves(req)) if (c.startsWith("email:")) falhas.delete(c);
  };

  // Evita o mapa crescer sem fim com IPs que não voltam.
  setInterval(() => {
    const agora = Date.now();
    for (const [c, ts] of falhas) {
      const vivos = ts.filter((t) => agora - t < janelaMs);
      if (vivos.length) falhas.set(c, vivos);
      else falhas.delete(c);
    }
  }, janelaMs).unref();

  return { bloquear, registrarFalha, limpar };
}

