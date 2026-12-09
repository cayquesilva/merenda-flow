import { Contrato, ItemContrato, UnidadeMedida } from "@/types";

export interface DashboardMetrics {
  totalContratos: number;
  contratosAtivos: number;
  totalFornecedores: number;
  totalPedidos: number;
  pedidosUltimos30d: number;
  valorTotalContratos: number;
  saldoDisponivelContratosReais: number;
  percentualEmpenhadoContratos: number;
  consolidacoesPendentes: number;
  eficienciaEntrega: number;
  totalUnidadesAtivas: number;
  unidadesCreche: number;
  unidadesEscola: number;
  totalEstudantes: number;
  estudantesCreche: number;
  estudantesEscola: number;
}

export interface FichaFonteResumo {
  fonteRecurso: string;
  valorTotal: number;
  valorEmpenhado: number;
  saldoDisponivel: number;
  fichasCount: number;
}

export interface FichaTipoResumo {
  tipoUnidade: "escola" | "creche";
  fichasCount: number;
  valorTotal: number;
  saldoDisponivel: number;
  valorEmpenhado: number;
}

export interface FichaResumoItem {
  id: string;
  numero: string;
  descricao: string;
  fonteRecurso: string;
  tipoUnidade: "escola" | "creche";
  valorTotal: number;
  valorEmpenhado: number;
  saldoDisponivel: number;
  percentualUsado: number;
}

export interface EmpenhoResumoItem {
  id: string;
  numero: string;
  tipoUnidade: "escola" | "creche";
  dataEmpenho: string;
  contratoNumero: string;
  fornecedorNome: string;
  fontes: { fichaNumero: string; fonteRecurso: string; valor: number }[];
  valorGlobal: number;
  saldoValor: number;
  valorConsumido: number;
  percentualConsumido: number;
}

export interface EmpenhoTipoResumo {
  tipoUnidade: "escola" | "creche";
  count: number;
  valorGlobal: number;
  saldoValor: number;
  valorConsumido: number;
}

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

export interface EstoqueParadoItem {
  id: string;
  unidadeNome: string;
  produtoNome: string;
  unidadeSigla: string;
  quantidadeAtual: number;
  valorEstimado: number;
}

export interface DescarteResumoItem {
  nome: string;
  sigla: string;
  quantidade: number;
  registros: number;
  motivos: string[];
}

export interface NaoConformidadeResumoItem {
  nome: string;
  sigla: string;
  ocorrencias: number;
  deficitQtd: number;
}

export interface ItemComSaldoBaixo extends ItemContrato {
  unidadeMedida: UnidadeMedida;
  empenho?: { numero: string; tipoUnidade: "creche" | "escola" };
}

export interface ContratoVencendo extends Omit<Contrato, "fornecedor"> {
  fornecedor: { nome: string };
}

export interface ContratoVencidoAtivo {
  id: string;
  numero: string;
  dataFim: string;
  fornecedorNome: string;
  diasVencido: number;
}

export interface ContratoRecente extends Omit<Contrato, "fornecedor"> {
  fornecedor: { nome: string };
  _count: { itens: number };
}

export interface DashboardData {
  escopo?: "rede";
  metrics: DashboardMetrics;
  financeiro: {
    fichas: {
      totalFichas: number;
      fichasAtivas: number;
      valorTotal: number;
      saldoDisponivel: number;
      valorEmpenhado: number;
    };
    fichasPorFonte: FichaFonteResumo[];
    fichasPorTipo: FichaTipoResumo[];
    fichasResumo: FichaResumoItem[];
    fichasCriticas: FichaResumoItem[];
    empenhos: {
      ativosCount: number;
      anuladosCount: number;
      valorGlobalEmpenhado: number;
      saldoEmpenhosReais: number;
      valorConsumidoEmpenhos: number;
      porTipo: EmpenhoTipoResumo[];
      lista: EmpenhoResumoItem[];
    };
  };
  insights: {
    recomendacoes: RecomendacaoDashboard[];
    usoDemasiado: UsoProdutoInsight[];
    subusoProdutos: UsoProdutoInsight[];
    estoqueParadoUnidades: EstoqueParadoItem[];
    topDescartes: DescarteResumoItem[];
    topNaoConformidades: NaoConformidadeResumoItem[];
    itensSemPercapita: number;
  };
  alerts: {
    itensComSaldoBaixo: ItemComSaldoBaixo[];
    contratosVencendo: ContratoVencendo[];
    contratosVencidosAtivos: ContratoVencidoAtivo[];
  };
  recentContracts: ContratoRecente[];
}
