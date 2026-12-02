import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Ban, Loader2 } from "lucide-react";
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
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Item</TableHead>
                    <TableHead className="text-right">Empenhado</TableHead>
                    <TableHead className="text-right">Pedido</TableHead>
                    <TableHead className="text-right">
                      {anulado ? "Devolvido ao contrato" : "Saldo"}
                    </TableHead>
                    <TableHead className="text-right">Valor empenhado</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {empenho.itens.map((i) => (
                    <TableRow key={i.id}>
                      <TableCell className="font-medium">{i.itemContrato.nome}</TableCell>
                      <TableCell className="text-right">
                        {formatarQtd(i.quantidade)} {i.itemContrato.unidadeMedida.sigla}
                      </TableCell>
                      <TableCell className="text-right">
                        {formatarQtd(i.quantidade - i.saldo)}
                      </TableCell>
                      <TableCell className="text-right font-medium">
                        {formatarQtd(i.saldo)}
                      </TableCell>
                      <TableCell className="text-right">
                        {formatarReais(i.quantidade * i.itemContrato.valorUnitario)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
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
