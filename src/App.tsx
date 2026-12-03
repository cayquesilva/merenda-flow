import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeProvider } from "@/components/ui/theme-provider";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { AuthProvider, useAuth } from "./contexts/AuthContext";
import { BrandingProvider } from "./contexts/BrandingContext";
import Configuracoes from "./pages/Configuracoes";
import Integracoes from "./pages/Integracoes";
import Assistente from "./pages/Assistente";
import Auditoria from "./pages/Auditoria";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { LoginForm } from "./components/auth/LoginForm";
import { ProtectedRoute } from "./components/auth/ProtectedRoute";
import AppLayout from "./components/layout/AppLayout";
import Dashboard from "./pages/Dashboard";
import Contratos from "./pages/Contratos";
import FichasFinanceiras from "./pages/FichasFinanceiras";
import Empenhos from "./pages/Empenhos";
import Fornecedores from "./pages/Fornecedores";
import Unidades from "./pages/Unidades";
import Pedidos from "./pages/Pedidos";
import Confirmacoes from "./pages/Confirmacoes";
import Relatorios from "./pages/Relatorios";
import Usuarios from "./pages/Usuarios";
import Estoque from "./pages/Estoque";
import ConfirmacaoRecebimento from "./pages/ConfirmacaoRecebimento";
import NotFound from "./pages/NotFound";
import { useState, useEffect } from "react";
import { Loader2 } from "lucide-react";
import { Badge } from "./components/ui/badge";
import SaidaEstoqueQRCode from "./pages/SaidaEstoqueQRCode";
import QRCodeCatalog from "./pages/QRCodeCatalog";
import RelatorioMovimentacaoResponsavel from "./components/relatorios/RelatorioMovimentacaoResponsavel";
import ImprimirRecibo from "./components/recibos/ImprimirRecibo";
import ImprimirRecibosPedido from "./components/recibos/ImprimirRecibosPedido";
import Percapita from "./pages/Percapita";
import EntradasAlmoxarifado from "./pages//EntradasAlmoxarifado"; // Importe a nova página
import CatalogoInsumos from "./pages/EstoqueCentral";
import { navigationItems } from "./components/layout/navigation";
import { ModuleName } from "./types/auth";

const queryClient = new QueryClient();

function DatabaseConnectionTest() {
  const [dbStatus, setDbStatus] = useState(
    "Testando conexão com o banco de dados..."
  );
  const [isLoading, setIsLoading] = useState(true); // Novo estado para controlar o carregamento

  useEffect(() => {
    // Função para chamar a API
    const testConnection = async () => {
      setIsLoading(true); // Inicia o carregamento
      try {
        const response = await fetch(
          `${
            import.meta.env.VITE_API_URL || "http://localhost:3001"
          }/api/test-db`
        );
        if (!response.ok) {
          throw new Error("A resposta da rede não foi OK");
        }
        const data = await response.json();
        // Verifica se a resposta do backend indica sucesso
        if (data.status === "sucesso") {
          setDbStatus(`Sistema Online`);
        } else {
          setDbStatus(
            `Falha na conexão: ${data.message || "Erro desconhecido."}`
          );
        }
      } catch (error) {
        console.error("Erro ao buscar dados da API:", error);
        setDbStatus(
          `Falha na conexão: Verifique se a API e o DB estão rodando.`
        );
      } finally {
        setIsLoading(false); // Finaliza o carregamento
      }
    };

    testConnection();
  }, []); // O array vazio garante que o useEffect rode apenas uma vez

  // Determina se a conexão está online com base na mensagem de status
  const isOnline = dbStatus === "Sistema Online";

  return (
    <div className="flex flex-col items-center justify-center min-h-[50px] p-4">
      <div className="flex items-center gap-2">
        {isLoading ? (
          <Loader2 className="h-5 w-5 animate-spin text-blue-500" />
        ) : (
          <Badge variant="outline" className="flex items-center gap-1">
            <div
              className={`w-3 h-3 rounded-full ${
                isOnline ? "bg-green-500" : "bg-red-500"
              }`}
            ></div>
            {isOnline ? "Online" : "Offline"}
          </Badge>
        )}
      </div>
    </div>
  );
}

// Perfis sem acesso ao Dashboard são levados ao primeiro módulo que podem usar.
function HomePage() {
  const { canAccessModule } = useAuth();

  if (canAccessModule("dashboard")) {
    return (
      <ProtectedRoute module="dashboard">
        <Dashboard />
      </ProtectedRoute>
    );
  }

  const primeiro = navigationItems
    .flatMap((section) => section.items)
    .find((item) => canAccessModule(item.module as ModuleName));

  return primeiro ? (
    <Navigate to={primeiro.url} replace />
  ) : (
    <ProtectedRoute module="dashboard">
      <Dashboard />
    </ProtectedRoute>
  );
}

function AppContent() {
  const { user, isLoading } = useAuth();

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="flex flex-col items-center gap-4">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
          <p className="text-muted-foreground">Carregando sistema...</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return <LoginForm />;
  }

  return (
    <AppLayout>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route
          path="/fichas"
          element={
            <ProtectedRoute module="fichas">
              <FichasFinanceiras />
            </ProtectedRoute>
          }
        />
        <Route
          path="/contratos"
          element={
            <ProtectedRoute module="contratos">
              <Contratos />
            </ProtectedRoute>
          }
        />
        <Route
          path="/empenhos"
          element={
            <ProtectedRoute module="empenhos">
              <Empenhos />
            </ProtectedRoute>
          }
        />
        <Route
          path="/fornecedores"
          element={
            <ProtectedRoute module="fornecedores">
              <Fornecedores />
            </ProtectedRoute>
          }
        />
        <Route
          path="/unidades"
          element={
            <ProtectedRoute module="unidades">
              <Unidades />
            </ProtectedRoute>
          }
        />
        <Route
          path="/percapita"
          element={
            <ProtectedRoute module="percapita">
              <Percapita />
            </ProtectedRoute>
          }
        />
        <Route
          path="/pedidos"
          element={
            <ProtectedRoute module="pedidos">
              <Pedidos />
            </ProtectedRoute>
          }
        />
        <Route
          path="/confirmacoes"
          element={
            <ProtectedRoute module="confirmacao_relatorio">
              <Confirmacoes />
            </ProtectedRoute>
          }
        />
        <Route
          path="/estoque"
          element={
            <ProtectedRoute module="estoque">
              <Estoque />
            </ProtectedRoute>
          }
        />
        <Route
          path="/relatorios"
          element={
            <ProtectedRoute module="relatorios">
              <Relatorios />
            </ProtectedRoute>
          }
        />
        <Route
          path="/usuarios"
          element={
            <ProtectedRoute module="usuarios">
              <Usuarios />
            </ProtectedRoute>
          }
        />
        <Route
          path="/confirmacao-recebimento/:id"
          element={
            <ProtectedRoute module="confirmacao_recebimento">
              <ConfirmacaoRecebimento />
            </ProtectedRoute>
          }
        />
        <Route
          path="/saida-estoque-qrcode/:estoqueId"
          element={
            <ProtectedRoute module="estoque">
              <SaidaEstoqueQRCode />
            </ProtectedRoute>
          }
        />
        <Route
          path="/catalogo-qrcode"
          element={
            <ProtectedRoute module="catalogo_qrcode">
              <QRCodeCatalog />
            </ProtectedRoute>
          }
        />
        <Route
          path="/relatorios/movimentacao-responsavel"
          element={
            <ProtectedRoute module="relatorios">
              <RelatorioMovimentacaoResponsavel />
            </ProtectedRoute>
          }
        />
        <Route
          path="/recibos/imprimir/:id"
          element={
            <ProtectedRoute module="recibos">
              <ImprimirRecibo />
            </ProtectedRoute>
          }
        />
        <Route
          path="/recibos/imprimir-pedido/:pedidoId"
          element={
            <ProtectedRoute module="recibos">
              <ImprimirRecibosPedido />
            </ProtectedRoute>
          }
        />
        <Route
          path="/almoxarifado/entradas"
          element={
            <ProtectedRoute module="almoxarifado">
              <EntradasAlmoxarifado />
            </ProtectedRoute>
          }
        />
        <Route
          path="/almoxarifado/catalogo"
          element={
            <ProtectedRoute module="almoxarifado">
              <CatalogoInsumos />
            </ProtectedRoute>
          }
        />
        <Route
          path="/auditoria"
          element={
            <ProtectedRoute module="auditoria">
              <Auditoria />
            </ProtectedRoute>
          }
        />
        <Route
          path="/assistente"
          element={
            <ProtectedRoute module="assistente">
              <Assistente />
            </ProtectedRoute>
          }
        />
        <Route
          path="/configuracoes"
          element={
            <ProtectedRoute module="configuracoes">
              <Configuracoes />
            </ProtectedRoute>
          }
        />
        <Route
          path="/integracoes"
          element={
            <ProtectedRoute module="integracoes">
              <Integracoes />
            </ProtectedRoute>
          }
        />
        <Route path="*" element={<NotFound />} />
      </Routes>
      <DatabaseConnectionTest />
    </AppLayout>
  );
}

const App = () => (
  <QueryClientProvider client={queryClient}>
    <ThemeProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
    >
      <BrandingProvider>
        <AuthProvider>
          <TooltipProvider>
            <Toaster />
            <Sonner />
            <BrowserRouter>
              <ErrorBoundary>
              <AppContent />
            </ErrorBoundary>
            </BrowserRouter>
          </TooltipProvider>
        </AuthProvider>
      </BrandingProvider>
    </ThemeProvider>
  </QueryClientProvider>
);

export default App;
