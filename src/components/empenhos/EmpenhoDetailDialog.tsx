import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { AlertTriangle, Ban, Loader2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import {
  chamarApi,
  Empenho,
  formatarData,
  formatarQtd,
  formatarReais,
  rotuloFonte,
  rotuloTipoUnidade,
} from "@/lib/financeiro";

interface Props {
  empenhoId: string | null;
  onOpenChange: (open: boolean) => void;
}

export function StatusEmpenhoBadge({ status }: { status: string }) {
  return status === "ativo" ? (
    <Badge>Ativo</Badge>
  ) : (
    <Badge variant="destructive">Anulado</Badge>
  );
}

export function EmpenhoDetailDialog({ empenhoId, onOpenChange }: Props) {
  const { toast } = useToast();
  const [empenho, setEmpenho] = useState<Empenho | null>(null);

  useEffect(() => {
    if (!empenhoId) return;
    setEmpenho(null);
    chamarApi<Empenho>(`/api/empenhos/${empenhoId}`)
      .then(setEmpenho)
      .catch((error) => {
        toast({
          title: "Erro ao carregar empenho",
          description: (error as Error).message,
          variant: "destructive",
        });
        onOpenChange(false);
      });
  }, [empenhoId, toast, onOpenChange]);

  const anulado = empenho?.status === "anulado";

  return (
    <Dialog open={!!empenhoId} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-4xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Empenho {empenho?.numero}</DialogTitle>
          <DialogDescription>Fontes de recurso, itens e consumo pelos pedidos</DialogDescription>
        </DialogHeader>

        {!empenho ? (
          <div className="py-16 text-center">
            <Loader2 className="mx-auto h-8 w-8 animate-spin" />
          </div>
        ) : (
          <div className="space-y-6">
            <div className="grid grid-cols-2 gap-4 text-sm md:grid-cols-4">
              <div>
                <div className="text-muted-foreground">Contrato</div>
                <div className="font-medium">{empenho.contrato.numero}</div>
                <div className="text-xs text-muted-foreground">
                  {empenho.contrato.fornecedor.nome}
                </div>
              </div>
              <div>
                <div className="text-muted-foreground">Tipo de unidade</div>
                <div className="font-medium">{rotuloTipoUnidade(empenho.tipoUnidade)}</div>
              </div>
              <div>
                <div className="text-muted-foreground">Data</div>
                <div className="font-medium">{formatarData(empenho.dataEmpenho)}</div>
              </div>
              <div>
                <div className="text-muted-foreground">Status</div>
                <StatusEmpenhoBadge status={empenho.status} />
              </div>
              <div>
                <div className="text-muted-foreground">Valor global</div>
                <div className="font-medium">{formatarReais(empenho.valorGlobal)}</div>
              </div>
              <div>
                <div className="text-muted-foreground">Consumido por pedidos</div>
                <div className="font-medium">
                  {formatarReais(empenho.valorGlobal - empenho.saldoValor)}
                </div>
              </div>
              <div>
                <div className="text-muted-foreground">
                  {anulado ? "Devolvido às fichas" : "Saldo em reais"}
                </div>
                <div className="font-medium">{formatarReais(empenho.saldoValor)}</div>
              </div>
            </div>

            {anulado && (
              <Alert variant="destructive">
                <Ban className="h-4 w-4" />
                <AlertDescription>
                  Anulado em {empenho.anuladoEm ? new Date(empenho.anuladoEm).toLocaleString("pt-BR") : "-"}
                  {empenho.anuladoPor ? ` por ${empenho.anuladoPor}` : ""}. Motivo:{" "}
                  {empenho.motivoAnulacao}
                </AlertDescription>
              </Alert>
            )}
            {empenho.observacoes && (
              <p className="text-sm">
                <strong>Observações:</strong> {empenho.observacoes}
              </p>
            )}

            <div>
              <h4 className="mb-2 font-semibold">Fontes de recurso</h4>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Ficha</TableHead>
                    <TableHead>Fonte</TableHead>
                    <TableHead className="text-right">Valor</TableHead>
                    {anulado && <TableHead className="text-right">Devolvido</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {empenho.fontes.map((f) => (
                    <TableRow key={f.id}>
                      <TableCell>
                        <div className="font-medium">{f.ficha.numero}</div>
                        <div className="text-xs text-muted-foreground">{f.ficha.descricao}</div>
                      </TableCell>
                      <TableCell>{rotuloFonte(f.ficha.fonteRecurso)}</TableCell>
                      <TableCell className="text-right">{formatarReais(f.valor)}</TableCell>
                      {anulado && (
                        <TableCell className="text-right">
                          {formatarReais(f.valorDevolvido)}
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            <div>
              <h4 className="mb-2 font-semibold">Itens</h4>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {empenho.itens.map((i) => {
                  const sigla = i.itemContrato.unidadeMedida.sigla;
                  const pedido = i.quantidade - i.saldo;
                  const percentualUtilizado =
                    i.quantidade > 0 ? Math.min(100, (pedido / i.quantidade) * 100) : 0;
                  return (
                    <Card key={i.id} className="min-w-0 space-y-3 p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h5 className="truncate font-medium" title={i.itemContrato.nome}>
                            {i.itemContrato.nome}
                          </h5>
                          <p className="text-xs text-muted-foreground">
                            {formatarReais(i.itemContrato.valorUnitario)} / {sigla} · total{" "}
                            {formatarReais(i.quantidade * i.itemContrato.valorUnitario)}
                          </p>
                        </div>
                        {!anulado && percentualUtilizado >= 80 && (
                          <AlertTriangle className="h-4 w-4 shrink-0 text-yellow-500" />
                        )}
                      </div>
                      <div className="grid grid-cols-3 gap-2 text-sm">
                        <div>
                          <p className="text-xs text-muted-foreground">Empenhado</p>
                          <p className="font-medium">
                            {formatarQtd(i.quantidade)} {sigla}
                          </p>
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground">Pedido</p>
                          <p className="font-medium">{formatarQtd(pedido)}</p>
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground">
                            {anulado ? "Devolvido" : "Saldo"}
                          </p>
                          <p className="font-medium">{formatarQtd(i.saldo)}</p>
                        </div>
                      </div>
                      <div className="space-y-1">
                        <Progress
                          value={percentualUtilizado}
                          className={`h-2 ${
                            !anulado && percentualUtilizado >= 80 ? "[&>div]:bg-yellow-500" : ""
                          }`}
                        />
                        <p className="text-xs text-muted-foreground">
                          {percentualUtilizado.toFixed(1)}% utilizado
                        </p>
                      </div>
                    </Card>
                  );
                })}
              </div>
            </div>

            <div>
              <h4 className="mb-2 font-semibold">Pedidos ({empenho.pedidos?.length ?? 0})</h4>
              {empenho.pedidos && empenho.pedidos.length > 0 ? (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Número</TableHead>
                      <TableHead>Data</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Valor</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {empenho.pedidos.map((p) => (
                      <TableRow key={p.id}>
                        <TableCell>{p.numero}</TableCell>
                        <TableCell>{new Date(p.dataPedido).toLocaleDateString("pt-BR")}</TableCell>
                        <TableCell className="capitalize">{p.status}</TableCell>
                        <TableCell className="text-right">{formatarReais(p.valorTotal)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : (
                <p className="text-sm text-muted-foreground">Nenhum pedido usou este empenho.</p>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
