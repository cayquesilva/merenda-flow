import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Combobox } from "@/components/ui/combobox";
import { Printer } from "lucide-react";

const TODAS = "todas";

export interface UnidadeComRecibos {
  id: string;
  nome: string;
  codigo: string;
  totalRecibos: number;
}

interface PdfRecibosPedidoDialogProps {
  pedidoId: string;
  numeroPedido: string;
  /** Só as unidades que já têm recibo no pedido. */
  unidades: UnidadeComRecibos[];
}

/**
 * Gera o PDF dos recibos do pedido: de todas as unidades ou de uma só.
 * Abre a página de impressão em outra aba, que já chama "Salvar como PDF".
 */
export function PdfRecibosPedidoDialog({
  pedidoId,
  numeroPedido,
  unidades,
}: PdfRecibosPedidoDialogProps) {
  const [open, setOpen] = useState(false);
  const [unidade, setUnidade] = useState(TODAS);
  const semRecibos = unidades.length === 0;

  useEffect(() => {
    if (open) setUnidade(TODAS);
  }, [open]);

  const totalRecibos = unidades.reduce((s, u) => s + u.totalRecibos, 0);
  const opcoes = useMemo(
    () => [
      {
        value: TODAS,
        label: "Todas as unidades",
        description: `${totalRecibos} ${totalRecibos === 1 ? "recibo" : "recibos"}`,
      },
      ...unidades.map((u) => ({
        value: u.id,
        label: u.nome,
        description: `${u.codigo} · ${u.totalRecibos} ${
          u.totalRecibos === 1 ? "recibo" : "recibos"
        }`,
        keywords: u.codigo,
      })),
    ],
    [unidades, totalRecibos]
  );

  const handleGerar = () => {
    const params = new URLSearchParams({ imprimir: "1" });
    if (unidade !== TODAS) params.set("unidade", unidade);
    window.open(
      `/recibos/imprimir-pedido/${pedidoId}?${params.toString()}`,
      "_blank"
    );
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant="default"
          disabled={semRecibos}
          title={semRecibos ? "Gere os recibos do pedido primeiro." : undefined}
        >
          <Printer className="h-4 w-4 mr-2" />
          Gerar PDF dos Recibos
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Printer className="h-5 w-5" />
            PDF dos recibos do pedido {numeroPedido}
          </DialogTitle>
          <DialogDescription>
            Escolha se o PDF terá os recibos de todas as unidades do pedido ou
            só os de uma unidade.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="pdf-recibos-unidade">Unidade</Label>
          <Combobox
            id="pdf-recibos-unidade"
            options={opcoes}
            value={unidade}
            onValueChange={(v) => setUnidade(v || TODAS)}
            searchPlaceholder="Buscar unidade..."
            emptyMessage="Nenhuma unidade encontrada."
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancelar
          </Button>
          <Button onClick={handleGerar}>
            <Printer className="mr-2 h-4 w-4" />
            Gerar PDF
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
