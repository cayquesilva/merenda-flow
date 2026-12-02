// Tipos, rótulos e chamadas de API do módulo financeiro (fichas e empenhos).

export const API_URL = import.meta.env.VITE_API_URL || "http://localhost:3001";

export type FonteRecurso = "QSE" | "ORDINARIO" | "PNAI";
export type TipoUnidade = "creche" | "escola";

export const FONTES_RECURSO: { value: FonteRecurso; label: string }[] = [
  { value: "QSE", label: "QSE" },
  { value: "ORDINARIO", label: "Ordinário" },
  { value: "PNAI", label: "PNAI" },
];

export const TIPOS_UNIDADE: { value: TipoUnidade; label: string }[] = [
  { value: "escola", label: "Escola" },
  { value: "creche", label: "Creche" },
];

export const rotuloFonte = (fonte: string) =>
  FONTES_RECURSO.find((f) => f.value === fonte)?.label ?? fonte;

export const rotuloTipoUnidade = (tipo: string) =>
  TIPOS_UNIDADE.find((t) => t.value === tipo)?.label ?? tipo;

const formatadorReais = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

export const formatarReais = (valor: number | null | undefined) =>
  formatadorReais.format(Number(valor) || 0);

export const formatarQtd = (valor: number | null | undefined) =>
  (Number(valor) || 0).toLocaleString("pt-BR", { maximumFractionDigits: 3 });

export interface FichaFinanceira {
  id: string;
  numero: string;
  descricao: string;
  fonteRecurso: FonteRecurso;
  tipoUnidade: TipoUnidade;
  valorTotal: number;
  saldoDisponivel: number;
  valorEmpenhado: number;
  ativo: boolean;
  createdAt: string;
  _count?: { empenhoFontes: number };
}

export type StatusEmpenho = "ativo" | "anulado";

export interface EmpenhoFonte {
  id: string;
  valor: number;
  valorDevolvido: number;
  fichaId: string;
  ficha: Pick<FichaFinanceira, "id" | "numero" | "descricao" | "fonteRecurso">;
}

export interface ItemEmpenho {
  id: string;
  quantidade: number;
  saldo: number;
  itemContratoId: string;
  itemContrato: {
    id: string;
    nome: string;
    valorUnitario: number;
    unidadeMedida: { sigla: string };
  };
}

export interface Empenho {
  id: string;
  numero: string;
  tipoUnidade: TipoUnidade;
  dataEmpenho: string;
  valorGlobal: number;
  saldoValor: number;
  status: StatusEmpenho;
  observacoes: string | null;
  anuladoEm: string | null;
  anuladoPor: string | null;
  motivoAnulacao: string | null;
  createdAt: string;
  contratoId: string;
  contrato: { id: string; numero: string; fornecedor: { nome: string } };
  fontes: EmpenhoFonte[];
  itens: ItemEmpenho[];
  _count?: { pedidos: number };
  pedidos?: {
    id: string;
    numero: string;
    dataPedido: string;
    status: string;
    valorTotal: number;
  }[];
}

// Rótulo curto do empenho para listas de seleção (ex.: pedidos).
export const rotuloEmpenho = (e: Pick<Empenho, "numero" | "tipoUnidade" | "fontes">) =>
  `${e.numero} · ${rotuloTipoUnidade(e.tipoUnidade)} · ${[
    ...new Set(e.fontes.map((f) => rotuloFonte(f.ficha.fonteRecurso))),
  ].join(" + ")}`;

// Data "AAAA-MM-DD" do banco exibida sem deslocamento de fuso.
export const formatarData = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString("pt-BR", { timeZone: "UTC" }) : "-";

// Faz a chamada e devolve o JSON; em erro, lança a mensagem enviada pela API.
export async function chamarApi<T>(
  caminho: string,
  init?: RequestInit & { json?: unknown }
): Promise<T> {
  const { json, ...resto } = init ?? {};
  const resposta = await fetch(`${API_URL}${caminho}`, {
    ...resto,
    headers: {
      ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
      ...resto.headers,
    },
    body: json !== undefined ? JSON.stringify(json) : resto.body,
  });
  if (resposta.status === 204) return undefined as T;
  const corpo = await resposta.json().catch(() => ({}));
  if (!resposta.ok) {
    throw new Error(corpo?.error || `Erro ${resposta.status} ao chamar a API.`);
  }
  return corpo as T;
}
