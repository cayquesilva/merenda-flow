import { useEffect, useMemo, useRef, useState } from "react";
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
import { Combobox } from "@/components/ui/combobox";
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
import {
  AlertTriangle,
  FileUp,
  Info,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { formatCpfCnpj } from "@/lib/utils";
import {
  chamarApi,
  Empenho,
  FichaFinanceira,
  formatarQtd,
  formatarReais,
  rotuloFonte,
  rotuloTipoUnidade,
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

interface AnalisePdfResponse {
  extraido: {
    numero: string | null;
    dataEmpenho: string | null;
    valorGlobal: number | null;
    fichaNumero: string | null;
    fontePdf: string | null;
    fonteSistemaSugerida: "QSE" | "ORDINARIO" | "PNAI" | null;
    contratoNumeroPdf: string | null;
    fornecedorDocumentoPdf: string | null;
    fornecedorNomePdf: string | null;
    projAtiv: string | null;
    programa: string | null;
    historico: string | null;
    tipoUnidade: TipoUnidade | null;
    origemTipoUnidade: "arquivo" | "conteudo_pdf" | "ficha" | null;
  };
  match: {
    contrato: {
      id: string;
      numero: string;
      fornecedorNome: string;
      fornecedorCnpj: string;
      saldoDisponivelReais: number;
      itensCount: number;
      itensComSaldo: number;
    } | null;
    ficha: {
      id: string;
      numero: string;
      descricao: string;
      fonteRecurso: string;
      tipoUnidade: TipoUnidade;
      valorTotal: number;
      saldoDisponivel: number;
      ativo: boolean;
    } | null;
  };
  validacoes: {
    erros: string[];
    alertas: string[];
  };
}

const hoje = () => new Date().toISOString().slice(0, 10);
const TOLERANCIA = 0.005;

const ORIGEM_TIPO_LABEL: Record<string, string> = {
  arquivo: "nome do arquivo",
  conteudo_pdf: "conteúdo do PDF",
  ficha: "ficha financeira",
};

export function ImportarEmpenhoPdfDialog({
  onSuccess,
}: {
  onSuccess: () => void;
}) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [analisando, setAnalisando] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [arquivoNome, setArquivoNome] = useState("");
  const [analise, setAnalise] = useState<AnalisePdfResponse | null>(null);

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
  const [fontes, setFontes] = useState<LinhaFonte[]>([
    { chave: 1, fichaId: "", valor: null },
  ]);
  const [quantidades, setQuantidades] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    setArquivoNome("");
    setAnalise(null);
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

  useEffect(() => {
    if (!contratoId) {
      setItensContrato([]);
      setEmpenhosAtivos([]);
      return;
    }
    setCarregandoContrato(true);
    setQuantidades({});
    Promise.all([
      chamarApi<{ itens: ItemContratoSaldo[] }>(`/api/contratos/${contratoId}`),
      chamarApi<Empenho[]>(
        `/api/empenhos?contratoId=${contratoId}&status=ativo`
      ),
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

  const handleSelecionarPdf = async (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    if (!file.name.toLowerCase().endsWith(".pdf")) {
      toast({
        title: "Arquivo inválido",
        description: "Selecione um arquivo PDF da Nota de Empenho.",
        variant: "destructive",
      });
      return;
    }

    setArquivoNome(file.name);
    setAnalisando(true);
    setAnalise(null);
    const formData = new FormData();
    formData.append("file", file);

    try {
      const resultado = await chamarApi<AnalisePdfResponse>(
        "/api/empenhos/analisar-pdf",
        {
          method: "POST",
          body: formData,
        }
      );

      setAnalise(resultado);
      const ext = resultado.extraido;
      setNumero(ext.numero ?? "");
      setDataEmpenho(ext.dataEmpenho ?? hoje());
      setTipoUnidade(ext.tipoUnidade ?? "");
      setContratoId(resultado.match.contrato?.id ?? "");
      setObservacoes(ext.historico ?? "");

      if (resultado.match.ficha) {
        setFontes([
          {
            chave: Date.now(),
            fichaId: resultado.match.ficha.id,
            valor: ext.valorGlobal ?? null,
          },
        ]);
      } else {
        setFontes([
          {
            chave: Date.now(),
            fichaId: "",
            valor: ext.valorGlobal ?? null,
          },
        ]);
      }

      toast({
        title: "PDF analisado",
        description: `Nota de Empenho ${ext.numero ?? ""} lida. Confira os dados e aloque os itens.`,
      });
    } catch (error) {
      toast({
        title: "Erro ao ler PDF",
        description: (error as Error).message,
        variant: "destructive",
      });
    } finally {
      setAnalisando(false);
    }
  };

  const fontesBloqueadas = useMemo(() => {
    const mapa = new Map<string, string>();
    for (const e of empenhosAtivos) {
      if (e.tipoUnidade !== tipoUnidade) continue;
      for (const f of e.fontes) mapa.set(f.ficha.fonteRecurso, e.numero);
    }
    return mapa;
  }, [empenhosAtivos, tipoUnidade]);

  const fichasDoTipo = useMemo(
    () =>
      fichas.filter(
        (f) => f.tipoUnidade === tipoUnidade && f.saldoDisponivel > 0
      ),
    [fichas, tipoUnidade]
  );
  const fichaPorId = useMemo(
    () => new Map(fichas.map((f) => [f.id, f])),
    [fichas]
  );

  const valorGlobal = fontes.reduce((s, l) => s + (l.valor ?? 0), 0);
  const valorItens = itensContrato.reduce(
    (s, item) => s + (Number(quantidades[item.id]) || 0) * item.valorUnitario,
    0
  );
  const itensSelecionados = itensContrato.filter(
    (i) => Number(quantidades[i.id]) > 0
  );

  const distribuirProporcionalmente = () => {
    if (!(valorGlobal > 0) || itensContrato.length === 0) return;
    const disponiveis = itensContrato.filter(
      (i) => i.saldoAtual > 0 && i.valorUnitario > 0
    );
    const totalDisponivelReais = disponiveis.reduce(
      (s, i) => s + i.saldoAtual * i.valorUnitario,
      0
    );
    if (totalDisponivelReais <= 0) return;

    const fator = Math.min(1, valorGlobal / totalDisponivelReais);
    const novas: Record<string, string> = {};
    let somaReais = 0;

    for (const item of disponiveis) {
      let qtd = Math.floor(item.saldoAtual * fator * 1000) / 1000;
      if (qtd > item.saldoAtual) qtd = item.saldoAtual;
      const subtotal = Math.round(qtd * item.valorUnitario * 100) / 100;
      if (somaReais + subtotal > valorGlobal + TOLERANCIA) {
        const restante = Math.max(0, valorGlobal - somaReais);
        qtd = Math.floor((restante / item.valorUnitario) * 1000) / 1000;
      }
      if (qtd > 0) {
        novas[item.id] = String(qtd);
        somaReais =
          Math.round((somaReais + qtd * item.valorUnitario) * 100) / 100;
      }
    }
    setQuantidades(novas);
  };

  // Validações financeiras em tempo real (espelham o backend criarEmpenho).
  const problemas: string[] = [];
  if (analise) {
    if (
      analise.match.ficha &&
      !analise.match.ficha.ativo &&
      fontes.some((l) => l.fichaId === analise.match.ficha?.id)
    ) {
      problemas.push(`A ficha ${analise.match.ficha.numero} está inativa.`);
    }
    if (
      analise.extraido.fichaNumero &&
      !analise.match.ficha &&
      fontes.every((l) => !l.fichaId)
    ) {
      problemas.push(
        `A ficha nº ${analise.extraido.fichaNumero} do PDF não foi encontrada; cadastre-a em Fichas Financeiras ou selecione outra ficha compatível.`
      );
    }
  }

  for (const linha of fontes) {
    const ficha = fichaPorId.get(linha.fichaId);
    if (!ficha) continue;
    if (tipoUnidade && ficha.tipoUnidade !== tipoUnidade) {
      problemas.push(
        `A ficha ${ficha.numero} é de ${
          ficha.tipoUnidade === "creche" ? "creches" : "escolas"
        }, incompatível com ${tipoUnidade === "creche" ? "creches" : "escolas"}.`
      );
    }
    if ((linha.valor ?? 0) > ficha.saldoDisponivel + TOLERANCIA) {
      problemas.push(
        `Ficha ${ficha.numero}: valor (${formatarReais(
          linha.valor
        )}) acima do saldo disponível (${formatarReais(ficha.saldoDisponivel)}).`
      );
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
      problemas.push(
        `"${item.nome}": quantidade acima do saldo a empenhar do contrato.`
      );
    }
  }
  if (valorItens > valorGlobal + TOLERANCIA) {
    problemas.push(
      "O valor dos itens ultrapassa o valor global do empenho."
    );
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
    const fontesValidas = fontes.filter(
      (l) => l.fichaId && (l.valor ?? 0) > 0
    );
    if (fontesValidas.length === 0 || itensSelecionados.length === 0) {
      toast({
        title: "Empenho incompleto",
        description:
          "Selecione uma ficha com valor e informe a quantidade de ao menos um item do contrato.",
        variant: "destructive",
      });
      return;
    }
    if (problemas.length > 0) {
      toast({
        title: "Verifique o empenho",
        description: problemas[0],
        variant: "destructive",
      });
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
          fontes: fontesValidas.map((l) => ({
            fichaId: l.fichaId,
            valor: l.valor,
          })),
          itens: itensSelecionados.map((i) => ({
            itemContratoId: i.id,
            quantidade: Number(quantidades[i.id]),
          })),
        },
      });
      toast({
        title: "Empenho importado",
        description: `Empenho ${numero} registrado com sucesso.`,
      });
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
        <Button variant="outline">
          <FileUp className="mr-2 h-4 w-4" />
          Importar PDF
        </Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[90vh] w-[95vw] max-w-6xl flex-col">
        <DialogHeader>
          <DialogTitle>Importar Nota de Empenho (PDF)</DialogTitle>
          <DialogDescription>
            Envie o PDF da Nota de Empenho para extrair ficha, fonte, contrato,
            tipo (creche ou escola pelo nome do arquivo/PDF) e validar os saldos.
          </DialogDescription>
        </DialogHeader>

        <div className="-mx-1 min-w-0 flex-1 space-y-5 overflow-y-auto overflow-x-hidden px-1 py-1">
          {/* Seleção do PDF */}
          <div className="flex flex-col items-start justify-between gap-3 rounded-lg border border-dashed bg-muted/30 p-4 sm:flex-row sm:items-center">
            <div className="space-y-1 text-sm">
              <p className="font-medium">
                {arquivoNome || "Nenhum PDF selecionado"}
              </p>
              <p className="text-xs text-muted-foreground">
                Dica: inclua &ldquo;creche&rdquo; ou &ldquo;escola&rdquo; no
                nome do arquivo para definir o tipo automaticamente.
              </p>
            </div>
            <div>
              <Input
                ref={fileInputRef}
                type="file"
                accept=".pdf,application/pdf"
                className="hidden"
                onChange={handleSelecionarPdf}
              />
              <Button
                type="button"
                variant="secondary"
                disabled={analisando || salvando}
                onClick={() => fileInputRef.current?.click()}
              >
                {analisando ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <FileUp className="mr-2 h-4 w-4" />
                )}
                {analisando
                  ? "Analisando PDF..."
                  : analise
                    ? "Trocar PDF"
                    : "Selecionar PDF"}
              </Button>
            </div>
          </div>

          {analise && (
            <>
              {/* Resumo lido do PDF */}
              <div className="rounded-lg border bg-muted/20 p-4 text-sm">
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <span className="font-semibold">Dados lidos do PDF</span>
                  {analise.extraido.tipoUnidade &&
                    analise.extraido.origemTipoUnidade && (
                      <Badge variant="secondary">
                        {rotuloTipoUnidade(analise.extraido.tipoUnidade)} (via{" "}
                        {ORIGEM_TIPO_LABEL[analise.extraido.origemTipoUnidade]})
                      </Badge>
                    )}
                  {analise.extraido.fonteSistemaSugerida && (
                    <Badge variant="outline">
                      Fonte PDF: {rotuloFonte(analise.extraido.fonteSistemaSugerida)}
                    </Badge>
                  )}
                </div>
                <div className="grid grid-cols-1 gap-2 text-xs text-muted-foreground md:grid-cols-3">
                  <div>
                    <strong className="text-foreground">Ficha no PDF:</strong>{" "}
                    {analise.extraido.fichaNumero ?? "-"}
                  </div>
                  <div>
                    <strong className="text-foreground">Contrato no PDF:</strong>{" "}
                    {analise.extraido.contratoNumeroPdf ?? "-"}
                  </div>
                  <div>
                    <strong className="text-foreground">
                      CPF/CNPJ Favorecido:
                    </strong>{" "}
                    {analise.extraido.fornecedorDocumentoPdf
                      ? formatCpfCnpj(analise.extraido.fornecedorDocumentoPdf)
                      : "-"}
                  </div>
                  {analise.extraido.fontePdf && (
                    <div className="md:col-span-3">
                      <strong className="text-foreground">
                        Fonte de Rec. (PDF):
                      </strong>{" "}
                      {analise.extraido.fontePdf}
                    </div>
                  )}
                  {analise.extraido.projAtiv && (
                    <div className="md:col-span-3">
                      <strong className="text-foreground">
                        Proj./Atividade:
                      </strong>{" "}
                      {analise.extraido.projAtiv}
                    </div>
                  )}
                </div>
              </div>

              {analise.validacoes.erros.length > 0 && (
                <Alert variant="destructive">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription>
                    <ul className="list-disc pl-4">
                      {analise.validacoes.erros.map((e) => (
                        <li key={e}>{e}</li>
                      ))}
                    </ul>
                  </AlertDescription>
                </Alert>
              )}

              {analise.validacoes.alertas.length > 0 && (
                <Alert>
                  <Info className="h-4 w-4" />
                  <AlertDescription>
                    <ul className="list-disc pl-4">
                      {analise.validacoes.alertas.map((a) => (
                        <li key={a}>{a}</li>
                      ))}
                    </ul>
                  </AlertDescription>
                </Alert>
              )}

              {/* Dados editáveis */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-4 [&>*]:min-w-0">
                <div className="space-y-2">
                  <Label htmlFor="imp-emp-numero">Número do empenho *</Label>
                  <Input
                    id="imp-emp-numero"
                    value={numero}
                    onChange={(e) => setNumero(e.target.value)}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="imp-emp-data">Data *</Label>
                  <DatePicker
                    id="imp-emp-data"
                    value={dataEmpenho}
                    onChange={setDataEmpenho}
                  />
                </div>
                <div className="space-y-2">
                  <Label>Contrato *</Label>
                  <Combobox
                    value={contratoId}
                    onValueChange={setContratoId}
                    placeholder="Selecione o contrato"
                    searchPlaceholder="Buscar por número ou fornecedor..."
                    options={contratos.map((c) => ({
                      value: c.id,
                      label: `${c.numero} - ${c.fornecedor.nome}`,
                    }))}
                  />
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
                    <h4 className="font-semibold">
                      Fontes de recurso (fichas)
                    </h4>
                    <p className="text-sm text-muted-foreground">
                      {tipoUnidade
                        ? `Fichas ativas de ${
                            tipoUnidade === "creche" ? "creches" : "escolas"
                          } com saldo.`
                        : "Escolha o tipo de unidade para listar as fichas."}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!tipoUnidade}
                    onClick={() =>
                      setFontes((f) => [
                        ...f,
                        { chave: Date.now(), fichaId: "", valor: null },
                      ])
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
                        <Combobox
                          value={linha.fichaId}
                          disabled={!tipoUnidade}
                          onValueChange={(v) =>
                            setFontes((f) =>
                              f.map((l) =>
                                l.chave === linha.chave
                                  ? { ...l, fichaId: v }
                                  : l
                              )
                            )
                          }
                          placeholder="Selecione a ficha"
                          searchPlaceholder="Buscar por número, fonte ou descritivo..."
                          options={fichasDoTipo.map((f) => ({
                            value: f.id,
                            label: `${f.numero} · ${rotuloFonte(
                              f.fonteRecurso
                            )} · ${f.descricao}`,
                            description: `Saldo ${formatarReais(
                              f.saldoDisponivel
                            )}${
                              fontesBloqueadas.has(f.fonteRecurso)
                                ? " · fonte já empenhada"
                                : ""
                            }`,
                            disabled:
                              fichasUsadas.has(f.id) &&
                              f.id !== linha.fichaId,
                          }))}
                        />
                      </div>
                      <div className="space-y-1 md:col-span-4">
                        <Label className="text-xs">
                          Valor (R$)
                          {ficha
                            ? ` · disponível ${formatarReais(
                                ficha.saldoDisponivel
                              )}`
                            : ""}
                        </Label>
                        <InputMoeda
                          value={linha.valor}
                          onValueChange={(v) =>
                            setFontes((f) =>
                              f.map((l) =>
                                l.chave === linha.chave ? { ...l, valor: v } : l
                              )
                            )
                          }
                        />
                      </div>
                      <div className="md:col-span-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={fontes.length === 1}
                          onClick={() =>
                            setFontes((f) =>
                              f.filter((l) => l.chave !== linha.chave)
                            )
                          }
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
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h4 className="font-semibold">
                      Itens e quantidades do contrato
                    </h4>
                    <p className="text-sm text-muted-foreground">
                      Notas de Empenho globais não trazem o detalhamento por
                      item; informe as quantidades ou distribua pelo saldo.
                    </p>
                  </div>
                  {contratoId && itensContrato.length > 0 && (
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={!(valorGlobal > 0)}
                        onClick={distribuirProporcionalmente}
                      >
                        <Sparkles className="mr-1 h-3 w-3" />
                        Distribuir proporcionalmente
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setQuantidades({})}
                      >
                        Zerar
                      </Button>
                    </div>
                  )}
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
                          <TableHead className="text-right">
                            Valor unit.
                          </TableHead>
                          <TableHead className="text-right">
                            Saldo a empenhar
                          </TableHead>
                          <TableHead className="w-[160px]">
                            Quantidade
                          </TableHead>
                          <TableHead className="text-right">Subtotal</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {itensContrato.map((item) => {
                          const qtd = Number(quantidades[item.id]) || 0;
                          const excede = qtd > item.saldoAtual + 1e-9;
                          return (
                            <TableRow key={item.id}>
                              <TableCell className="font-medium">
                                {item.nome}
                              </TableCell>
                              <TableCell className="text-right">
                                {formatarReais(item.valorUnitario)}
                              </TableCell>
                              <TableCell className="text-right">
                                {formatarQtd(item.saldoAtual)}{" "}
                                {item.unidadeMedida.sigla}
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
                                    setQuantidades((q) => ({
                                      ...q,
                                      [item.id]: e.target.value,
                                    }))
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
                <Label htmlFor="imp-emp-obs">Observações / Histórico</Label>
                <Textarea
                  id="imp-emp-obs"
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
            </>
          )}
        </div>

        <DialogFooter className="flex-col gap-3 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap gap-2 text-sm">
            <Badge variant="outline">
              Valor global: {formatarReais(valorGlobal)}
            </Badge>
            <Badge variant="outline">Itens: {formatarReais(valorItens)}</Badge>
            <Badge
              variant={
                valorGlobal - valorItens < -TOLERANCIA
                  ? "destructive"
                  : "secondary"
              }
            >
              Diferença: {formatarReais(valorGlobal - valorItens)}
            </Badge>
          </div>
          <div className="flex gap-2">
            <Button
              variant="outline"
              onClick={() => setOpen(false)}
              disabled={salvando || analisando}
            >
              Cancelar
            </Button>
            <Button
              onClick={handleSubmit}
              disabled={!analise || salvando || analisando || problemas.length > 0}
            >
              {salvando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Registrar empenho
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
