import { useState, useRef } from "react";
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
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import {
  Upload,
  Loader2,
  Table,
  Download,
  AlertCircle,
} from "lucide-react";

interface ImportXlsxDialogProps {
  onSuccess: () => void;
}

export function ImportXlsxDialog({ onSuccess }: ImportXlsxDialogProps) {
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [isDownloadingTemplate, setIsDownloadingTemplate] = useState(false);
  const [importErrors, setImportErrors] = useState<
    { row: number; messages: string[] }[]
  >([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { toast } = useToast();

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setFile(null);
      setImportErrors([]);
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const selectedFile = e.target.files[0];
      const lowerName = selectedFile.name.toLowerCase();
      if (!lowerName.endsWith(".xlsx") && !lowerName.endsWith(".csv")) {
        toast({
          title: "Arquivo Inválido",
          description: "Selecione um arquivo .xlsx ou .csv.",
          variant: "destructive",
        });
        return;
      }
      setFile(selectedFile);
      setImportErrors([]);
    }
  };

  const handleDownloadTemplate = async () => {
    const token = localStorage.getItem("token");
    if (!token) {
      toast({
        title: "Erro de Autenticação",
        description:
          "Seu token de usuário não foi encontrado. Por favor, faça login novamente.",
        variant: "destructive",
      });
      return;
    }

    setIsDownloadingTemplate(true);
    try {
      const apiUrl = import.meta.env.VITE_API_URL || "http://localhost:3001";
      const response = await fetch(`${apiUrl}/api/contratos/template`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      if (!response.ok) {
        let errorMsg = "Falha ao gerar a planilha modelo.";
        try {
          const errData = await response.json();
          if (errData?.error) errorMsg = errData.error;
        } catch {
          // resposta sem JSON
        }
        throw new Error(errorMsg);
      }

      const contentType = response.headers.get("content-type") || "";
      if (contentType.includes("text/html")) {
        throw new Error(
          "Resposta inválida do servidor ao baixar a planilha modelo."
        );
      }

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.setAttribute("download", "template_contratos.xlsx");
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
    } catch (error) {
      toast({
        title: "Erro ao baixar modelo",
        description:
          error instanceof Error
            ? error.message
            : "Não foi possível baixar a planilha modelo.",
        variant: "destructive",
      });
    } finally {
      setIsDownloadingTemplate(false);
    }
  };

  const handleUpload = async () => {
    if (!file) return;

    const token = localStorage.getItem("token");
    if (!token) {
      toast({
        title: "Erro de Autenticação",
        description:
          "Seu token de usuário não foi encontrado. Por favor, faça login novamente.",
        variant: "destructive",
      });
      return;
    }

    setIsUploading(true);
    setImportErrors([]);
    const formData = new FormData();
    formData.append("file", file);

    try {
      const url = `${import.meta.env.VITE_API_URL || "http://localhost:3001"}/api/contratos/importar-dados`;
      const response = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
        },
        body: formData,
      });

      let data: {
        message?: string;
        error?: string;
        details?: { row: number; messages: string[] }[];
      } = {};
      try {
        data = await response.json();
      } catch {
        // resposta sem JSON
      }

      if (!response.ok) {
        if (data.details && Array.isArray(data.details)) {
          setImportErrors(data.details);
        }
        throw new Error(
          data.error || `Erro no servidor (Status: ${response.status}).`
        );
      }

      toast({
        title: "Sucesso!",
        description:
          data.message || "Os dados da planilha foram salvos com sucesso.",
      });
      setOpen(false);
      setFile(null);
      setImportErrors([]);
      onSuccess();
    } catch (error) {
      toast({
        title: "Erro na Importação",
        description:
          error instanceof Error ? error.message : "Ocorreu um erro desconhecido.",
        variant: "destructive",
      });
    } finally {
      setIsUploading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <Upload className="mr-2 h-4 w-4" />
          Importar Planilha
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Importar Contratos e Itens (XLSX/CSV)</DialogTitle>
          <DialogDescription>
            Baixe a planilha modelo ou envie uma planilha exportada pelo sistema
            para criar ou atualizar contratos, fornecedores e itens.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-5 py-2">
          <div className="p-4 border rounded-md bg-muted/50 text-sm">
            <h4 className="font-semibold mb-2">Estrutura da Planilha</h4>
            <p className="text-muted-foreground mb-3">
              Cada linha representa um item de contrato. Para contratos com
              vários itens, repita os dados do contrato e do fornecedor em cada
              linha.
            </p>
            <ul className="list-disc list-inside space-y-1 text-muted-foreground">
              <li>
                <strong>Obrigatórios:</strong> <code>ContratoNumero</code>,{" "}
                <code>FornecedorCNPJ</code> (CPF ou CNPJ).
              </li>
              <li>
                <strong>Para cada item:</strong> <code>ItemNome</code>,{" "}
                <code>ItemUnidadeSigla</code>,{" "}
                <code>ItemQuantidadeOriginal</code>,{" "}
                <code>ItemValorUnitario</code>.
              </li>
              <li>
                <strong>Opcionais:</strong> <code>DataInicio</code>,{" "}
                <code>DataFim</code>, <code>ValorTotalContrato</code> (calculado
                automaticamente se ficar em branco ou 0),{" "}
                <code>FornecedorNome</code>, <code>FornecedorEmail</code>,{" "}
                <code>FornecedorTelefone</code>, <code>FornecedorEndereco</code>,{" "}
                <code>ItemGramagemPorPacote</code>.
              </li>
            </ul>
            <div className="mt-4">
              <Button
                variant="secondary"
                size="sm"
                onClick={handleDownloadTemplate}
                disabled={isDownloadingTemplate}
              >
                {isDownloadingTemplate ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Download className="mr-2 h-4 w-4" />
                )}
                {isDownloadingTemplate
                  ? "Gerando modelo..."
                  : "Baixar Planilha Modelo"}
              </Button>
            </div>
          </div>

          <div className="flex flex-col items-center justify-center border-2 border-dashed border-muted-foreground/25 rounded-lg p-6 bg-muted/20 hover:bg-muted/30 transition-colors">
            <Table className="h-8 w-8 text-muted-foreground mb-2" />
            <p className="text-sm text-muted-foreground mb-4 text-center">
              {file ? file.name : "Clique para selecionar a planilha (.xlsx ou .csv)"}
            </p>
            <Input
              id="file-upload-xlsx"
              type="file"
              accept=".xlsx,.csv"
              className="hidden"
              ref={fileInputRef}
              onChange={handleFileSelect}
            />
            <Button
              variant="secondary"
              onClick={() => fileInputRef.current?.click()}
              disabled={isUploading}
            >
              {file ? "Trocar Arquivo" : "Selecionar Arquivo"}
            </Button>
          </div>

          {importErrors.length > 0 && (
            <div className="p-3 bg-destructive/10 border border-destructive/20 rounded-md max-h-40 overflow-y-auto">
              <h4 className="font-semibold text-destructive flex items-center text-sm">
                <AlertCircle className="h-4 w-4 mr-2" /> Erros na Planilha
              </h4>
              <ul className="list-disc pl-5 mt-2 text-sm text-destructive">
                {importErrors.map((err, index) => (
                  <li key={index}>
                    <strong>Linha {err.row}:</strong> {err.messages.join(" ")}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => handleOpenChange(false)}
            disabled={isUploading}
          >
            Cancelar
          </Button>
          <Button
            onClick={handleUpload}
            disabled={!file || isUploading}
          >
            {isUploading ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Processando...
              </>
            ) : (
              "Importar"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
