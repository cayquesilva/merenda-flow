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
import { Input } from "@/components/ui/input";
import { InputMoeda } from "@/components/ui/input-moeda";
import { Textarea } from "@/components/ui/textarea";
import { DatePicker } from "@/components/ui/date-picker";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { AlertTriangle, Loader2, Plus, Trash2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import {
  chamarApi,
  Empenho,
  FichaFinanceira,
  formatarQtd,
  formatarReais,
  rotuloFonte,
  TIPOS_UNIDADE,
  TipoUnidade,
} from "@/lib/financeiro";

interface ContratoAtivo {
  id: string;
  numero: string;
  fornecedor: { nome: string };
}

interface ItemContratoSaldo {
  id: string;
  nome: string;
  valorUnitario: number;
  quantidadeOriginal: number;
  saldoAtual: number;
  unidadeMedida: { sigla: string };
}

interface LinhaFonte {
  chave: number;
  fichaId: string;
  valor: number | null;
}

const hoje = () => new Date().toISOString().slice(0, 10);
const TOLERANCIA = 0.005;

export function NovoEmpenhoDialog({ onSuccess }: { onSuccess: () => void }) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [salvando, setSalvando] = useState(false);

  const [contratos, setContratos] = useState<ContratoAtivo[]>([]);
  const [fichas, setFichas] = useState<FichaFinanceira[]>([]);
  const [itensContrato, setItensContrato] = useState<ItemContratoSaldo[]>([]);
  const [empenhosAtivos, setEmpenhosAtivos] = useState<Empenho[]>([]);
  const [carregandoContrato, setCarregandoContrato] = useState(false);

  const [numero, setNumero] = useState("");
  const [dataEmpenho, setDataEmpenho] = useState(hoje());
  const [contratoId, setContratoId] = useState("");
  const [tipoUnidade, setTipoUnidade] = useState<TipoUnidade | "">("");
  const [observacoes, setObservacoes] = useState("");
  const [fontes, setFontes] = useState<LinhaFonte[]>([{ chave: 1, fichaId: "", valor: null }]);
  const [quantidades, setQuantidades] = useState<Record<string, string>>({});

  // Dados de apoio ao abrir; formulário limpo a cada abertura.
  useEffect(() => {
    if (!open) return;
    setNumero("");
    setDataEmpenho(hoje());
    setContratoId("");
    setTipoUnidade("");
    setObservacoes("");
    setFontes([{ chave: 1, fichaId: "", valor: null }]);
    setQuantidades({});
    setItensContrato([]);
    setEmpenhosAtivos([]);
    Promise.all([
      chamarApi<ContratoAtivo[]>("/api/contratos-ativos?tipo=nutricao"),
      chamarApi<FichaFinanceira[]>("/api/fichas?ativo=true"),
    ])
      .then(([c, f]) => {
        setContratos(c);
        setFichas(f);
      })
      .catch((error) =>
        toast({
          title: "Erro ao carregar dados",
          description: (error as Error).message,
          variant: "destructive",
        })
      );
  }, [open, toast]);

  // Itens (com saldo a empenhar) e empenhos ativos do contrato escolhido.
  useEffect(() => {
    if (!contratoId) return;
    setCarregandoContrato(true);
    setQuantidades({});
    Promise.all([
      chamarApi<{ itens: ItemContratoSaldo[] }>(`/api/contratos/${contratoId}`),
      chamarApi<Empenho[]>(`/api/empenhos?contratoId=${contratoId}&status=ativo`),
    ])
      .then(([contrato, empenhos]) => {
        setItensContrato(contrato.itens);
        setEmpenhosAtivos(empenhos);
      })
      .catch((error) =>
        toast({
          title: "Erro ao carregar o contrato",
          description: (error as Error).message,
          variant: "destructive",
        })
      )
      .finally(() => setCarregandoContrato(false));
  }, [contratoId, toast]);

  // Fontes de recurso já usadas por empenhos ativos deste contrato no mesmo tipo de unidade.
  const fontesBloqueadas = useMemo(() => {
    const mapa = new Map<string, string>();
    for (const e of empenhosAtivos) {
      if (e.tipoUnidade !== tipoUnidade) continue;
      for (const f of e.fontes) mapa.set(f.ficha.fonteRecurso, e.numero);
    }
    return mapa;
  }, [empenhosAtivos, tipoUnidade]);

  const fichasDoTipo = useMemo(
    () => fichas.filter((f) => f.tipoUnidade === tipoUnidade && f.saldoDisponivel > 0),
    [fichas, tipoUnidade]
  );
  const fichaPorId = useMemo(() => new Map(fichas.map((f) => [f.id, f])), [fichas]);

  // Ao trocar o tipo de unidade, fichas do outro tipo deixam de valer.
  useEffect(() => {
    setFontes((atuais) =>
      atuais.map((l) =>
        l.fichaId && fichaPorId.get(l.fichaId)?.tipoUnidade !== tipoUnidade
          ? { ...l, fichaId: "" }
          : l
      )
    );
  }, [tipoUnidade, fichaPorId]);

  const valorGlobal = fontes.reduce((s, l) => s + (l.valor ?? 0), 0);
  const valorItens = itensContrato.reduce(
    (s, item) => s + (Number(quantidades[item.id]) || 0) * item.valorUnitario,
    0
  );
  const itensSelecionados = itensContrato.filter((i) => Number(quantidades[i.id]) > 0);

  // Problemas que impedem o envio, mostrados ao usuário antes de salvar.
  const problemas: string[] = [];
  for (const linha of fontes) {
    const ficha = fichaPorId.get(linha.fichaId);
    if (!ficha) continue;
    if ((linha.valor ?? 0) > ficha.saldoDisponivel + TOLERANCIA) {
      problemas.push(`Ficha ${ficha.numero}: valor acima do saldo disponível.`);
    }
    const bloqueio = fontesBloqueadas.get(ficha.fonteRecurso);
    if (bloqueio) {
      problemas.push(
        `Já existe o empenho ativo ${bloqueio} deste contrato com a fonte ${rotuloFonte(
          ficha.fonteRecurso
        )} para ${tipoUnidade === "creche" ? "creches" : "escolas"}.`
      );
    }
  }
  for (const item of itensContrato) {
    if ((Number(quantidades[item.id]) || 0) > item.saldoAtual + 1e-9) {
      problemas.push(`"${item.nome}": quantidade acima do saldo a empenhar.`);
    }
  }
  if (valorItens > valorGlobal + TOLERANCIA) {
    problemas.push("O valor dos itens ultrapassa o valor global do empenho.");
  }

  const fichasUsadas = new Set(fontes.map((l) => l.fichaId).filter(Boolean));

  const handleSubmit = async () => {
    if (!numero.trim() || !contratoId || !tipoUnidade || !dataEmpenho) {
      toast({
        title: "Campos obrigatórios",
        description: "Informe número, data, contrato e tipo de unidade.",
        variant: "destructive",
      });
      return;
    }
    const fontesValidas = fontes.filter((l) => l.fichaId && (l.valor ?? 0) > 0);
    if (fontesValidas.length === 0 || itensSelecionados.length === 0) {
      toast({
        title: "Empenho incompleto",
        description: "Informe ao menos uma fonte de recurso com valor e um item com quantidade.",
        variant: "destructive",
      });
      return;
    }
    if (problemas.length > 0) {
      toast({ title: "Verifique o empenho", description: problemas[0], variant: "destructive" });
      return;
    }

    setSalvando(true);
    try {
      await chamarApi("/api/empenhos", {
        method: "POST",
        json: {
          numero,
          dataEmpenho,
          contratoId,
          tipoUnidade,
          observacoes,
          valorGlobal: Math.round(valorGlobal * 100) / 100,
          fontes: fontesValidas.map((l) => ({ fichaId: l.fichaId, valor: l.valor })),
          itens: itensSelecionados.map((i) => ({
            itemContratoId: i.id,
            quantidade: Number(quantidades[i.id]),
          })),
        },
      });
      toast({ title: "Empenho registrado", description: `Empenho ${numero} criado.` });
      setOpen(false);
      onSuccess();
    } catch (error) {
      toast({
        title: "Erro ao registrar empenho",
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
        <Button>
          <Plus className="mr-2 h-4 w-4" />
          Novo Empenho
        </Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[90vh] w-[95vw] max-w-6xl flex-col">
        <DialogHeader>
          <DialogTitle>Novo Empenho</DialogTitle>
          <DialogDescription>
            Reserve parte do saldo de um contrato para escolas ou para creches. Cada empenho
            atende um único tipo de unidade.
          </DialogDescription>
        </DialogHeader>

        {/* Respiro lateral (px-1) para o anel de foco dos campos não vazar da área
            rolável e criar rolagem horizontal, o que alargava o diálogo. */}
        <div className="-mx-1 min-w-0 flex-1 space-y-6 overflow-y-auto overflow-x-hidden px-1 py-1">
          {/* Dados gerais */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-4 [&>*]:min-w-0">
            <div className="space-y-2">
              <Label htmlFor="emp-numero">Número do empenho *</Label>
              <Input
                id="emp-numero"
                value={numero}
                onChange={(e) => setNumero(e.target.value)}
                placeholder="Ex.: 2026NE000123"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="emp-data">Data *</Label>
              <DatePicker id="emp-data" value={dataEmpenho} onChange={setDataEmpenho} />
            </div>
            <div className="space-y-2">
              <Label>Contrato *</Label>
              <Select value={contratoId} onValueChange={setContratoId}>
                <SelectTrigger>
                  <SelectValue placeholder="Selecione o contrato" />
                </SelectTrigger>
                <SelectContent>
                  {contratos.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.numero} - {c.fornecedor.nome}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Tipo de unidade *</Label>
              <Select
                value={tipoUnidade}
                onValueChange={(v: TipoUnidade) => setTipoUnidade(v)}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Escola ou creche" />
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

          {/* Fontes de recurso */}
          <div className="space-y-3 rounded-lg border p-4">
            <div className="flex items-center justify-between">
              <div>
                <h4 className="font-semibold">Fontes de recurso (fichas)</h4>
                <p className="text-sm text-muted-foreground">
                  {tipoUnidade
                    ? `Fichas ativas de ${tipoUnidade === "creche" ? "creches" : "escolas"} com saldo.`
                    : "Escolha o tipo de unidade para listar as fichas."}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={!tipoUnidade}
                onClick={() =>
                  setFontes((f) => [...f, { chave: Date.now(), fichaId: "", valor: null }])
                }
              >
                <Plus className="mr-1 h-3 w-3" />
                Adicionar fonte
              </Button>
            </div>
            {fontes.map((linha) => {
              const ficha = fichaPorId.get(linha.fichaId);
              return (
                <div
                  key={linha.chave}
                  className="grid grid-cols-1 items-end gap-3 md:grid-cols-12 [&>*]:min-w-0"
                >
                  <div className="space-y-1 md:col-span-7">
                    <Label className="text-xs">Ficha</Label>
                    <Select
                      value={linha.fichaId}
                      disabled={!tipoUnidade}
                      onValueChange={(v) =>
                        setFontes((f) =>
                          f.map((l) => (l.chave === linha.chave ? { ...l, fichaId: v } : l))
                        )
                      }
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Selecione a ficha" />
                      </SelectTrigger>
                      <SelectContent>
                        {fichasDoTipo.map((f) => (
                          <SelectItem
                            key={f.id}
                            value={f.id}
                            disabled={fichasUsadas.has(f.id) && f.id !== linha.fichaId}
                          >
                            {f.numero} · {rotuloFonte(f.fonteRecurso)} · {f.descricao} — saldo{" "}
                            {formatarReais(f.saldoDisponivel)}
                            {fontesBloqueadas.has(f.fonteRecurso) ? " (fonte já empenhada)" : ""}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1 md:col-span-4">
                    <Label className="text-xs">
                      Valor (R$){ficha ? ` · disponível ${formatarReais(ficha.saldoDisponivel)}` : ""}
                    </Label>
                    <InputMoeda
                      value={linha.valor}
                      onValueChange={(v) =>
                        setFontes((f) =>
                          f.map((l) => (l.chave === linha.chave ? { ...l, valor: v } : l))
                        )
                      }
                    />
                  </div>
                  <div className="md:col-span-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={fontes.length === 1}
                      onClick={() => setFontes((f) => f.filter((l) => l.chave !== linha.chave))}
                      title="Remover fonte"
                    >
                      <Trash2 className="h-4 w-4 text-destructive" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Itens */}
          <div className="space-y-3 rounded-lg border p-4">
            <div>
              <h4 className="font-semibold">Itens e quantidades</h4>
              <p className="text-sm text-muted-foreground">
                As quantidades saem do saldo a empenhar do contrato.
              </p>
            </div>
            {!contratoId ? (
              <p className="py-4 text-center text-sm text-muted-foreground">
                Selecione um contrato para listar os itens.
              </p>
            ) : carregandoContrato ? (
              <div className="py-6 text-center">
                <Loader2 className="mx-auto h-6 w-6 animate-spin" />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Item</TableHead>
                      <TableHead className="text-right">Valor unit.</TableHead>
                      <TableHead className="text-right">Saldo a empenhar</TableHead>
                      <TableHead className="w-[160px]">Quantidade</TableHead>
                      <TableHead className="text-right">Subtotal</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {itensContrato.map((item) => {
                      const qtd = Number(quantidades[item.id]) || 0;
                      const excede = qtd > item.saldoAtual + 1e-9;
                      return (
                        <TableRow key={item.id}>
                          <TableCell className="font-medium">{item.nome}</TableCell>
                          <TableCell className="text-right">
                            {formatarReais(item.valorUnitario)}
                          </TableCell>
                          <TableCell className="text-right">
                            {formatarQtd(item.saldoAtual)} {item.unidadeMedida.sigla}
                          </TableCell>
                          <TableCell>
                            <Input
                              type="number"
                              min="0"
                              max={item.saldoAtual}
                              step="any"
                              disabled={item.saldoAtual <= 0}
                              className={excede ? "border-destructive" : ""}
                              value={quantidades[item.id] ?? ""}
                              onChange={(e) =>
                                setQuantidades((q) => ({ ...q, [item.id]: e.target.value }))
                              }
                              placeholder="0"
                            />
                          </TableCell>
                          <TableCell className="text-right">
                            {formatarReais(qtd * item.valorUnitario)}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="emp-obs">Observações</Label>
            <Textarea
              id="emp-obs"
              value={observacoes}
              onChange={(e) => setObservacoes(e.target.value)}
              rows={2}
            />
          </div>

          {problemas.length > 0 && (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>
                <ul className="list-disc pl-4">
                  {problemas.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          )}
        </div>

        <DialogFooter className="flex-col gap-3 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap gap-2 text-sm">
            <Badge variant="outline">Valor global: {formatarReais(valorGlobal)}</Badge>
            <Badge variant="outline">Itens: {formatarReais(valorItens)}</Badge>
            <Badge variant={valorGlobal - valorItens < -TOLERANCIA ? "destructive" : "secondary"}>
              Diferença: {formatarReais(valorGlobal - valorItens)}
            </Badge>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setOpen(false)} disabled={salvando}>
              Cancelar
            </Button>
            <Button onClick={handleSubmit} disabled={salvando || problemas.length > 0}>
              {salvando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Registrar empenho
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
