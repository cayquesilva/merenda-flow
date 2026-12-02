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
}
