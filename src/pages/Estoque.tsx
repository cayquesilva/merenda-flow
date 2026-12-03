import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Search,
  Package,
  AlertTriangle,
  TrendingUp,
  Building2,
  Plus,
  Minus,
  Edit,
  History,
  BarChart3,
  Loader2,
  QrCode,
  XCircle,
  Truck,
  Trash2,
  Camera,
  X,
  CameraOff,
} from "lucide-react";
import {
  Contrato,
  Fornecedor,
  ItemContrato,
  UnidadeMedida,
  UnidadeEducacional,
  Recibo as BaseRecibo,
} from "@/types";
import { useToast } from "@/hooks/use-toast";
import { apiService } from "@/services/api";
import { useAuth } from "@/contexts/AuthContext";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { TablePagination } from "@/components/ui/table-pagination";
import { Combobox } from "@/components/ui/combobox";

interface EstoqueDetalhado {
  id: string;
  itemContratoId: string;
  unidadeEducacionalId: string;
  quantidadeAtual: number;
  quantidadeMinima: number;
  ultimaAtualizacao: string;
  createdAt: string;
  updatedAt: string;
  tipoEstoque: "creche" | "escola";
  itemContrato: ItemContrato & {
    unidadeMedida: UnidadeMedida;
    contrato: Contrato & {
      fornecedor: Fornecedor;
    };
  };
  unidadeEducacional: UnidadeEducacional;
}

interface UnidadeComTipoEstoque extends UnidadeEducacional {
  tipoEstoque: "creche" | "escola";
}

interface MovimentacaoEstoqueDetalhada {
  id: string;
  estoqueId: string;
  dataMovimentacao: string;
  tipo: "entrada" | "saida" | "ajuste" | "remanejamento" | "descarte";
  quantidade: number;
  quantidadeAnterior: number;
  quantidadeNova: number;
  motivo: string;
  responsavel: string;
  reciboId: string | null;
  createdAt: string;
  updatedAt: string;
  unidadeDestino?: UnidadeEducacional | null;
  fotoDescarte?: {
    url: string | null;
  } | null;

  estoque: {
    id: string;
    itemContrato: ItemContrato & {
      unidadeMedida: UnidadeMedida;
    };
    unidadeEducacional: UnidadeEducacional;
  };
  recibo: {
    numero: string;
  } | null;
}

function useDebounce(value: string, delay: number) {
  const [debouncedValue, setDebouncedValue] = useState(value);
  useEffect(() => {
    const handler = setTimeout(() => setDebouncedValue(value), delay);
    return () => clearTimeout(handler);
  }, [value, delay]);
  return debouncedValue;
}

interface MovimentacaoDialogProps {
  estoque: EstoqueDetalhado | null;
  onSuccess: () => void;
  unidades: UnidadeEducacional[];
  disabled?: boolean;
  // Só a opção de saída (comissão de recebimento).
  somenteSaida?: boolean;
}

function MovimentacaoDialog({
  estoque,
  onSuccess,
  unidades,
  disabled = false,
  somenteSaida = false,
}: MovimentacaoDialogProps) {
  const [open, setOpen] = useState(false);
  const [formData, setFormData] = useState({
    tipo: "saida" as
      | "entrada"
      | "saida"
      | "ajuste"
      | "remanejamento"
      | "descarte",
    quantidade: "",
    motivo: "",
    responsavel: "",
    unidadeDestinoId: "",
    fotoDescarte: null as string | null,
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handlePhotoUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onloadend = () => {
        setFormData((prev) => ({
          ...prev,
          fotoDescarte: reader.result as string,
        }));
      };
      reader.readAsDataURL(file);
    }
  };

  const handleSubmit = async () => {
    if (
      !estoque ||
      !formData.quantidade ||
      !formData.motivo ||
      !formData.responsavel ||
      !formData.tipo
    ) {
      toast({
        title: "Erro",
        description: "Preencha todos os campos obrigatórios",
        variant: "destructive",
      });
      return;
    }

    if (formData.tipo === "remanejamento" && !formData.unidadeDestinoId) {
      toast({
        title: "Erro",
        description: "Selecione a unidade de destino para remanejamento.",
        variant: "destructive",
      });
      return;
    }

    if (formData.tipo === "descarte" && !formData.fotoDescarte) {
      toast({
        title: "Erro",
        description: "Anexe uma foto para comprovar o descarte.",
        variant: "destructive",
      });
      return;
    }

    const quantidade = Number(formData.quantidade);
    if (quantidade <= 0) {
      toast({
        title: "Erro",
        description: "A quantidade deve ser maior que zero",
        variant: "destructive",
      });
      return;
    }

    if (
      (formData.tipo === "saida" ||
        formData.tipo === "remanejamento" ||
        formData.tipo === "descarte") &&
      quantidade > estoque.quantidadeAtual
    ) {
      toast({
        title: "Erro",
        description: "Quantidade insuficiente em estoque",
        variant: "destructive",
      });
      return;
    }

    setIsSubmitting(true);
    try {
      const payload = {
        estoqueId: estoque.id,
        ...formData,
        quantidade: Number(formData.quantidade),
        unidadeDestinoId:
          formData.tipo === "remanejamento"
            ? formData.unidadeDestinoId
            : undefined,
        fotoDescarte:
          formData.tipo === "descarte" ? formData.fotoDescarte : null,
      };

      await apiService.createMovimentacaoEstoque(payload);

      toast({
        title: "Sucesso!",
        description: "Movimentação registrada com sucesso",
      });

      setOpen(false);
      setFormData({
        tipo: "saida" as
          | "entrada"
          | "saida"
          | "ajuste"
          | "remanejamento"
          | "descarte",
        quantidade: "",
        motivo: "",
        responsavel: "",
        unidadeDestinoId: "",
        fotoDescarte: null,
      });
      onSuccess();
    } catch (error) {
      toast({
        title: "Erro",
        description:
          error instanceof Error ? error.message : "Erro desconhecido",
        variant: "destructive",
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  useEffect(() => {
    if (formData.tipo === "remanejamento" && formData.unidadeDestinoId) {
      const unidadeDestino = unidades.find(
        (u) => u.id === formData.unidadeDestinoId
      );

      if (unidadeDestino) {
        setFormData((prev) => ({
          ...prev,
          motivo: `Remanejado para: ${unidadeDestino.nome}`,
        }));
      }
    }
  }, [formData.tipo, formData.unidadeDestinoId, unidades]);

  const BotaoMovimentar = (
    <Button variant="outline" size="sm" disabled={disabled}>
      <Edit className="h-3 w-3 mr-1" />
      Movimentar
    </Button>
  );

  if (disabled) {
    return (
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <span tabIndex={0} className="cursor-not-allowed">
              {BotaoMovimentar}
            </span>
          </TooltipTrigger>
          <TooltipContent>
            <p>Você não tem permissão para movimentar o estoque.</p>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <Edit className="h-3 w-3 mr-1" />
          Movimentar
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-popover-foreground">
            Registrar Movimentação
          </DialogTitle>
          <DialogDescription>
            {estoque &&
              `${estoque.itemContrato.nome} - ${estoque.unidadeEducacional.nome} (${estoque.tipoEstoque})`}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div>
            <Label htmlFor="tipo">Tipo de Movimentação *</Label>
            <Select
              value={formData.tipo}
              onValueChange={(
                value:
                  | "entrada"
                  | "saida"
                  | "ajuste"
                  | "remanejamento"
                  | "descarte"
              ) => setFormData({ ...formData, tipo: value })}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {/* A comissão de recebimento só registra saídas. */}
                {!somenteSaida && <SelectItem value="entrada">Entrada</SelectItem>}
                <SelectItem value="saida">Saída (Consumo)</SelectItem>
                {!somenteSaida && (
                  <>
                    <SelectItem value="remanejamento">Remanejamento</SelectItem>
                    <SelectItem value="descarte">Descarte</SelectItem>
                    <SelectItem value="ajuste">Ajuste</SelectItem>
                  </>
                )}
              </SelectContent>
            </Select>
          </div>
          {formData.tipo === "remanejamento" && (
            <div>
              <Label htmlFor="unidadeDestino">Unidade de Destino *</Label>
              <Combobox
                value={formData.unidadeDestinoId}
                onValueChange={(value) =>
                  setFormData({ ...formData, unidadeDestinoId: value })
                }
                disabled={isSubmitting}
                placeholder="Selecione a unidade de destino"
                options={unidades
                  .filter((u) => u.id !== estoque?.unidadeEducacionalId)
                  .map((unidade) => ({
                    value: unidade.id,
                    label: unidade.nome,
                  }))}
              />
            </div>
          )}

          <div>
            <Label htmlFor="quantidade">Quantidade *</Label>
            <Input
              id="quantidade"
              type="number"
              min="0"
              step="1"
              value={formData.quantidade}
              onChange={(e) =>
                setFormData({ ...formData, quantidade: e.target.value })
              }
              placeholder="0"
            />
            {estoque && (
              <p className="text-xs text-muted-foreground mt-1">
                Estoque atual: {estoque.quantidadeAtual}{" "}
                {estoque.itemContrato.unidadeMedida.sigla}
              </p>
            )}
          </div>

          <div>
            <Label htmlFor="responsavel">Responsável *</Label>
            <Input
              id="responsavel"
              value={formData.responsavel}
              onChange={(e) =>
                setFormData({ ...formData, responsavel: e.target.value })
              }
              placeholder="Nome do responsável"
            />
          </div>

          {formData.tipo !== "remanejamento" && (
            <div>
              <Label htmlFor="motivo">Motivo *</Label>
              <Textarea
                id="motivo"
                value={formData.motivo}
                onChange={(e) =>
                  setFormData({ ...formData, motivo: e.target.value })
                }
                placeholder="Descreva o motivo da movimentação"
                rows={3}
              />
            </div>
          )}
          {formData.tipo === "descarte" && (
            <div>
              <Label htmlFor="fotoDescarte">
                Anexar Foto do Descarte (Obrigatório)
              </Label>
              <Input
                id="fotoDescarte"
                type="file"
                accept="image/*"
                onChange={handlePhotoUpload}
                ref={fileInputRef}
              />
              {formData.fotoDescarte && (
                <div className="mt-4 relative group">
                  <img
                    src={formData.fotoDescarte}
                    alt="Foto do Descarte"
                    className="max-w-full h-auto rounded-lg border"
                  />
                  <Button
                    variant="destructive"
                    size="sm"
                    onClick={() => {
                      setFormData((prev) => ({ ...prev, fotoDescarte: null }));
                      if (fileInputRef.current) fileInputRef.current.value = "";
                    }}
                    className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 transition-opacity"
                  >
                    <XCircle className="h-4 w-4" />
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancelar
          </Button>
          <Button
            onClick={handleSubmit}
            disabled={
              isSubmitting ||
              (formData.tipo === "descarte" && !formData.fotoDescarte)
            }
          >
            {isSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Registrar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface QRCodeDialogProps {
  estoqueId: string;
  itemName: string;
  unidadeNome: string;
  tipoEstoque: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function QRCodeDialog({
  estoqueId,
  itemName,
  unidadeNome,
  tipoEstoque,
  open,
  onOpenChange,
}: QRCodeDialogProps) {
  const frontendBaseUrl = window.location.origin;
  const qrcodeDataUrl = `${frontendBaseUrl}/saida-estoque-qrcode/${estoqueId}`;
  const qrCodeImageUrl = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(
    qrcodeDataUrl
  )}`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md text-center">
        <DialogHeader>
          <DialogTitle className="text-popover-foreground">
            QR Code para Saída de Estoque
          </DialogTitle>
          <DialogDescription>
            Escaneie este QR Code para registrar a saída de itens.
            <br />
            <span className="font-bold text-primary">{itemName}</span> na
            unidade{" "}
            <span className="font-bold text-primary">{unidadeNome}</span>
            <Badge variant="secondary" className="ml-2">
              {tipoEstoque}
            </Badge>
          </DialogDescription>
        </DialogHeader>
        <div className="flex justify-center p-4">
          <div className="p-3 bg-white rounded-xl border shadow-sm">
            <img
              src={qrCodeImageUrl}
              alt={`QR Code para ${itemName}`}
              className="w-48 h-48 rounded"
            />
          </div>
        </div>
        <DialogFooter className="flex-col gap-2">
          <p className="text-sm text-muted-foreground">
            URL:{" "}
            <a
              href={qrcodeDataUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary hover:underline break-all"
            >
              {qrcodeDataUrl}
            </a>
          </p>
          <Button onClick={() => onOpenChange(false)} className="w-full">
            Fechar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
function FotoDescarte({ mov }) {
  const [isModalOpen, setIsModalOpen] = useState(false);

  return (
    <>
      {mov.tipo === "descarte" && mov.fotoDescarte?.url ? (
        <button
          onClick={() => setIsModalOpen(true)}
          className="focus:outline-none p-1.5 hover:bg-muted rounded-lg transition-colors"
          disabled={mov.tipo !== "descarte"}
        >
          <Camera className="h-4 w-4 text-primary hover:text-primary/80" />
        </button>
      ) : (
        <button
          onClick={() => setIsModalOpen(true)}
          className="focus:outline-none p-1.5 opacity-40"
          disabled={mov.tipo !== "descarte"}
        >
          <CameraOff className="h-4 w-4 text-muted-foreground" />
        </button>
      )}

      {isModalOpen && mov.fotoDescarte?.url && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-card text-card-foreground border border-border rounded-2xl shadow-2xl p-4 relative w-full max-w-md">
            <button
              onClick={() => setIsModalOpen(false)}
              className="absolute top-3 right-3 text-muted-foreground hover:text-foreground p-1 rounded-lg hover:bg-muted transition-colors"
            >
              <X className="h-5 w-5" />
            </button>
            <img
              src={mov.fotoDescarte.url}
              alt="Foto do Descarte"
              className="max-h-[70vh] w-full object-contain rounded-xl border border-border"
            />
          </div>
        </div>
      )}
    </>
  );
}

export default function Estoque() {
  const [busca, setBusca] = useState("");
  const debouncedBusca = useDebounce(busca, 300);
  const [unidadeSelecionada, setUnidadeSelecionada] = useState("todas");
  const [tipoEstoqueSelecionado, setTipoEstoqueSelecionado] = useState("todos");
  const [refreshKey, setRefreshKey] = useState(0);

  const [paginaEstoque, setPaginaEstoque] = useState(1);
  const [porPaginaEstoque, setPorPaginaEstoque] = useState(10);
  const [paginaMov, setPaginaMov] = useState(1);
  const [porPaginaMov, setPorPaginaMov] = useState(10);

  const [estoque, setEstoque] = useState<EstoqueDetalhado[]>([]);
  const [movimentacoes, setMovimentacoes] = useState<
    MovimentacaoEstoqueDetalhada[]
  >([]);
  const [todasAsUnidades, setTodasAsUnidades] = useState<UnidadeEducacional[]>(
    []
  );

  const [unidades, setUnidades] = useState<UnidadeEducacional[]>([]);
  const [unidadesComTipoEstoque, setUnidadesComTipoEstoque] = useState<
    UnidadeComTipoEstoque[]
  >([]);
  const [isLoading, setIsLoading] = useState(true);
  const [stats, setStats] = useState({
    totalItens: 0,
    itensComEstoque: 0,
    itensAbaixoMinimo: 0,
    valorTotalEstoque: 0,
  });

  const { user } = useAuth();
  const { hasPermission, canAccessModule } = useAuth();
  // Movimenta quem cria no estoque; a comissão só dá saída.
  const podeMovimentar = hasPermission("estoque", "create") || hasPermission("estoque", "saida");
  const somenteSaida = !hasPermission("estoque", "create");
  const podeGerarQR = canAccessModule("catalogo_qrcode");

  const { toast } = useToast();
  const navigate = useNavigate();

  const [isQRCodeDialogOpen, setIsQRCodeDialogOpen] = useState(false);
  const [selectedQRCodeEstoque, setSelectedQRCodeEstoque] =
    useState<EstoqueDetalhado | null>(null);

  useEffect(() => {
    setPaginaEstoque(1);
    setPaginaMov(1);
  }, [debouncedBusca, unidadeSelecionada, tipoEstoqueSelecionado]);

  const estoquePaginado = estoque.slice(
    (paginaEstoque - 1) * porPaginaEstoque,
    paginaEstoque * porPaginaEstoque
  );

  const movimentacoesPaginadas = movimentacoes.slice(
    (paginaMov - 1) * porPaginaMov,
    paginaMov * porPaginaMov
  );

  const unidadesParaFiltro = useMemo(() => {
    const isRestricted =
      user &&
      ["comissao_recebimento", "nutricionistas_externas"].includes(
        user.categoria
      );

    if (
      isRestricted &&
      user.unidadesEducacionais &&
      user.unidadesEducacionais.length > 0
    ) {
      return user.unidadesEducacionais;
    }

    return todasAsUnidades;
  }, [user, todasAsUnidades]);

  useEffect(() => {
    const fetchUnidadesComTipo = async () => {
      try {
        const data = await apiService.getUnidadesComTipoEstoque();
        setUnidadesComTipoEstoque(data);
      } catch (error) {
        console.error("Erro ao buscar unidades com tipo de estoque:", error);
      }
    };
    fetchUnidadesComTipo();
  }, []);

  useEffect(() => {
    const fetchUnidades = async () => {
      try {
        const data = await apiService.getUnidadesAtivas();
        setTodasAsUnidades(data);
      } catch (error) {
        console.error("Erro ao buscar unidades:", error);
      }
    };
    fetchUnidades();
  }, []);

  useEffect(() => {
    const fetchEstoque = async () => {
      setIsLoading(true);
      try {
        const params = new URLSearchParams();
        if (debouncedBusca) params.append("q", debouncedBusca);
        if (unidadeSelecionada !== "todas")
          params.append("unidadeId", unidadeSelecionada);
        if (tipoEstoqueSelecionado !== "todos")
          params.append("tipoEstoque", tipoEstoqueSelecionado);

        const [estoqueData, movimentacoesData] = await Promise.all([
          apiService.getEstoqueConsolidado(params),
          apiService.getEstoqueMovimentacoes(params),
        ]);

        setEstoque(estoqueData);
        setMovimentacoes(movimentacoesData);

        const totalItens = estoqueData.length;
        const itensComEstoque = estoqueData.filter(
          (e) => e.quantidadeAtual > 0
        ).length;
        const itensAbaixoMinimo = estoqueData.filter(
          (e) =>
            e.quantidadeMinima > 0 && e.quantidadeAtual < e.quantidadeMinima
        ).length;
        const valorTotalEstoque = estoqueData.reduce(
          (sum, e) => sum + e.quantidadeAtual * e.itemContrato.valorUnitario,
          0
        );

        setStats({
          totalItens,
          itensComEstoque,
          itensAbaixoMinimo,
          valorTotalEstoque,
        });
      } catch (error) {
        let errorMessage = "Não foi possível carregar os dados do estoque";
        if (error instanceof Error) {
          errorMessage = error.message;
        }
        console.error("Erro:", error);
        toast({
          title: "Erro",
          description: errorMessage,
          variant: "destructive",
        });
      } finally {
        setIsLoading(false);
      }
    };

    fetchEstoque();
  }, [
    debouncedBusca,
    unidadeSelecionada,
    tipoEstoqueSelecionado,
    refreshKey,
    toast,
  ]);

  const handleSuccess = () => {
    setRefreshKey((prev) => prev + 1);
  };

  const getStatusBadge = (estoque: EstoqueDetalhado) => {
    if (estoque.quantidadeAtual === 0) {
      return <Badge variant="destructive">Sem Estoque</Badge>;
    }
    if (
      estoque.quantidadeMinima > 0 &&
      estoque.quantidadeAtual < estoque.quantidadeMinima
    ) {
      return (
        <Badge variant="warning">
          Abaixo do Mínimo
        </Badge>
      );
    }
    return <Badge variant="success">Normal</Badge>;
  };

  const getTipoMovimentacaoBadge = (
    tipo: string,
    anterior: number,
    nova: number
  ) => {
    const variants = {
      entrada: "default",
      saida: "destructive",
      ajuste: "outline",
      remanejamento: anterior > nova ? "destructive" : "default",
      descarte: "destructive",
    } as const;

    const icons = {
      entrada: <Plus className="h-3 w-3 mr-1" />,
      saida: <Minus className="h-3 w-3 mr-1" />,
      ajuste: <Edit className="h-3 w-3 mr-1" />,
      remanejamento: <Truck className="h-3 w-3 mr-1" />,
      descarte: <Trash2 className="h-3 w-3 mr-1" />,
    };

    return (
      <Badge variant={variants[tipo as keyof typeof variants] || "outline"}>
        {icons[tipo as keyof typeof variants]}
        {tipo.charAt(0).toUpperCase() + tipo.slice(1)}
      </Badge>
    );
  };

  const handleGenerateQRCode = (item: EstoqueDetalhado) => {
    setSelectedQRCodeEstoque(item);
    setIsQRCodeDialogOpen(true);
  };

  const handleNavigateToQRCodeCatalog = () => {
    navigate("/catalogo-qrcode");
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col items-start gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <h2 className="text-3xl font-bold tracking-tight text-primary">
            Controle de Estoque
          </h2>
          <p className="text-muted-foreground">
            Gerencie o estoque de cada unidade educacional
          </p>
        </div>
        {podeGerarQR && (
          <Button onClick={handleNavigateToQRCodeCatalog} variant="outline">
            <QrCode className="mr-2 h-4 w-4" />
            Gerar Catálogo QR
          </Button>
        )}
      </div>

      {/* Estatísticas */}
      <Card>
        <CardContent className="p-6">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className="flex items-center gap-4">
              <div className="p-2 bg-primary/10 rounded-lg">
                <Package className="h-6 w-6 text-primary" />
              </div>
              <div>
                <p className="text-sm font-medium text-muted-foreground">
                  Total de Itens
                </p>
                <p className="text-2xl font-bold">{stats.totalItens}</p>
              </div>
            </div>

            <div className="flex items-center gap-4">
              <div className="p-2 bg-success/10 rounded-lg">
                <TrendingUp className="h-6 w-6 text-success" />
              </div>
              <div>
                <p className="text-sm font-medium text-muted-foreground">
                  Com Estoque
                </p>
                <p className="text-2xl font-bold">{stats.itensComEstoque}</p>
              </div>
            </div>

            <div className="flex items-center gap-4">
              <div className="p-2 bg-warning/10 rounded-lg">
                <AlertTriangle className="h-6 w-6 text-warning" />
              </div>
              <div>
                <p className="text-sm font-medium text-muted-foreground">
                  Abaixo do Mínimo
                </p>
                <p className="text-2xl font-bold">{stats.itensAbaixoMinimo}</p>
              </div>
            </div>

            <div className="flex items-center gap-4">
              <div className="p-2 bg-primary/10 rounded-lg">
                <BarChart3 className="h-6 w-6 text-primary" />
              </div>
              <div>
                <p className="text-sm font-medium text-muted-foreground">
                  Valor Total
                </p>
                <p className="text-2xl font-bold">
                  R$ {stats.valorTotalEstoque.toFixed(2)}
                </p>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Filtros */}
      <Card>
        <CardContent className="p-6">
          <div className="flex flex-col md:flex-row gap-4">
            <div className="flex-1">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Buscar por nome do item..."
                  value={busca}
                  onChange={(e) => setBusca(e.target.value)}
                  className="pl-10"
                />
              </div>
            </div>
            <div className="w-full md:w-64">
              <Select
                value={unidadeSelecionada}
                onValueChange={setUnidadeSelecionada}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Selecionar unidade" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="todas">
                    {" "}
                    {user &&
                    [
                      "comissao_recebimento",
                      "nutricionistas_externas",
                    ].includes(user.categoria)
                      ? "Todas as minhas unidades"
                      : "Todas as unidades"}
                  </SelectItem>
                  {unidadesParaFiltro.map((unidade) => (
                    <SelectItem key={unidade.id} value={unidade.id}>
                      {unidade.nome}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="w-full md:w-40">
              <Select
                value={tipoEstoqueSelecionado}
                onValueChange={setTipoEstoqueSelecionado}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Tipo de Estoque" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="todos">Todos</SelectItem>
                  <SelectItem value="creche">Creche</SelectItem>
                  <SelectItem value="escola">Escola</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardContent>
      </Card>

      <Tabs defaultValue="estoque" className="space-y-4">
        <TabsList>
          <TabsTrigger value="estoque">
            <Package className="mr-2 h-4 w-4" />
            Estoque Atual
          </TabsTrigger>
          <TabsTrigger value="movimentacoes">
            <History className="mr-2 h-4 w-4" />
            Movimentações
          </TabsTrigger>
        </TabsList>

        <TabsContent value="estoque">
          <Card>
            <CardHeader>
              <CardTitle>Estoque por Unidade</CardTitle>
              <CardDescription>
                Visualize e gerencie o estoque de cada unidade educacional
              </CardDescription>
            </CardHeader>
            <CardContent>
              {isLoading ? (
                <div className="text-center py-8">
                  <Loader2 className="h-12 w-12 text-muted-foreground mx-auto animate-spin" />
                </div>
              ) : estoque.length === 0 ? (
                <div className="text-center py-8">
                  <Package className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
                  <h3 className="text-lg font-medium">
                    Nenhum item em estoque
                  </h3>
                  <p className="text-muted-foreground">
                    {busca || unidadeSelecionada !== "todas"
                      ? "Tente ajustar os filtros"
                      : "O estoque será criado automaticamente conforme os recebimentos"}
                  </p>
                </div>
              ) : (
                <>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Item</TableHead>
                        <TableHead>Unidade</TableHead>
                        <TableHead>Fornecedor</TableHead>
                        <TableHead>Tipo Estoque</TableHead>
                        <TableHead>Quantidade Atual</TableHead>
                        <TableHead>Quantidade Mínima</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Última Atualização</TableHead>
                        <TableHead className="text-center">Ações</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {estoquePaginado.map((item) => (
                        <TableRow key={item.id}>
                          <TableCell>
                            <div>
                              <p className="font-medium">
                                {item.itemContrato.nome}
                              </p>
                              <p className="text-xs text-muted-foreground">
                                {item.itemContrato.contrato.numero}
                              </p>
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-1">
                              <Building2 className="h-3 w-3" />
                              <span className="text-sm">
                                {item.unidadeEducacional.nome}
                              </span>
                            </div>
                          </TableCell>
                          <TableCell>
                            {item.itemContrato.contrato.fornecedor.nome}
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant={
                                item.tipoEstoque === "creche"
                                  ? "default"
                                  : "secondary"
                              }
                            >
                              {item.tipoEstoque === "creche"
                                ? "Creche"
                                : "Escola"}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            <span className="font-medium">
                              {item.quantidadeAtual}{" "}
                              {item.itemContrato.unidadeMedida.sigla}
                            </span>
                          </TableCell>
                          <TableCell>
                            {item.quantidadeMinima}{" "}
                            {item.itemContrato.unidadeMedida.sigla}
                          </TableCell>
                          <TableCell>{getStatusBadge(item)}</TableCell>
                          <TableCell>
                            {new Date(item.ultimaAtualizacao).toLocaleDateString(
                              "pt-BR"
                            )}
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="flex items-center space-x-2 justify-end">
                              <MovimentacaoDialog
                                estoque={item}
                                onSuccess={handleSuccess}
                                unidades={todasAsUnidades}
                                disabled={!podeMovimentar}
                                somenteSaida={somenteSaida}
                              />
                              {podeGerarQR && (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => handleGenerateQRCode(item)}
                                >
                                  <QrCode className="h-3 w-3" />
                                  Gerar QR
                                </Button>
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                  <TablePagination
                    currentPage={paginaEstoque}
                    totalItems={estoque.length}
                    pageSize={porPaginaEstoque}
                    onPageChange={setPaginaEstoque}
                    onPageSizeChange={(size) => {
                      setPorPaginaEstoque(size);
                      setPaginaEstoque(1);
                    }}
                    itemLabel="itens em estoque"
                  />
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="movimentacoes">
          <Card>
            <CardHeader>
              <CardTitle>Histórico de Movimentações</CardTitle>
              <CardDescription>
                Acompanhe todas as movimentações de estoque
              </CardDescription>
            </CardHeader>
            <CardContent>
              {isLoading ? (
                <div className="text-center py-8">
                  <Loader2 className="h-12 w-12 text-muted-foreground mx-auto animate-spin" />
                </div>
              ) : movimentacoes.length === 0 ? (
                <div className="text-center py-8">
                  <History className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
                  <h3 className="text-lg font-medium">
                    Nenhuma movimentação encontrada
                  </h3>
                  <p className="text-muted-foreground">
                    As movimentações aparecerão aqui conforme forem registradas
                  </p>
                </div>
              ) : (
                <>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Data</TableHead>
                        <TableHead>Tipo</TableHead>
                        <TableHead>Item</TableHead>
                        <TableHead>Unidade</TableHead>
                        <TableHead>Quantidade</TableHead>
                        <TableHead>Saldo Anterior</TableHead>
                        <TableHead>Saldo Novo</TableHead>
                        <TableHead>Responsável</TableHead>
                        <TableHead>Motivo</TableHead>
                        <TableHead>Foto</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {movimentacoesPaginadas.map((mov) => (
                        <TableRow key={mov.id}>
                          <TableCell>
                            {new Date(mov.dataMovimentacao).toLocaleDateString(
                              "pt-BR"
                            )}
                          </TableCell>
                          <TableCell>
                            {getTipoMovimentacaoBadge(
                              mov.tipo,
                              mov.quantidadeAnterior,
                              mov.quantidadeNova
                            )}
                          </TableCell>
                          <TableCell>
                            <div>
                              <p className="font-medium">
                                {mov.estoque.itemContrato.nome}
                              </p>
                              {mov.recibo && (
                                <p className="text-xs text-muted-foreground">
                                  Recibo: {mov.recibo.numero}
                                </p>
                              )}
                            </div>
                          </TableCell>
                          <TableCell>
                            {mov.estoque.unidadeEducacional.nome}
                          </TableCell>
                          <TableCell>
                            <span
                              className={
                                mov.tipo === "saida" ||
                                (mov.tipo === "remanejamento" &&
                                  mov.quantidadeAnterior > mov.quantidadeNova) ||
                                mov.tipo === "descarte"
                                  ? "text-destructive"
                                  : "text-success"
                              }
                            >
                              {mov.tipo === "saida" ||
                              (mov.tipo === "remanejamento" &&
                                mov.quantidadeAnterior > mov.quantidadeNova) ||
                              mov.tipo === "descarte"
                                ? "-"
                                : mov.tipo === "ajuste"
                                ? ""
                                : "+"}
                              {mov.quantidade}{" "}
                              {mov.estoque.itemContrato.unidadeMedida.sigla}
                            </span>
                          </TableCell>
                          <TableCell>
                            {mov.quantidadeAnterior}{" "}
                            {mov.estoque.itemContrato.unidadeMedida.sigla}
                          </TableCell>
                          <TableCell className="font-medium">
                            {mov.quantidadeNova}{" "}
                            {mov.estoque.itemContrato.unidadeMedida.sigla}
                          </TableCell>
                          <TableCell>{mov.responsavel}</TableCell>
                          <TableCell>
                            <span className="text-sm">{mov.motivo}</span>
                          </TableCell>
                          <TableCell>
                            <FotoDescarte mov={mov} />
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                  <TablePagination
                    currentPage={paginaMov}
                    totalItems={movimentacoes.length}
                    pageSize={porPaginaMov}
                    onPageChange={setPaginaMov}
                    onPageSizeChange={(size) => {
                      setPorPaginaMov(size);
                      setPaginaMov(1);
                    }}
                    itemLabel="movimentações"
                  />
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {isQRCodeDialogOpen && selectedQRCodeEstoque && (
        <QRCodeDialog
          open={isQRCodeDialogOpen}
          onOpenChange={setIsQRCodeDialogOpen}
          estoqueId={selectedQRCodeEstoque.id}
          itemName={selectedQRCodeEstoque.itemContrato.nome}
          unidadeNome={selectedQRCodeEstoque.unidadeEducacional.nome}
          tipoEstoque={selectedQRCodeEstoque.tipoEstoque}
        />
      )}
    </div>
  );
}
