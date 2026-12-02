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
import { Progress } from "@/components/ui/progress";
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
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Landmark, Loader2, Search, Trash2 } from "lucide-react";
import { FichaDialog } from "@/components/fichas/FichaDialog";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import {
  chamarApi,
  FichaFinanceira,
  FONTES_RECURSO,
  formatarReais,
  rotuloFonte,
  rotuloTipoUnidade,
  TIPOS_UNIDADE,
} from "@/lib/financeiro";

export default function FichasFinanceiras() {
  const { hasPermission } = useAuth();
  const { toast } = useToast();
  const [fichas, setFichas] = useState<FichaFinanceira[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [busca, setBusca] = useState("");
  const [fonte, setFonte] = useState("todos");
  const [tipo, setTipo] = useState("todos");

  const podeCriar = hasPermission("fichas", "create");
  const podeEditar = hasPermission("fichas", "update");
  const podeExcluir = hasPermission("fichas", "delete");

  const carregar = useCallback(async () => {
    setCarregando(true);
    try {
      const params = new URLSearchParams({ fonteRecurso: fonte, tipoUnidade: tipo });
      setFichas(await chamarApi<FichaFinanceira[]>(`/api/fichas?${params}`));
    } catch (error) {
      toast({
        title: "Erro ao carregar fichas",
        description: (error as Error).message,
        variant: "destructive",
      });
    } finally {
      setCarregando(false);
    }
  }, [fonte, tipo, toast]);

  useEffect(() => {
    carregar();
  }, [carregar]);

  // A busca por texto é feita na lista já carregada (poucas fichas por exercício).
  const filtradas = useMemo(() => {
    const termo = busca.trim().toLowerCase();
    if (!termo) return fichas;
    return fichas.filter(
      (f) =>
        f.numero.toLowerCase().includes(termo) ||
        f.descricao.toLowerCase().includes(termo)
    );
  }, [fichas, busca]);

  const totais = useMemo(
    () =>
      filtradas
        .filter((f) => f.ativo)
        .reduce(
          (acc, f) => ({
            total: acc.total + f.valorTotal,
            empenhado: acc.empenhado + f.valorEmpenhado,
            saldo: acc.saldo + f.saldoDisponivel,
          }),
          { total: 0, empenhado: 0, saldo: 0 }
        ),
    [filtradas]
  );

  const excluir = async (ficha: FichaFinanceira) => {
    try {
      await chamarApi(`/api/fichas/${ficha.id}`, { method: "DELETE" });
      toast({ title: "Ficha excluída", description: `Ficha ${ficha.numero} removida.` });
      carregar();
    } catch (error) {
      toast({
        title: "Não foi possível excluir",
        description: (error as Error).message,
        variant: "destructive",
      });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col items-start gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <h2 className="text-3xl font-bold tracking-tight text-primary">
            Fichas Financeiras
          </h2>
          <p className="text-muted-foreground">
            Cadastre e acompanhe as fichas do QDD que custeiam os empenhos
          </p>
        </div>
        {podeCriar && <FichaDialog onSuccess={carregar} />}
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Valor total (fichas ativas)</CardDescription>
            <CardTitle className="text-2xl">{formatarReais(totais.total)}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Empenhado</CardDescription>
            <CardTitle className="text-2xl">{formatarReais(totais.empenhado)}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Saldo disponível</CardDescription>
            <CardTitle className="text-2xl text-primary">
              {formatarReais(totais.saldo)}
            </CardTitle>
          </CardHeader>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Filtros</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 md:flex-row md:items-center">
          <div className="flex flex-1 items-center gap-2">
            <Search className="h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Buscar por número ou descritivo..."
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              className="max-w-sm"
            />
          </div>
          <Select value={fonte} onValueChange={setFonte}>
            <SelectTrigger className="md:w-48">
              <SelectValue placeholder="Fonte de recurso" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="todos">Todas as fontes</SelectItem>
              {FONTES_RECURSO.map((f) => (
                <SelectItem key={f.value} value={f.value}>
                  {f.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={tipo} onValueChange={setTipo}>
            <SelectTrigger className="md:w-48">
              <SelectValue placeholder="Tipo de unidade" />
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
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Fichas cadastradas</CardTitle>
          <CardDescription>{filtradas.length} ficha(s) encontrada(s)</CardDescription>
        </CardHeader>
        <CardContent>
          {carregando ? (
            <div className="py-8 text-center">
              <Loader2 className="mx-auto h-12 w-12 animate-spin" />
            </div>
          ) : filtradas.length === 0 ? (
            <div className="py-8 text-center">
              <Landmark className="mx-auto mb-4 h-12 w-12 text-muted-foreground" />
              <h3 className="text-lg font-medium">Nenhuma ficha encontrada</h3>
              <p className="text-muted-foreground">
                Cadastre as fichas do QDD para poder registrar empenhos.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Ficha</TableHead>
                    <TableHead>Fonte</TableHead>
                    <TableHead>Unidade</TableHead>
                    <TableHead className="text-right">Valor total</TableHead>
                    <TableHead className="min-w-[180px]">Empenhado</TableHead>
                    <TableHead className="text-right">Saldo</TableHead>
                    <TableHead>Status</TableHead>
                    {(podeEditar || podeExcluir) && (
                      <TableHead className="w-[100px] text-center">Ações</TableHead>
                    )}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtradas.map((ficha) => {
                    const percentual =
                      ficha.valorTotal > 0
                        ? Math.min(100, (ficha.valorEmpenhado / ficha.valorTotal) * 100)
                        : 0;
                    const usada = (ficha._count?.empenhoFontes ?? 0) > 0;
                    return (
                      <TableRow key={ficha.id}>
                        <TableCell>
                          <div className="font-medium">{ficha.numero}</div>
                          <div className="text-sm text-muted-foreground">
                            {ficha.descricao}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline">{rotuloFonte(ficha.fonteRecurso)}</Badge>
                        </TableCell>
                        <TableCell>{rotuloTipoUnidade(ficha.tipoUnidade)}</TableCell>
                        <TableCell className="text-right">
                          {formatarReais(ficha.valorTotal)}
                        </TableCell>
                        <TableCell>
                          <div className="space-y-1">
                            <Progress value={percentual} className="h-2" />
                            <div className="text-xs text-muted-foreground">
                              {formatarReais(ficha.valorEmpenhado)} ({percentual.toFixed(0)}%)
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className="text-right font-medium">
                          {formatarReais(ficha.saldoDisponivel)}
                        </TableCell>
                        <TableCell>
                          <Badge variant={ficha.ativo ? "default" : "secondary"}>
                            {ficha.ativo ? "Ativa" : "Inativa"}
                          </Badge>
                        </TableCell>
                        {(podeEditar || podeExcluir) && (
                          <TableCell>
                            <div className="flex items-center justify-center gap-1">
                              {podeEditar && <FichaDialog ficha={ficha} onSuccess={carregar} />}
                              {podeExcluir && !usada && (
                                <AlertDialog>
                                  <AlertDialogTrigger asChild>
                                    <Button variant="ghost" size="sm" title="Excluir ficha">
                                      <Trash2 className="h-4 w-4 text-destructive" />
                                    </Button>
                                  </AlertDialogTrigger>
                                  <AlertDialogContent>
                                    <AlertDialogHeader>
                                      <AlertDialogTitle>Excluir ficha {ficha.numero}?</AlertDialogTitle>
                                      <AlertDialogDescription>
                                        A ficha ainda não foi usada em empenhos e será removida
                                        definitivamente.
                                      </AlertDialogDescription>
                                    </AlertDialogHeader>
                                    <AlertDialogFooter>
                                      <AlertDialogCancel>Cancelar</AlertDialogCancel>
                                      <AlertDialogAction onClick={() => excluir(ficha)}>
                                        Excluir
                                      </AlertDialogAction>
                                    </AlertDialogFooter>
                                  </AlertDialogContent>
                                </AlertDialog>
                              )}
                            </div>
                          </TableCell>
                        )}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
