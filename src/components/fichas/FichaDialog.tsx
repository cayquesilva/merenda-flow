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
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Edit, Loader2, Plus } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import {
  chamarApi,
  FichaFinanceira,
  FONTES_RECURSO,
  FonteRecurso,
  formatarReais,
  TIPOS_UNIDADE,
  TipoUnidade,
} from "@/lib/financeiro";

interface FichaDialogProps {
  ficha?: FichaFinanceira;
  onSuccess: () => void;
}

const formularioVazio = {
  numero: "",
  descricao: "",
  fonteRecurso: "" as FonteRecurso | "",
  tipoUnidade: "" as TipoUnidade | "",
  valorTotal: "",
  ativo: true,
};

export function FichaDialog({ ficha, onSuccess }: FichaDialogProps) {
  const [open, setOpen] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [form, setForm] = useState(formularioVazio);
  const { toast } = useToast();

  const isEdicao = !!ficha;
  // Depois de usada em empenhos, a fonte e o tipo de unidade não mudam.
  const usadaEmEmpenhos = (ficha?._count?.empenhoFontes ?? 0) > 0;

  useEffect(() => {
    if (!open) return;
    setForm(
      ficha
        ? {
            numero: ficha.numero,
            descricao: ficha.descricao,
            fonteRecurso: ficha.fonteRecurso,
            tipoUnidade: ficha.tipoUnidade,
            valorTotal: String(ficha.valorTotal),
            ativo: ficha.ativo,
          }
        : formularioVazio
    );
  }, [open, ficha]);

  const handleSubmit = async () => {
    const valor = Number(form.valorTotal);
    if (
      !form.numero.trim() ||
      !form.descricao.trim() ||
      !form.fonteRecurso ||
      !form.tipoUnidade ||
      !(valor > 0)
    ) {
      toast({
        title: "Campos obrigatórios",
        description:
          "Preencha número, descritivo, fonte de recurso, tipo de unidade e um valor total maior que zero.",
        variant: "destructive",
      });
      return;
    }
    if (isEdicao && ficha && valor < ficha.valorEmpenhado) {
      toast({
        title: "Valor insuficiente",
        description: `O valor total não pode ser menor que o já empenhado (${formatarReais(
          ficha.valorEmpenhado
        )}).`,
        variant: "destructive",
      });
      return;
    }

    setSalvando(true);
    try {
      await chamarApi(isEdicao ? `/api/fichas/${ficha!.id}` : "/api/fichas", {
        method: isEdicao ? "PUT" : "POST",
        json: { ...form, valorTotal: valor },
      });
      toast({
        title: "Sucesso!",
        description: `Ficha ${form.numero} ${isEdicao ? "atualizada" : "cadastrada"}.`,
      });
      setOpen(false);
      onSuccess();
    } catch (error) {
      toast({
        title: "Erro ao salvar",
        description: (error as Error).message,
        variant: "destructive",
      });
    } finally {
      setSalvando(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {isEdicao ? (
          <Button variant="ghost" size="sm" title="Editar ficha">
            <Edit className="h-4 w-4" />
          </Button>
        ) : (
          <Button>
            <Plus className="mr-2 h-4 w-4" />
            Nova Ficha
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle>
            {isEdicao ? "Editar Ficha Financeira" : "Nova Ficha Financeira"}
          </DialogTitle>
          <DialogDescription>
            Dotação do QDD usada como fonte de recurso dos empenhos.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 py-2">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="ficha-numero">Número da ficha *</Label>
              <Input
                id="ficha-numero"
                value={form.numero}
                onChange={(e) => setForm({ ...form, numero: e.target.value })}
                placeholder="Ex.: 123"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="ficha-valor">Valor total (R$) *</Label>
              <Input
                id="ficha-valor"
                type="number"
                min="0"
                step="0.01"
                value={form.valorTotal}
                onChange={(e) => setForm({ ...form, valorTotal: e.target.value })}
                placeholder="0,00"
              />
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="ficha-descricao">Descritivo / nome *</Label>
            <Input
              id="ficha-descricao"
              value={form.descricao}
              onChange={(e) => setForm({ ...form, descricao: e.target.value })}
              placeholder="Ex.: Alimentação escolar - Ensino Fundamental"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label>Fonte de recurso *</Label>
              <Select
                value={form.fonteRecurso}
                onValueChange={(v: FonteRecurso) => setForm({ ...form, fonteRecurso: v })}
                disabled={usadaEmEmpenhos}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Selecione" />
                </SelectTrigger>
                <SelectContent>
                  {FONTES_RECURSO.map((f) => (
                    <SelectItem key={f.value} value={f.value}>
                      {f.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Tipo de unidade *</Label>
              <Select
                value={form.tipoUnidade}
                onValueChange={(v: TipoUnidade) => setForm({ ...form, tipoUnidade: v })}
                disabled={usadaEmEmpenhos}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Selecione" />
                </SelectTrigger>
                <SelectContent>
                  {TIPOS_UNIDADE.map((t) => (
                    <SelectItem key={t.value} value={t.value}>
                      {t.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          {usadaEmEmpenhos && (
            <p className="text-xs text-muted-foreground">
              Esta ficha já foi usada em empenhos: a fonte de recurso e o tipo de unidade
              não podem ser alterados.
            </p>
          )}

          {isEdicao && (
            <div className="flex items-center gap-2">
              <Switch
                id="ficha-ativo"
                checked={form.ativo}
                onCheckedChange={(v) => setForm({ ...form, ativo: v })}
              />
              <Label htmlFor="ficha-ativo">Ficha ativa</Label>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)} disabled={salvando}>
            Cancelar
          </Button>
          <Button onClick={handleSubmit} disabled={salvando}>
            {salvando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {isEdicao ? "Salvar alterações" : "Cadastrar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
