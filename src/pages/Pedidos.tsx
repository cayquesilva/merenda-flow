import { useState, useEffect } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Search,
  ShoppingCart,
  Calendar,
  DollarSign,
  Package,
  Loader2,
  Download,
} from "lucide-react";
import { NovoPedidoDialog } from "@/components/pedidos/NovoPedidoDialog";
import { PedidoDetailDialog } from "@/components/pedidos/PedidoDetailDialog";
import {
  ImportPedidoDialog,
  DadosFormularioAlimentado,
} from "@/components/pedidos/ImportPedidoDialog";
import { TablePagination } from "@/components/ui/table-pagination";
import { useToast } from "@/hooks/use-toast";
// COMENTÁRIO: O tipo 'Pedido' global pode ser removido se não for mais usado aqui.

// ALTERAÇÃO: Criamos um tipo específico que corresponde exatamente ao que a nossa API de listagem retorna.
// Isto resolve o erro de tipagem.
interface PedidoDaLista {
  id: string;
  numero: string;
  dataPedido: string;
  dataEntregaPrevista: string;
  status: string;
  valorTotal: number;
  contrato: {
    fornecedor: {
      nome: string;
    };
  };
  empenho?: { numero: string; tipoUnidade: "creche" | "escola" } | null;
  _count: {
    itens: number;
  };
}

// COMENTÁRIO: Hook para "debouncing", que evita chamadas excessivas à API ao digitar na busca.
function useDebounce(value: string, delay: number) {
  const [debouncedValue, setDebouncedValue] = useState(value);
  useEffect(() => {
    const handler = setTimeout(() => setDebouncedValue(value), delay);
    return () => clearTimeout(handler);
  }, [value, delay]);
  return debouncedValue;
}

export default function Pedidos() {
  const { hasPermission } = useAuth();
  const podeCriar = hasPermission("pedidos", "create");
  const [busca, setBusca] = useState("");
  const debouncedBusca = useDebounce(busca, 300);
  const [statusFilter, setStatusFilter] = useState<string>("todos");
  const [refreshKey, setRefreshKey] = useState(0);

  // ALTERAÇÃO: O estado agora usa o nosso novo tipo 'PedidoDaLista'.
  const [pedidos, setPedidos] = useState<PedidoDaLista[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isExporting, setIsExporting] = useState(false);
  const [paginaAtual, setPaginaAtual] = useState(1);
  const [itensPorPagina, setItensPorPagina] = useState(10);
  const [dadosImportadosFormulario, setDadosImportadosFormulario] =
    useState<DadosFormularioAlimentado | null>(null);
  const [stats, setStats] = useState({
    total: 0,
    pendentes: 0,
    entregues: 0,
    valorTotal: 0,
  });

  const { toast } = useToast();
  const handleSuccess = () => setRefreshKey((prev) => prev + 1);

  const handleExportarPlanilha = async () => {
    setIsExporting(true);
    try {
      const response = await fetch(
        `${
          import.meta.env.VITE_API_URL || "http://localhost:3001"
        }/api/pedidos/exportar-dados`
      );
      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.error || "Não foi possível exportar os pedidos.");
      }

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "pedidos_exportados.xlsx";
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);

      toast({
        title: "Planilha exportada!",
        description: "O download dos pedidos em .xlsx foi iniciado.",
      });
    } catch (error) {
      toast({
        title: "Erro ao exportar",
        description:
          error instanceof Error ? error.message : "Erro desconhecido",
        variant: "destructive",
      });
    } finally {
      setIsExporting(false);
    }
  };

  // COMENTÁRIO: Efeito que busca os pedidos e as estatísticas da API.
  useEffect(() => {
    const fetchPedidosEStats = async () => {
      setIsLoading(true);
      try {
        const [pedidosRes, statsRes] = await Promise.all([
          fetch(
            `${
              import.meta.env.VITE_API_URL || "http://localhost:3001"
            }/api/pedidos?q=${debouncedBusca}&status=${statusFilter}`
          ),
          fetch(
            `${
              import.meta.env.VITE_API_URL || "http://localhost:3001"
            }/api/pedidos/stats`
          ),
        ]);
        if (!pedidosRes.ok || !statsRes.ok)
          throw new Error("Falha ao buscar dados dos pedidos.");

        setPedidos(await pedidosRes.json());
        setStats(await statsRes.json());
      } catch (error) {
        console.error("Erro:", error);
      } finally {
        setIsLoading(false);
      }
    };
    fetchPedidosEStats();
  }, [debouncedBusca, statusFilter, refreshKey]);

  useEffect(() => {
    setPaginaAtual(1);
  }, [debouncedBusca, statusFilter]);

  const pedidosPaginados = pedidos.slice(
    (paginaAtual - 1) * itensPorPagina,
    paginaAtual * itensPorPagina
  );

  // COMENTÁRIO: Função de ajuda para renderizar o badge de status.
  const getStatusBadge = (status: string) => {
    const variants = {
      pendente: "warning",
      confirmado: "info",
      entregue: "success",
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

  return (
    <div className="space-y-6">
      <div className="flex flex-col items-start gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <h2 className="text-3xl font-bold tracking-tight text-primary">
            Pedidos
          </h2>
          <p className="text-muted-foreground">
            Gerencie as solicitações de entrega de merenda
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            onClick={handleExportarPlanilha}
            disabled={isExporting || pedidos.length === 0}
          >
            {isExporting ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <Download className="mr-2 h-4 w-4" />
            )}
            Exportar Planilha
          </Button>
          {podeCriar && (
            <>
              <ImportPedidoDialog
                onSuccess={handleSuccess}
                onOpenInForm={(dados) => setDadosImportadosFormulario(dados)}
              />
              <NovoPedidoDialog
                onSuccess={handleSuccess}
                dadosImportados={dadosImportadosFormulario}
                onClearDadosImportados={() => setDadosImportadosFormulario(null)}
              />
            </>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        {/* Cards de Estatísticas */}
        <Card>
          <CardContent className="p-6">
            <div className="flex items-center gap-4">
              <div className="p-2 bg-primary/10 rounded-lg">
                <ShoppingCart className="h-6 w-6 text-primary" />
              </div>
              <div>
                <p className="text-sm font-medium text-muted-foreground">
                  Total de Pedidos
                </p>
                <p className="text-2xl font-bold">{stats.total}</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-6">
            <div className="flex items-center gap-4">
              <div className="p-2 bg-success/10 rounded-lg">
                <Package className="h-6 w-6 text-success" />
              </div>
              <div>
                <p className="text-sm font-medium text-muted-foreground">
                  Entregues
                </p>
                <p className="text-2xl font-bold">{stats.entregues}</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-6">
            <div className="flex items-center gap-4">
              <div className="p-2 bg-warning/10 rounded-lg">
                <Calendar className="h-6 w-6 text-warning" />
              </div>
              <div>
                <p className="text-sm font-medium text-muted-foreground">
                  Pendentes
                </p>
                <p className="text-2xl font-bold">{stats.pendentes}</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-6">
            <div className="flex items-center gap-4">
              <div className="p-2 bg-primary/10 rounded-lg">
                <DollarSign className="h-6 w-6 text-primary" />
              </div>
              <div>
                <p className="text-sm font-medium text-muted-foreground">
                  Valor Total
                </p>
                <p className="text-2xl font-bold">
                  {stats.valorTotal.toLocaleString("pt-BR", {
                    style: "currency",
                    currency: "BRL",
                  })}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardContent className="p-6">
          <div className="flex flex-col md:flex-row gap-4">
            <div className="flex-1">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Buscar por número do pedido ou fornecedor..."
                  value={busca}
                  onChange={(e) => setBusca(e.target.value)}
                  className="pl-10"
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant={statusFilter === "todos" ? "default" : "outline"}
                size="sm"
                onClick={() => setStatusFilter("todos")}
              >
                Todos
              </Button>
              <Button
                variant={statusFilter === "pendente" ? "default" : "outline"}
                size="sm"
                onClick={() => setStatusFilter("pendente")}
              >
                Pendentes
              </Button>
              <Button
                variant={statusFilter === "entregue" ? "default" : "outline"}
                size="sm"
                onClick={() => setStatusFilter("entregue")}
              >
                Entregues
              </Button>
              <Button
                variant={statusFilter === "cancelado" ? "default" : "outline"}
                size="sm"
                onClick={() => setStatusFilter("cancelado")}
              >
                Cancelados
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Lista de Pedidos</CardTitle>
          <CardDescription>
            Visualize e gerencie todos os pedidos de merenda
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="text-center py-8">
              <Loader2 className="h-12 w-12 text-muted-foreground mx-auto animate-spin" />
            </div>
          ) : pedidos.length === 0 ? (
            <div className="text-center py-8">
              <ShoppingCart className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
              <h3 className="text-lg font-medium">Nenhum pedido encontrado</h3>
              <p className="text-muted-foreground">
                {busca || statusFilter !== "todos"
                  ? "Tente ajustar os filtros"
                  : "Comece criando seu primeiro pedido"}
              </p>
            </div>
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Número</TableHead>
                    <TableHead>Fornecedor</TableHead>
                    <TableHead>Data do Pedido</TableHead>
                    <TableHead>Entrega Prevista</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Valor Total</TableHead>
                    <TableHead>Itens</TableHead>
                    <TableHead className="text-center">Ações</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pedidosPaginados.map((pedido) => (
                    <TableRow key={pedido.id}>
                      <TableCell className="font-mono">
                        {pedido.numero}
                      </TableCell>
                      {/* ALTERAÇÃO: Removido o 'as any'. Agora é seguro aceder diretamente. */}
                      <TableCell>
                        <div>{pedido.contrato.fornecedor.nome}</div>
                        {pedido.empenho && (
                          <div className="text-xs text-muted-foreground">
                            Empenho {pedido.empenho.numero} ·{" "}
                            {pedido.empenho.tipoUnidade === "creche"
                              ? "Creches"
                              : "Escolas"}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        {new Date(pedido.dataPedido).toLocaleDateString(
                          "pt-BR"
                        )}
                      </TableCell>
                      <TableCell>
                        {new Date(
                          pedido.dataEntregaPrevista
                        ).toLocaleDateString("pt-BR")}
                      </TableCell>
                      <TableCell>{getStatusBadge(pedido.status)}</TableCell>
                      <TableCell className="font-medium">
                        {pedido.valorTotal.toLocaleString("pt-BR", {
                          style: "currency",
                          currency: "BRL",
                        })}
                      </TableCell>
                      {/* ALTERAÇÃO: Removido o 'as any'. Agora é seguro aceder diretamente. */}
                      <TableCell>
                        <Badge variant="outline">
                          {pedido._count.itens}{" "}
                          {pedido._count.itens === 1 ? "item" : "itens"}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-center gap-2">
                          <PedidoDetailDialog
                            pedidoId={pedido.id}
                            onPedidoAtualizado={handleSuccess}
                          />
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <TablePagination
                currentPage={paginaAtual}
                totalItems={pedidos.length}
                pageSize={itensPorPagina}
                onPageChange={setPaginaAtual}
                onPageSizeChange={setItensPorPagina}
                itemLabel="pedidos"
              />
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
