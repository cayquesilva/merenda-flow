import { Link } from "react-router-dom";
import { MetricCard } from "@/components/ui/metric-card";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { AlertTriangle, ArrowDownUp, CheckCircle, ClipboardList, Package } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";

// Resposta de /api/dashboard-data para perfis presos a unidades (escopo "unidade").
export interface DashboardUnidadeData {
  escopo: "unidade";
  unidades: { id: string; nome: string; codigo: string }[];
  metrics: {
    recibosPendentes: number;
    recibosConfirmados30d: number;
    itensEmEstoque: number;
    itensAbaixoDoMinimo: number;
  };
  proximasEntregas: {
    id: string;
    numero: string;
    dataEntrega: string;
    unidadeEducacional: { nome: string };
    pedido: { numero: string };
  }[];
  estoqueBaixo: {
    id: string;
    quantidadeAtual: number;
    quantidadeMinima: number;
    unidadeEducacional: { nome: string };
    itemContrato: { nome: string; unidadeMedida: { sigla: string } };
  }[];
  ultimasMovimentacoes: {
    id: string;
    tipo: string;
    quantidade: number;
    dataMovimentacao: string;
    estoque: {
      unidadeEducacional: { nome: string };
      itemContrato: { nome: string; unidadeMedida: { sigla: string } };
    };
  }[];
}

const dataCurta = (iso: string) => new Date(iso).toLocaleDateString("pt-BR");
const qtd = (n: number) => n.toLocaleString("pt-BR", { maximumFractionDigits: 3 });

const ROTULO_TIPO: Record<string, string> = {
  entrada: "Entrada",
  saida: "Saída",
  ajuste: "Ajuste",
  remanejamento: "Remanejamento",
  descarte: "Descarte",
};

export function DashboardUnidade({ data }: { data: DashboardUnidadeData }) {
  const { hasPermission } = useAuth();
  const { metrics, unidades, proximasEntregas, estoqueBaixo, ultimasMovimentacoes } = data;
  const variasUnidades = unidades.length > 1;
  const podeConfirmar = hasPermission("confirmacao_recebimento", "create");

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-3xl font-bold tracking-tight text-primary">Dashboard</h2>
        <p className="text-muted-foreground">
          {unidades.length === 0
            ? "Seu usuário ainda não está vinculado a nenhuma unidade. Peça ao administrador."
            : `Dados de ${unidades.map((u) => u.nome).join(", ")}`}
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        <MetricCard
          title="Recibos Pendentes"
          value={metrics.recibosPendentes}
          description="Entregas aguardando confirmação"
          icon={AlertTriangle}
          variant={metrics.recibosPendentes > 0 ? "warning" : "default"}
        />
        <MetricCard
          title="Recebidos (30 dias)"
          value={metrics.recibosConfirmados30d}
          description="Recibos confirmados no período"
          icon={CheckCircle}
          variant="success"
        />
        <MetricCard
          title="Itens em Estoque"
          value={metrics.itensEmEstoque}
          description="Itens com saldo na unidade"
          icon={Package}
        />
        <MetricCard
          title="Abaixo do Mínimo"
          value={metrics.itensAbaixoDoMinimo}
          description="Itens no estoque mínimo ou abaixo"
          icon={AlertTriangle}
          variant={metrics.itensAbaixoDoMinimo > 0 ? "destructive" : "default"}
        />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ClipboardList className="h-5 w-5 text-primary" />
              Próximas Entregas
            </CardTitle>
            <CardDescription>Recibos pendentes, pela data de entrega</CardDescription>
          </CardHeader>
          <CardContent>
            {proximasEntregas.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted-foreground">
                Nenhuma entrega pendente.
              </p>
            ) : (
              <ul className="divide-y">
                {proximasEntregas.map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                    <div className="min-w-0">
                      <p className="font-medium">
                        {r.numero} · pedido {r.pedido.numero}
                      </p>
                      <p className="truncate text-muted-foreground">
                        {dataCurta(r.dataEntrega)}
                        {variasUnidades && ` · ${r.unidadeEducacional.nome}`}
                      </p>
                    </div>
                    {podeConfirmar && (
                      <Link
                        to={`/confirmacao-recebimento/${r.id}`}
                        className="shrink-0 text-sm font-medium text-primary hover:underline"
                      >
                        Confirmar
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card className="border-warning/30 bg-warning/5">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-warning" />
              Estoque Baixo
            </CardTitle>
            <CardDescription>Itens no estoque mínimo ou abaixo dele</CardDescription>
          </CardHeader>
          <CardContent>
            {estoqueBaixo.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted-foreground">
                Nenhum item abaixo do mínimo.
              </p>
            ) : (
              <ul className="divide-y">
                {estoqueBaixo.map((e) => (
                  <li key={e.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{e.itemContrato.nome}</p>
                      {variasUnidades && (
                        <p className="truncate text-muted-foreground">{e.unidadeEducacional.nome}</p>
                      )}
                    </div>
                    <span className="shrink-0 tabular-nums">
                      {qtd(e.quantidadeAtual)} / mín. {qtd(e.quantidadeMinima)}{" "}
                      {e.itemContrato.unidadeMedida.sigla}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ArrowDownUp className="h-5 w-5 text-primary" />
            Últimas Movimentações
          </CardTitle>
        </CardHeader>
        <CardContent>
          {ultimasMovimentacoes.length === 0 ? (
            <p className="py-4 text-center text-sm text-muted-foreground">
              Nenhuma movimentação registrada.
            </p>
          ) : (
            <ul className="divide-y">
              {ultimasMovimentacoes.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{m.estoque.itemContrato.nome}</p>
                    <p className="truncate text-muted-foreground">
                      {dataCurta(m.dataMovimentacao)}
                      {variasUnidades && ` · ${m.estoque.unidadeEducacional.nome}`}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Badge variant="outline">{ROTULO_TIPO[m.tipo] ?? m.tipo}</Badge>
                    <span className="tabular-nums">
                      {qtd(m.quantidade)} {m.estoque.itemContrato.unidadeMedida.sigla}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
