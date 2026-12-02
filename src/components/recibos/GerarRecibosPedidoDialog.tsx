import { useEffect, useState } from "react";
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
import { DatePicker } from "@/components/ui/date-picker";
import { Loader2, QrCode } from "lucide-react";
import { useToast } from "@/hooks/use-toast";

interface GerarRecibosPedidoDialogProps {
  pedidoId: string;
  numeroPedido: string;
  dataEntregaPrevista: string;
  totalUnidades: number;
  onSuccess: () => void;
}

/**
 * Gera os recibos de entrega (um por unidade, com QR Code) do pedido aberto
 * no detalhe do pedido.
 */
export function GerarRecibosPedidoDialog({
  pedidoId,
  numeroPedido,
  dataEntregaPrevista,
  totalUnidades,
  onSuccess,
}: GerarRecibosPedidoDialogProps) {
  const [open, setOpen] = useState(false);
  const [dataEntrega, setDataEntrega] = useState("");
  const [gerando, setGerando] = useState(false);
  const { toast } = useToast();

  useEffect(() => {
    if (open) setDataEntrega(dataEntregaPrevista.slice(0, 10));
  }, [open, dataEntregaPrevista]);

  const handleGerar = async () => {
    if (!dataEntrega) {
      toast({
        title: "Informe a data de entrega",
        variant: "destructive",
      });
      return;
    }
    setGerando(true);
    try {
      const response = await fetch(
        `${import.meta.env.VITE_API_URL || "http://localhost:3001"}/api/recibos`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pedidoId, dataEntrega }),
        }
      );
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Falha ao gerar os recibos.");
      toast({ title: "Recibos gerados", description: result.message });
      setOpen(false);
      onSuccess();
    } catch (error) {
      toast({
        title: "Erro ao gerar recibos",
        description: error instanceof Error ? error.message : "Erro desconhecido.",
        variant: "destructive",
      });
    } finally {
      setGerando(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" className="h-8">
          <QrCode className="mr-2 h-4 w-4" />
          Gerar recibos
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <QrCode className="h-5 w-5" />
            Gerar recibos do pedido {numeroPedido}
          </DialogTitle>
          <DialogDescription>
            Será gerado um recibo com QR Code para cada uma das {totalUnidades}{" "}
            {totalUnidades === 1 ? "unidade" : "unidades"} do pedido. Depois disso,
            o pedido passa para "Entregue" e aguarda as confirmações de recebimento.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="data-entrega-recibos">Data de entrega *</Label>
          <DatePicker
            id="data-entrega-recibos"
            value={dataEntrega}
            onChange={setDataEntrega}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)} disabled={gerando}>
            Cancelar
          </Button>
          <Button onClick={handleGerar} disabled={gerando}>
            {gerando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Gerar {totalUnidades} {totalUnidades === 1 ? "recibo" : "recibos"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
