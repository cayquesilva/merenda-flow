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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { ArrowRight, FileCheck2, Landmark, Wallet } from "lucide-react";
import { formatarReais, rotuloFonte, rotuloTipoUnidade } from "@/lib/financeiro";
import { DashboardData } from "./types";

export function DashboardFinanceiroPanel({
  financeiro,
}: {
  financeiro: DashboardData["financeiro"];
}) {
  const { fichas, fichasPorFonte, fichasPorTipo, fichasResumo, empenhos } =
    financeiro;

  const dadosGraficoFontes = fichasPorFonte.map((f) => ({
    fonte: rotuloFonte(f.fonteRecurso),
    Empenhado: f.valorEmpenhado,
    Disponível: f.saldoDisponivel,
  }));

  const percentualUsoFichas =
    fichas.valorTotal > 0
      ? Math.round((fichas.valorEmpenhado / fichas.valorTotal) * 1000) / 10
      : 0;

  return (
    <div className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Gráfico por Fonte de Recurso */}
        <Card className="lg:col-span-7">
          <CardHeader className="flex flex-row items-center justify-between space-y-0">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Landmark className="h-5 w-5 text-primary" />
                Execução Orçamentária por Fonte (QDD)
              </CardTitle>
              <CardDescription>
                Dotação empenhada vs. saldo disponível em fichas ativas (
                {percentualUsoFichas}% comprometido)
              </CardDescription>
            </div>
            <Button variant="ghost" size="sm" asChild>
              <Link to="/fichas">
                Ver fichas
                <ArrowRight className="ml-1 h-4 w-4" />
              </Link>
            </Button>
          </CardHeader>
          <CardContent>
            {dadosGraficoFontes.length === 0 ? (
              <div className="flex h-[240px] flex-col items-center justify-center text-sm text-muted-foreground">
                <Wallet className="mb-2 h-8 w-8" />
                Nenhuma ficha financeira ativa cadastrada.
              </div>
            ) : (
              <div className="h-[250px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={dadosGraficoFontes}
                    margin={{ top: 8, right: 12, left: 12, bottom: 4 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" opacity={0.25} />
                    <XAxis dataKey="fonte" fontSize={12} />
                    <YAxis
                      fontSize={12}
                      tickFormatter={(v) =>
                        `R$ ${(Number(v) / 1000).toFixed(0)}k`
                      }
                    />
                    <Tooltip
                      formatter={(value: number) => formatarReais(value)}
                    />
                    <Legend />
                    <Bar
                      dataKey="Empenhado"
                      stackId="a"
                      fill="hsl(var(--primary))"
                      radius={[0, 0, 4, 4]}
                    />
                    <Bar
                      dataKey="Disponível"
                      stackId="a"
                      fill="hsl(var(--info))"
                      radius={[4, 4, 0, 0]}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Divisão Creche vs Escola (Fichas e Empenhos) */}
        <Card className="lg:col-span-5">
          <CardHeader className="flex flex-row items-center justify-between space-y-0">
            <div>
              <CardTitle className="flex items-center gap-2">
                <FileCheck2 className="h-5 w-5 text-primary" />
                Escolas vs. Creches
              </CardTitle>
              <CardDescription>
                Distribuição de fichas e empenhos ativos por público
              </CardDescription>
            </div>
            <Button variant="ghost" size="sm" asChild>
              <Link to="/empenhos">
                Ver empenhos
                <ArrowRight className="ml-1 h-4 w-4" />
              </Link>
            </Button>
          </CardHeader>
          <CardContent className="space-y-4">
            {(["escola", "creche"] as const).map((tipo) => {
              const fichaTipo = fichasPorTipo.find(
                (t) => t.tipoUnidade === tipo
              );
              const empTipo = empenhos.porTipo.find(
                (t) => t.tipoUnidade === tipo
              );
              const pctFicha =
                fichaTipo && fichaTipo.valorTotal > 0
                  ? Math.round(
                      (fichaTipo.valorEmpenhado / fichaTipo.valorTotal) * 100
                    )
                  : 0;
              const pctEmp =
                empTipo && empTipo.valorGlobal > 0
                  ? Math.round(
                      (empTipo.valorConsumido / empTipo.valorGlobal) * 100
                    )
                  : 0;

              return (
                <div
                  key={tipo}
                  className="space-y-3 rounded-xl border bg-muted/20 p-4"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">
                      {rotuloTipoUnidade(tipo)}s
                    </span>
                    <div className="flex gap-2">
                      <Badge variant="outline">
                        {fichaTipo?.fichasCount ?? 0} ficha(s)
                      </Badge>
                      <Badge variant="secondary">
                        {empTipo?.count ?? 0} empenho(s)
                      </Badge>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs text-muted-foreground">
                      <span>Fichas QDD empenhadas ({pctFicha}%)</span>
                      <span className="font-medium text-foreground">
                        Disp.: {formatarReais(fichaTipo?.saldoDisponivel)}
                      </span>
                    </div>
                    <Progress value={pctFicha} className="h-2" />
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs text-muted-foreground">
                      <span>Empenhos consumidos em pedidos ({pctEmp}%)</span>
                      <span className="font-medium text-foreground">
                        Saldo: {formatarReais(empTipo?.saldoValor)}
                      </span>
                    </div>
                    <Progress value={pctEmp} className="h-2" />
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      </div>

      {/* Fichas & Empenhos Recentes */}
      <div className="grid gap-6 lg:grid-cols-12">
        <Card className="lg:col-span-5">
          <CardHeader>
            <CardTitle className="text-base">
              Fichas Financeiras Ativas
            </CardTitle>
            <CardDescription>
              {fichas.fichasAtivas} ficha(s) ativa(s) · Saldo livre{" "}
              {formatarReais(fichas.saldoDisponivel)}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {fichasResumo.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted-foreground">
                Nenhuma ficha ativa cadastrada.
              </p>
            ) : (
              fichasResumo.slice(0, 6).map((f) => {
                const critica = f.percentualUsado >= 80;
                return (
                  <div
                    key={f.id}
                    className="space-y-1.5 rounded-lg border p-3 text-sm"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="font-semibold">Ficha {f.numero}</span>{" "}
                        <span className="text-xs text-muted-foreground">
                          · {rotuloFonte(f.fonteRecurso)} ·{" "}
                          {rotuloTipoUnidade(f.tipoUnidade)}
                        </span>
                      </div>
                      <Badge variant={critica ? "warning" : "outline"}>
                        {f.percentualUsado.toFixed(0)}% usado
                      </Badge>
                    </div>
                    <p className="truncate text-xs text-muted-foreground">
                      {f.descricao}
                    </p>
                    <Progress value={f.percentualUsado} className="h-1.5" />
                    <div className="flex justify-between text-xs text-muted-foreground">
                      <span>Total: {formatarReais(f.valorTotal)}</span>
                      <span className="font-medium text-foreground">
                        Livre: {formatarReais(f.saldoDisponivel)}
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-7">
          <CardHeader>
            <CardTitle className="text-base">
              Empenhos Ativos ({empenhos.ativosCount})
            </CardTitle>
            <CardDescription>
              Global empenhado {formatarReais(empenhos.valorGlobalEmpenhado)} ·
              Saldo restante para pedidos{" "}
              {formatarReais(empenhos.saldoEmpenhosReais)}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {empenhos.lista.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                Nenhum empenho ativo registrado.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Empenho</TableHead>
                      <TableHead>Contrato</TableHead>
                      <TableHead>Público / Fonte</TableHead>
                      <TableHead className="text-right">Global</TableHead>
                      <TableHead className="text-right">Saldo</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {empenhos.lista.map((e) => (
                      <TableRow key={e.id}>
                        <TableCell className="font-medium">
                          {e.numero}
                          <div className="text-xs text-muted-foreground">
                            {e.percentualConsumido}% pedido
                          </div>
                        </TableCell>
                        <TableCell>
                          <div>{e.contratoNumero}</div>
                          <div className="max-w-[160px] truncate text-xs text-muted-foreground">
                            {e.fornecedorNome}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1">
                            <Badge variant="secondary">
                              {rotuloTipoUnidade(e.tipoUnidade)}
                            </Badge>
                            {e.fontes.map((f, idx) => (
                              <Badge key={idx} variant="outline">
                                {rotuloFonte(f.fonteRecurso)} · Ficha{" "}
                                {f.fichaNumero}
                              </Badge>
                            ))}
                          </div>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatarReais(e.valorGlobal)}
                        </TableCell>
                        <TableCell className="text-right font-medium tabular-nums">
                          {formatarReais(e.saldoValor)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
