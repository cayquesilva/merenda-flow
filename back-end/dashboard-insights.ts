import { PrismaClient } from "@prisma/client";
import { arredondarQtd, arredondarReais, tipoUnidadeEducacional } from "./financeiro";

export interface UsoProdutoInsight {
  itemId: string;
  nome: string;
  unidadeSigla: string;
  contratoId: string;
  contratoNumero: string;
  fornecedorNome: string;
  quantidadeContratada: number;
  quantidadeEmpenhada: number;
  quantidadePedida: number;
  saldoAEmpenhar: number;
  valorUnitario: number;
  valorParadoReais: number;
  percentualEmpenhado: number;
  percentualPedido: number;
  progressoTempoPct: number;
  desvioRitmoPct: number;
  diasRestantesContrato: number;
  demandaMensalPercapita: number | null;
  desvioPercapitaPct: number | null;
  motivo: string;
}

export interface RecomendacaoDashboard {
  id: string;
  nivel: "critico" | "atencao" | "info" | "sucesso";
  categoria: "financeiro" | "contrato" | "nutricional" | "estoque" | "entregas";
  titulo: string;
  descricao: string;
  acaoLabel?: string;
  acaoRota?: string;
}

const clamp = (n: number, min: number, max: number) =>
  Math.min(max, Math.max(min, n));

function converterDemandaParaUnidadeItem(
  gramasMensais: number,
  sigla: string
): number | null {
  const s = sigla.trim().toLowerCase();
  if (s === "kg" || s === "quilograma" || s === "kilograma") {
    return arredondarQtd(gramasMensais / 1000);
  }
  if (s === "g" || s === "grama") {
    return arredondarQtd(gramasMensais);
  }
  return null;
}

export async function gerarDashboardRede(prisma: PrismaClient) {
  const hoje = new Date();
  const trintaDiasDepois = new Date(hoje);
  trintaDiasDepois.setDate(hoje.getDate() + 30);
  const trintaDiasAtras = new Date(hoje);
  trintaDiasAtras.setDate(hoje.getDate() - 30);
  const sessentaDiasAtras = new Date(hoje);
  sessentaDiasAtras.setDate(hoje.getDate() - 60);

  const [
    contratos,
    fichas,
    empenhos,
    pedidosPorItem,
    totalPedidos,
    pedidosUltimos30d,
    totalFornecedores,
    unidadesAtivas,
    consolidacoesPendentes,
    recibosConformidade,
    descartesRecentes,
    estoquesComSaldo,
  ] = await Promise.all([
    prisma.contrato.findMany({
      include: {
        fornecedor: { select: { id: true, nome: true } },
        itens: {
          include: {
            unidadeMedida: true,
            percapitas: {
              where: { ativo: true },
              include: { tipoEstudante: true },
            },
          },
        },
        _count: { select: { itens: true } },
      },
      orderBy: { createdAt: "desc" },
    }),
    prisma.fichaFinanceira.findMany({
      include: { _count: { select: { empenhoFontes: true } } },
      orderBy: [{ ativo: "desc" }, { numero: "asc" }],
    }),
    prisma.empenho.findMany({
      include: {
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
                tipoUnidade: true,
              },
            },
          },
        },
        itens: {
          include: {
            itemContrato: {
              include: {
                unidadeMedida: true,
                contrato: { select: { fornecedor: { select: { nome: true } } } },
              },
            },
          },
        },
      },
      orderBy: [{ dataEmpenho: "desc" }, { createdAt: "desc" }],
    }),
    prisma.itemPedido.groupBy({
      by: ["itemContratoId"],
      _sum: { quantidade: true },
      where: { pedido: { status: { not: "cancelado" } } },
    }),
    prisma.pedido.count(),
    prisma.pedido.count({
      where: {
        dataPedido: { gte: trintaDiasAtras },
        status: { not: "cancelado" },
      },
    }),
    prisma.fornecedor.count({ where: { ativo: true } }),
    prisma.unidadeEducacional.findMany({
      where: { ativo: true },
      select: {
        id: true,
        nome: true,
        estudantesBercario: true,
        estudantesMaternal: true,
        estudantesPreEscola: true,
        estudantesRegular: true,
        estudantesIntegral: true,
        estudantesEja: true,
      },
    }),
    prisma.recibo.count({ where: { status: "pendente" } }),
    prisma.recibo.findMany({
      where: { status: { in: ["confirmado", "parcial", "rejeitado"] } },
      include: {
        itens: {
          include: {
            itemPedido: {
              include: {
                itemContrato: {
                  select: {
                    id: true,
                    nome: true,
                    unidadeMedida: { select: { sigla: true } },
                  },
                },
              },
            },
          },
        },
      },
    }),
    prisma.movimentacaoEstoque.findMany({
      where: {
        tipo: "descarte",
        dataMovimentacao: { gte: sessentaDiasAtras },
      },
      include: {
        estoque: {
          include: {
            unidadeEducacional: { select: { nome: true } },
            itemContrato: { include: { unidadeMedida: true } },
          },
        },
      },
      orderBy: { dataMovimentacao: "desc" },
    }),
    prisma.estoque.findMany({
      where: { quantidadeAtual: { gt: 0 } },
      include: {
        unidadeEducacional: { select: { nome: true } },
        itemContrato: {
          select: {
            id: true,
            nome: true,
            valorUnitario: true,
            contrato: { select: { status: true } },
            unidadeMedida: { select: { sigla: true } },
          },
        },
        movimentacoes: {
          where: {
            tipo: "saida",
            dataMovimentacao: { gte: trintaDiasAtras },
          },
          take: 1,
          select: { id: true },
        },
      },
    }),
  ]);

  // --- 1. Rede Educacional (Público atendido) ---
  const estudantesPorSegmento = {
    bercario: 0,
    maternal: 0,
    pre: 0,
    regular: 0,
    integral: 0,
    eja: 0,
  };
  let unidadesCreche = 0;
  let unidadesEscola = 0;
  for (const u of unidadesAtivas) {
    estudantesPorSegmento.bercario += u.estudantesBercario || 0;
    estudantesPorSegmento.maternal += u.estudantesMaternal || 0;
    estudantesPorSegmento.pre += u.estudantesPreEscola || 0;
    estudantesPorSegmento.regular += u.estudantesRegular || 0;
    estudantesPorSegmento.integral += u.estudantesIntegral || 0;
    estudantesPorSegmento.eja += u.estudantesEja || 0;
    if (tipoUnidadeEducacional(u) === "creche") unidadesCreche++;
    else unidadesEscola++;
  }
  const estudantesCreche =
    estudantesPorSegmento.bercario +
    estudantesPorSegmento.maternal +
    estudantesPorSegmento.pre;
  const estudantesEscola =
    estudantesPorSegmento.regular +
    estudantesPorSegmento.integral +
    estudantesPorSegmento.eja;
  const totalEstudantes = estudantesCreche + estudantesEscola;

  // --- 2. Contratos ---
  const contratosAtivosLista = contratos.filter((c) => c.status === "ativo");
  const valorTotalContratos = arredondarReais(
    contratosAtivosLista.reduce((acc, c) => acc + (c.valorTotal || 0), 0)
  );
  const saldoDisponivelContratosReais = arredondarReais(
    contratosAtivosLista.reduce(
      (acc, c) =>
        acc +
        c.itens.reduce(
          (s, it) => s + Math.max(0, it.saldoAtual) * it.valorUnitario,
          0
        ),
      0
    )
  );
  const valorTotalItensAtivos = arredondarReais(
    contratosAtivosLista.reduce(
      (acc, c) =>
        acc +
        c.itens.reduce(
          (s, it) => s + Math.max(0, it.quantidadeOriginal) * it.valorUnitario,
          0
        ),
      0
    )
  );
  const percentualEmpenhadoContratos =
    valorTotalItensAtivos > 0
      ? Math.round(
          ((valorTotalItensAtivos - saldoDisponivelContratosReais) /
            valorTotalItensAtivos) *
            1000
        ) / 10
      : 0;

  const contratosVencendo = contratosAtivosLista
    .filter((c) => c.dataFim >= hoje && c.dataFim <= trintaDiasDepois)
    .sort((a, b) => a.dataFim.getTime() - b.dataFim.getTime())
    .slice(0, 5)
    .map((c) => ({
      ...c,
      itens: undefined,
    }));

  const contratosVencidosAtivos = contratosAtivosLista
    .filter((c) => c.dataFim < hoje)
    .sort((a, b) => a.dataFim.getTime() - b.dataFim.getTime())
    .map((c) => ({
      id: c.id,
      numero: c.numero,
      dataFim: c.dataFim,
      fornecedorNome: c.fornecedor.nome,
      diasVencido: Math.ceil(
        (hoje.getTime() - c.dataFim.getTime()) / (1000 * 60 * 60 * 24)
      ),
    }));

  // --- 3. Fichas Financeiras (QDD) ---
  const fichasAtivas = fichas.filter((f) => f.ativo);
  const fichasTotais = {
    totalFichas: fichas.length,
    fichasAtivas: fichasAtivas.length,
    valorTotal: arredondarReais(
      fichasAtivas.reduce((acc, f) => acc + f.valorTotal, 0)
    ),
    saldoDisponivel: arredondarReais(
      fichasAtivas.reduce((acc, f) => acc + f.saldoDisponivel, 0)
    ),
    valorEmpenhado: arredondarReais(
      fichasAtivas.reduce(
        (acc, f) => acc + Math.max(0, f.valorTotal - f.saldoDisponivel),
        0
      )
    ),
  };

  const mapaFontes = new Map<
    string,
    {
      fonteRecurso: string;
      valorTotal: number;
      valorEmpenhado: number;
      saldoDisponivel: number;
      fichasCount: number;
    }
  >();
  for (const f of fichasAtivas) {
    const atual = mapaFontes.get(f.fonteRecurso) ?? {
      fonteRecurso: f.fonteRecurso,
      valorTotal: 0,
      valorEmpenhado: 0,
      saldoDisponivel: 0,
      fichasCount: 0,
    };
    atual.valorTotal = arredondarReais(atual.valorTotal + f.valorTotal);
    atual.saldoDisponivel = arredondarReais(
      atual.saldoDisponivel + f.saldoDisponivel
    );
    atual.valorEmpenhado = arredondarReais(
      atual.valorEmpenhado + Math.max(0, f.valorTotal - f.saldoDisponivel)
    );
    atual.fichasCount += 1;
    mapaFontes.set(f.fonteRecurso, atual);
  }

  const fichasPorTipo = (["escola", "creche"] as const).map((tipo) => {
    const grupo = fichasAtivas.filter((f) => f.tipoUnidade === tipo);
    const valorTotal = arredondarReais(
      grupo.reduce((s, f) => s + f.valorTotal, 0)
    );
    const saldoDisponivel = arredondarReais(
      grupo.reduce((s, f) => s + f.saldoDisponivel, 0)
    );
    return {
      tipoUnidade: tipo,
      fichasCount: grupo.length,
      valorTotal,
      saldoDisponivel,
      valorEmpenhado: arredondarReais(Math.max(0, valorTotal - saldoDisponivel)),
    };
  });

  const fichasResumo = fichasAtivas.map((f) => {
    const valorEmpenhado = arredondarReais(
      Math.max(0, f.valorTotal - f.saldoDisponivel)
    );
    const percentualUsado =
      f.valorTotal > 0
        ? Math.round((valorEmpenhado / f.valorTotal) * 1000) / 10
        : 0;
    return {
      id: f.id,
      numero: f.numero,
      descricao: f.descricao,
      fonteRecurso: f.fonteRecurso,
      tipoUnidade: f.tipoUnidade,
      valorTotal: f.valorTotal,
      valorEmpenhado,
      saldoDisponivel: f.saldoDisponivel,
      percentualUsado,
    };
  });

  const fichasCriticas = fichasResumo
    .filter((f) => f.valorTotal > 0 && f.saldoDisponivel / f.valorTotal < 0.2)
    .sort((a, b) => a.saldoDisponivel / a.valorTotal - b.saldoDisponivel / b.valorTotal);

  // --- 4. Empenhos ---
  const empenhosAtivos = empenhos.filter((e) => e.status === "ativo");
  const empenhosAnuladosCount = empenhos.filter(
    (e) => e.status === "anulado"
  ).length;
  const valorGlobalEmpenhado = arredondarReais(
    empenhosAtivos.reduce((acc, e) => acc + e.valorGlobal, 0)
  );
  const saldoEmpenhosReais = arredondarReais(
    empenhosAtivos.reduce((acc, e) => acc + e.saldoValor, 0)
  );
  const valorConsumidoEmpenhos = arredondarReais(
    Math.max(0, valorGlobalEmpenhado - saldoEmpenhosReais)
  );

  const empenhosPorTipo = (["escola", "creche"] as const).map((tipo) => {
    const grupo = empenhosAtivos.filter((e) => e.tipoUnidade === tipo);
    const valorGlobal = arredondarReais(
      grupo.reduce((s, e) => s + e.valorGlobal, 0)
    );
    const saldoValor = arredondarReais(
      grupo.reduce((s, e) => s + e.saldoValor, 0)
    );
    return {
      tipoUnidade: tipo,
      count: grupo.length,
      valorGlobal,
      saldoValor,
      valorConsumido: arredondarReais(Math.max(0, valorGlobal - saldoValor)),
    };
  });

  const empenhosResumo = empenhosAtivos.slice(0, 8).map((e) => {
    const consumido = arredondarReais(Math.max(0, e.valorGlobal - e.saldoValor));
    const percentualConsumido =
      e.valorGlobal > 0
        ? Math.round((consumido / e.valorGlobal) * 1000) / 10
        : 0;
    return {
      id: e.id,
      numero: e.numero,
      tipoUnidade: e.tipoUnidade,
      dataEmpenho: e.dataEmpenho,
      contratoNumero: e.contrato.numero,
      fornecedorNome: e.contrato.fornecedor.nome,
      fontes: e.fontes.map((f) => ({
        fichaNumero: f.ficha.numero,
        fonteRecurso: f.ficha.fonteRecurso,
        valor: f.valor,
      })),
      valorGlobal: e.valorGlobal,
      saldoValor: e.saldoValor,
      valorConsumido: consumido,
      percentualConsumido,
    };
  });

  // Itens de empenho ativo com < 20% de saldo restante
  const itensComSaldoBaixo = empenhosAtivos
    .flatMap((e) =>
      e.itens
        .filter((item) => item.quantidade > 0 && item.saldo / item.quantidade < 0.2)
        .map((item) => ({
          ...item.itemContrato,
          id: item.id,
          saldoAtual: item.saldo,
          quantidadeOriginal: item.quantidade,
          empenho: { numero: e.numero, tipoUnidade: e.tipoUnidade },
        }))
    )
    .sort(
      (a, b) =>
        a.saldoAtual / a.quantidadeOriginal -
        b.saldoAtual / b.quantidadeOriginal
    )
    .slice(0, 5);

  // --- 5. Eficiência de Entrega & Não Conformidades ---
  let mediaConformidade = 0;
  const naoConformidadesPorProduto = new Map<
    string,
    { nome: string; sigla: string; ocorrencias: number; deficitQtd: number }
  >();

  if (recibosConformidade.length > 0) {
    const totalPercent = recibosConformidade.reduce((sum, recibo) => {
      const itensConformes = recibo.itens.filter((item) => item.conforme).length;
      const totalItens = recibo.itens.length;
      for (const it of recibo.itens) {
        if (!it.conforme || it.quantidadeRecebida + 1e-6 < it.quantidadeSolicitada) {
          const ic = it.itemPedido.itemContrato;
          const atual = naoConformidadesPorProduto.get(ic.id) ?? {
            nome: ic.nome,
            sigla: ic.unidadeMedida.sigla,
            ocorrencias: 0,
            deficitQtd: 0,
          };
          atual.ocorrencias += 1;
          atual.deficitQtd = arredondarQtd(
            atual.deficitQtd +
              Math.max(0, it.quantidadeSolicitada - it.quantidadeRecebida)
          );
          naoConformidadesPorProduto.set(ic.id, atual);
        }
      }
      return sum + (totalItens > 0 ? (itensConformes / totalItens) * 100 : 0);
    }, 0);
    mediaConformidade = totalPercent / recibosConformidade.length;
  }

  // --- 6. Inteligência de Consumo (Uso Demasiado vs Subuso vs Percápita) ---
  const pedidaPorItem = new Map<string, number>();
  for (const row of pedidosPorItem) {
    pedidaPorItem.set(row.itemContratoId, row._sum.quantidade || 0);
  }

  const usoDemasiado: UsoProdutoInsight[] = [];
  const subusoProdutos: UsoProdutoInsight[] = [];
  let itensSemPercapita = 0;

  for (const c of contratosAtivosLista) {
    if (c.tipo !== "nutricao") continue;
    const inicioMs = c.dataInicio.getTime();
    const fimMs = c.dataFim.getTime();
    const duracaoMs = Math.max(1000 * 60 * 60 * 24, fimMs - inicioMs);
    const decorridoMs = clamp(hoje.getTime() - inicioMs, 0, duracaoMs);
    const progressoTempo = decorridoMs / duracaoMs;
    const progressoTempoPct = Math.round(progressoTempo * 1000) / 10;
    const mesesDecorridos = Math.max(1, decorridoMs / (1000 * 60 * 60 * 24 * 30));
    const diasRestantesContrato = Math.ceil(
      (fimMs - hoje.getTime()) / (1000 * 60 * 60 * 24)
    );

    for (const it of c.itens) {
      if (it.quantidadeOriginal <= 0) continue;

      const qtdContratada = it.quantidadeOriginal;
      const qtdEmpenhada = arredondarQtd(
        Math.max(0, qtdContratada - it.saldoAtual)
      );
      const qtdPedida = arredondarQtd(pedidaPorItem.get(it.id) || 0);
      const taxaPedido = qtdPedida / qtdContratada;
      const taxaEmpenhado = qtdEmpenhada / qtdContratada;
      const percentualPedido = Math.round(taxaPedido * 1000) / 10;
      const percentualEmpenhado = Math.round(taxaEmpenhado * 1000) / 10;
      const valorParadoReais = arredondarReais(
        Math.max(0, qtdContratada - qtdPedida) * it.valorUnitario
      );

      // Cálculo nutricional via percápita configurada
      let demandaMensalPercapita: number | null = null;
      let desvioPercapitaPct: number | null = null;

      if (it.percapitas.length === 0) {
        itensSemPercapita++;
      } else {
        let gramasMensaisRede = 0;
        for (const p of it.percapitas) {
          const idTipo = p.tipoEstudanteId.toLowerCase();
          const qtdAlunos =
            idTipo === "bercario"
              ? estudantesPorSegmento.bercario
              : idTipo === "maternal"
                ? estudantesPorSegmento.maternal
                : idTipo === "pre"
                  ? estudantesPorSegmento.pre
                  : idTipo === "regular"
                    ? estudantesPorSegmento.regular
                    : idTipo === "integral"
                      ? estudantesPorSegmento.integral
                      : idTipo === "eja"
                        ? estudantesPorSegmento.eja
                        : 0;
          gramasMensaisRede +=
            qtdAlunos * p.gramagemPorEstudante * p.frequenciaMensal;
        }
        const convertida = converterDemandaParaUnidadeItem(
          gramasMensaisRede,
          it.unidadeMedida.sigla
        );
        if (convertida !== null && convertida > 0) {
          demandaMensalPercapita = convertida;
          const mediaMensalPedida = qtdPedida / mesesDecorridos;
          if (qtdPedida > 0) {
            desvioPercapitaPct =
              Math.round(
                ((mediaMensalPedida - convertida) / convertida) * 1000
              ) / 10;
          }
        }
      }

      const desvioRitmoPct =
        Math.round((taxaPedido - progressoTempo) * 1000) / 10;

      const baseInsight: Omit<UsoProdutoInsight, "motivo"> = {
        itemId: it.id,
        nome: it.nome,
        unidadeSigla: it.unidadeMedida.sigla,
        contratoId: c.id,
        contratoNumero: c.numero,
        fornecedorNome: c.fornecedor.nome,
        quantidadeContratada: qtdContratada,
        quantidadeEmpenhada: qtdEmpenhada,
        quantidadePedida: qtdPedida,
        saldoAEmpenhar: it.saldoAtual,
        valorUnitario: it.valorUnitario,
        valorParadoReais,
        percentualEmpenhado,
        percentualPedido,
        progressoTempoPct,
        desvioRitmoPct,
        diasRestantesContrato,
        demandaMensalPercapita,
        desvioPercapitaPct,
      };

      // Critérios de USO DEMASIADO (sobreconsumo / risco de ruptura)
      const motivosExcesso: string[] = [];
      if (percentualPedido >= 80 && diasRestantesContrato > 20) {
        motivosExcesso.push(
          `${percentualPedido}% pedido faltando ${diasRestantesContrato} dias de vigência`
        );
      } else if (
        taxaPedido - progressoTempo >= 0.25 &&
        percentualPedido >= 35
      ) {
        motivosExcesso.push(
          `Ritmo +${desvioRitmoPct}% acima do tempo decorrido (${progressoTempoPct}%)`
        );
      }
      if (desvioPercapitaPct !== null && desvioPercapitaPct >= 35) {
        motivosExcesso.push(
          `Média mensal +${desvioPercapitaPct}% acima da percápita`
        );
      }
      if (
        motivosExcesso.length === 0 &&
        percentualEmpenhado >= 90 &&
        diasRestantesContrato > 30
      ) {
        motivosExcesso.push(
          `${percentualEmpenhado}% já empenhado com ${diasRestantesContrato} dias restantes`
        );
      }

      if (motivosExcesso.length > 0) {
        usoDemasiado.push({
          ...baseInsight,
          motivo: motivosExcesso.join(" · "),
        });
        continue;
      }

      // Critérios de SUBUSO (baixa execução frente ao tempo do contrato)
      const motivosSubuso: string[] = [];
      if (progressoTempo >= 0.2 && qtdPedida === 0 && qtdEmpenhada === 0) {
        motivosSubuso.push(
          `0% utilizado após ${progressoTempoPct}% da vigência do contrato`
        );
      } else if (
        progressoTempo >= 0.25 &&
        progressoTempo - taxaPedido >= 0.25 &&
        percentualPedido < 25
      ) {
        motivosSubuso.push(
          `Apenas ${percentualPedido}% pedido com ${progressoTempoPct}% do prazo decorrido`
        );
      } else if (
        desvioPercapitaPct !== null &&
        desvioPercapitaPct <= -40 &&
        progressoTempo >= 0.15
      ) {
        motivosSubuso.push(
          `Demanda real ${Math.abs(desvioPercapitaPct)}% abaixo da percápita nutricional`
        );
      }

      if (motivosSubuso.length > 0) {
        subusoProdutos.push({
          ...baseInsight,
          motivo: motivosSubuso.join(" · "),
        });
      }
    }
  }

  usoDemasiado.sort(
    (a, b) =>
      b.percentualPedido - a.percentualPedido ||
      b.desvioRitmoPct - a.desvioRitmoPct
  );
  subusoProdutos.sort(
    (a, b) =>
      b.valorParadoReais - a.valorParadoReais ||
      a.percentualPedido - b.percentualPedido
  );

  // Estoque parado nas unidades (sem saída nos últimos 30 dias)
  const estoqueParadoUnidades = estoquesComSaldo
    .filter(
      (e) =>
        e.movimentacoes.length === 0 &&
        e.itemContrato.contrato.status === "ativo"
    )
    .map((e) => ({
      id: e.id,
      unidadeNome: e.unidadeEducacional.nome,
      produtoNome: e.itemContrato.nome,
      unidadeSigla: e.itemContrato.unidadeMedida.sigla,
      quantidadeAtual: e.quantidadeAtual,
      valorEstimado: arredondarReais(
        e.quantidadeAtual * e.itemContrato.valorUnitario
      ),
    }))
    .sort((a, b) => b.valorEstimado - a.valorEstimado)
    .slice(0, 6);

  // Descartes por produto nos últimos 60 dias
  const descartesAgrupados = new Map<
    string,
    { nome: string; sigla: string; quantidade: number; registros: number; motivos: Set<string> }
  >();
  for (const d of descartesRecentes) {
    const ic = d.estoque.itemContrato;
    const atual = descartesAgrupados.get(ic.id) ?? {
      nome: ic.nome,
      sigla: ic.unidadeMedida.sigla,
      quantidade: 0,
      registros: 0,
      motivos: new Set<string>(),
    };
    atual.quantidade = arredondarQtd(atual.quantidade + d.quantidade);
    atual.registros += 1;
    if (d.motivo) atual.motivos.add(d.motivo);
    descartesAgrupados.set(ic.id, atual);
  }
  const topDescartes = [...descartesAgrupados.values()]
    .map((d) => ({ ...d, motivos: [...d.motivos].slice(0, 2) }))
    .sort((a, b) => b.quantidade - a.quantidade)
    .slice(0, 5);

  const topNaoConformidades = [...naoConformidadesPorProduto.values()]
    .sort((a, b) => b.ocorrencias - a.ocorrencias)
    .slice(0, 5);

  // --- 7. Assistente Administrativo e Nutricional (Recomendações Acionáveis) ---
  const recomendacoes: RecomendacaoDashboard[] = [];

  if (contratosVencidosAtivos.length > 0) {
    recomendacoes.push({
      id: "contratos-vencidos-ativos",
      nivel: "critico",
      categoria: "contrato",
      titulo: `${contratosVencidosAtivos.length} contrato(s) ativo(s) com vigência encerrada`,
      descricao: `Contratos como ${contratosVencidosAtivos
        .slice(0, 2)
        .map((c) => c.numero)
        .join(", ")} já passaram da data final, mas seguem marcados como ativos.`,
      acaoLabel: "Revisar contratos",
      acaoRota: "/contratos",
    });
  }

  if (contratosVencendo.length > 0) {
    recomendacoes.push({
      id: "contratos-vencendo",
      nivel: "atencao",
      categoria: "contrato",
      titulo: `${contratosVencendo.length} contrato(s) vencem nos próximos 30 dias`,
      descricao:
        "Verifique saldos não empenhados e inicie renovação/aditivo ou novos processos para evitar desabastecimento.",
      acaoLabel: "Ver contratos",
      acaoRota: "/contratos",
    });
  }

  const empCreche = empenhosPorTipo.find((e) => e.tipoUnidade === "creche");
  const empEscola = empenhosPorTipo.find((e) => e.tipoUnidade === "escola");
  if (estudantesCreche > 0 && (empCreche?.count ?? 0) === 0 && contratosAtivosLista.length > 0) {
    recomendacoes.push({
      id: "sem-empenho-creche",
      nivel: "critico",
      categoria: "financeiro",
      titulo: "Rede tem alunos de Creche sem empenho ativo",
      descricao: `Existem ${estudantesCreche.toLocaleString("pt-BR")} alunos em Educação Infantil/Creche (${unidadesCreche} unidades), mas nenhum empenho ativo para creches.`,
      acaoLabel: "Registrar empenho",
      acaoRota: "/empenhos",
    });
  }
  if (estudantesEscola > 0 && (empEscola?.count ?? 0) === 0 && contratosAtivosLista.length > 0) {
    recomendacoes.push({
      id: "sem-empenho-escola",
      nivel: "critico",
      categoria: "financeiro",
      titulo: "Rede tem alunos de Escola sem empenho ativo",
      descricao: `Existem ${estudantesEscola.toLocaleString("pt-BR")} alunos em Ensino Fundamental/EJA (${unidadesEscola} unidades), mas nenhum empenho ativo para escolas.`,
      acaoLabel: "Registrar empenho",
      acaoRota: "/empenhos",
    });
  }

  if (fichasCriticas.length > 0) {
    recomendacoes.push({
      id: "fichas-criticas",
      nivel: "atencao",
      categoria: "financeiro",
      titulo: `${fichasCriticas.length} ficha(s) financeira(s) abaixo de 20% de saldo`,
      descricao: `Fichas ${fichasCriticas
        .slice(0, 3)
        .map((f) => `${f.numero} (${f.fonteRecurso})`)
        .join(", ")} estão próximas do limite orçamentário.`,
      acaoLabel: "Gerenciar fichas",
      acaoRota: "/fichas",
    });
  }

  if (usoDemasiado.length > 0) {
    const top = usoDemasiado.slice(0, 3).map((p) => p.nome).join(", ");
    recomendacoes.push({
      id: "uso-demasiado",
      nivel: "critico",
      categoria: "nutricional",
      titulo: `${usoDemasiado.length} produto(s) com uso demasiado / risco de ruptura`,
      descricao: `Itens como ${top} estão sendo consumidos ou empenhados acima do ritmo previsto para a vigência ou acima da percápita. Avalie ajuste de cardápio ou aditivo.`,
      acaoLabel: "Ver análise de consumo",
      acaoRota: "#analise-produtos",
    });
  }

  if (subusoProdutos.length > 0) {
    const valorTotalParado = arredondarReais(
      subusoProdutos.reduce((s, p) => s + p.valorParadoReais, 0)
    );
    recomendacoes.push({
      id: "subuso-produtos",
      nivel: "atencao",
      categoria: "nutricional",
      titulo: `${subusoProdutos.length} produto(s) com subuso (R$ ${valorTotalParado.toLocaleString("pt-BR", { minimumFractionDigits: 2 })} não pedidos)`,
      descricao:
        "Itens com baixa saída frente ao prazo do contrato. Inclua-os no planejamento de cardápios ou revise a aceitação nas escolas.",
      acaoLabel: "Ver itens subutilizados",
      acaoRota: "#analise-produtos",
    });
  }

  if (itensSemPercapita > 0) {
    recomendacoes.push({
      id: "itens-sem-percapita",
      nivel: "info",
      categoria: "nutricional",
      titulo: `${itensSemPercapita} item(ns) de contrato ativo sem percápita definida`,
      descricao:
        "Configure gramagem e frequência mensal na matriz de percápita para liberar a previsão automática de demanda nutricional.",
      acaoLabel: "Configurar percápitas",
      acaoRota: "/percapita",
    });
  }

  if (topDescartes.length > 0) {
    recomendacoes.push({
      id: "descartes-recentes",
      nivel: "atencao",
      categoria: "estoque",
      titulo: `${descartesRecentes.length} registro(s) de descarte nos últimos 60 dias`,
      descricao: `Produtos mais descartados: ${topDescartes
        .slice(0, 2)
        .map((d) => `${d.nome} (${d.quantidade} ${d.sigla})`)
        .join(", ")}. Reduza pedidos desses itens ou verifique armazenagem.`,
      acaoLabel: "Ver estoques",
      acaoRota: "/estoque",
    });
  }

  if (consolidacoesPendentes > 0) {
    recomendacoes.push({
      id: "recibos-pendentes",
      nivel: "info",
      categoria: "entregas",
      titulo: `${consolidacoesPendentes} recibo(s) aguardando confirmação nas unidades`,
      descricao:
        "A confirmação pelas unidades atualiza o estoque escolar e consolida a conformidade das entregas.",
      acaoLabel: "Ver confirmações",
      acaoRota: "/confirmacoes",
    });
  }

  if (recomendacoes.length === 0) {
    recomendacoes.push({
      id: "operacao-equilibrada",
      nivel: "sucesso",
      categoria: "nutricional",
      titulo: "Execução contratual e financeira equilibrada",
      descricao:
        "Nenhum desvio crítico de saldo, vencimento ou ritmo de consumo foi detectado nos contratos e fichas ativos.",
    });
  }

  const contratosRecentes = contratos.slice(0, 5).map((c) => ({
    ...c,
    itens: undefined,
  }));

  return {
    escopo: "rede" as const,
    metrics: {
      totalContratos: contratos.length,
      contratosAtivos: contratosAtivosLista.length,
      totalFornecedores,
      totalPedidos,
      pedidosUltimos30d,
      valorTotalContratos,
      saldoDisponivelContratosReais,
      percentualEmpenhadoContratos,
      consolidacoesPendentes,
      eficienciaEntrega: mediaConformidade,
      totalUnidadesAtivas: unidadesAtivas.length,
      unidadesCreche,
      unidadesEscola,
      totalEstudantes,
      estudantesCreche,
      estudantesEscola,
    },
    financeiro: {
      fichas: fichasTotais,
      fichasPorFonte: [...mapaFontes.values()],
      fichasPorTipo,
      fichasResumo,
      fichasCriticas,
      empenhos: {
        ativosCount: empenhosAtivos.length,
        anuladosCount: empenhosAnuladosCount,
        valorGlobalEmpenhado,
        saldoEmpenhosReais,
        valorConsumidoEmpenhos,
        porTipo: empenhosPorTipo,
        lista: empenhosResumo,
      },
    },
    insights: {
      recomendacoes,
      usoDemasiado: usoDemasiado.slice(0, 10),
      subusoProdutos: subusoProdutos.slice(0, 10),
      estoqueParadoUnidades,
      topDescartes,
      topNaoConformidades,
      itensSemPercapita,
    },
    alerts: {
      itensComSaldoBaixo,
      contratosVencendo,
      contratosVencidosAtivos,
    },
    recentContracts: contratosRecentes,
  };
}
