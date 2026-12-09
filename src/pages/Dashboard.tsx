import { useCallback, useEffect, useState } from "react";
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
import { Progress } from "@/components/ui/progress";
import { Button } from "@/components/ui/button";
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  DollarSign,
  FileCheck2,
  FileText,
  Landmark,
  Loader2,
  Package,
  RefreshCw,
  School,
  ShoppingCart,
  TrendingUp,
} from "lucide-react";
import {
  DashboardUnidade,
  DashboardUnidadeData,
} from "@/components/dashboard/DashboardUnidade";
import { DashboardFinanceiroPanel } from "@/components/dashboard/DashboardFinanceiroPanel";
import { DashboardInsightsPanel } from "@/components/dashboard/DashboardInsightsPanel";
import { DashboardData } from "@/components/dashboard/types";
import { formatarQtd, formatarReais } from "@/lib/financeiro";

export default function Dashboard() {
  const [dashboardData, setDashboardData] = useState<
    DashboardData | DashboardUnidadeData | null
  >(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchDashboardData = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const response = await fetch(
        `${
          import.meta.env.VITE_API_URL || "http://localhost:3001"
        }/api/dashboard-data`
      );
      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(
          errorData.error || "Falha ao carregar dados do dashboard."
        );
      }
      const data: DashboardData | DashboardUnidadeData = await response.json();
      setDashboardData(data);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Ocorreu um erro ao carregar o dashboard."
      );
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchDashboardData();
  }, [fetchDashboardData]);

  if (isLoading) {
    return (
      <div className="flex justify-center p-20">
        <Loader2 className="h-12 w-12 animate-spin" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="mx-auto max-w-4xl space-y-6 p-4 text-center">
        <AlertTriangle className="mx-auto h-12 w-12 text-destructive" />
        <h3 className="text-xl font-semibold">Erro ao Carregar Dashboard</h3>
        <p className="text-muted-foreground">{error}</p>
        <Button onClick={fetchDashboardData}>Tentar Novamente</Button>
      </div>
    );
  }

  if (!dashboardData) {
    return null;
  }

  if (dashboardData.escopo === "unidade") {
    return <DashboardUnidade data={dashboardData} />;
  }

  const { metrics, financeiro, insights, alerts, recentContracts } =
    dashboardData;

  return (
    <div className="space-y-8">
      {/* Cabeçalho Executivo */}
      <div className="flex flex-col items-start justify-between gap-4 md:flex-row md:items-center">
        <div>
          <h2 className="text-3xl font-bold tracking-tight text-primary">
            Dashboard Executivo & Nutricional
          </h2>
          <p className="text-muted-foreground">
            Visão consolidada de contratos, fichas QDD, empenhos, entregas e
            ritmo de consumo da rede
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className="gap-1.5 py-1.5">
            <School className="h-3.5 w-3.5" />
            {metrics.totalUnidadesAtivas} unidades ({metrics.unidadesCreche}{" "}
            creches · {metrics.unidadesEscola} escolas)
          </Badge>
          <Badge variant="secondary" className="py-1.5">
            {metrics.totalEstudantes.toLocaleString("pt-BR")} estudantes (
            {metrics.estudantesCreche.toLocaleString("pt-BR")} creche ·{" "}
            {metrics.estudantesEscola.toLocaleString("pt-BR")} escola)
          </Badge>
          <Button
            variant="outline"
            size="sm"
            onClick={fetchDashboardData}
            disabled={isLoading}
          >
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            Atualizar
          </Button>
        </div>
      </div>

      {/* KPIs Principais: Contratos, Fichas, Empenhos e Operação */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <MetricCard
          title="Contratos Ativos"
          value={metrics.contratosAtivos}
          description={`${metrics.totalContratos} no total · ${metrics.totalFornecedores} fornecedor(es) ativo(s)`}
          icon={FileText}
          variant="success"
        />

        <MetricCard
          title="Valor Contratado / Saldo Livre"
          value={formatarReais(metrics.valorTotalContratos)}
          description={`A empenhar: ${formatarReais(
            metrics.saldoDisponivelContratosReais
          )} (${metrics.percentualEmpenhadoContratos}% empenhado)`}
          icon={DollarSign}
          variant="success"
        />

        <MetricCard
          title="Fichas QDD (Saldo Livre)"
          value={formatarReais(financeiro.fichas.saldoDisponivel)}
          description={`${financeiro.fichas.fichasAtivas} ficha(s) ativa(s) de ${formatarReais(
            financeiro.fichas.valorTotal
          )}`}
          icon={Landmark}
          variant={financeiro.fichasCriticas.length > 0 ? "warning" : "default"}
        />

        <MetricCard
          title="Empenhos Ativos (Saldo)"
          value={formatarReais(financeiro.empenhos.saldoEmpenhosReais)}
          description={`${financeiro.empenhos.ativosCount} empenho(s) · Global ${formatarReais(
            financeiro.empenhos.valorGlobalEmpenhado
          )}`}
          icon={FileCheck2}
        />

        <MetricCard
          title="Pedidos Realizados"
          value={metrics.totalPedidos}
          description={`${metrics.pedidosUltimos30d} pedido(s) nos últimos 30 dias`}
          icon={ShoppingCart}
        />

        <MetricCard
          title="Eficiência de Entrega"
          value={`${metrics.eficienciaEntrega.toFixed(1)}%`}
          description="Média de conformidade dos recibos"
          icon={CheckCircle2}
          variant={metrics.eficienciaEntrega >= 90 ? "success" : "warning"}
        />

        <MetricCard
          title="Recibos Pendentes"
          value={metrics.consolidacoesPendentes}
          description="Entregas aguardando confirmação"
          icon={AlertTriangle}
          variant={metrics.consolidacoesPendentes > 0 ? "warning" : "default"}
        />

        <MetricCard
          title="Alertas de Consumo"
          value={
            insights.usoDemasiado.length + insights.subusoProdutos.length
          }
          description={`${insights.usoDemasiado.length} em excesso · ${insights.subusoProdutos.length} com subuso`}
          icon={TrendingUp}
          variant={
            insights.usoDemasiado.length > 0
              ? "destructive"
              : insights.subusoProdutos.length > 0
                ? "warning"
                : "default"
          }
        />
      </div>

      {/* Painel de Assistente Administrativo & Nutricional */}
      <DashboardInsightsPanel insights={insights} />

      {/* Painel Financeiro: Fichas, Fontes e Empenhos */}
      <DashboardFinanceiroPanel financeiro={financeiro} />

      {/* Alertas Operacionais e Contratos Recentes */}
      <div className="grid gap-6 md:grid-cols-2">
        {/* Itens com Saldo Baixo */}
        <Card className="border-warning/30 bg-warning/5 shadow-sm">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-warning" />
              Itens de Empenho com Saldo Baixo
            </CardTitle>
            <CardDescription>
              Itens de empenhos ativos com menos de 20% do saldo empenhado
            </CardDescription>
          </CardHeader>
          <CardContent>
            {alerts.itensComSaldoBaixo.length === 0 ? (
              <div className="py-6 text-center">
                <Package className="mx-auto mb-2 h-8 w-8 text-muted-foreground" />
                <p className="text-sm text-muted-foreground">
                  Nenhum item empenhado com saldo crítico
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {alerts.itensComSaldoBaixo.map((item) => {
                  const percentual =
                    (item.saldoAtual / item.quantidadeOriginal) * 100;
                  return (
                    <div
                      key={item.id}
                      className="space-y-2 rounded-lg border border-warning/20 bg-background/70 p-3"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-semibold">
                          {item.nome}
                        </span>
                        <Badge variant="warning">
                          {percentual.toFixed(0)}%
                        </Badge>
                      </div>
                      <Progress
                        value={percentual}
                        className="h-2 bg-muted"
                      />
                      <p className="text-xs font-medium text-muted-foreground">
                        {formatarQtd(item.saldoAtual)} de{" "}
                        {formatarQtd(item.quantidadeOriginal)}{" "}
                        {item.unidadeMedida.sigla}
                        {item.empenho &&
                          ` · Empenho ${item.empenho.numero} (${
                            item.empenho.tipoUnidade === "creche"
                              ? "Creches"
                              : "Escolas"
                          })`}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Contratos Vencendo / Vencidos Ativos */}
        <Card className="border-destructive/30 bg-destructive/5 shadow-sm">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Calendar className="h-5 w-5 text-destructive" />
              Vigência dos Contratos
            </CardTitle>
            <CardDescription>
              Contratos vencidos ainda ativos ou vencendo nos próximos 30 dias
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {alerts.contratosVencidosAtivos.length === 0 &&
            alerts.contratosVencendo.length === 0 ? (
              <div className="py-6 text-center">
                <Calendar className="mx-auto mb-2 h-8 w-8 text-muted-foreground" />
                <p className="text-sm text-muted-foreground">
                  Nenhum contrato vencendo em breve
                </p>
              </div>
            ) : (
              <>
                {alerts.contratosVencidosAtivos.map((c) => (
                  <div
                    key={c.id}
                    className="flex items-center justify-between rounded-lg border border-destructive/40 bg-background/80 p-3"
                  >
                    <div>
                      <p className="text-sm font-semibold">{c.numero}</p>
                      <p className="text-xs text-muted-foreground">
                        {c.fornecedorNome}
                      </p>
                    </div>
                    <Badge variant="destructive">
                      Vencido há {c.diasVencido}d
                    </Badge>
                  </div>
                ))}
                {alerts.contratosVencendo.map((contrato) => {
                  const dataFim = new Date(contrato.dataFim);
                  const hoje = new Date();
                  const diffDays = Math.ceil(
                    (dataFim.getTime() - hoje.getTime()) / (1000 * 60 * 60 * 24)
                  );
                  return (
                    <div
                      key={contrato.id}
                      className="flex items-center justify-between rounded-lg border border-destructive/20 bg-background/70 p-3"
                    >
                      <div>
                        <p className="text-sm font-semibold">
                          {contrato.numero}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {contrato.fornecedor.nome}
                        </p>
                      </div>
                      <Badge variant="warning">{diffDays} dias</Badge>
                    </div>
                  );
                })}
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Contratos Recentes */}
      <Card className="shadow-sm">
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2">
              <TrendingUp className="h-5 w-5" />
              Contratos Recentes
            </CardTitle>
            <CardDescription>
              Últimos contratos cadastrados no sistema
            </CardDescription>
          </div>
          <Button variant="ghost" size="sm" asChild>
            <Link to="/contratos">Ver todos</Link>
          </Button>
        </CardHeader>
        <CardContent>
          <div className="space-y-3">
            {recentContracts.length === 0 ? (
              <div className="py-8 text-center">
                <FileText className="mx-auto mb-4 h-12 w-12 text-muted-foreground" />
                <p className="text-sm text-muted-foreground">
                  Nenhum contrato recente encontrado.
                </p>
              </div>
            ) : (
              recentContracts.map((contrato) => (
                <div
                  key={contrato.id}
                  className="flex items-center justify-between rounded-lg border border-l-4 border-l-primary p-4 transition-colors hover:bg-accent/50"
                >
                  <div>
                    <p className="text-sm font-medium">{contrato.numero}</p>
                    <p className="text-xs text-muted-foreground">
                      {contrato.fornecedor.nome} • {contrato._count.itens} itens
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-medium">
                      {formatarReais(contrato.valorTotal)}
                    </p>
                    <Badge
                      variant={
                        contrato.status === "ativo" ? "default" : "secondary"
                      }
                    >
                      {contrato.status}
                    </Badge>
                  </div>
                </div>
              ))
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
