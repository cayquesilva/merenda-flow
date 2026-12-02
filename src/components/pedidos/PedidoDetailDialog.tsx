import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Eye,
  Package,
  Building2,
  User,
  FileText,
  Loader2,
  Search,
  Layers,
  Printer,
  ChevronRight,
} from "lucide-react";
import { Pedido } from "@/types";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { GerarRecibosPedidoDialog } from "@/components/recibos/GerarRecibosPedidoDialog";

const STATUS_RECIBO: Record<string, string> = {
  pendente: "Pendente",
  confirmado: "Confirmado",
  parcial: "Parcial",
  rejeitado: "Rejeitado",
  ajustado: "Ajustado",
  complementar: "Complementar",
};
const rotuloStatusRecibo = (status: string) => STATUS_RECIBO[status] ?? status;

interface PedidoDetailDialogProps {
  pedidoId: string;
  /** Chamado quando o pedido muda pelo diálogo (ex.: recibos gerados). */
  onPedidoAtualizado?: () => void;
}

export function PedidoDetailDialog({
  pedidoId,
  onPedidoAtualizado,
}: PedidoDetailDialogProps) {
  const [open, setOpen] = useState(false);
  const [pedido, setPedido] = useState<Pedido | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [buscaItemOuEscola, setBuscaItemOuEscola] = useState("");
  // O pedido mudou com o diálogo aberto: a lista é avisada só ao fechar, pois
  // recarregá-la antes desmontaria o diálogo.
  const [alterado, setAlterado] = useState(false);
  const { hasPermission } = useAuth();

  const handleOpenChange = (aberto: boolean) => {
    setOpen(aberto);
    if (!aberto && alterado) {
      setAlterado(false);
      onPedidoAtualizado?.();
    }
  };

  // silencioso: recarrega sem o indicador de carregamento (mantém a aba aberta).
  const carregarPedido = useCallback(async (silencioso = false) => {
    if (!silencioso) setIsLoading(true);
    try {
      const response = await fetch(
        `${
          import.meta.env.VITE_API_URL || "http://localhost:3001"
        }/api/pedidos/${pedidoId}`
      );
      if (!response.ok) throw new Error("Falha ao buscar detalhes do pedido.");
      setPedido(await response.json());
    } catch (error) {
      console.error("Erro ao buscar detalhes:", error);
    } finally {
      setIsLoading(false);
    }
  }, [pedidoId]);

  useEffect(() => {
    if (open && pedidoId) {
      carregarPedido();
    } else if (!open) {
      setBuscaItemOuEscola("");
    }
  }, [open, pedidoId, carregarPedido]);

  const consolidadoPorProduto = useMemo(() => {
    if (!pedido) return [];
    const mapa = new Map<
      string,
      {
        id: string;
        nome: string;
        sigla: string;
        valorUnitario: number;
        quantidadePedida: number;
        // Soma do recebido nas confirmações de recebimento das unidades.
        quantidadeEntregue: number;
        totalUnidades: number;
        subtotal: number;
      }
    >();

    for (const item of pedido.itens) {
      const key = item.itemContrato.id;
      const entregue = item.quantidadeEntregue ?? 0;
      const atual = mapa.get(key);
      if (atual) {
        atual.quantidadePedida += item.quantidade;
        atual.quantidadeEntregue += entregue;
        atual.totalUnidades += 1;
        atual.subtotal += item.quantidade * item.itemContrato.valorUnitario;
      } else {
        mapa.set(key, {
          id: key,
          nome: item.itemContrato.nome,
          sigla: item.itemContrato.unidadeMedida.sigla,
          valorUnitario: item.itemContrato.valorUnitario,
          quantidadePedida: item.quantidade,
          quantidadeEntregue: entregue,
          totalUnidades: 1,
          subtotal: item.quantidade * item.itemContrato.valorUnitario,
        });
      }
    }

    return Array.from(mapa.values()).sort((a, b) =>
      a.nome.localeCompare(b.nome, "pt-BR")
    );
  }, [pedido]);

  // Itens agrupados por unidade educacional, com os recibos de cada unidade.
  const unidadesDoPedido = useMemo(() => {
    if (!pedido) return [];
    const mapa = new Map<
      string,
      {
        unidade: Pedido["itens"][number]["unidadeEducacional"];
        itens: Pedido["itens"];
        subtotal: number;
        recibos: NonNullable<Pedido["recibos"]>;
      }
    >();
    for (const item of pedido.itens) {
      const id = item.unidadeEducacional.id;
      let grupo = mapa.get(id);
      if (!grupo) {
        grupo = {
          unidade: item.unidadeEducacional,
          itens: [],
          subtotal: 0,
          recibos: (pedido.recibos ?? []).filter(
            (r) => r.unidadeEducacionalId === id
          ),
        };
        mapa.set(id, grupo);
      }
      grupo.itens.push(item);
      grupo.subtotal += item.quantidade * item.itemContrato.valorUnitario;
    }
    return Array.from(mapa.values()).sort((a, b) =>
      a.unidade.nome.localeCompare(b.unidade.nome, "pt-BR")
    );
  }, [pedido]);

  // Busca por unidade (nome ou código) ou por produto; na busca por produto,
  // a unidade aparece só com os itens encontrados.
  const unidadesFiltradas = useMemo(() => {
    const termo = buscaItemOuEscola.trim().toLowerCase();
    if (!termo) return unidadesDoPedido;
    return unidadesDoPedido.flatMap((grupo) => {
      const { nome, codigo } = grupo.unidade;
      if (
        nome.toLowerCase().includes(termo) ||
        codigo.toLowerCase().includes(termo)
      ) {
        return [grupo];
      }
      const itens = grupo.itens.filter((i) =>
        i.itemContrato.nome.toLowerCase().includes(termo)
      );
      return itens.length > 0 ? [{ ...grupo, itens }] : [];
    });
  }, [unidadesDoPedido, buscaItemOuEscola]);

  const getStatusBadge = (status: string) => {
    const variants = {
      pendente: "secondary",
      confirmado: "default",
      entregue: "default",
      cancelado: "destructive",
    } as const;

    const labels = {
      pendente: "Pendente",
      confirmado: "Confirmado",
      entregue: "Entregue",
      cancelado: "Cancelado",
    };

    return (
      <Badge variant={variants[status as keyof typeof variants] || "secondary"}>
        {labels[status as keyof typeof labels] || status}
      </Badge>
    );
  };

  const handleGerarPDF = () => {
    if (!pedido) return;

    const printWindow = window.open("", "_blank");
    if (!printWindow) return;

    const formatarMoeda = (valor: number) =>
      valor.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

    const statusLabels: Record<string, string> = {
      pendente: "Pendente",
      confirmado: "Confirmado",
      entregue: "Entregue",
      cancelado: "Cancelado",
    };

    const linhasConsolidado = consolidadoPorProduto
      .map(
        (prod, idx) => `
          <tr>
            <td style="text-align: center;">${idx + 1}</td>
            <td>${prod.nome}</td>
            <td style="text-align: center;">${prod.totalUnidades}</td>
            <td style="text-align: right; font-weight: bold;">${prod.quantidadePedida.toLocaleString("pt-BR")} ${prod.sigla}</td>
            <td style="text-align: right;">${prod.quantidadeEntregue.toLocaleString("pt-BR")} ${prod.sigla}</td>
            <td style="text-align: right;">${formatarMoeda(prod.valorUnitario)}</td>
            <td style="text-align: right; font-weight: bold;">${formatarMoeda(prod.subtotal)}</td>
          </tr>
        `
      )
      .join("");

    const itensOrdenados = [...pedido.itens].sort((a, b) => {
      const cmpEscola = a.unidadeEducacional.nome.localeCompare(
        b.unidadeEducacional.nome,
        "pt-BR"
      );
      if (cmpEscola !== 0) return cmpEscola;
      return a.itemContrato.nome.localeCompare(b.itemContrato.nome, "pt-BR");
    });

    const linhasDistribuicao = itensOrdenados
      .map(
        (item) => `
          <tr>
            <td>${item.unidadeEducacional.nome} (${item.unidadeEducacional.codigo})</td>
            <td>${item.itemContrato.nome}</td>
            <td style="text-align: right;">${item.quantidade.toLocaleString("pt-BR")} ${item.itemContrato.unidadeMedida.sigla}</td>
            <td style="text-align: right;">${formatarMoeda(item.itemContrato.valorUnitario)}</td>
            <td style="text-align: right; font-weight: bold;">${formatarMoeda(item.quantidade * item.itemContrato.valorUnitario)}</td>
          </tr>
        `
      )
      .join("");

    printWindow.document.write(`
      <!DOCTYPE html>
      <html lang="pt-BR">
        <head>
          <meta charset="utf-8" />
          <title>Pedido ${pedido.numero}</title>
          <style>
            @page {
              size: A4 portrait;
              margin: 12mm;
            }
            * {
              box-sizing: border-box;
            }
            body {
              font-family: Arial, Helvetica, sans-serif;
              background-color: #ffffff !important;
              color: #000000 !important;
              margin: 0;
              padding: 16px;
              font-size: 11px;
              line-height: 1.4;
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
            }
            .page-container {
              max-width: 210mm;
              margin: 0 auto;
              background: #ffffff;
              color: #000000;
            }
            .header {
              text-align: center;
              border-bottom: 2px solid #000000;
              padding-bottom: 10px;
              margin-bottom: 14px;
            }
            .header h1 {
              font-size: 18px;
              margin: 0 0 4px 0;
              text-transform: uppercase;
            }
            .header p {
              margin: 2px 0;
              font-size: 12px;
              color: #333333;
            }
            .info-grid {
              display: grid;
              grid-template-columns: 1fr 1fr;
              gap: 12px;
              margin-bottom: 16px;
            }
            .info-box {
              border: 1px solid #cccccc;
              border-radius: 4px;
              padding: 10px;
              background: #ffffff;
            }
            .info-box h3 {
              margin: 0 0 8px 0;
              font-size: 12px;
              border-bottom: 1px solid #eeeeee;
              padding-bottom: 4px;
              text-transform: uppercase;
            }
            .info-row {
              display: flex;
              justify-content: space-between;
              margin-bottom: 4px;
            }
            .info-label {
              color: #444444;
              font-weight: 600;
            }
            h2.section-title {
              font-size: 13px;
              text-transform: uppercase;
              margin: 16px 0 8px 0;
              padding-bottom: 4px;
              border-bottom: 1px solid #000000;
            }
            table {
              width: 100%;
              border-collapse: collapse;
              margin-bottom: 16px;
              background: #ffffff;
              color: #000000;
            }
            th, td {
              border: 1px solid #cccccc;
              padding: 6px 8px;
              font-size: 10.5px;
            }
            th {
              background-color: #f3f4f6 !important;
              color: #000000 !important;
              font-weight: bold;
              text-align: left;
            }
            tr {
              page-break-inside: avoid;
            }
            .total-bar {
              display: flex;
              justify-content: space-between;
              align-items: center;
              padding: 10px 12px;
              border: 2px solid #000000;
              background-color: #f9fafb !important;
              font-size: 14px;
              font-weight: bold;
              margin-top: 8px;
              margin-bottom: 16px;
            }
            .footer {
              margin-top: 28px;
              padding-top: 12px;
              border-top: 1px solid #cccccc;
              display: flex;
              justify-content: space-between;
              font-size: 10px;
              color: #444444;
            }
          </style>
        </head>
        <body>
          <div class="page-container">
            <div class="header">
              <h1>Relatório de Pedido de Compra</h1>
              <p><strong>Pedido Nº:</strong> ${pedido.numero}</p>
              <p>Emitido em ${new Date().toLocaleDateString("pt-BR")} às ${new Date().toLocaleTimeString("pt-BR")}</p>
            </div>

            <div class="info-grid">
              <div class="info-box">
                <h3>Dados do Pedido</h3>
                <div class="info-row">
                  <span class="info-label">Número:</span>
                  <span>${pedido.numero}</span>
                </div>
                <div class="info-row">
                  <span class="info-label">Status:</span>
                  <span>${statusLabels[pedido.status] || pedido.status}</span>
                </div>
                <div class="info-row">
                  <span class="info-label">Data do Pedido:</span>
                  <span>${new Date(pedido.dataPedido).toLocaleDateString("pt-BR")}</span>
                </div>
                <div class="info-row">
                  <span class="info-label">Entrega Prevista:</span>
                  <span>${new Date(pedido.dataEntregaPrevista).toLocaleDateString("pt-BR")}</span>
                </div>
              </div>

              <div class="info-box">
                <h3>Contrato e Fornecedor</h3>
                <div class="info-row">
                  <span class="info-label">Contrato:</span>
                  <span>${pedido.contrato.numero}</span>
                </div>
                ${
                  pedido.empenho
                    ? `<div class="info-row">
                  <span class="info-label">Empenho:</span>
                  <span>${pedido.empenho.numero} (${
                    pedido.empenho.tipoUnidade === "creche" ? "Creches" : "Escolas"
                  })</span>
                </div>`
                    : ""
                }
                <div class="info-row">
                  <span class="info-label">Fornecedor:</span>
                  <span>${pedido.contrato.fornecedor.nome}</span>
                </div>
                <div class="info-row">
                  <span class="info-label">CNPJ:</span>
                  <span>${pedido.contrato.fornecedor.cnpj}</span>
                </div>
                <div class="info-row">
                  <span class="info-label">Total de Lançamentos:</span>
                  <span>${pedido.itens.length.toLocaleString("pt-BR")} entregas (${consolidadoPorProduto.length} produtos)</span>
                </div>
              </div>
            </div>

            <h2 class="section-title">1. Consolidado por Produto</h2>
            <table>
              <thead>
                <tr>
                  <th style="width: 40px; text-align: center;">#</th>
                  <th>Produto</th>
                  <th style="width: 100px; text-align: center;">Unidades Atendidas</th>
                  <th style="width: 110px; text-align: right;">Qtd. Pedida</th>
                  <th style="width: 110px; text-align: right;">Qtd. Entregue</th>
                  <th style="width: 100px; text-align: right;">Valor Unit.</th>
                  <th style="width: 120px; text-align: right;">Subtotal</th>
                </tr>
              </thead>
              <tbody>
                ${linhasConsolidado}
              </tbody>
            </table>

            <div class="total-bar">
              <span>VALOR TOTAL DO PEDIDO:</span>
              <span>${formatarMoeda(pedido.valorTotal)}</span>
            </div>

            <h2 class="section-title">2. Distribuição por Unidade Educacional (${pedido.itens.length} registros)</h2>
            <table>
              <thead>
                <tr>
                  <th>Unidade Educacional</th>
                  <th>Produto</th>
                  <th style="width: 100px; text-align: right;">Quantidade</th>
                  <th style="width: 95px; text-align: right;">Valor Unit.</th>
                  <th style="width: 110px; text-align: right;">Subtotal</th>
                </tr>
              </thead>
              <tbody>
                ${linhasDistribuicao}
              </tbody>
            </table>

            <div class="footer">
              <span>Documento gerado pelo sistema de Gestão de Merenda Escolar</span>
              <span>Pedido ${pedido.numero}</span>
            </div>
          </div>
        </body>
      </html>
    `);

    printWindow.document.close();
    printWindow.focus();
    setTimeout(() => {
      printWindow.print();
    }, 300);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <Eye className="h-3 w-3 mr-1" />
          Ver
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-5xl max-h-[90vh] flex flex-col overflow-hidden">
        <DialogHeader className="shrink-0">
          <DialogTitle className="flex items-center gap-2">
            <FileText className="h-5 w-5" />
            Detalhes do Pedido {pedido?.numero}
          </DialogTitle>
          <DialogDescription>
            Visualize o consolidado por produto e a distribuição por unidade
            educacional
          </DialogDescription>
        </DialogHeader>

        {isLoading ? (
          <div className="flex justify-center p-20">
            <Loader2 className="h-8 w-8 animate-spin" />
          </div>
        ) : pedido ? (
          <>
            <div className="flex-1 min-h-0 flex flex-col gap-4 overflow-hidden">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 shrink-0">
                <Card>
                  <CardHeader className="py-3 px-4">
                    <CardTitle className="flex items-center gap-2 text-base">
                      <Package className="h-4 w-4" />
                      Informações do Pedido
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="py-2 px-4 space-y-1.5 text-sm">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Número:</span>
                      <span className="font-mono font-medium">{pedido.numero}</span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-muted-foreground">Status:</span>
                      {getStatusBadge(pedido.status)}
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">
                        Data do Pedido:
                      </span>
                      <span>
                        {new Date(pedido.dataPedido).toLocaleDateString("pt-BR")}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">
                        Entrega Prevista:
                      </span>
                      <span>
                        {new Date(pedido.dataEntregaPrevista).toLocaleDateString(
                          "pt-BR"
                        )}
                      </span>
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="py-3 px-4">
                    <CardTitle className="flex items-center gap-2 text-base">
                      <User className="h-4 w-4" />
                      Contrato e Fornecedor
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="py-2 px-4 space-y-1.5 text-sm">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Contrato:</span>
                      <span className="font-mono">{pedido.contrato.numero}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Empenho:</span>
                      <span className="font-mono">
                        {pedido.empenho
                          ? `${pedido.empenho.numero} · ${
                              pedido.empenho.tipoUnidade === "creche"
                                ? "Creches"
                                : "Escolas"
                            }${pedido.empenho.status === "anulado" ? " (anulado)" : ""}`
                          : "Sem empenho (pedido anterior)"}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Fornecedor:</span>
                      <span className="font-medium truncate max-w-[240px]">
                        {pedido.contrato.fornecedor.nome}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">CNPJ:</span>
                      <span className="font-mono text-xs">
                        {pedido.contrato.fornecedor.cnpj}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">
                        Total de Lançamentos:
                      </span>
                      <span className="font-medium">
                        {pedido.itens.length.toLocaleString("pt-BR")} entregas (
                        {consolidadoPorProduto.length} produtos)
                      </span>
                    </div>
                  </CardContent>
                </Card>
              </div>

              <Tabs
                defaultValue="consolidado"
                className="flex-1 min-h-0 flex flex-col overflow-hidden"
              >
                <TabsList className="grid w-full grid-cols-2 shrink-0">
                  <TabsTrigger value="consolidado">
                    <Layers className="h-4 w-4 mr-2" />
                    Consolidado por Produto ({consolidadoPorProduto.length})
                  </TabsTrigger>
                  <TabsTrigger value="unidades">
                    <Building2 className="h-4 w-4 mr-2" />
                    Distribuição por Unidade ({unidadesDoPedido.length})
                  </TabsTrigger>
                </TabsList>

                <TabsContent
                  value="consolidado"
                  className="mt-3 flex-1 min-h-0 overflow-hidden data-[state=active]:flex data-[state=active]:flex-col"
                >
                  <Card className="flex-1 min-h-0 flex flex-col overflow-hidden">
                    <CardContent className="p-0 flex-1 min-h-0 overflow-y-auto">
                      <Table>
                        <TableHeader className="sticky top-0 bg-card z-10">
                          <TableRow>
                            <TableHead>Produto</TableHead>
                            <TableHead className="text-right">
                              Unidades Atendidas
                            </TableHead>
                            <TableHead className="text-right">
                              Qtd. Pedida
                            </TableHead>
                            <TableHead className="text-right">
                              Qtd. Entregue
                            </TableHead>
                            <TableHead className="text-right">
                              Valor Unitário
                            </TableHead>
                            <TableHead className="text-right">Subtotal</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {consolidadoPorProduto.map((prod) => (
                            <TableRow key={prod.id}>
                              <TableCell className="font-medium">
                                {prod.nome}
                              </TableCell>
                              <TableCell className="text-right font-mono">
                                {prod.totalUnidades}
                              </TableCell>
                              <TableCell className="text-right font-bold font-mono">
                                {prod.quantidadePedida.toLocaleString("pt-BR")}{" "}
                                <span className="text-xs font-normal text-muted-foreground">
                                  {prod.sigla}
                                </span>
                              </TableCell>
                              <TableCell
                                className={`text-right font-mono ${
                                  prod.quantidadeEntregue + 1e-9 < prod.quantidadePedida
                                    ? "text-muted-foreground"
                                    : "text-green-600 font-semibold"
                                }`}
                              >
                                {prod.quantidadeEntregue.toLocaleString("pt-BR")}{" "}
                                <span className="text-xs font-normal text-muted-foreground">
                                  {prod.sigla}
                                </span>
                              </TableCell>
                              <TableCell className="text-right">
                                {prod.valorUnitario.toLocaleString("pt-BR", {
                                  style: "currency",
                                  currency: "BRL",
                                })}
                              </TableCell>
                              <TableCell className="text-right font-semibold">
                                {prod.subtotal.toLocaleString("pt-BR", {
                                  style: "currency",
                                  currency: "BRL",
                                })}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </CardContent>
                  </Card>
                </TabsContent>

                <TabsContent
                  value="unidades"
                  className="mt-3 flex-1 min-h-0 overflow-hidden data-[state=active]:flex data-[state=active]:flex-col"
                >
                  <Card className="flex-1 min-h-0 flex flex-col overflow-hidden">
                    <CardHeader className="py-3 px-4 shrink-0 border-b">
                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                        <CardTitle className="flex items-center gap-2 text-base">
                          <Package className="h-4 w-4" />
                          Itens por Unidade ({unidadesDoPedido.length} unidades)
                        </CardTitle>
                        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
                          <div className="relative w-full sm:w-64">
                            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                            <Input
                              placeholder="Buscar por unidade ou produto..."
                              value={buscaItemOuEscola}
                              onChange={(e) => setBuscaItemOuEscola(e.target.value)}
                              className="pl-9 h-8"
                            />
                          </div>
                          {(pedido.recibos?.length ?? 0) > 0 ? (
                            <Badge variant="outline" className="h-8 shrink-0 justify-center">
                              {pedido.recibos!.length} recibos gerados
                            </Badge>
                          ) : (
                            hasPermission("recibos", "create") &&
                            (pedido.status === "pendente" ||
                              pedido.status === "confirmado") && (
                              <GerarRecibosPedidoDialog
                                pedidoId={pedido.id}
                                numeroPedido={pedido.numero}
                                dataEntregaPrevista={pedido.dataEntregaPrevista}
                                totalUnidades={unidadesDoPedido.length}
                                onSuccess={() => {
                                  carregarPedido(true);
                                  setAlterado(true);
                                }}
                              />
                            )
                          )}
                        </div>
                      </div>
                    </CardHeader>
                    <CardContent className="p-3 flex-1 min-h-0 overflow-y-auto space-y-2">
                      {unidadesFiltradas.map((grupo) => {
                        const recibo = grupo.recibos[grupo.recibos.length - 1];
                        return (
                          <Collapsible
                            key={grupo.unidade.id}
                            className="rounded-lg border bg-card"
                          >
                            <CollapsibleTrigger className="group flex w-full items-center gap-3 rounded-lg p-3 text-left hover:bg-muted/50">
                              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
                              <Building2 className="h-4 w-4 shrink-0 text-muted-foreground" />
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-sm font-medium">
                                  {grupo.unidade.nome}
                                </p>
                                <p className="text-xs text-muted-foreground">
                                  {grupo.unidade.codigo} · {grupo.itens.length}{" "}
                                  {grupo.itens.length === 1 ? "item" : "itens"}
                                </p>
                              </div>
                              {recibo && (
                                <Badge
                                  variant={
                                    recibo.status === "pendente" ? "secondary" : "default"
                                  }
                                  className="hidden shrink-0 sm:inline-flex"
                                >
                                  Recibo: {rotuloStatusRecibo(recibo.status)}
                                </Badge>
                              )}
                              <span className="shrink-0 text-sm font-bold">
                                {grupo.subtotal.toLocaleString("pt-BR", {
                                  style: "currency",
                                  currency: "BRL",
                                })}
                              </span>
                            </CollapsibleTrigger>
                            <CollapsibleContent>
                              <div className="border-t px-3 pb-2">
                                <Table>
                                  <TableHeader>
                                    <TableRow>
                                      <TableHead>Produto</TableHead>
                                      <TableHead className="text-right">
                                        Qtd. Pedida
                                      </TableHead>
                                      <TableHead className="text-right">
                                        Qtd. Entregue
                                      </TableHead>
                                      <TableHead className="text-right">
                                        Subtotal
                                      </TableHead>
                                    </TableRow>
                                  </TableHeader>
                                  <TableBody>
                                    {grupo.itens.map((item) => (
                                      <TableRow key={item.id}>
                                        <TableCell className="font-medium">
                                          {item.itemContrato.nome}
                                        </TableCell>
                                        <TableCell className="text-right">
                                          {item.quantidade.toLocaleString("pt-BR")}{" "}
                                          {item.itemContrato.unidadeMedida.sigla}
                                        </TableCell>
                                        <TableCell className="text-right">
                                          {(item.quantidadeEntregue ?? 0).toLocaleString(
                                            "pt-BR"
                                          )}{" "}
                                          {item.itemContrato.unidadeMedida.sigla}
                                        </TableCell>
                                        <TableCell className="text-right">
                                          {(
                                            item.quantidade *
                                            item.itemContrato.valorUnitario
                                          ).toLocaleString("pt-BR", {
                                            style: "currency",
                                            currency: "BRL",
                                          })}
                                        </TableCell>
                                      </TableRow>
                                    ))}
                                  </TableBody>
                                </Table>
                                {grupo.recibos.length > 0 && (
                                  <p className="pt-2 text-xs text-muted-foreground">
                                    Recibos:{" "}
                                    {grupo.recibos
                                      .map(
                                        (r) =>
                                          `${r.numero} (${rotuloStatusRecibo(r.status)})`
                                      )
                                      .join(" · ")}
                                  </p>
                                )}
                              </div>
                            </CollapsibleContent>
                          </Collapsible>
                        );
                      })}
                      {unidadesFiltradas.length === 0 && (
                        <p className="text-sm text-center text-muted-foreground py-6">
                          Nenhuma unidade ou produto encontrado.
                        </p>
                      )}
                    </CardContent>
                  </Card>
                </TabsContent>
              </Tabs>
            </div>

            <DialogFooter className="shrink-0 pt-3 border-t flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="text-sm text-muted-foreground font-medium">
                  Total Geral do Pedido:
                </span>
                <span className="text-xl font-bold text-primary">
                  {pedido.valorTotal.toLocaleString("pt-BR", {
                    style: "currency",
                    currency: "BRL",
                  })}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Button variant="default" onClick={handleGerarPDF}>
                  <Printer className="h-4 w-4 mr-2" />
                  Gerar PDF do Pedido
                </Button>
                <Button variant="outline" onClick={() => handleOpenChange(false)}>
                  Fechar
                </Button>
              </div>
            </DialogFooter>
          </>
        ) : (
          <p>Não foi possível carregar os dados.</p>
        )}
      </DialogContent>
    </Dialog>
  );
}
