import { useEffect, useState } from "react";
import { Save, Trash2 } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { apiService } from "@/services/api";
import { useAuth } from "@/contexts/AuthContext";

// Integrações com serviços externos (somente administrador). Hoje: o assistente de voz,
// que usa a API da OpenAI e só aparece para os usuários depois de ativado aqui.

const MODELOS_CHAT = ["gpt-4o-mini", "gpt-4.1-mini", "gpt-4o"];

// Chave da OpenAI do assistente de voz. A chave é cifrada no servidor e nunca volta para a
// tela: aqui só aparece se está configurada e os últimos 4 caracteres.
function CartaoAssistenteVoz() {
  const { toast } = useToast();
  const { atualizarIntegracoes } = useAuth();
  const [ativo, setAtivo] = useState(false);
  const [carregando, setCarregando] = useState(true);
  const [configurada, setConfigurada] = useState(false);
  const [final, setFinal] = useState<string | null>(null);
  const [modelo, setModelo] = useState(MODELOS_CHAT[0]);
  const [chave, setChave] = useState("");
  const [ocupado, setOcupado] = useState(false);

  useEffect(() => {
    apiService
      .getConfigAssistente()
      .then((c) => {
        setConfigurada(c.configurada);
        setFinal(c.final);
        setModelo(c.modelo);
        setAtivo(!!c.ativo);
      })
      .catch(() => undefined)
      .finally(() => setCarregando(false));
  }, []);

  const executar = async (acao: () => Promise<void>) => {
    try {
      setOcupado(true);
      await acao();
    } catch (error) {
      toast({
        title: "Erro",
        description: error instanceof Error ? error.message : "Operação falhou",
        variant: "destructive",
      });
    } finally {
      setOcupado(false);
    }
  };

  const aplicar = (c: { configurada: boolean; final: string | null; modelo: string; ativo?: boolean }) => {
    setConfigurada(c.configurada);
    setFinal(c.final);
    setModelo(c.modelo);
    setAtivo(!!c.ativo);
    setChave("");
    // O menu de todos os perfis depende de o assistente estar ligado.
    atualizarIntegracoes();
  };

  const alternar = (valor: boolean) =>
    executar(async () => {
      aplicar(await apiService.updateConfigAssistente({ ativo: valor }));
      toast({
        title: valor ? "Assistente de voz ativado" : "Assistente de voz desativado",
        description: valor
          ? "Ele aparece no menu dos perfis que podem usá-lo."
          : "Ele some do menu de todos os usuários.",
      });
    });

  const salvar = () =>
    executar(async () => {
      const c = await apiService.updateConfigAssistente({
        ...(chave.trim() ? { openaiApiKey: chave.trim() } : {}),
        modelo,
      });
      aplicar(c);
      toast({ title: "Assistente de voz salvo!" });
    });

  const testar = () =>
    executar(async () => {
      const r = await apiService.testarConfigAssistente(chave.trim() || undefined);
      toast({ title: "Tudo certo", description: r.mensagem });
    });

  const remover = () =>
    executar(async () => {
      if (!confirm("Remover a chave? O assistente de voz deixa de funcionar até uma nova chave ser cadastrada.")) return;
      aplicar(await apiService.updateConfigAssistente({ removerChave: true }));
      toast({ title: "Chave removida" });
    });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Assistente de voz</CardTitle>
        <CardDescription>
          Permite registrar entradas e saídas de estoque falando no celular. Usa a chave de API da
          sua conta OpenAI (o custo é cobrado nela).
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {carregando ? null : (
          <>
            <div className="flex items-start justify-between gap-4 rounded-md border p-4">
              <div className="space-y-1">
                <Label htmlFor="assistenteAtivo" className="text-base">
                  Ativar assistente de voz
                </Label>
                <p className="text-sm text-muted-foreground">
                  Desligado, o assistente some do menu de todos os usuários e as chamadas a ele são
                  recusadas. Só liga com a chave cadastrada.
                </p>
              </div>
              <Switch
                id="assistenteAtivo"
                checked={ativo}
                onCheckedChange={alternar}
                disabled={ocupado || (!configurada && !ativo)}
              />
            </div>
            <p className="text-sm">
              Situação:{" "}
              {configurada ? (
                <span className="font-semibold text-success">chave configurada (…{final})</span>
              ) : (
                <span className="font-semibold text-destructive">sem chave — o assistente está desativado</span>
              )}
            </p>
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="openaiApiKey">
                  {configurada ? "Substituir a chave" : "Chave da API OpenAI"}
                </Label>
                <Input
                  id="openaiApiKey"
                  type="password"
                  autoComplete="off"
                  value={chave}
                  onChange={(e) => setChave(e.target.value)}
                  placeholder={configurada ? "Deixe em branco para manter a atual" : "sk-..."}
                />
                <p className="text-xs text-muted-foreground">
                  A chave fica cifrada no servidor e não pode ser vista depois de salva.
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="modeloAssistente">Modelo de linguagem</Label>
                <select
                  id="modeloAssistente"
                  value={modelo}
                  onChange={(e) => setModelo(e.target.value)}
                  className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                >
                  {MODELOS_CHAT.map((m) => (
                    <option key={m} value={m}>
                      {m}
                      {m === "gpt-4o-mini" ? " (recomendado, mais barato)" : ""}
                    </option>
                  ))}
                </select>
                <p className="text-xs text-muted-foreground">
                  A transcrição e a voz usam os modelos de áudio da OpenAI automaticamente.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button onClick={salvar} disabled={ocupado || (!configurada && !chave.trim())}>
                <Save className="mr-2 h-4 w-4" />
                Salvar
              </Button>
              <Button variant="outline" onClick={testar} disabled={ocupado || (!configurada && !chave.trim())}>
                Testar conexão
              </Button>
              {configurada && (
                <Button variant="ghost" onClick={remover} disabled={ocupado}>
                  <Trash2 className="mr-2 h-4 w-4" />
                  Remover chave
                </Button>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}


export default function Integracoes() {
  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-3xl font-bold tracking-tight text-primary">Integrações</h2>
        <p className="text-muted-foreground">
          Serviços externos usados pelo sistema. Só o administrador vê esta página.
        </p>
      </div>

      <CartaoAssistenteVoz />
    </div>
  );
}
