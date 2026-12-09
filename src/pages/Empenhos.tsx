import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
import { Eye, FileCheck2, Loader2, Search } from "lucide-react";
import { NovoEmpenhoDialog } from "@/components/empenhos/NovoEmpenhoDialog";
import { ImportarEmpenhoPdfDialog } from "@/components/empenhos/ImportarEmpenhoPdfDialog";
import {
  EmpenhoDetailDialog,
  StatusEmpenhoBadge,
} from "@/components/empenhos/EmpenhoDetailDialog";
import { AnularEmpenhoDialog } from "@/components/empenhos/AnularEmpenhoDialog";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import {
  chamarApi,
  Empenho,
  formatarData,
  formatarReais,
  rotuloFonte,
  rotuloTipoUnidade,
  TIPOS_UNIDADE,
} from "@/lib/financeiro";

export default function Empenhos() {
  const { hasPermission } = useAuth();
  const { toast } = useToast();
  const [empenhos, setEmpenhos] = useState<Empenho[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [busca, setBusca] = useState("");
  const [tipo, setTipo] = useState("todos");
  const [status, setStatus] = useState("ativo");
  const [detalheId, setDetalheId] = useState<string | null>(null);

  const podeCriar = hasPermission("empenhos", "create");
  const podeAnular = hasPermission("empenhos", "update");

  const carregar = useCallback(async () => {
    setCarregando(true);
    try {
      const params = new URLSearchParams({ tipoUnidade: tipo, status });
      setEmpenhos(await chamarApi<Empenho[]>(`/api/empenhos?${params}`));
    } catch (error) {
      toast({
        title: "Erro ao carregar empenhos",
        description: (error as Error).message,
        variant: "destructive",
      });
    } finally {
      setCarregando(false);
    }
  }, [tipo, status, toast]);

  useEffect(() => {
    carregar();
  }, [carregar]);

  const filtrados = useMemo(() => {
    const termo = busca.trim().toLowerCase();
    if (!termo) return empenhos;
    return empenhos.filter(
      (e) =>
        e.numero.toLowerCase().includes(termo) ||
        e.contrato.numero.toLowerCase().includes(termo) ||
        e.contrato.fornecedor.nome.toLowerCase().includes(termo)
    );
  }, [empenhos, busca]);

  const fecharDetalhe = useCallback((aberto: boolean) => {
    if (!aberto) setDetalheId(null);
  }, []);

  return (
    <div className="space-y-6">
      <div className="flex flex-col items-start gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <h2 className="text-3xl font-bold tracking-tight text-primary">Empenhos</h2>
          <p className="text-muted-foreground">
            Empenhos dos contratos, separados entre escolas e creches. Os pedidos consomem o
            saldo do empenho.
          </p>
        </div>
        {podeCriar && (
          <div className="flex flex-wrap items-center gap-2">
            <ImportarEmpenhoPdfDialog onSuccess={carregar} />
            <NovoEmpenhoDialog onSuccess={carregar} />
          </div>
        )}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Filtros</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 md:flex-row md:items-center">
          <div className="flex flex-1 items-center gap-2">
            <Search className="h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Buscar por empenho, contrato ou fornecedor..."
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              className="max-w-sm"
            />
          </div>
          <Select value={tipo} onValueChange={setTipo}>
            <SelectTrigger className="md:w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="todos">Escolas e creches</SelectItem>
              {TIPOS_UNIDADE.map((t) => (
                <SelectItem key={t.value} value={t.value}>
                  {t.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={status} onValueChange={setStatus}>
            <SelectTrigger className="md:w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ativo">Ativos</SelectItem>
              <SelectItem value="anulado">Anulados</SelectItem>
              <SelectItem value="todos">Todos</SelectItem>
            </SelectContent>
          </Select>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Empenhos registrados</CardTitle>
          <CardDescription>{filtrados.length} empenho(s) encontrado(s)</CardDescription>
        </CardHeader>
        <CardContent>
          {carregando ? (
            <div className="py-8 text-center">
              <Loader2 className="mx-auto h-12 w-12 animate-spin" />
            </div>
          ) : filtrados.length === 0 ? (
            <div className="py-8 text-center">
              <FileCheck2 className="mx-auto mb-4 h-12 w-12 text-muted-foreground" />
              <h3 className="text-lg font-medium">Nenhum empenho encontrado</h3>
              <p className="text-muted-foreground">
                Registre empenhos para liberar o saldo dos contratos para pedidos.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Empenho</TableHead>
                    <TableHead>Contrato</TableHead>
                    <TableHead>Unidade</TableHead>
                    <TableHead>Fontes</TableHead>
                    <TableHead className="text-right">Valor global</TableHead>
                    <TableHead className="text-right">Saldo</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="w-[100px] text-center">Ações</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtrados.map((e) => (
                    <TableRow key={e.id}>
                      <TableCell>
                        <div className="font-medium">{e.numero}</div>
                        <div className="text-xs text-muted-foreground">
                          {formatarData(e.dataEmpenho)}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div>{e.contrato.numero}</div>
                        <div className="text-xs text-muted-foreground">
                          {e.contrato.fornecedor.nome}
                        </div>
                      </TableCell>
                      <TableCell>{rotuloTipoUnidade(e.tipoUnidade)}</TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {e.fontes.map((f) => (
                            <Badge key={f.id} variant="outline" title={`Ficha ${f.ficha.numero}`}>
                              {rotuloFonte(f.ficha.fonteRecurso)} · {formatarReais(f.valor)}
                            </Badge>
                          ))}
                        </div>
                      </TableCell>
                      <TableCell className="text-right">{formatarReais(e.valorGlobal)}</TableCell>
                      <TableCell className="text-right font-medium">
                        {e.status === "ativo" ? formatarReais(e.saldoValor) : "-"}
                      </TableCell>
                      <TableCell>
                        <StatusEmpenhoBadge status={e.status} />
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center justify-center gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            title="Ver detalhes"
                            onClick={() => setDetalheId(e.id)}
                          >
                            <Eye className="h-4 w-4" />
                          </Button>
                          {podeAnular && e.status === "ativo" && (
                            <AnularEmpenhoDialog empenho={e} onSuccess={carregar} />
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <EmpenhoDetailDialog empenhoId={detalheId} onOpenChange={fecharDetalhe} />
    </div>
  );
}
