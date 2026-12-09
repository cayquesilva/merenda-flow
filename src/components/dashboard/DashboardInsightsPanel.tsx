import { Link } from "react-router-dom";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Brain,
  CheckCircle2,
  Flame,
  Info,
  PackageMinus,
  ShieldAlert,
  TrendingDown,
  Utensils,
} from "lucide-react";
import { formatarQtd, formatarReais } from "@/lib/financeiro";
import { DashboardData, RecomendacaoDashboard, UsoProdutoInsight } from "./types";

const NIVEL_CONFIG: Record<
  RecomendacaoDashboard["nivel"],
  {
    badge: "destructive" | "warning" | "info" | "success";
    rotulo: string;
    cardClass: string;
    Icon: typeof AlertTriangle;
  }
> = {
  critico: {
    badge: "destructive",
    rotulo: "Crítico",
    cardClass: "border-destructive/30 bg-destructive/5",
    Icon: AlertCircle,
  },
  atencao: {
    badge: "warning",
    rotulo: "Atenção",
    cardClass: "border-warning/30 bg-warning/5",
    Icon: AlertTriangle,
  },
  info: {
    badge: "info",
    rotulo: "Sugestão",
    cardClass: "border-info/30 bg-info/5",
    Icon: Info,
  },
  sucesso: {
    badge: "success",
    rotulo: "Saudável",
    cardClass: "border-success/30 bg-success/5",
    Icon: CheckCircle2,
  },
};

const CATEGORIA_ROTULO: Record<RecomendacaoDashboard["categoria"], string> = {
  financeiro: "Financeiro",
  contrato: "Contratos",
  nutricional: "Nutricional",
  estoque: "Estoque",
  entregas: "Entregas",
};

function ProdutoInsightRow({
  item,
  tipo,
}: {
  item: UsoProdutoInsight;
  tipo: "excesso" | "subuso";
}) {
  return (
    <div className="space-y-2 rounded-xl border bg-background/70 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-semibold text-foreground">{item.nome}</p>
          <p className="text-xs text-muted-foreground">
            Contrato {item.contratoNumero} · {item.fornecedorNome}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant={tipo === "excesso" ? "destructive" : "warning"}>
            {item.percentualPedido}% pedido
          </Badge>
          <Badge variant="outline">
            Prazo: {item.progressoTempoPct}% ({item.diasRestantesContrato}d
            rest.)
          </Badge>
          {item.desvioPercapitaPct !== null && (
            <Badge
              variant={item.desvioPercapitaPct > 0 ? "warning" : "secondary"}
            >
              Percápita: {item.desvioPercapitaPct > 0 ? "+" : ""}
              {item.desvioPercapitaPct}%
            </Badge>
          )}
        </div>
      </div>

      <div className="space-y-1">
        <Progress
          value={Math.min(100, item.percentualPedido)}
          className="h-2"
        />
        <div className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
          <span>
            Pedido: <strong className="text-foreground">{formatarQtd(item.quantidadePedida)}</strong> de{" "}
            {formatarQtd(item.quantidadeContratada)} {item.unidadeSigla} (Empenhado:{" "}
            {item.percentualEmpenhado}%)
          </span>
          {tipo === "subuso" ? (
            <span className="font-medium text-foreground">
              Não pedido: {formatarReais(item.valorParadoReais)}
            </span>
          ) : (
            <span className="font-medium text-foreground">
              Saldo a empenhar: {formatarQtd(item.saldoAEmpenhar)}{" "}
              {item.unidadeSigla}
            </span>
          )}
        </div>
      </div>

      <p className="text-xs font-medium text-muted-foreground">
        {item.motivo}
      </p>
    </div>
  );
}

export function DashboardInsightsPanel({
  insights,
}: {
  insights: DashboardData["insights"];
}) {
  const {
    recomendacoes,
    usoDemasiado,
    subusoProdutos,
    estoqueParadoUnidades,
    topDescartes,
    topNaoConformidades,
  } = insights;

  const totalQualidade =
    topDescartes.length + topNaoConformidades.length + estoqueParadoUnidades.length;

  return (
    <Card id="analise-produtos" className="shadow-sm">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Brain className="h-5 w-5 text-primary" />
          Auxiliar Administrativo e Nutricional
        </CardTitle>
        <CardDescription>
          Diagnóstico inteligente do ritmo de consumo vs. vigência dos
          contratos, desvios frente à percápita nutricional, subuso e perdas.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Tabs defaultValue="recomendacoes" className="space-y-4">
          <TabsList className="flex h-auto flex-wrap justify-start gap-1">
            <TabsTrigger value="recomendacoes" className="gap-1.5">
              <Utensils className="h-4 w-4" />
              Diagnóstico ({recomendacoes.length})
            </TabsTrigger>
            <TabsTrigger value="excesso" className="gap-1.5">
              <Flame className="h-4 w-4" />
              Uso Demasiado ({usoDemasiado.length})
            </TabsTrigger>
            <TabsTrigger value="subuso" className="gap-1.5">
              <TrendingDown className="h-4 w-4" />
              Subuso ({subusoProdutos.length})
            </TabsTrigger>
            <TabsTrigger value="qualidade" className="gap-1.5">
              <ShieldAlert className="h-4 w-4" />
              Estoque Parado & Perdas ({totalQualidade})
            </TabsTrigger>
          </TabsList>

          <TabsContent value="recomendacoes" className="space-y-3">
            <div className="grid gap-3 md:grid-cols-2">
              {recomendacoes.map((rec) => {
                const cfg = NIVEL_CONFIG[rec.nivel];
                const Icon = cfg.Icon;
                return (
                  <div
                    key={rec.id}
                    className={`flex flex-col justify-between gap-3 rounded-xl border p-4 ${cfg.cardClass}`}
                  >
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Icon className="h-4 w-4 shrink-0" />
                          <span className="text-sm font-semibold">
                            {rec.titulo}
                          </span>
                        </div>
                        <div className="flex gap-1.5">
                          <Badge variant={cfg.badge}>{cfg.rotulo}</Badge>
                          <Badge variant="outline">
                            {CATEGORIA_ROTULO[rec.categoria]}
                          </Badge>
                        </div>
                      </div>
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        {rec.descricao}
                      </p>
                    </div>
                    {rec.acaoRota && rec.acaoLabel && (
                      <div className="flex justify-end">
                        {rec.acaoRota.startsWith("#") ? (
                          <span className="text-xs font-medium text-primary">
                            Veja detalhes nas abas ao lado
                          </span>
                        ) : (
                          <Button variant="ghost" size="sm" asChild>
                            <Link to={rec.acaoRota}>
                              {rec.acaoLabel}
                              <ArrowRight className="ml-1 h-3.5 w-3.5" />
                            </Link>
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </TabsContent>

          <TabsContent value="excesso" className="space-y-3">
            {usoDemasiado.length === 0 ? (
              <div className="py-8 text-center text-sm text-muted-foreground">
                <CheckCircle2 className="mx-auto mb-2 h-8 w-8 text-success" />
                Nenhum produto apresenta ritmo de sobreconsumo no momento.
              </div>
            ) : (
              <div className="grid gap-3 lg:grid-cols-2">
                {usoDemasiado.map((item) => (
                  <ProdutoInsightRow
                    key={item.itemId}
                    item={item}
                    tipo="excesso"
                  />
                ))}
              </div>
            )}
          </TabsContent>

          <TabsContent value="subuso" className="space-y-3">
            {subusoProdutos.length === 0 ? (
              <div className="py-8 text-center text-sm text-muted-foreground">
                <CheckCircle2 className="mx-auto mb-2 h-8 w-8 text-success" />
                Nenhum produto com subuso relevante frente ao prazo do contrato.
              </div>
            ) : (
              <div className="grid gap-3 lg:grid-cols-2">
                {subusoProdutos.map((item) => (
                  <ProdutoInsightRow
                    key={item.itemId}
                    item={item}
                    tipo="subuso"
                  />
                ))}
              </div>
            )}
          </TabsContent>

          <TabsContent value="qualidade" className="space-y-4">
            <div className="grid gap-4 lg:grid-cols-3">
              {/* Estoque parado nas unidades */}
              <div className="space-y-2 rounded-xl border p-4">
                <h4 className="flex items-center gap-2 text-sm font-semibold">
                  <PackageMinus className="h-4 w-4 text-warning" />
                  Estoque parado nas unidades (30d sem saída)
                </h4>
                {estoqueParadoUnidades.length === 0 ? (
                  <p className="py-4 text-xs text-muted-foreground">
                    Todos os itens com saldo tiveram saída recente.
                  </p>
                ) : (
                  <ul className="divide-y text-xs">
                    {estoqueParadoUnidades.map((e) => (
                      <li key={e.id} className="py-2">
                        <div className="flex justify-between gap-2 font-medium">
                          <span className="truncate">{e.produtoNome}</span>
                          <span className="shrink-0 tabular-nums">
                            {formatarQtd(e.quantidadeAtual)} {e.unidadeSigla}
                          </span>
                        </div>
                        <div className="flex justify-between text-muted-foreground">
                          <span className="truncate">{e.unidadeNome}</span>
                          <span>{formatarReais(e.valorEstimado)}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Descartes nos últimos 60 dias */}
              <div className="space-y-2 rounded-xl border p-4">
                <h4 className="flex items-center gap-2 text-sm font-semibold">
                  <AlertTriangle className="h-4 w-4 text-destructive" />
                  Descartes recentes (60 dias)
                </h4>
                {topDescartes.length === 0 ? (
                  <p className="py-4 text-xs text-muted-foreground">
                    Nenhum descarte registrado nos últimos 60 dias.
                  </p>
                ) : (
                  <ul className="divide-y text-xs">
                    {topDescartes.map((d) => (
                      <li key={d.nome} className="py-2">
                        <div className="flex justify-between gap-2 font-medium">
                          <span className="truncate">{d.nome}</span>
                          <span className="shrink-0 text-destructive tabular-nums">
                            {formatarQtd(d.quantidade)} {d.sigla}
                          </span>
                        </div>
                        <p className="truncate text-muted-foreground">
                          {d.registros} registro(s)
                          {d.motivos.length > 0 && ` · ${d.motivos.join(", ")}`}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Não conformidades nas entregas */}
              <div className="space-y-2 rounded-xl border p-4">
                <h4 className="flex items-center gap-2 text-sm font-semibold">
                  <ShieldAlert className="h-4 w-4 text-warning" />
                  Ocorrências de entrega (Não conformes)
                </h4>
                {topNaoConformidades.length === 0 ? (
                  <p className="py-4 text-xs text-muted-foreground">
                    Nenhuma divergência de entrega registrada.
                  </p>
                ) : (
                  <ul className="divide-y text-xs">
                    {topNaoConformidades.map((n) => (
                      <li key={n.nome} className="py-2">
                        <div className="flex justify-between gap-2 font-medium">
                          <span className="truncate">{n.nome}</span>
                          <Badge variant="warning">
                            {n.ocorrencias}x
                          </Badge>
                        </div>
                        <p className="text-muted-foreground">
                          Falta acumulada: {formatarQtd(n.deficitQtd)} {n.sigla}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}
