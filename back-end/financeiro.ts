import { Express, Request, RequestHandler, Response } from "express";
import { Prisma, PrismaClient } from "@prisma/client";

// ===================================================================
// Módulo financeiro: fichas financeiras (QDD) e empenhos.
//
// Ficha: dotação de uma fonte de recurso (QSE, Ordinário, PNAI) para
// creches ou escolas. O saldo disponível cai quando um empenho usa a
// ficha e volta quando o empenho é anulado.
// ===================================================================

export const CATEGORIA_ADMIN = "administracao_tecnica";
export const CATEGORIA_FINANCEIRO = "financeiro";

export const FONTES_RECURSO = ["QSE", "ORDINARIO", "PNAI"] as const;
export const TIPOS_UNIDADE = ["creche", "escola"] as const;

export type TipoUnidade = (typeof TIPOS_UNIDADE)[number];

// Valores em reais: arredonda a centavos para não acumular erro de ponto flutuante.
export const arredondarReais = (valor: number) =>
  Math.round((Number(valor) || 0) * 100) / 100;

// Quantidades: arredonda a 3 casas (kg, litros, unidades).
export const arredondarQtd = (valor: number) =>
  Math.round((Number(valor) || 0) * 1000) / 1000;

// Tolerância para comparar valores monetários.
export const TOLERANCIA_REAIS = 0.005;

// Regra já usada em pedidos e recibos: unidade com berçário, maternal ou
// pré-escola é atendida pelo estoque de creche.
export function tipoUnidadeEducacional(unidade: {
  estudantesBercario?: number | null;
  estudantesMaternal?: number | null;
  estudantesPreEscola?: number | null;
}): TipoUnidade {
  return (unidade.estudantesBercario || 0) > 0 ||
    (unidade.estudantesMaternal || 0) > 0 ||
    (unidade.estudantesPreEscola || 0) > 0
    ? "creche"
    : "escola";
}

// Erro de regra de negócio: vira resposta 4xx com a mensagem para o usuário.
export class ErroNegocio extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

type Req = Request & {
  userId?: string;
  user?: { id: string; categoria: string; nome: string };
};

interface Dependencias {
  app: Express;
  prisma: PrismaClient;
  authenticateToken: RequestHandler;
  requireCategoria: (...categorias: string[]) => RequestHandler;
}

function responderErro(res: Response, error: unknown, mensagemPadrao: string) {
  if (error instanceof ErroNegocio) {
    return res.status(error.status).json({ error: error.message });
  }
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  ) {
    return res
      .status(409)
      .json({ error: "Já existe um registro com este número." });
  }
  console.error(mensagemPadrao, error);
  return res.status(500).json({ error: mensagemPadrao });
}

interface FichaPayload {
  numero?: string;
  descricao?: string;
  fonteRecurso?: string;
  tipoUnidade?: string;
  valorTotal?: number | string;
  ativo?: boolean;
}

function validarFicha(body: FichaPayload, parcial = false) {
  const dados: Prisma.FichaFinanceiraUpdateInput = {};

  if (!parcial || body.numero !== undefined) {
    const numero = String(body.numero ?? "").trim();
    if (!numero) throw new ErroNegocio("Informe o número da ficha.");
    dados.numero = numero;
  }
  if (!parcial || body.descricao !== undefined) {
    const descricao = String(body.descricao ?? "").trim();
    if (!descricao) throw new ErroNegocio("Informe o descritivo da ficha.");
    dados.descricao = descricao;
  }
  if (!parcial || body.fonteRecurso !== undefined) {
    if (!FONTES_RECURSO.includes(body.fonteRecurso as never)) {
      throw new ErroNegocio("Fonte de recurso inválida (use QSE, ORDINARIO ou PNAI).");
    }
    dados.fonteRecurso = body.fonteRecurso;
  }
  if (!parcial || body.tipoUnidade !== undefined) {
    if (!TIPOS_UNIDADE.includes(body.tipoUnidade as never)) {
      throw new ErroNegocio("Tipo de unidade inválido (use creche ou escola).");
    }
    dados.tipoUnidade = body.tipoUnidade;
  }
  if (!parcial || body.valorTotal !== undefined) {
    const valor = arredondarReais(Number(body.valorTotal));
    if (!(valor > 0)) throw new ErroNegocio("O valor total deve ser maior que zero.");
    dados.valorTotal = valor;
  }
  if (body.ativo !== undefined) dados.ativo = Boolean(body.ativo);

  return dados;
}

type Tx = Prisma.TransactionClient;

interface EmpenhoPayload {
  numero?: string;
  contratoId?: string;
  tipoUnidade?: string;
  dataEmpenho?: string;
  observacoes?: string;
  valorGlobal?: number | string;
  fontes?: { fichaId: string; valor: number | string }[];
  itens?: { itemContratoId: string; quantidade: number | string }[];
}

// Registra um empenho: reserva quantidades do contrato e valores das fichas.
// Deve rodar dentro de uma transação.
export async function criarEmpenho(tx: Tx, body: EmpenhoPayload, usuarioId?: string) {
  const numero = String(body.numero ?? "").trim();
  if (!numero) throw new ErroNegocio("Informe o número do empenho.");
  if (!TIPOS_UNIDADE.includes(body.tipoUnidade as never)) {
    throw new ErroNegocio("Selecione o tipo de unidade (escola ou creche).");
  }
  const tipoUnidade = body.tipoUnidade as TipoUnidade;
  const dataEmpenho = body.dataEmpenho ? new Date(body.dataEmpenho) : new Date();
  if (Number.isNaN(dataEmpenho.getTime())) throw new ErroNegocio("Data do empenho inválida.");

  const contrato = await tx.contrato.findUnique({
    where: { id: String(body.contratoId ?? "") },
    include: { itens: true },
  });
  if (!contrato) throw new ErroNegocio("Contrato não encontrado.");
  if (contrato.status !== "ativo") {
    throw new ErroNegocio("Só é possível empenhar contratos ativos.");
  }

  // --- Fontes de recurso (fichas) ---
  const fontes = (body.fontes ?? []).map((f) => ({
    fichaId: String(f.fichaId),
    valor: arredondarReais(Number(f.valor)),
  }));
  if (fontes.length === 0) throw new ErroNegocio("Informe ao menos uma fonte de recurso.");
  if (new Set(fontes.map((f) => f.fichaId)).size !== fontes.length) {
    throw new ErroNegocio("A mesma ficha foi informada mais de uma vez.");
  }
  if (fontes.some((f) => !(f.valor > 0))) {
    throw new ErroNegocio("O valor de cada fonte de recurso deve ser maior que zero.");
  }

  const fichas = await tx.fichaFinanceira.findMany({
    where: { id: { in: fontes.map((f) => f.fichaId) } },
  });
  const fichaPorId = new Map(fichas.map((f) => [f.id, f]));
  for (const fonte of fontes) {
    const ficha = fichaPorId.get(fonte.fichaId);
    if (!ficha) throw new ErroNegocio("Ficha financeira não encontrada.");
    if (!ficha.ativo) throw new ErroNegocio(`A ficha ${ficha.numero} está inativa.`);
    if (ficha.tipoUnidade !== tipoUnidade) {
      throw new ErroNegocio(
        `A ficha ${ficha.numero} é de ${ficha.tipoUnidade === "creche" ? "creches" : "escolas"} e não pode custear um empenho de ${tipoUnidade === "creche" ? "creches" : "escolas"}.`
      );
    }
    if (fonte.valor > ficha.saldoDisponivel + TOLERANCIA_REAIS) {
      throw new ErroNegocio(
        `Saldo insuficiente na ficha ${ficha.numero}: disponível R$ ${ficha.saldoDisponivel.toFixed(2)}, solicitado R$ ${fonte.valor.toFixed(2)}.`
      );
    }
  }

  const valorGlobal = arredondarReais(fontes.reduce((s, f) => s + f.valor, 0));
  if (
    body.valorGlobal !== undefined &&
    Math.abs(arredondarReais(Number(body.valorGlobal)) - valorGlobal) > TOLERANCIA_REAIS
  ) {
    throw new ErroNegocio(
      `O valor global (R$ ${Number(body.valorGlobal).toFixed(2)}) deve ser igual à soma das fontes (R$ ${valorGlobal.toFixed(2)}).`
    );
  }

  // --- Regra de duplicidade ---
  // Um contrato só pode ter mais de um empenho ativo se as fontes forem diferentes;
  // com a mesma fonte, apenas se o tipo de unidade for diferente.
  const fontesRecurso = new Set(fontes.map((f) => fichaPorId.get(f.fichaId)!.fonteRecurso));
  const conflitante = await tx.empenho.findFirst({
    where: {
      contratoId: contrato.id,
      tipoUnidade,
      status: "ativo",
      fontes: { some: { ficha: { fonteRecurso: { in: [...fontesRecurso] } } } },
    },
    include: { fontes: { include: { ficha: { select: { fonteRecurso: true } } } } },
  });
  if (conflitante) {
    const repetidas = [
      ...new Set(
        conflitante.fontes
          .map((f) => f.ficha.fonteRecurso)
          .filter((fr) => fontesRecurso.has(fr))
      ),
    ].join(", ");
    throw new ErroNegocio(
      `O contrato já possui o empenho ativo ${conflitante.numero} para ${tipoUnidade === "creche" ? "creches" : "escolas"} com a fonte ${repetidas}. Use outra fonte de recurso ou anule o empenho existente.`,
      409
    );
  }

  // --- Itens ---
  const itens = (body.itens ?? [])
    .map((i) => ({
      itemContratoId: String(i.itemContratoId),
      quantidade: arredondarQtd(Number(i.quantidade)),
    }))
    .filter((i) => i.quantidade !== 0);
  if (itens.length === 0) throw new ErroNegocio("Informe ao menos um item com quantidade.");
  if (new Set(itens.map((i) => i.itemContratoId)).size !== itens.length) {
    throw new ErroNegocio("O mesmo item foi informado mais de uma vez.");
  }
  const itemPorId = new Map(contrato.itens.map((i) => [i.id, i]));
  let valorItens = 0;
  for (const item of itens) {
    const itemContrato = itemPorId.get(item.itemContratoId);
    if (!itemContrato) throw new ErroNegocio("Item não pertence ao contrato selecionado.");
    if (!(item.quantidade > 0)) {
      throw new ErroNegocio(`Quantidade inválida para "${itemContrato.nome}".`);
    }
    if (item.quantidade > itemContrato.saldoAtual + 1e-9) {
      throw new ErroNegocio(
        `"${itemContrato.nome}": quantidade (${item.quantidade}) maior que o saldo a empenhar do contrato (${arredondarQtd(itemContrato.saldoAtual)}).`
      );
    }
    valorItens += item.quantidade * itemContrato.valorUnitario;
  }
  valorItens = arredondarReais(valorItens);
  if (valorItens > valorGlobal + TOLERANCIA_REAIS) {
    throw new ErroNegocio(
      `O valor dos itens (R$ ${valorItens.toFixed(2)}) ultrapassa o valor global do empenho (R$ ${valorGlobal.toFixed(2)}).`
    );
  }

  // --- Baixas atômicas: a condição no WHERE impede saldo negativo mesmo com
  // dois empenhos simultâneos. ---
  for (const fonte of fontes) {
    const { count } = await tx.fichaFinanceira.updateMany({
      where: { id: fonte.fichaId, saldoDisponivel: { gte: fonte.valor - TOLERANCIA_REAIS } },
      data: { saldoDisponivel: { decrement: fonte.valor } },
    });
    if (count !== 1) {
      throw new ErroNegocio(`Saldo da ficha ${fichaPorId.get(fonte.fichaId)!.numero} mudou; tente novamente.`, 409);
    }
  }
  for (const item of itens) {
    const { count } = await tx.itemContrato.updateMany({
      where: { id: item.itemContratoId, saldoAtual: { gte: item.quantidade - 1e-9 } },
      data: { saldoAtual: { decrement: item.quantidade } },
    });
    if (count !== 1) {
      throw new ErroNegocio(`Saldo de "${itemPorId.get(item.itemContratoId)!.nome}" mudou; tente novamente.`, 409);
    }
  }
  // Remove resíduos de ponto flutuante (ex.: 1e-13) dos saldos baixados.
  await tx.fichaFinanceira.updateMany({
    where: { id: { in: fontes.map((f) => f.fichaId) }, saldoDisponivel: { lt: TOLERANCIA_REAIS } },
    data: { saldoDisponivel: 0 },
  });
  await tx.itemContrato.updateMany({
    where: { id: { in: itens.map((i) => i.itemContratoId) }, saldoAtual: { lt: 1e-6 } },
    data: { saldoAtual: 0 },
  });

  return tx.empenho.create({
    data: {
      numero,
      tipoUnidade,
      dataEmpenho,
      valorGlobal,
      saldoValor: valorGlobal,
      observacoes: body.observacoes?.trim() || null,
      criadoPorId: usuarioId ?? null,
      contratoId: contrato.id,
      fontes: { create: fontes },
      itens: {
        create: itens.map((i) => ({ ...i, saldo: i.quantidade })),
      },
    },
  });
}

// Anula um empenho: o saldo restante de cada item volta ao contrato e o valor
// restante volta às fichas, na proporção com que cada uma contribuiu.
// Os saldos do empenho ficam registrados (são o que foi devolvido).
export async function anularEmpenho(tx: Tx, id: string, motivo: string, responsavel: string) {
  const empenho = await tx.empenho.findUnique({
    where: { id },
    include: { itens: true, fontes: true },
  });
  if (!empenho) throw new ErroNegocio("Empenho não encontrado.", 404);
  if (empenho.status !== "ativo") throw new ErroNegocio("Este empenho já está anulado.", 409);

  for (const item of empenho.itens) {
    if (item.saldo > 0) {
      await tx.itemContrato.update({
        where: { id: item.itemContratoId },
        data: { saldoAtual: { increment: item.saldo } },
      });
    }
  }

  const restante = arredondarReais(Math.max(0, empenho.saldoValor));
  let distribuido = 0;
  for (const [indice, fonte] of empenho.fontes.entries()) {
    const ultima = indice === empenho.fontes.length - 1;
    const devolvido = ultima
      ? arredondarReais(restante - distribuido)
      : arredondarReais(
          empenho.valorGlobal > 0 ? (restante * fonte.valor) / empenho.valorGlobal : 0
        );
    distribuido = arredondarReais(distribuido + devolvido);
    await tx.empenhoFonte.update({
      where: { id: fonte.id },
      data: { valorDevolvido: devolvido },
    });
    if (devolvido > 0) {
      await tx.fichaFinanceira.update({
        where: { id: fonte.fichaId },
        data: { saldoDisponivel: { increment: devolvido } },
      });
    }
  }

  return tx.empenho.update({
    where: { id },
    data: {
      status: "anulado",
      anuladoEm: new Date(),
      anuladoPor: responsavel,
      motivoAnulacao: motivo,
    },
  });
}

// Valor da ficha que está comprometido com empenhos (ativos ou já consumido).
const valorEmpenhado = (ficha: { valorTotal: number; saldoDisponivel: number }) =>
  arredondarReais(ficha.valorTotal - ficha.saldoDisponivel);

export function registrarFinanceiro({
  app,
  prisma,
  authenticateToken,
  requireCategoria,
}: Dependencias) {
  const podeGerirFinanceiro = requireCategoria(CATEGORIA_ADMIN, CATEGORIA_FINANCEIRO);

  // ---------------------------------------------------------------
  // FICHAS FINANCEIRAS
  // ---------------------------------------------------------------

  app.get(
    "/api/fichas",
    authenticateToken,
    podeGerirFinanceiro,
    async (req: Request, res: Response) => {
      const { q, fonteRecurso, tipoUnidade, ativo } = req.query;
      try {
        const where: Prisma.FichaFinanceiraWhereInput = {};
        if (typeof q === "string" && q.trim()) {
          where.OR = [
            { numero: { contains: q.trim(), mode: "insensitive" } },
            { descricao: { contains: q.trim(), mode: "insensitive" } },
          ];
        }
        if (typeof fonteRecurso === "string" && fonteRecurso !== "todos") {
          where.fonteRecurso = fonteRecurso;
        }
        if (typeof tipoUnidade === "string" && tipoUnidade !== "todos") {
          where.tipoUnidade = tipoUnidade;
        }
        if (ativo === "true" || ativo === "false") where.ativo = ativo === "true";

        const fichas = await prisma.fichaFinanceira.findMany({
          where,
          include: { _count: { select: { empenhoFontes: true } } },
          orderBy: [{ ativo: "desc" }, { numero: "asc" }],
        });
        res.json(fichas.map((f) => ({ ...f, valorEmpenhado: valorEmpenhado(f) })));
      } catch (error) {
        responderErro(res, error, "Não foi possível buscar as fichas financeiras.");
      }
    }
  );

  app.get(
    "/api/fichas/:id",
    authenticateToken,
    podeGerirFinanceiro,
    async (req: Request, res: Response) => {
      try {
        const ficha = await prisma.fichaFinanceira.findUnique({
          where: { id: req.params.id },
          include: {
            empenhoFontes: {
              include: {
                empenho: {
                  select: {
                    id: true,
                    numero: true,
                    status: true,
                    tipoUnidade: true,
                    dataEmpenho: true,
                    contrato: { select: { numero: true } },
                  },
                },
              },
              orderBy: { empenho: { dataEmpenho: "desc" } },
            },
          },
        });
        if (!ficha) return res.status(404).json({ error: "Ficha não encontrada." });
        res.json({ ...ficha, valorEmpenhado: valorEmpenhado(ficha) });
      } catch (error) {
        responderErro(res, error, "Não foi possível buscar a ficha financeira.");
      }
    }
  );

  app.post(
    "/api/fichas",
    authenticateToken,
    podeGerirFinanceiro,
    async (req: Request, res: Response) => {
      try {
        const dados = validarFicha(req.body) as Prisma.FichaFinanceiraCreateInput;
        const ficha = await prisma.fichaFinanceira.create({
          data: { ...dados, saldoDisponivel: dados.valorTotal },
        });
        res.status(201).json(ficha);
      } catch (error) {
        responderErro(res, error, "Não foi possível cadastrar a ficha financeira.");
      }
    }
  );

  app.put(
    "/api/fichas/:id",
    authenticateToken,
    podeGerirFinanceiro,
    async (req: Request, res: Response) => {
      try {
        const dados = validarFicha(req.body, true);
        const ficha = await prisma.$transaction(async (tx) => {
          const atual = await tx.fichaFinanceira.findUnique({
            where: { id: req.params.id },
            include: { _count: { select: { empenhoFontes: true } } },
          });
          if (!atual) throw new ErroNegocio("Ficha não encontrada.", 404);

          // Depois de usada em empenhos, a fonte e o tipo de unidade ficam fixos:
          // mudá-los deixaria empenhos ligados a uma ficha de outra fonte ou público.
          const usada = atual._count.empenhoFontes > 0;
          if (
            usada &&
            ((dados.fonteRecurso !== undefined && dados.fonteRecurso !== atual.fonteRecurso) ||
              (dados.tipoUnidade !== undefined && dados.tipoUnidade !== atual.tipoUnidade))
          ) {
            throw new ErroNegocio(
              "A fonte de recurso e o tipo de unidade não podem ser alterados em uma ficha já usada em empenhos."
            );
          }

          if (dados.valorTotal !== undefined) {
            const empenhado = valorEmpenhado(atual);
            const novoTotal = dados.valorTotal as number;
            if (novoTotal + TOLERANCIA_REAIS < empenhado) {
              throw new ErroNegocio(
                `O valor total não pode ser menor que o valor já empenhado (R$ ${empenhado.toFixed(2)}).`
              );
            }
            dados.saldoDisponivel = arredondarReais(novoTotal - empenhado);
          }

          return tx.fichaFinanceira.update({ where: { id: atual.id }, data: dados });
        });
        res.json(ficha);
      } catch (error) {
        responderErro(res, error, "Não foi possível atualizar a ficha financeira.");
      }
    }
  );

  app.delete(
    "/api/fichas/:id",
    authenticateToken,
    podeGerirFinanceiro,
    async (req: Request, res: Response) => {
      try {
        const usos = await prisma.empenhoFonte.count({ where: { fichaId: req.params.id } });
        if (usos > 0) {
          throw new ErroNegocio(
            "Esta ficha já foi usada em empenhos e não pode ser excluída. Desative-a.",
            409
          );
        }
        await prisma.fichaFinanceira.delete({ where: { id: req.params.id } });
        res.status(204).send();
      } catch (error) {
        responderErro(res, error, "Não foi possível excluir a ficha financeira.");
      }
    }
  );

  // ---------------------------------------------------------------
  // EMPENHOS
  // ---------------------------------------------------------------

  // Leitura também para a nutrição, que escolhe o empenho ao montar pedidos.
  const podeVerEmpenhos = requireCategoria(
    CATEGORIA_ADMIN,
    CATEGORIA_FINANCEIRO,
    "gerencia_nutricao"
  );

  const includeEmpenho = {
    contrato: {
      select: {
        id: true,
        numero: true,
        fornecedor: { select: { nome: true } },
      },
    },
    fontes: {
      include: {
        ficha: {
          select: {
            id: true,
            numero: true,
            descricao: true,
            fonteRecurso: true,
          },
        },
      },
    },
    itens: {
      include: {
        itemContrato: {
          select: {
            id: true,
            nome: true,
            valorUnitario: true,
            unidadeMedida: { select: { sigla: true } },
          },
        },
      },
      orderBy: { itemContrato: { nome: "asc" } },
    },
    _count: { select: { pedidos: true } },
  } satisfies Prisma.EmpenhoInclude;

  app.get(
    "/api/empenhos",
    authenticateToken,
    podeVerEmpenhos,
    async (req: Request, res: Response) => {
      const { q, contratoId, tipoUnidade, status } = req.query;
      try {
        const where: Prisma.EmpenhoWhereInput = {};
        if (typeof q === "string" && q.trim()) {
          where.OR = [
            { numero: { contains: q.trim(), mode: "insensitive" } },
            { contrato: { numero: { contains: q.trim(), mode: "insensitive" } } },
          ];
        }
        if (typeof contratoId === "string" && contratoId) where.contratoId = contratoId;
        if (typeof tipoUnidade === "string" && tipoUnidade !== "todos") {
          where.tipoUnidade = tipoUnidade;
        }
        if (typeof status === "string" && status !== "todos") where.status = status;

        const empenhos = await prisma.empenho.findMany({
          where,
          include: includeEmpenho,
          orderBy: [{ dataEmpenho: "desc" }, { createdAt: "desc" }],
        });
        res.json(empenhos);
      } catch (error) {
        responderErro(res, error, "Não foi possível buscar os empenhos.");
      }
    }
  );

  app.get(
    "/api/empenhos/:id",
    authenticateToken,
    podeVerEmpenhos,
    async (req: Request, res: Response) => {
      try {
        const empenho = await prisma.empenho.findUnique({
          where: { id: req.params.id },
          include: {
            ...includeEmpenho,
            pedidos: {
              select: {
                id: true,
                numero: true,
                dataPedido: true,
                status: true,
                valorTotal: true,
              },
              orderBy: { dataPedido: "desc" },
            },
          },
        });
        if (!empenho) return res.status(404).json({ error: "Empenho não encontrado." });
        res.json(empenho);
      } catch (error) {
        responderErro(res, error, "Não foi possível buscar o empenho.");
      }
    }
  );

  app.post(
    "/api/empenhos",
    authenticateToken,
    podeGerirFinanceiro,
    async (req: Req, res: Response) => {
      try {
        const empenho = await prisma.$transaction(
          (tx) => criarEmpenho(tx, req.body, req.user?.id),
          { timeout: 30000 }
        );
        res.status(201).json(empenho);
      } catch (error) {
        responderErro(res, error, "Não foi possível registrar o empenho.");
      }
    }
  );

  app.post(
    "/api/empenhos/:id/anular",
    authenticateToken,
    podeGerirFinanceiro,
    async (req: Req, res: Response) => {
      const motivo = String(req.body?.motivo ?? "").trim();
      try {
        if (!motivo) throw new ErroNegocio("Informe o motivo da anulação.");
        const empenho = await prisma.$transaction(
          (tx) => anularEmpenho(tx, req.params.id, motivo, req.user?.nome ?? "Sistema"),
          { timeout: 30000 }
        );
        res.json(empenho);
      } catch (error) {
        responderErro(res, error, "Não foi possível anular o empenho.");
      }
    }
  );
}
