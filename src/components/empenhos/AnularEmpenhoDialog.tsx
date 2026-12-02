import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Ban, Loader2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { chamarApi, Empenho, formatarQtd, formatarReais } from "@/lib/financeiro";

interface Props {
  empenho: Empenho;
  onSuccess: () => void;
}

export function AnularEmpenhoDialog({ empenho, onSuccess }: Props) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [motivo, setMotivo] = useState("");
  const [enviando, setEnviando] = useState(false);

  const itensComSaldo = empenho.itens.filter((i) => i.saldo > 0);

  const anular = async () => {
    if (!motivo.trim()) {
      toast({
        title: "Motivo obrigatório",
        description: "Informe o motivo da anulação.",
        variant: "destructive",
      });
      return;
    }
    setEnviando(true);
    try {
      await chamarApi(`/api/empenhos/${empenho.id}/anular`, {
        method: "POST",
        json: { motivo },
      });
      toast({
        title: "Empenho anulado",
        description: "Os saldos restantes voltaram ao contrato e às fichas.",
      });
      setOpen(false);
      setMotivo("");
      onSuccess();
    } catch (error) {
      toast({
        title: "Não foi possível anular",
        description: (error as Error).message,
        variant: "destructive",
      });
    } finally {
      setEnviando(false);
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" size="sm" title="Anular empenho">
          <Ban className="h-4 w-4 text-destructive" />
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Anular o empenho {empenho.numero}?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-sm">
              <p>Esta ação não pode ser desfeita. Ao anular:</p>
              <ul className="list-disc pl-5">
                <li>
                  {formatarReais(empenho.saldoValor)} voltam ao saldo das fichas, na proporção
                  de cada fonte;
                </li>
                <li>
                  {itensComSaldo.length > 0
                    ? `o saldo restante de ${itensComSaldo.length} item(ns) volta ao contrato (${itensComSaldo
                        .slice(0, 3)
                        .map((i) => `${i.itemContrato.nome}: ${formatarQtd(i.saldo)}`)
                        .join("; ")}${itensComSaldo.length > 3 ? "; ..." : ""});`
                    : "não há saldo de itens a devolver ao contrato;"}
                </li>
                <li>pedidos já feitos com este empenho continuam valendo.</li>
              </ul>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="space-y-2">
          <Label htmlFor="motivo-anulacao">Motivo da anulação *</Label>
          <Textarea
            id="motivo-anulacao"
            value={motivo}
            onChange={(e) => setMotivo(e.target.value)}
            rows={3}
          />
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={enviando}>Cancelar</AlertDialogCancel>
          <Button variant="destructive" onClick={anular} disabled={enviando}>
            {enviando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Anular empenho
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
