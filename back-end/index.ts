import express, { Request, Response, NextFunction, RequestHandler, ErrorRequestHandler } from "express";
import cors from "cors";
import helmet from "helmet";
import {
  PrismaClient,
  Prisma,
  Recibo,
  UnidadeEducacional,
} from "@prisma/client";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import dotenv from "dotenv";
import puppeteer from "puppeteer";
import multer from "multer";
import xlsx from "xlsx";
import { registrarAssistente } from "./assistente";
import { registrarAuditoria, auditoriaDoRequest, intervaloDatas } from "./auditoria";
import {
  registrarFinanceiro,
  ErroNegocio,
  arredondarQtd,
  tipoUnidadeEducacional,
  consumirSaldoEmpenho,
  consumirSaldoComplementar,
  devolverSaldoNaoEntregue,
} from "./financeiro";
import { registrarOfficeHealth } from "./health";
import { criarPortaoDeAcesso, criarLimiteLogin, rotaPublica } from "./permissoes";
import { dadosFornecedor, dadosPercapita, ErroValidacao, cpfOuCnpjValido, normalizarCNPJ } from "./validacao";

dotenv.config();

const prisma = new PrismaClient();
const app = express();

app.set("trust proxy", 1);

// Registra rotas do protocolo office-health/1 (manifesto, liveness, deep e versão)
registrarOfficeHealth({ app, prisma });

// Cabeçalhos de segurança. A API só devolve JSON e PDF, então a CSP pode ser a
// mais fechada; o PDF é baixado, não roda script no domínio da API.
app.disable("x-powered-by");
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
    },
    crossOriginResourcePolicy: { policy: "same-site" },
  })
);

// Só o front do próprio sistema chama a API pelo navegador. FRONTEND_URL (e
// CORS_ORIGINS, separadas por vírgula) dizem quais origens; sem Origin (curl,
// o próprio servidor buscando dados para os PDFs) a requisição segue normal.
const ORIGENS_PERMITIDAS = [process.env.FRONTEND_URL, ...(process.env.CORS_ORIGINS ?? "").split(",")]
  .map((o) => (o ?? "").trim().replace(/\/+$/, ""))
  .filter(Boolean);
if (ORIGENS_PERMITIDAS.length === 0) {
  if (process.env.NODE_ENV === "production") {
    console.error("[CONFIG] FRONTEND_URL ausente: defina o endereço do front (ex.: https://merenda.exemplo.gov.br).");
    process.exit(1);
  }
  ORIGENS_PERMITIDAS.push("http://localhost:8080", "http://127.0.0.1:8080");
}
app.use(
  cors({
    origin: (origem, responder) =>
      responder(null, !origem || ORIGENS_PERMITIDAS.includes(origem)),
  })
);
// Planilhas de importação: uma por envio, até 10 MB, lidas em memória.
const LIMITE_PLANILHA_BYTES = 10 * 1024 * 1024;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: LIMITE_PLANILHA_BYTES, files: 1, fields: 20 },
});

// Assina e confere os tokens de login. Sem um segredo próprio, qualquer um que conheça o
// código consegue forjar um token de administrador; por isso o servidor nem sobe sem ele.
const JWT_SECRET = (process.env.JWT_SECRET ?? "").trim();
{
  const producao = process.env.NODE_ENV === "production";
  const exemplo = JWT_SECRET === "troque-por-um-valor-aleatorio-longo";
  if (!JWT_SECRET || (producao && (JWT_SECRET.length < 32 || exemplo))) {
    console.error(
      "[CONFIG] JWT_SECRET ausente ou fraco. Defina um valor aleatório de pelo menos 32 caracteres " +
        "(node -e \"console.log(require('crypto').randomBytes(48).toString('hex'))\")."
    );
    process.exit(1);
  }
}

// Estilo comum dos PDFs de relatório: fonte compacta, tabelas que quebram o texto dentro da
// página (nada passa da margem), cabeçalho da tabela repetido a cada página e linhas que
// não são cortadas no meio. As margens da página vêm das opções do PDF (abaixo).
const CSS_PDF_RELATORIO = `
  * { box-sizing: border-box; }
  body { font-family: sans-serif; font-size: 11px; color: #222; margin: 0; padding: 0; }
  h1 { color: #333; font-size: 18px; margin: 0 0 12px; }
  h2 { font-size: 14px; margin: 0 0 6px; }
  h3 { font-size: 12px; margin: 0 0 6px; }
  p { margin: 3px 0; }
  .section { margin-bottom: 14px; border: 1px solid #ccc; padding: 10px; border-radius: 5px; }
  .subsection { margin-bottom: 12px; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; }
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; }
  th, td { border: 1px solid #ddd; padding: 4px 6px; text-align: left; vertical-align: top;
           font-size: 10px; word-break: normal; overflow-wrap: break-word; }
  th { background-color: #f2f2f2; }
`;

// Opções do PDF: margens reais, fundo impresso e rodapé com número de página.
// Paisagem para relatórios com tabela larga.
const opcoesPdfRelatorio = (paisagem = false) => ({
  format: "A4" as const,
  landscape: paisagem,
  printBackground: true,
  margin: { top: "12mm", right: "10mm", bottom: "16mm", left: "10mm" },
  displayHeaderFooter: true,
  headerTemplate: "<span></span>",
  footerTemplate:
    '<div style="width:100%;font-size:8px;color:#888;text-align:center;font-family:sans-serif;">Página <span class="pageNumber"></span> de <span class="totalPages"></span></div>',
});

interface PlanilhaUnidadeRow {
  nome?: string;
  codigo?: string | number;
  email?: string;
  telefone?: string | number;
  endereco?: string;
  ativo?: string | boolean;
  estudantesBercario?: number;
  estudantesMaternal?: number;
  estudantesPreEscola?: number;
  estudantesRegular?: number;
  estudantesIntegral?: number;
  estudantesEja?: number;
}

// Interface estendida para incluir userId no request
interface AuthenticatedRequest extends Request {
  userId?: string;
  user?: {
    id: string;
    categoria: string;
    nome: string;
  };
  unidadesPermitidas?: string[];
  // Preenchido quando um administrador está navegando como outro usuário.
  impersonatedBy?: string;
}

// Define a tipagem esperada do payload JWT
interface JwtPayload {
  userId: string;
  categoria: string;
  nome: string;
  impersonatedBy?: string;
}

const CATEGORIA_ADMIN = "administracao_tecnica";

// Restringe a rota a determinadas categorias. Deve vir depois de authenticateToken.
const requireCategoria =
  (...categorias: string[]) =>
  (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.user || !categorias.includes(req.user.categoria)) {
      return res
        .status(403)
        .json({ error: "Você não tem permissão para realizar esta ação." });
    }
    next();
  };

const requireAdmin = requireCategoria(CATEGORIA_ADMIN);

// Perfis presos a unidades (comissão, nutricionistas externas) só enxergam as unidades
// vinculadas ao usuário; os demais, todas.
const filtroUnidadesDoUsuario = (req: Request) => {
  const permitidas = (req as AuthenticatedRequest).unidadesPermitidas;
  return permitidas ? { id: { in: permitidas } } : {};
};
const podeVerUnidade = (req: Request, unidadeId: string) => {
  const permitidas = (req as AuthenticatedRequest).unidadesPermitidas;
  return !permitidas || permitidas.includes(unidadeId);
};

// ALTERAÇÃO: O middleware de autenticação agora busca as unidades vinculadas ao usuário, se aplicável.
const authenticateToken = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) => {
  // O portão da API já autenticou esta requisição.
  if (req.user) return next();

  const authHeader = req.headers["authorization"];
  const token = authHeader && authHeader.split(" ")[1];

  if (!token) {
    return res.status(401).json({ error: "Token de acesso requerido" });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ["HS256"] }) as JwtPayload;
    if (!decoded || typeof decoded !== "object" || !decoded.userId) {
      return res.status(403).json({ error: "Token inválido" });
    }

    const { userId, categoria, nome, impersonatedBy } = decoded;
    req.userId = userId;
    req.user = { id: userId, categoria, nome };
    req.impersonatedBy = impersonatedBy;

    // COMENTÁRIO: Se o usuário pertence a uma categoria com acesso restrito,
    // busca os IDs das unidades educacionais às quais ele está vinculado.
    if (
      ["comissao_recebimento", "nutricionistas_externas"].includes(categoria)
    ) {
      const usuarioComUnidades = await prisma.usuario.findUnique({
        where: { id: userId },
        select: {
          unidadesEducacionais: {
            select: { id: true },
          },
        },
      });

      if (usuarioComUnidades) {
        req.unidadesPermitidas = usuarioComUnidades.unidadesEducacionais.map(
          (u) => u.id
        );
      } else {
        // Se o usuário não for encontrado, nega o acesso.
        req.unidadesPermitidas = [];
      }
    }

    next();
  } catch (err) {
    return res.status(403).json({ error: "Token inválido ou expirado" });
  }
};

// NOVO: Middleware para autenticação opcional.
// Ele anexa os dados do usuário se um token válido for fornecido, mas não bloqueia a requisição se não houver token.
const optionalAuthenticateToken = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) => {
  const authHeader = req.headers["authorization"];
  const token = authHeader && authHeader.split(" ")[1];

  if (!token) {
    // Se não há token, tudo bem, apenas prossiga.
    return next();
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ["HS256"] }) as JwtPayload;
    if (decoded && typeof decoded === "object" && decoded.userId) {
      const { userId, categoria, nome } = decoded;
      req.userId = userId;
      req.user = { id: userId, categoria, nome };

      // Se for um usuário restrito, busca suas unidades permitidas.
      if (
        ["comissao_recebimento", "nutricionistas_externas"].includes(categoria)
      ) {
        const usuarioComUnidades = await prisma.usuario.findUnique({
          where: { id: userId },
          select: { unidadesEducacionais: { select: { id: true } } },
        });
        req.unidadesPermitidas =
          usuarioComUnidades?.unidadesEducacionais.map((u) => u.id) || [];
      }
    }
  } catch (err) {
    // Se o token for inválido, ignora o erro e continua como se o usuário não estivesse logado.
  }

  return next();
};

// O corpo JSON só é lido depois do login: sem token, só o login e a marca da tela
// de login leem corpo, e pequeno. Com login vale até 10 MB, porque fotos e
// assinaturas da confirmação de recebimento chegam em base64.
const corpoSemLogin = express.json({ limit: "100kb" });
const corpoComLogin = express.json({ limit: "10mb" });
app.use("/api", (req: Request, res: Response, next: NextFunction) => {
  const caminho = req.baseUrl + req.path;
  if (req.method === "OPTIONS" || rotaPublica(req.method, caminho)) {
    return corpoSemLogin(req, res, next);
  }
  authenticateToken(req as AuthenticatedRequest, res, (erro?: unknown) =>
    erro ? next(erro) : corpoComLogin(req, res, next)
  );
});

// Toda rota de /api exige login e permissão do perfil (matriz em permissoes.ts),
// menos o login e a marca da tela de login. Vale também para as rotas registradas
// depois em assistente.ts, financeiro.ts e auditoria.ts.
app.use(
  "/api",
  criarPortaoDeAcesso(authenticateToken as unknown as RequestHandler)
);

interface DadosAtualizacaoUsuario {
  nome?: string;
  email?: string;
  senha?: string;
  categoria?: string;
  ativo?: boolean;
}
// --- ROTAS DE AUTENTICAÇÃO ---

// Até 10 falhas por e-mail e 50 por IP a cada 15 minutos; depois, 429 até a janela passar.
const limiteLogin = criarLimiteLogin({ maxPorEmail: 10, maxPorIp: 50, janelaMs: 15 * 60_000 });
// Mesma resposta para e-mail inexistente, conta inativa e senha errada: não revela quem tem conta.
const CREDENCIAIS_INVALIDAS = "E-mail ou senha inválidos.";
const HASH_FICTICIO = bcrypt.hashSync("sem-usuario", 10);

// Login
app.post("/api/auth/login", limiteLogin.bloquear, async (req: Request, res: Response) => {
  const { email, senha } = req.body ?? {};

  // Texto puro: um objeto aqui viraria filtro do Prisma ({ contains: ... }).
  if (typeof email !== "string" || typeof senha !== "string" || !email || !senha) {
    return res.status(400).json({ error: "Informe e-mail e senha." });
  }

  try {
    const usuario = await prisma.usuario.findUnique({
      where: { email: email.trim() },
      include: {
        unidadesEducacionais: {
          select: { id: true, nome: true },
          orderBy: { nome: "asc" },
        },
      },
    });

    // Compara mesmo sem usuário, para o tempo de resposta não denunciar e-mails cadastrados.
    const senhaValida = await bcrypt.compare(
      senha,
      usuario?.senha ?? HASH_FICTICIO
    );
    if (!usuario || !usuario.ativo || !senhaValida) {
      limiteLogin.registrarFalha(req);
      return res.status(401).json({ error: CREDENCIAIS_INVALIDAS });
    }
    limiteLogin.limpar(req);

    const token = jwt.sign(
      {
        userId: usuario.id,
        email: usuario.email,
        categoria: usuario.categoria,
        nome: usuario.nome,
      },
      JWT_SECRET,
      { expiresIn: "24h" }
    );

    res.json({
      token,
      usuario,
    });
  } catch (error) {
    console.error("Erro no login:", error);
    res.status(500).json({ error: "Erro interno do servidor" });
  }
});

// Verificar token
app.get(
  "/api/auth/me",
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const usuario = await prisma.usuario.findUnique({
        where: { id: req.userId },
        include: {
          unidadesEducacionais: {
            select: { id: true, nome: true },
            orderBy: { nome: "asc" },
          },
        },
      });

      if (!usuario) {
        return res.status(404).json({ error: "Usuário não encontrado" });
      }

      res.json({ ...usuario, impersonatedBy: req.impersonatedBy ?? null });
    } catch (error) {
      console.error("Erro ao buscar usuário:", error);
      res.status(500).json({ error: "Erro interno do servidor" });
    }
  }
);

// Impersonação: o administrador acessa o sistema como outro usuário.
// O token emitido carrega a categoria e as unidades do alvo (as regras de acesso
// continuam valendo normalmente) e a claim impersonatedBy para auditoria.
app.post(
  "/api/auth/impersonate/:userId",
  authenticateToken,
  requireAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const { userId } = req.params;

    if (req.impersonatedBy) {
      return res
        .status(403)
        .json({ error: "Encerre a sessão atual antes de acessar como outro usuário." });
    }
    if (userId === req.userId) {
      return res.status(400).json({ error: "Você já está logado com este usuário." });
    }

    try {
      const alvo = await prisma.usuario.findUnique({
        where: { id: userId },
        include: {
          unidadesEducacionais: {
            select: { id: true, nome: true },
            orderBy: { nome: "asc" },
          },
        },
      });

      if (!alvo || !alvo.ativo) {
        return res.status(404).json({ error: "Usuário não encontrado ou inativo." });
      }

      await prisma.impersonacaoLog.create({
        data: {
          adminId: req.userId!,
          alvoId: alvo.id,
          ip: req.ip,
          userAgent: req.headers["user-agent"]?.slice(0, 255),
        },
      });
      console.log(
        `[IMPERSONACAO] ${req.user!.nome} (${req.userId}) acessou como ${alvo.nome} (${alvo.id}) - ${alvo.categoria}`
      );

      const token = jwt.sign(
        {
          userId: alvo.id,
          email: alvo.email,
          categoria: alvo.categoria,
          nome: alvo.nome,
          impersonatedBy: req.userId,
        },
        JWT_SECRET,
        { expiresIn: "2h" }
      );

      const { senha: _senha, ...usuario } = alvo;
      res.json({ token, usuario: { ...usuario, impersonatedBy: req.userId } });
    } catch (error) {
      console.error("Erro ao impersonar usuário:", error);
      res.status(500).json({ error: "Não foi possível acessar como este usuário." });
    }
  }
);

// Auditoria das impersonações. Com ?format=csv devolve o arquivo para download.
app.get(
  "/api/auth/impersonacoes",
  authenticateToken,
  requireAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    if (req.impersonatedBy) {
      return res.status(403).json({ error: "Ação indisponível durante a impersonação." });
    }

    try {
      const { inicio, fim, format } = req.query;
      const createdAt = intervaloDatas(inicio, fim);

      const registros = await prisma.impersonacaoLog.findMany({
        where: createdAt.gte || createdAt.lte ? { createdAt } : {},
        include: {
          admin: { select: { nome: true, email: true } },
          alvo: { select: { nome: true, email: true, categoria: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 5000,
      });

      if (format === "csv") {
        const escapar = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
        const linhas = [
          ["Data/Hora", "Administrador", "Email admin", "Usuário acessado", "Email alvo", "Perfil alvo", "IP", "Navegador"],
          ...registros.map((r) => [
            r.createdAt.toISOString(),
            r.admin.nome,
            r.admin.email,
            r.alvo.nome,
            r.alvo.email,
            r.alvo.categoria,
            r.ip,
            r.userAgent,
          ]),
        ].map((l) => l.map(escapar).join(";"));

        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="auditoria-impersonacao-${new Date().toISOString().slice(0, 10)}.csv"`
        );
        // BOM para o Excel abrir os acentos corretamente
        return res.send("﻿" + linhas.join("\r\n"));
      }

      res.json(registros);
    } catch (error) {
      console.error("Erro ao listar auditoria de impersonação:", error);
      res.status(500).json({ error: "Não foi possível buscar a auditoria." });
    }
  }
);

// --- PERSONALIZAÇÃO DA MARCA ---

const BRANDING_PADRAO = {
  nomePlataforma: "Merenda Flow",
  subtitulo: "Gestão de Alimentação Escolar",
  organizacao: null as string | null,
  textoAjuda: null as string | null,
  corPrimaria: null as string | null,
  corMenu: null as string | null,
  logo: null as string | null,
  favicon: null as string | null,
};

const REGEX_COR_HEX = /^#[0-9a-fA-F]{6}$/;
const REGEX_IMAGEM_DATA_URL =
  /^data:image\/(png|jpeg|webp|gif|svg\+xml|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/=]+$/;
const LIMITE_IMAGEM_BYTES = 700 * 1024;

// Valida os campos recebidos e devolve apenas os que foram enviados (ou um erro).
function validarBranding(body: Record<string, unknown>) {
  const dados: Record<string, string | null> = {};

  for (const campo of ["nomePlataforma", "subtitulo"] as const) {
    if (body[campo] === undefined) continue;
    const valor = typeof body[campo] === "string" ? (body[campo] as string).trim() : "";
    const max = campo === "nomePlataforma" ? 60 : 120;
    if (!valor || valor.length > max) {
      return { erro: `${campo === "nomePlataforma" ? "Nome da plataforma" : "Subtítulo"} deve ter entre 1 e ${max} caracteres.` };
    }
    dados[campo] = valor;
  }

  // Textos opcionais do rodapé do login; vazio remove.
  for (const [campo, max] of [["organizacao", 120], ["textoAjuda", 160]] as const) {
    if (body[campo] === undefined) continue;
    const valor = typeof body[campo] === "string" ? (body[campo] as string).trim() : "";
    if (valor.length > max) {
      return { erro: `${campo === "organizacao" ? "Órgão" : "Texto de ajuda"} deve ter até ${max} caracteres.` };
    }
    dados[campo] = valor || null;
  }

  for (const campo of ["corPrimaria", "corMenu"] as const) {
    if (body[campo] === undefined) continue;
    const valor = body[campo];
    if (valor === null || valor === "") {
      dados[campo] = null;
    } else if (typeof valor === "string" && REGEX_COR_HEX.test(valor)) {
      dados[campo] = valor.toLowerCase();
    } else {
      return { erro: "As cores devem estar no formato hexadecimal, ex.: #1e9e6a." };
    }
  }

  for (const campo of ["logo", "favicon"] as const) {
    if (body[campo] === undefined) continue;
    const valor = body[campo];
    if (valor === null || valor === "") {
      dados[campo] = null;
    } else if (typeof valor === "string" && REGEX_IMAGEM_DATA_URL.test(valor)) {
      // tamanho aproximado do conteúdo decodificado
      if ((valor.length * 3) / 4 > LIMITE_IMAGEM_BYTES) {
        return { erro: `A imagem de ${campo} excede o limite de 700 KB.` };
      }
      dados[campo] = valor;
    } else {
      return { erro: `Formato de imagem inválido para ${campo}. Use PNG, JPG, WEBP, GIF, SVG ou ICO.` };
    }
  }

  return { dados };
}

// Pública: a tela de login precisa da marca antes de qualquer autenticação.
app.get("/api/configuracoes/branding", async (_req: Request, res: Response) => {
  try {
    const config = await prisma.configuracao.findUnique({ where: { id: "default" } });
    res.json(
      config
        ? {
            nomePlataforma: config.nomePlataforma,
            subtitulo: config.subtitulo,
            organizacao: config.organizacao,
            textoAjuda: config.textoAjuda,
            corPrimaria: config.corPrimaria,
            corMenu: config.corMenu,
            logo: config.logo,
            favicon: config.favicon,
            updatedAt: config.updatedAt,
          }
        : BRANDING_PADRAO
    );
  } catch (error) {
    console.error("Erro ao buscar configurações:", error);
    // Falha na leitura não deve impedir o sistema de abrir com a marca padrão.
    res.json(BRANDING_PADRAO);
  }
});

app.put(
  "/api/configuracoes/branding",
  authenticateToken,
  requireAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const { dados, erro } = validarBranding(req.body ?? {});
    if (erro || !dados) {
      return res.status(400).json({ error: erro });
    }

    try {
      const config = await prisma.configuracao.upsert({
        where: { id: "default" },
        update: dados,
        create: { id: "default", ...dados },
      });
      console.log(`[CONFIGURACAO] Marca atualizada por ${req.user!.nome} (${req.userId})`);
      // Nunca devolver o registro inteiro: ele inclui a chave da OpenAI (cifrada).
      res.json({
        nomePlataforma: config.nomePlataforma,
        subtitulo: config.subtitulo,
        organizacao: config.organizacao,
        textoAjuda: config.textoAjuda,
        corPrimaria: config.corPrimaria,
        corMenu: config.corMenu,
        logo: config.logo,
        favicon: config.favicon,
        updatedAt: config.updatedAt,
      });
    } catch (error) {
      console.error("Erro ao salvar configurações:", error);
      res.status(500).json({ error: "Não foi possível salvar as configurações." });
    }
  }
);

// Restaura a marca padrão.
app.delete(
  "/api/configuracoes/branding",
  authenticateToken,
  requireAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      // Só os campos de marca: a linha também guarda a chave do assistente de voz.
      await prisma.configuracao.updateMany({
        where: { id: "default" },
        data: {
          nomePlataforma: BRANDING_PADRAO.nomePlataforma,
          subtitulo: BRANDING_PADRAO.subtitulo,
          organizacao: null,
          textoAjuda: null,
          corPrimaria: null,
          corMenu: null,
          logo: null,
          favicon: null,
        },
      });
      console.log(`[CONFIGURACAO] Marca restaurada ao padrão por ${req.user!.nome} (${req.userId})`);
      res.json(BRANDING_PADRAO);
    } catch (error) {
      console.error("Erro ao restaurar configurações:", error);
      res.status(500).json({ error: "Não foi possível restaurar as configurações." });
    }
  }
);

// --- ROTAS DE USUÁRIOS ---

// Listar usuários
app.get(
  "/api/usuarios",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response) => {
    const { q } = req.query;
    try {
      const usuarios = await prisma.usuario.findMany({
        where: q
          ? {
              OR: [
                { nome: { contains: q as string, mode: "insensitive" } },
                { email: { contains: q as string, mode: "insensitive" } },
              ],
            }
          : {},
        select: {
          id: true,
          nome: true,
          email: true,
          categoria: true,
          ativo: true,
          createdAt: true,
          _count: {
            select: { unidadesEducacionais: true },
          },
        },
        orderBy: { nome: "asc" },
      });
      res.json(usuarios);
    } catch (error) {
      console.error("Erro ao buscar usuários:", error);
      res.status(500).json({ error: "Não foi possível buscar os usuários." });
    }
  }
);

// Buscar usuário por ID
app.get(
  "/api/usuarios/:id",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response) => {
    const { id } = req.params;
    try {
      const usuario = await prisma.usuario.findUnique({
        where: { id },
        select: {
          id: true,
          nome: true,
          email: true,
          categoria: true,
          ativo: true,
          createdAt: true,
          unidadesEducacionais: {
            select: {
              id: true,
              nome: true,
              codigo: true,
            },
          },
        },
      });

      if (usuario) {
        res.json(usuario);
      } else {
        res.status(404).json({ error: "Usuário não encontrado." });
      }
    } catch (error) {
      console.error("Erro ao buscar usuário:", error);
      res.status(500).json({ error: "Não foi possível buscar o usuário." });
    }
  }
);

// Criar usuário
app.post(
  "/api/usuarios",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response) => {
    const { nome, email, senha, categoria, ativo } = req.body;

    try {
      const senhaHash = await bcrypt.hash(senha, 10);

      const novoUsuario = await prisma.usuario.create({
        data: {
          nome,
          email,
          senha: senhaHash,
          categoria,
          ativo: ativo ?? true,
        },
        select: {
          id: true,
          nome: true,
          email: true,
          categoria: true,
          ativo: true,
          createdAt: true,
        },
      });

      res.status(201).json(novoUsuario);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === "P2002") {
          return res.status(409).json({ error: "Este email já está em uso." });
        }
      }
      console.error("Erro ao criar usuário:", error);
      res.status(500).json({ error: "Não foi possível criar o usuário." });
    }
  }
);

// Atualizar usuário
app.put(
  "/api/usuarios/:id",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const { nome, email, senha, categoria, ativo } = req.body;

    try {
      const dadosAtualizacao: DadosAtualizacaoUsuario = {
        nome,
        email,
        categoria,
        ativo,
      };

      if (senha) {
        dadosAtualizacao.senha = await bcrypt.hash(senha, 10);
      }

      const usuarioAtualizado = await prisma.usuario.update({
        where: { id },
        data: dadosAtualizacao,
        select: {
          id: true,
          nome: true,
          email: true,
          categoria: true,
          ativo: true,
          createdAt: true,
        },
      });

      res.json(usuarioAtualizado);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === "P2002") {
          return res.status(409).json({ error: "Este email já está em uso." });
        }
      }
      console.error("Erro ao atualizar usuário:", error);
      res.status(500).json({ error: "Não foi possível atualizar o usuário." });
    }
  }
);

// Deletar usuário
app.delete(
  "/api/usuarios/:id",
  authenticateToken,
  requireAdmin,
  async (req: Request, res: Response) => {
    const { id } = req.params;
    try {
      await prisma.usuario.delete({ where: { id } });
      res.status(204).send();
    } catch (error) {
      console.error("Erro ao deletar usuário:", error);
      res.status(500).json({ error: "Não foi possível deletar o usuário." });
    }
  }
);

// --- NOVAS ROTAS PARA VINCULAÇÃO DE USUÁRIO E UNIDADE ---

// COMENTÁRIO: Esta rota permite vincular uma unidade educacional a um usuário.
app.post(
  "/api/usuarios/:userId/unidades",
  authenticateToken,
  requireAdmin,
  async (req, res) => {
    const { userId } = req.params;
    const { unidadeId } = req.body;

    if (!unidadeId) {
      return res.status(400).json({ error: "O ID da Unidade é obrigatório." });
    }

    try {
      await prisma.usuario.update({
        where: { id: userId },
        data: {
          unidadesEducacionais: {
            connect: { id: unidadeId },
          },
        },
      });
      res.status(200).json({ message: "Unidade vinculada com sucesso." });
    } catch (error) {
      console.error("Erro ao vincular unidade ao usuário:", error);
      res.status(500).json({ error: "Não foi possível vincular a unidade." });
    }
  }
);

// COMENTÁRIO: Esta rota permite desvincular uma unidade educacional de um usuário.
app.delete(
  "/api/usuarios/:userId/unidades/:unidadeId",
  authenticateToken,
  requireAdmin,
  async (req, res) => {
    const { userId, unidadeId } = req.params;

    try {
      await prisma.usuario.update({
        where: { id: userId },
        data: {
          unidadesEducacionais: {
            disconnect: { id: unidadeId },
          },
        },
      });
      res.status(200).json({ message: "Unidade desvinculada com sucesso." });
    } catch (error) {
      console.error("Erro ao desvincular unidade do usuário:", error);
      res
        .status(500)
        .json({ error: "Não foi possível desvincular a unidade." });
    }
  }
);

// COMENTÁRIO: Lista todos os fornecedores.
app.get("/api/fornecedores", async (req: Request, res: Response) => {
  const { q } = req.query;
  const qStr = typeof q === "string" ? q.trim() : "";
  const qDoc = qStr ? normalizarCNPJ(qStr) : "";
  try {
    const fornecedores = await prisma.fornecedor.findMany({
      where: qStr
        ? {
            OR: [
              { nome: { contains: qStr, mode: "insensitive" } },
              { cnpj: { contains: qStr, mode: "insensitive" } },
              ...(qDoc ? [{ cnpj: { contains: qDoc, mode: "insensitive" as const } }] : []),
              { email: { contains: qStr, mode: "insensitive" } },
            ],
          }
        : {},
      orderBy: { nome: "asc" },
    });
    res.json(fornecedores);
  } catch (error) {
    console.error("Erro ao buscar fornecedores:", error);
    res.status(500).json({ error: "Não foi possível buscar os fornecedores." });
  }
});

// COMENTÁRIO: Retorna uma lista simplificada de fornecedores ativos.
app.get("/api/fornecedores/lista", async (req: Request, res: Response) => {
  try {
    const fornecedores = await prisma.fornecedor.findMany({
      where: { ativo: true },
      select: { id: true, nome: true },
      orderBy: { nome: "asc" },
    });
    res.json(fornecedores);
  } catch (error) {
    console.error("Erro ao buscar lista de fornecedores:", error);
    res
      .status(500)
      .json({ error: "Não foi possível buscar a lista de fornecedores." });
  }
});

// COMENTÁRIO: Busca os dados completos de um único fornecedor.
app.get("/api/fornecedores/:id", async (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    const fornecedor = await prisma.fornecedor.findUnique({
      where: { id },
      include: {
        contratos: {
          // Inclui a relação 'contratos'
          orderBy: {
            dataInicio: "desc", // Ordena os contratos do mais novo para o mais antigo
          },
        },
      },
    });

    if (fornecedor) {
      res.json(fornecedor);
    } else {
      res.status(404).json({ error: "Fornecedor não encontrado." });
    }
  } catch (error) {
    console.error("Erro ao buscar fornecedor:", error);
    res.status(500).json({ error: "Não foi possível buscar o fornecedor." });
  }
});

// COMENTÁRIO: Cria um novo fornecedor.
app.post("/api/fornecedores", async (req: Request, res: Response) => {
  try {
    const novoFornecedor = await prisma.fornecedor.create({
      data: dadosFornecedor(req.body) as Prisma.FornecedorCreateInput,
    });
    res.status(201).json(novoFornecedor);
  } catch (error) {
    // ALTERAÇÃO: Removido ': any'
    // ALTERAÇÃO: Adicionada verificação de tipo para o erro do Prisma.
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === "P2002") {
        return res
          .status(409)
          .json({ error: `O campo ${error.meta?.target} já está em uso.` });
      }
    }
    if (error instanceof ErroValidacao) {
      return res.status(400).json({ error: error.message });
    }
    console.error("Erro ao criar fornecedor:", error);
    res.status(500).json({ error: "Não foi possível criar o fornecedor." });
  }
});

// COMENTÁRIO: Atualiza os dados de um fornecedor existente.
app.put("/api/fornecedores/:id", async (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    const atual = await prisma.fornecedor.findUnique({ where: { id }, select: { cnpj: true } });
    if (!atual) return res.status(404).json({ error: "Fornecedor não encontrado." });
    const fornecedorAtualizado = await prisma.fornecedor.update({
      where: { id },
      data: dadosFornecedor(req.body, { edicao: true, cnpjAtual: atual.cnpj }),
    });
    res.json(fornecedorAtualizado);
  } catch (error) {
    // ALTERAÇÃO: Removido ': any'
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === "P2002") {
        return res
          .status(409)
          .json({ error: `O campo ${error.meta?.target} já está em uso.` });
      }
    }
    if (error instanceof ErroValidacao) {
      return res.status(400).json({ error: error.message });
    }
    console.error("Erro ao atualizar fornecedor:", error);
    res.status(500).json({ error: "Não foi possível atualizar o fornecedor." });
  }
});

// COMENTÁRIO: Deleta um fornecedor.
app.delete("/api/fornecedores/:id", async (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    await prisma.fornecedor.delete({ where: { id } });
    res.status(204).send();
  } catch (error) {
    console.error("Erro ao deletar fornecedor:", error);
    res.status(500).json({ error: "Não foi possível deletar o fornecedor." });
  }
});

// --- EXPORTAR / IMPORTAR CONTRATOS E ITENS (XLSX/CSV) ---

const normalizarChavePlanilha = (chave: string) =>
  chave
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\s_-]+/g, "")
    .toLowerCase();

function lerPlanilhaBuffer(buffer: Buffer): xlsx.WorkBook {
  const isZipXlsx = buffer.length >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b;
  const isOleXls =
    buffer.length >= 4 &&
    buffer[0] === 0xd0 &&
    buffer[1] === 0xcf &&
    buffer[2] === 0x11 &&
    buffer[3] === 0xe0;

  if (isZipXlsx || isOleXls) {
    return xlsx.read(buffer, { type: "buffer" });
  }

  try {
    const utf8 = new TextDecoder("utf-8", { fatal: true })
      .decode(buffer)
      .replace(/^\uFEFF/, "");
    return xlsx.read(utf8, { type: "string", raw: true });
  } catch {
    const latin1 = new TextDecoder("windows-1252").decode(buffer);
    return xlsx.read(latin1, { type: "string", raw: true });
  }
}

function parseNumeroPlanilha(valor: unknown): number | null {
  if (valor === undefined || valor === null) return null;
  if (typeof valor === "number") {
    return Number.isFinite(valor) ? valor : NaN;
  }
  const texto = String(valor)
    .replace(/R\$/gi, "")
    .replace(/\u00a0/g, " ")
    .trim();
  if (!texto) return null;

  const limpo = texto.replace(/\s+/g, "");
  if (/^-?\d{1,3}(\.\d{3})*(,\d+)$/.test(limpo)) {
    return Number(limpo.replace(/\./g, "").replace(",", "."));
  }
  if (/^-?\d+(,\d+)$/.test(limpo)) {
    return Number(limpo.replace(",", "."));
  }
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(limpo)) {
    return Number(limpo.replace(/,/g, ""));
  }
  if (/^-?\d{1,3}(\.\d{3})+$/.test(limpo)) {
    return Number(limpo.replace(/\./g, ""));
  }
  return Number(limpo);
}

function criarDataUtcMeioDia(ano: number, mes: number, dia: number): Date | null {
  const d = new Date(Date.UTC(ano, mes - 1, dia, 12, 0, 0));
  if (
    d.getUTCFullYear() !== ano ||
    d.getUTCMonth() !== mes - 1 ||
    d.getUTCDate() !== dia
  ) {
    return null;
  }
  return d;
}

function parseDataPlanilha(valor: unknown): Date | null | "invalid" {
  if (valor === undefined || valor === null) return null;
  if (valor instanceof Date) {
    return isNaN(valor.getTime()) ? "invalid" : valor;
  }
  if (typeof valor === "number") {
    if (!Number.isFinite(valor) || valor < 1 || valor > 2958465) return "invalid";
    const parsed = xlsx.SSF.parse_date_code(valor);
    if (!parsed || !parsed.y || !parsed.m || !parsed.d) return "invalid";
    return criarDataUtcMeioDia(parsed.y, parsed.m, parsed.d) ?? "invalid";
  }

  const texto = String(valor).trim();
  if (!texto) return null;

  const isoMatch = texto.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/);
  if (isoMatch) {
    return (
      criarDataUtcMeioDia(
        Number(isoMatch[1]),
        Number(isoMatch[2]),
        Number(isoMatch[3])
      ) ?? "invalid"
    );
  }

  const brMatch = texto.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (brMatch) {
    return (
      criarDataUtcMeioDia(
        Number(brMatch[3]),
        Number(brMatch[2]),
        Number(brMatch[1])
      ) ?? "invalid"
    );
  }

  return "invalid";
}

const COLUNAS_PLANILHA_CONTRATOS = [
  "ContratoNumero",
  "DataInicio",
  "DataFim",
  "ValorTotalContrato",
  "FornecedorCNPJ",
  "FornecedorNome",
  "FornecedorEmail",
  "FornecedorTelefone",
  "FornecedorEndereco",
  "ItemNome",
  "ItemUnidadeSigla",
  "ItemQuantidadeOriginal",
  "ItemValorUnitario",
  "ItemGramagemPorPacote",
] as const;

const LARGURAS_COLUNAS_CONTRATOS = [
  { wch: 18 },
  { wch: 14 },
  { wch: 14 },
  { wch: 18 },
  { wch: 18 },
  { wch: 32 },
  { wch: 28 },
  { wch: 18 },
  { wch: 32 },
  { wch: 32 },
  { wch: 16 },
  { wch: 22 },
  { wch: 18 },
  { wch: 22 },
];

interface PlanilhaContratoRow {
  ContratoNumero?: unknown;
  DataInicio?: unknown;
  DataFim?: unknown;
  ValorTotalContrato?: unknown;
  FornecedorCNPJ?: unknown;
  FornecedorNome?: unknown;
  FornecedorEmail?: unknown;
  FornecedorTelefone?: unknown;
  FornecedorEndereco?: unknown;
  ItemNome?: unknown;
  ItemUnidadeSigla?: unknown;
  ItemQuantidadeOriginal?: unknown;
  ItemValorUnitario?: unknown;
  ItemGramagemPorPacote?: unknown;
}

const MAPA_COLUNAS_CONTRATOS: Record<string, keyof PlanilhaContratoRow> = {
  contratonumero: "ContratoNumero",
  numero: "ContratoNumero",
  numerocontrato: "ContratoNumero",
  datainicio: "DataInicio",
  datafim: "DataFim",
  valortotalcontrato: "ValorTotalContrato",
  valortotal: "ValorTotalContrato",
  fornecedorcnpj: "FornecedorCNPJ",
  fornecedorcpfcnpj: "FornecedorCNPJ",
  fornecedorcpf: "FornecedorCNPJ",
  cpfcnpj: "FornecedorCNPJ",
  cnpj: "FornecedorCNPJ",
  cpf: "FornecedorCNPJ",
  fornecedornome: "FornecedorNome",
  fornecedoremail: "FornecedorEmail",
  fornecedortelefone: "FornecedorTelefone",
  fornecedorendereco: "FornecedorEndereco",
  itemnome: "ItemNome",
  produto: "ItemNome",
  itemunidadesigla: "ItemUnidadeSigla",
  unidadesigla: "ItemUnidadeSigla",
  unidade: "ItemUnidadeSigla",
  itemquantidadeoriginal: "ItemQuantidadeOriginal",
  quantidade: "ItemQuantidadeOriginal",
  itemvalorunitario: "ItemValorUnitario",
  valorunitario: "ItemValorUnitario",
  itemgramagemporpacote: "ItemGramagemPorPacote",
  gramagemporpacote: "ItemGramagemPorPacote",
};

const extrairLinhaContrato = (rawRow: Record<string, unknown>): PlanilhaContratoRow => {
  const resultado: Record<string, unknown> = {};
  for (const [chave, valor] of Object.entries(rawRow)) {
    const campo = MAPA_COLUNAS_CONTRATOS[normalizarChavePlanilha(chave)];
    if (campo) {
      resultado[campo] = valor;
    }
  }
  return resultado as PlanilhaContratoRow;
};

const SIGLAS_UNIDADE_CONTRATO: Record<string, string> = {
  KG: "Kg",
  QUILOGRAMA: "Kg",
  KILOGRAMA: "Kg",
  L: "L",
  LITRO: "L",
  UN: "Un",
  UND: "Un",
  UNID: "Un",
  UNIDADE: "Un",
  CX: "Cx",
  CAIXA: "Cx",
  PCT: "Pct",
  PACOTE: "Pct",
  G: "g",
  GRAMA: "g",
};

app.get("/api/contratos/template", authenticateToken, async (_req: Request, res: Response) => {
  try {
    const workbook = xlsx.utils.book_new();

    const wsContratos = xlsx.utils.aoa_to_sheet([[...COLUNAS_PLANILHA_CONTRATOS]]);
    wsContratos["!cols"] = LARGURAS_COLUNAS_CONTRATOS;
    xlsx.utils.book_append_sheet(workbook, wsContratos, "Contratos_e_Itens");

    const instrucoes = [
      ["Coluna", "Obrigatoriedade", "Descrição / Exemplo"],
      ["ContratoNumero", "Obrigatório", "Número único do contrato. Para vários itens do mesmo contrato, repita os dados do contrato e do fornecedor nas linhas seguintes. Ex.: 2.06.094.2026"],
      ["DataInicio", "Opcional", "Data de início (AAAA-MM-DD ou DD/MM/AAAA). Padrão: 01/01 do ano atual. Ex.: 2026-01-15"],
      ["DataFim", "Opcional", "Data de término (AAAA-MM-DD ou DD/MM/AAAA). Padrão: 31/12 do ano da DataInicio. Ex.: 2026-12-31"],
      ["ValorTotalContrato", "Opcional", "Valor global do contrato. Se ficar em branco ou 0, será calculado automaticamente pela soma (Quantidade x Valor Unitário) dos itens."],
      ["FornecedorCNPJ", "Obrigatório", "CPF ou CNPJ válido do fornecedor (com ou sem pontuação). Aceita coluna FornecedorCNPJ ou CPF/CNPJ. Ex.: 000.000.000-00 ou 00.000.000/0001-91"],
      ["FornecedorNome", "Opcional*", "Razão social do fornecedor (recomendado ao cadastrar novo fornecedor)."],
      ["FornecedorEmail", "Opcional", "E-mail único do fornecedor. Se vazio ao criar um novo, será gerado um identificador provisório único."],
      ["FornecedorTelefone", "Opcional", "Telefone de contato do fornecedor. Ex.: (83) 99999-0000"],
      ["FornecedorEndereco", "Opcional", "Endereço do fornecedor."],
      ["ItemNome", "Opcional*", "Nome/descrição do item contratado. Obrigatório se quiser cadastrar itens na linha. Ex.: Abacaxi Pérola"],
      ["ItemUnidadeSigla", "Obrigatório com ItemNome", "Sigla da unidade (Kg, g, L, Un, UND, Cx, Pct). Ex.: Kg"],
      ["ItemQuantidadeOriginal", "Obrigatório com ItemNome", "Quantidade contratada (> 0). Aceita ponto ou vírgula decimal. Ex.: 60000"],
      ["ItemValorUnitario", "Opcional*", "Valor unitário do item (>= 0). Aceita R$, ponto ou vírgula decimal. Ex.: 7,20"],
      ["ItemGramagemPorPacote", "Opcional", "Gramagem em gramas quando o item for em pacotes/unidades (opcional). Ex.: 500"],
    ];
    const wsInstrucoes = xlsx.utils.aoa_to_sheet(instrucoes);
    wsInstrucoes["!cols"] = [{ wch: 26 }, { wch: 24 }, { wch: 84 }];
    xlsx.utils.book_append_sheet(workbook, wsInstrucoes, "Instrucoes");

    const excelBuffer = xlsx.write(workbook, { bookType: "xlsx", type: "buffer" });

    res.setHeader("Content-Disposition", 'attachment; filename="template_contratos.xlsx"');
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.send(excelBuffer);
  } catch (error) {
    console.error("Erro ao gerar planilha modelo de contratos:", error);
    res.status(500).json({ error: "Falha ao gerar a planilha modelo de contratos." });
  }
});

app.get('/api/contratos/exportar-dados', authenticateToken, async (req: Request, res: Response) => {
  try {
    const contratos = await prisma.contrato.findMany({
      orderBy: { numero: 'asc' },
      include: {
        fornecedor: true,
        itens: {
          include: { unidadeMedida: true },
          orderBy: { nome: 'asc' },
        }
      }
    });

    const rows = [];
    for (const c of contratos) {
      if (c.itens.length === 0) {
        // Se contrato não tem itens, exporta mesmo assim com itens vazios
        rows.push({
          ContratoNumero: c.numero,
          DataInicio: c.dataInicio ? c.dataInicio.toISOString().substring(0, 10) : '',
          DataFim: c.dataFim ? c.dataFim.toISOString().substring(0, 10) : '',
          ValorTotalContrato: c.valorTotal,
          FornecedorCNPJ: c.fornecedor.cnpj,
          FornecedorNome: c.fornecedor.nome,
          FornecedorEmail: c.fornecedor.email,
          FornecedorTelefone: c.fornecedor.telefone || '',
          FornecedorEndereco: c.fornecedor.endereco || '',
          ItemNome: '',
          ItemUnidadeSigla: '',
          ItemQuantidadeOriginal: 0,
          ItemValorUnitario: 0,
          ItemGramagemPorPacote: ''
        });
        continue;
      }

      for (const item of c.itens) {
        rows.push({
          ContratoNumero: c.numero,
          DataInicio: c.dataInicio ? c.dataInicio.toISOString().substring(0, 10) : '',
          DataFim: c.dataFim ? c.dataFim.toISOString().substring(0, 10) : '',
          ValorTotalContrato: c.valorTotal,
          FornecedorCNPJ: c.fornecedor.cnpj,
          FornecedorNome: c.fornecedor.nome,
          FornecedorEmail: c.fornecedor.email,
          FornecedorTelefone: c.fornecedor.telefone || '',
          FornecedorEndereco: c.fornecedor.endereco || '',
          ItemNome: item.nome,
          ItemUnidadeSigla: item.unidadeMedida?.sigla || 'Un',
          ItemQuantidadeOriginal: item.quantidadeOriginal,
          ItemValorUnitario: item.valorUnitario,
          ItemGramagemPorPacote: item.gramagemPorPacote ?? ''
        });
      }
    }

    const worksheet = xlsx.utils.json_to_sheet(rows, {
      header: [...COLUNAS_PLANILHA_CONTRATOS],
    });
    worksheet['!cols'] = LARGURAS_COLUNAS_CONTRATOS;
    const workbook = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(workbook, worksheet, 'Contratos_e_Itens');

    const excelBuffer = xlsx.write(workbook, { bookType: 'xlsx', type: 'buffer' });

    res.setHeader('Content-Disposition', 'attachment; filename="contratos_exportados.xlsx"');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(excelBuffer);
  } catch (error) {
    console.error('Erro ao exportar contratos:', error);
    res.status(500).json({ error: 'Falha ao exportar os dados.' });
  }
});

app.post('/api/contratos/importar-dados', authenticateToken, upload.single('file'), async (req: Request, res: Response) => {
  if (!req.file) return res.status(400).json({ error: 'Arquivo não enviado.' });

  try {
    const workbook = lerPlanilhaBuffer(req.file.buffer);
    const sheetName = workbook.SheetNames[0];
    if (!sheetName) {
      return res.status(400).json({ error: 'A planilha não possui abas válidas.' });
    }
    const worksheet = workbook.Sheets[sheetName];
    const rawRows = xlsx.utils.sheet_to_json<Record<string, unknown>>(worksheet, {
      defval: '',
    });

    const linhasPreenchidas = rawRows
      .map((row, idx) => ({ row, rowIndex: idx + 2 }))
      .filter(({ row }) =>
        Object.values(row).some(
          (v) => v !== undefined && v !== null && String(v).trim() !== ''
        )
      );

    if (linhasPreenchidas.length === 0) {
      return res.status(400).json({ error: 'A planilha está vazia.' });
    }

    const [fornecedoresExistentes, contratosExistentes] = await Promise.all([
      prisma.fornecedor.findMany(),
      prisma.contrato.findMany(),
    ]);

    const mapaFornecedorPorCnpj = new Map<string, typeof fornecedoresExistentes[number]>();
    const mapaFornecedorPorEmail = new Map<string, typeof fornecedoresExistentes[number]>();
    for (const f of fornecedoresExistentes) {
      mapaFornecedorPorCnpj.set(normalizarCNPJ(f.cnpj), f);
      if (f.email) {
        mapaFornecedorPorEmail.set(f.email.trim().toLowerCase(), f);
      }
    }

    const mapaContratosExistentes = new Map(
      contratosExistentes.map((c) => [c.numero.trim(), c])
    );

    const errors: { row: number; messages: string[] }[] = [];
    const emailsNaPlanilhaPorCnpj = new Map<string, { cnpj: string; rowIndex: number }>();
    const itensNaPlanilhaPorContrato = new Map<string, number>();

    interface LinhaContratoValidada {
      rowIndex: number;
      contratoNumero: string;
      dataInicio: Date | null;
      dataFim: Date | null;
      valorTotalContrato: number | null;
      cnpj: string;
      cnpjBruto: string;
      fornecedorNome: string;
      fornecedorEmail: string;
      fornecedorTelefone: string;
      fornecedorEndereco: string;
      item: {
        nome: string;
        sigla: string;
        quantidade: number;
        valorUnitario: number;
        gramagemPorPacote: number | null;
      } | null;
    }

    const linhasValidadas: LinhaContratoValidada[] = [];

    for (const { row, rowIndex } of linhasPreenchidas) {
      const r = extrairLinhaContrato(row);
      const rowErrors: string[] = [];

      const contratoNumero =
        r.ContratoNumero !== undefined && r.ContratoNumero !== null
          ? String(r.ContratoNumero).trim()
          : '';
      const rawCnpj = r.FornecedorCNPJ;
      const cnpjBruto =
        rawCnpj !== undefined && rawCnpj !== null
          ? String(rawCnpj).trim()
          : '';
      let cnpj = normalizarCNPJ(cnpjBruto);
      if (typeof rawCnpj === 'number' && /^\d{9,10}$/.test(cnpj)) {
        cnpj = cnpj.padStart(11, '0');
      }

      if (!contratoNumero) {
        rowErrors.push("A coluna 'ContratoNumero' é obrigatória.");
      }
      if (!cnpjBruto) {
        rowErrors.push("A coluna 'FornecedorCNPJ' (CPF/CNPJ) é obrigatória.");
      } else if (!cpfOuCnpjValido(cnpj)) {
        rowErrors.push(`CPF/CNPJ inválido ('${cnpjBruto}').`);
      }

      const dataInicioParsed = parseDataPlanilha(r.DataInicio);
      if (dataInicioParsed === 'invalid') {
        rowErrors.push("Coluna 'DataInicio' inválida (use AAAA-MM-DD ou DD/MM/AAAA).");
      }
      const dataFimParsed = parseDataPlanilha(r.DataFim);
      if (dataFimParsed === 'invalid') {
        rowErrors.push("Coluna 'DataFim' inválida (use AAAA-MM-DD ou DD/MM/AAAA).");
      }
      if (
        dataInicioParsed instanceof Date &&
        dataFimParsed instanceof Date &&
        dataFimParsed.getTime() < dataInicioParsed.getTime()
      ) {
        rowErrors.push("'DataFim' não pode ser anterior a 'DataInicio'.");
      }

      const valorTotalParsed = parseNumeroPlanilha(r.ValorTotalContrato);
      if (valorTotalParsed !== null && (!Number.isFinite(valorTotalParsed) || valorTotalParsed < 0)) {
        rowErrors.push("A coluna 'ValorTotalContrato' deve ser um número maior ou igual a zero.");
      }

      const fornecedorNome =
        r.FornecedorNome !== undefined && r.FornecedorNome !== null
          ? String(r.FornecedorNome).trim()
          : '';
      const fornecedorEmail =
        r.FornecedorEmail !== undefined && r.FornecedorEmail !== null
          ? String(r.FornecedorEmail).trim()
          : '';
      const fornecedorTelefone =
        r.FornecedorTelefone !== undefined && r.FornecedorTelefone !== null
          ? String(r.FornecedorTelefone).trim()
          : '';
      const fornecedorEndereco =
        r.FornecedorEndereco !== undefined && r.FornecedorEndereco !== null
          ? String(r.FornecedorEndereco).trim()
          : '';

      if (fornecedorEmail) {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fornecedorEmail)) {
          rowErrors.push(`E-mail do fornecedor inválido ('${fornecedorEmail}').`);
        } else {
          const emailLower = fornecedorEmail.toLowerCase();
          const fornecedorDoCnpj = cnpj ? mapaFornecedorPorCnpj.get(cnpj) : undefined;
          const donoNoBanco = mapaFornecedorPorEmail.get(emailLower);
          if (donoNoBanco && (!fornecedorDoCnpj || donoNoBanco.id !== fornecedorDoCnpj.id)) {
            rowErrors.push(
              `O e-mail '${fornecedorEmail}' já pertence a outro fornecedor cadastrado ('${donoNoBanco.nome}').`
            );
          }
          const donoNaPlanilha = emailsNaPlanilhaPorCnpj.get(emailLower);
          if (donoNaPlanilha && cnpj && donoNaPlanilha.cnpj !== cnpj) {
            rowErrors.push(
              `O e-mail '${fornecedorEmail}' está duplicado para outro CPF/CNPJ (linha ${donoNaPlanilha.rowIndex}).`
            );
          } else if (cnpj) {
            emailsNaPlanilhaPorCnpj.set(emailLower, { cnpj, rowIndex });
          }
        }
      }

      const itemNome =
        r.ItemNome !== undefined && r.ItemNome !== null ? String(r.ItemNome).trim() : '';
      const rawSigla =
        r.ItemUnidadeSigla !== undefined && r.ItemUnidadeSigla !== null
          ? String(r.ItemUnidadeSigla).toUpperCase().trim()
          : '';
      const qtdParsed = parseNumeroPlanilha(r.ItemQuantidadeOriginal);
      const valParsed = parseNumeroPlanilha(r.ItemValorUnitario);
      const gramagemParsed = parseNumeroPlanilha(r.ItemGramagemPorPacote);

      const algumCampoItemPreenchido =
        rawSigla !== '' ||
        (qtdParsed !== null && qtdParsed !== 0) ||
        (valParsed !== null && valParsed !== 0) ||
        gramagemParsed !== null;

      let itemValidado: LinhaContratoValidada['item'] = null;

      if (!itemNome && algumCampoItemPreenchido) {
        rowErrors.push("A coluna 'ItemNome' é obrigatória quando há dados de item na linha.");
      } else if (itemNome) {
        if (!rawSigla) {
          rowErrors.push("A coluna 'ItemUnidadeSigla' é obrigatória para o item.");
        }
        if (qtdParsed === null || !Number.isFinite(qtdParsed) || qtdParsed <= 0) {
          rowErrors.push(
            `A coluna 'ItemQuantidadeOriginal' do item "${itemNome}" deve ser um número maior que zero.`
          );
        }
        if (valParsed !== null && (!Number.isFinite(valParsed) || valParsed < 0)) {
          rowErrors.push(
            `A coluna 'ItemValorUnitario' do item "${itemNome}" deve ser um número maior ou igual a zero.`
          );
        }
        if (
          gramagemParsed !== null &&
          (!Number.isFinite(gramagemParsed) || gramagemParsed <= 0)
        ) {
          rowErrors.push(
            `A coluna 'ItemGramagemPorPacote' do item "${itemNome}" deve ser maior que zero.`
          );
        }

        if (contratoNumero) {
          const chaveItem = `${contratoNumero}::${itemNome.toLowerCase()}`;
          const linhaItemAnterior = itensNaPlanilhaPorContrato.get(chaveItem);
          if (linhaItemAnterior !== undefined) {
            rowErrors.push(
              `Item '${itemNome}' duplicado no contrato '${contratoNumero}' (já informado na linha ${linhaItemAnterior}).`
            );
          } else {
            itensNaPlanilhaPorContrato.set(chaveItem, rowIndex);
          }
        }

        if (rawSigla && qtdParsed !== null && qtdParsed > 0) {
          itemValidado = {
            nome: itemNome,
            sigla: SIGLAS_UNIDADE_CONTRATO[rawSigla] || rawSigla,
            quantidade: arredondarQtd(qtdParsed),
            valorUnitario: valParsed !== null && Number.isFinite(valParsed) ? valParsed : 0,
            gramagemPorPacote:
              gramagemParsed !== null && Number.isFinite(gramagemParsed)
                ? gramagemParsed
                : null,
          };
        }
      }

      if (rowErrors.length > 0) {
        errors.push({ row: rowIndex, messages: rowErrors });
        continue;
      }

      linhasValidadas.push({
        rowIndex,
        contratoNumero,
        dataInicio: dataInicioParsed instanceof Date ? dataInicioParsed : null,
        dataFim: dataFimParsed instanceof Date ? dataFimParsed : null,
        valorTotalContrato:
          valorTotalParsed !== null && Number.isFinite(valorTotalParsed)
            ? valorTotalParsed
            : null,
        cnpj,
        cnpjBruto,
        fornecedorNome,
        fornecedorEmail,
        fornecedorTelefone,
        fornecedorEndereco,
        item: itemValidado,
      });
    }

    if (errors.length > 0) {
      return res.status(400).json({
        error: 'Foram encontrados erros na planilha. Nenhum contrato foi importado.',
        details: errors,
      });
    }

    const contratosTocados = new Set<string>();
    const contratosComValorExplicito = new Set<string>();
    let itensProcessados = 0;

    await prisma.$transaction(async (tx) => {
      const cacheFornecedores = new Map(mapaFornecedorPorCnpj);
      const cacheContratos = new Map(mapaContratosExistentes);

      for (const linha of linhasValidadas) {
        // 1. Upsert Fornecedor (cadastros antigos podem ter o CNPJ com pontuação)
        let fornecedor = cacheFornecedores.get(linha.cnpj);
        if (fornecedor) {
          const dadosUpdate: Prisma.FornecedorUpdateInput = {};
          if (linha.fornecedorNome) dadosUpdate.nome = linha.fornecedorNome;
          if (linha.fornecedorEmail) dadosUpdate.email = linha.fornecedorEmail;
          if (linha.fornecedorTelefone) dadosUpdate.telefone = linha.fornecedorTelefone;
          if (linha.fornecedorEndereco) dadosUpdate.endereco = linha.fornecedorEndereco;

          if (Object.keys(dadosUpdate).length > 0) {
            fornecedor = await tx.fornecedor.update({
              where: { id: fornecedor.id },
              data: dadosUpdate,
            });
            cacheFornecedores.set(linha.cnpj, fornecedor);
          }
        } else {
          const emailNovo =
            linha.fornecedorEmail ||
            `sem-email-${linha.cnpj.toLowerCase()}@fornecedor.local`;
          fornecedor = await tx.fornecedor.create({
            data: {
              cnpj: linha.cnpj,
              nome: linha.fornecedorNome || `Fornecedor ${linha.cnpjBruto}`,
              email: emailNovo,
              telefone: linha.fornecedorTelefone || '',
              endereco: linha.fornecedorEndereco || '',
              ativo: true,
            },
          });
          cacheFornecedores.set(linha.cnpj, fornecedor);
        }

        // 2. Upsert Contrato
        let contrato = cacheContratos.get(linha.contratoNumero);
        const anoPadrao = new Date().getFullYear();
        const dInicio =
          linha.dataInicio ?? criarDataUtcMeioDia(anoPadrao, 1, 1)!;
        const dFim =
          linha.dataFim ??
          criarDataUtcMeioDia(dInicio.getUTCFullYear(), 12, 31)!;

        if (linha.valorTotalContrato !== null && linha.valorTotalContrato > 0) {
          contratosComValorExplicito.add(linha.contratoNumero);
        }

        if (contrato) {
          const updateContrato: Prisma.ContratoUpdateInput = {
            fornecedor: { connect: { id: fornecedor.id } },
          };
          if (linha.dataInicio) updateContrato.dataInicio = linha.dataInicio;
          if (linha.dataFim) updateContrato.dataFim = linha.dataFim;
          if (linha.valorTotalContrato !== null && linha.valorTotalContrato > 0) {
            updateContrato.valorTotal = linha.valorTotalContrato;
          }

          contrato = await tx.contrato.update({
            where: { id: contrato.id },
            data: updateContrato,
          });
        } else {
          contrato = await tx.contrato.create({
            data: {
              numero: linha.contratoNumero,
              tipo: 'nutricao',
              dataInicio: dInicio,
              dataFim: dFim,
              valorTotal: linha.valorTotalContrato ?? 0,
              status: 'ativo',
              fornecedorId: fornecedor.id,
            },
          });
        }
        cacheContratos.set(linha.contratoNumero, contrato);
        contratosTocados.add(contrato.id);

        // 3. Upsert ItemContrato
        if (!linha.item) continue;

        let unidadeMedida = await tx.unidadeMedida.findUnique({
          where: { sigla: linha.item.sigla },
        });
        if (!unidadeMedida) {
          unidadeMedida = await tx.unidadeMedida.findFirst({
            where: { sigla: { equals: linha.item.sigla, mode: 'insensitive' } },
          });
          if (!unidadeMedida) {
            unidadeMedida = await tx.unidadeMedida.create({
              data: { nome: linha.item.sigla, sigla: linha.item.sigla },
            });
          }
        }

        const existingItem = await tx.itemContrato.findFirst({
          where: {
            contratoId: contrato.id,
            nome: { equals: linha.item.nome, mode: 'insensitive' },
          },
        });

        if (existingItem) {
          const comprometido = Math.max(
            0,
            existingItem.quantidadeOriginal - existingItem.saldoAtual
          );
          if (linha.item.quantidade + 1e-9 < comprometido) {
            throw new ErroNegocio(
              `Linha ${linha.rowIndex} (Contrato ${linha.contratoNumero}): a quantidade de "${linha.item.nome}" (${linha.item.quantidade}) é menor que a já empenhada/consumida (${arredondarQtd(comprometido)}).`
            );
          }
          await tx.itemContrato.update({
            where: { id: existingItem.id },
            data: {
              nome: linha.item.nome,
              valorUnitario: linha.item.valorUnitario,
              quantidadeOriginal: linha.item.quantidade,
              saldoAtual: arredondarQtd(linha.item.quantidade - comprometido),
              unidadeMedidaId: unidadeMedida.id,
              ...(linha.item.gramagemPorPacote !== null
                ? { gramagemPorPacote: linha.item.gramagemPorPacote }
                : {}),
            },
          });
        } else {
          await tx.itemContrato.create({
            data: {
              nome: linha.item.nome,
              valorUnitario: linha.item.valorUnitario,
              quantidadeOriginal: linha.item.quantidade,
              saldoAtual: linha.item.quantidade,
              gramagemPorPacote: linha.item.gramagemPorPacote,
              contratoId: contrato.id,
              unidadeMedidaId: unidadeMedida.id,
            },
          });
        }
        itensProcessados++;
      }

      // Recalcula o ValorTotalContrato automaticamente para contratos cujo valor não foi informado (> 0)
      for (const contratoId of contratosTocados) {
        const contratoAtual = await tx.contrato.findUnique({
          where: { id: contratoId },
          include: { itens: true },
        });
        if (!contratoAtual) continue;
        if (!contratosComValorExplicito.has(contratoAtual.numero) && contratoAtual.itens.length > 0) {
          const totalCalculado = Number(
            contratoAtual.itens
              .reduce((acc, it) => acc + it.quantidadeOriginal * it.valorUnitario, 0)
              .toFixed(2)
          );
          await tx.contrato.update({
            where: { id: contratoId },
            data: { valorTotal: totalCalculado },
          });
        }
      }
    }, { timeout: 60000 }); // Permite transações grandes

    res.status(200).json({
      message: `Importação concluída: ${contratosTocados.size} contrato(s) e ${itensProcessados} item(ns) processado(s).`,
      details: {
        contratos: contratosTocados.size,
        itens: itensProcessados,
      },
    });
  } catch (error) {
    if (error instanceof ErroNegocio) {
      return res.status(error.status).json({ error: error.message });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return res.status(409).json({
        error: `Conflito de unicidade ao importar contratos (campo: ${error.meta?.target}).`,
      });
    }
    console.error('Erro ao processar a planilha:', error);
    res.status(500).json({
      error: error instanceof Error ? error.message : 'Falha ao processar arquivo.',
    });
  }
});

// --- ROTAS DE UNIDADES DE MEDIDA ---

// COMENTÁRIO: Retorna todas as unidades de medida cadastradas.
app.get("/api/unidades-medida", async (req: Request, res: Response) => {
  try {
    const unidades = await prisma.unidadeMedida.findMany({
      orderBy: { nome: "asc" },
    });
    res.json(unidades);
  } catch (error) {
    console.error("Erro ao buscar unidades de medida:", error);
    res
      .status(500)
      .json({ error: "Não foi possível buscar as unidades de medida." });
  }
});

// --- ROTAS DE CONTRATOS ---

// COMENTÁRIO: Lista todos os contratos.
app.get("/api/contratos", async (req: Request, res: Response) => {
  const { q } = req.query;
  try {
    const contratos = await prisma.contrato.findMany({
      where: q
        ? {
            OR: [
              { numero: { contains: q as string, mode: "insensitive" } },
              {
                fornecedor: {
                  nome: { contains: q as string, mode: "insensitive" },
                },
              },
            ],
          }
        : {},
      include: {
        fornecedor: { select: { nome: true } },
        _count: { select: { itens: true } },
      },
      orderBy: { dataInicio: "desc" },
    });
    res.json(contratos);
  } catch (error) {
    console.error("Erro ao buscar contratos:", error);
    res.status(500).json({ error: "Não foi possível buscar os contratos." });
  }
});

// COMENTÁRIO: Busca os dados completos de um único contrato.
app.get("/api/contratos/:id", async (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    const contrato = await prisma.contrato.findUnique({
      where: { id },
      include: {
        fornecedor: true,
        itens: {
          include: {
            unidadeMedida: true,
            itensEmpenho: {
              where: { empenho: { status: "ativo" } },
              select: {
                quantidade: true,
                saldo: true,
                empenho: { select: { tipoUnidade: true } },
              },
            },
          },
          orderBy: { nome: "asc" },
        },
      },
    });
    if (!contrato) {
      return res.status(404).json({ error: "Contrato não encontrado." });
    }

    // Resume, por item, o que está reservado em empenhos ativos para escolas e creches.
    const itens = contrato.itens.map(({ itensEmpenho, ...item }) => {
      const empenhos: Record<string, { quantidade: number; saldo: number }> = {};
      for (const ie of itensEmpenho) {
        const tipo = ie.empenho.tipoUnidade;
        const atual = empenhos[tipo] ?? { quantidade: 0, saldo: 0 };
        empenhos[tipo] = {
          quantidade: arredondarQtd(atual.quantidade + ie.quantidade),
          saldo: arredondarQtd(atual.saldo + ie.saldo),
        };
      }
      return { ...item, empenhos };
    });
    res.json({ ...contrato, itens });
  } catch (error) {
    console.error("Erro ao buscar contrato:", error);
    res.status(500).json({ error: "Não foi possível buscar o contrato." });
  }
});

// Payload de item de contrato. O contrato guarda só a quantidade total: a divisão
// entre escolas e creches é feita pelos empenhos.
interface ItemContratoPayload {
  id?: string;
  nome: string;
  unidadeMedidaId: string;
  valorUnitario: number;
  quantidadeOriginal?: number;
  gramagemPorPacote?: number | null;
  // LEGADO: clientes antigos ainda podem mandar a quantidade separada.
  quantidadeCreche?: number;
  quantidadeEscola?: number;
}

// Só os campos editáveis do item; saldos nunca vêm do cliente.
function camposItemContrato(item: ItemContratoPayload) {
  const quantidade =
    item.quantidadeOriginal !== undefined
      ? Number(item.quantidadeOriginal)
      : Number(item.quantidadeCreche || 0) + Number(item.quantidadeEscola || 0);
  if (!(quantidade > 0)) {
    throw new ErroNegocio(`Informe uma quantidade maior que zero para "${item.nome}".`);
  }
  return {
    nome: item.nome,
    unidadeMedidaId: item.unidadeMedidaId,
    valorUnitario: Number(item.valorUnitario) || 0,
    gramagemPorPacote:
      item.gramagemPorPacote === undefined ? undefined : item.gramagemPorPacote,
    quantidadeOriginal: arredondarQtd(quantidade),
  };
}

// COMENTÁRIO: Cria um novo contrato e os seus itens.
app.post("/api/contratos", async (req: Request, res: Response) => {
  const { itens, justificativa: _justificativa, ...dadosContrato } = req.body;

  try {
    const novoContrato = await prisma.contrato.create({
      data: {
        ...dadosContrato,
        itens: {
          create: ((itens || []) as ItemContratoPayload[]).map((item) => {
            const campos = camposItemContrato(item);
            // Tudo começa a empenhar.
            return { ...campos, saldoAtual: campos.quantidadeOriginal };
          }),
        },
      },
    });
    res.status(201).json(novoContrato);
  } catch (error) {
    if (error instanceof ErroNegocio) {
      return res.status(error.status).json({ error: error.message });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === "P2002") {
        return res
          .status(409)
          .json({ error: `O campo ${error.meta?.target} já está em uso.` });
      }
    }
    console.error("Erro ao criar contrato:", error);
    res.status(500).json({ error: "Não foi possível criar o contrato." });
  }
});

// COMENTÁRIO: Atualiza os dados principais de um contrato e seus itens.
app.put("/api/contratos/:id", async (req: Request, res: Response) => {
  const { id } = req.params;
  const { itens, justificativa, ...dadosContrato } = req.body;
  try {
    const contratoAtualizado = await prisma.$transaction(async (tx) => {
      // 1. Atualiza o contrato base
      const contrato = await tx.contrato.update({
        where: { id },
        data: dadosContrato,
      });

      // 2. Se houver itens, os atualiza ou cria
      if (itens && Array.isArray(itens)) {
        for (const item of itens as ItemContratoPayload[]) {
          const campos = camposItemContrato(item);
          if (item.id) {
            const atual = await tx.itemContrato.findFirst({
              where: { id: item.id, contratoId: id },
            });
            if (!atual) throw new ErroNegocio(`Item "${item.nome}" não pertence a este contrato.`);

            // O que já saiu do saldo a empenhar (empenhado ou consumido por pedidos
            // antigos) continua comprometido; a nova quantidade só muda o restante.
            const comprometido = Math.max(0, atual.quantidadeOriginal - atual.saldoAtual);
            if (campos.quantidadeOriginal + 1e-9 < comprometido) {
              throw new ErroNegocio(
                `A quantidade de "${item.nome}" não pode ser menor que a já empenhada/consumida (${arredondarQtd(comprometido)}).`
              );
            }
            await tx.itemContrato.update({
              where: { id: item.id },
              data: {
                ...campos,
                saldoAtual: arredondarQtd(campos.quantidadeOriginal - comprometido),
              },
            });
          } else {
            await tx.itemContrato.create({
              data: { ...campos, saldoAtual: campos.quantidadeOriginal, contratoId: id },
            });
          }
        }

        // Remove os itens que não vieram no payload, desde que nunca tenham sido usados.
        const itemIdsEnviados = (itens as ItemContratoPayload[])
          .filter((i) => i.id)
          .map((i) => i.id as string);
        if (itemIdsEnviados.length > 0) {
          const removidos = await tx.itemContrato.findMany({
            where: { contratoId: id, id: { notIn: itemIdsEnviados } },
            include: {
              _count: {
                select: { itensEmpenho: true, itensPedido: true, estoques: true },
              },
            },
          });
          const emUso = removidos.find(
            (i) => i._count.itensEmpenho + i._count.itensPedido + i._count.estoques > 0
          );
          if (emUso) {
            throw new ErroNegocio(
              `O item "${emUso.nome}" já foi empenhado, pedido ou tem estoque e não pode ser removido.`
            );
          }
          if (removidos.length > 0) {
            await tx.percapitaItem.deleteMany({
              where: { itemContratoId: { in: removidos.map((i) => i.id) } },
            });
            await tx.itemContrato.deleteMany({
              where: { id: { in: removidos.map((i) => i.id) } },
            });
          }
        }
      }

      // Salva a justificativa em um arquivo de log
      if (justificativa) {
        const fs = require('fs');
        const path = require('path');
        const logLine = `[${new Date().toISOString()}] Contrato ID: ${id} | Justificativa: ${justificativa}\n`;
        const logPath = path.join(__dirname, 'justificativas-contratos.log');
        
        fs.appendFileSync(logPath, logLine, 'utf8');
        console.log(`Contrato ${id} editado. Justificativa salva no log.`);
      }

      return contrato;
    });

    res.json(contratoAtualizado);
  } catch (error) {
    if (error instanceof ErroNegocio) {
      return res.status(error.status).json({ error: error.message });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === "P2002") {
        return res
          .status(409)
          .json({ error: `O campo ${error.meta?.target} já está em uso.` });
      }
    }
    console.error("Erro ao atualizar contrato:", error);
    res.status(500).json({ error: "Não foi possível atualizar o contrato." });
  }
});

// COMENTÁRIO: Deleta um contrato e os seus itens.
app.delete("/api/contratos/:id", async (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    const [empenhos, pedidos] = await Promise.all([
      prisma.empenho.count({ where: { contratoId: id } }),
      prisma.pedido.count({ where: { contratoId: id } }),
    ]);
    if (empenhos > 0 || pedidos > 0) {
      return res.status(409).json({
        error: "Este contrato já possui empenhos ou pedidos e não pode ser excluído.",
      });
    }
    await prisma.$transaction([
      prisma.itemContrato.deleteMany({ where: { contratoId: id } }),
      prisma.contrato.delete({ where: { id } }),
    ]);
    res.status(204).send();
  } catch (error) {
    console.error("Erro ao deletar contrato:", error);
    res.status(500).json({ error: "Não foi possível deletar o contrato." });
  }
});

// --- ROTAS DE UNIDADES EDUCACIONAIS ---

// ROTA 1: Listar todas as Unidades (com busca)
app.get("/api/unidades", async (req: Request, res: Response) => {
  const { q } = req.query;
  try {
    const unidades = await prisma.unidadeEducacional.findMany({
      where: q
        ? {
            OR: [
              { nome: { contains: q as string, mode: "insensitive" } },
              { codigo: { contains: q as string, mode: "insensitive" } },
              { email: { contains: q as string, mode: "insensitive" } },
            ],
          }
        : {},
      orderBy: {
        nome: "asc",
      },
    });
    res.json(unidades);
  } catch (error) {
    console.error("Erro ao buscar unidades educacionais:", error);
    res.status(500).json({ error: "Não foi possível buscar as unidades." });
  }
});

//Rota para buscar importações
app.get(
  "/api/unidades/data/ultima-importacao",
  authenticateToken,
  async (req, res) => {
    try {
      const metadado = await prisma.metadado.findUnique({
        where: { chave: "ultima_importacao_unidades" },
      });

      if (metadado) {
        res.json({ ultimaImportacao: metadado.valor });
      } else {
        res.json({ ultimaImportacao: null });
      }
    } catch (error) {
      console.error("Erro ao buscar data de última importação:", error);
      res
        .status(500)
        .json({ error: "Não foi possível obter a data de importação." });
    }
  }
);

const COLUNAS_PLANILHA_UNIDADES = [
  "codigo",
  "nome",
  "email",
  "telefone",
  "endereco",
  "ativo",
  "estudantesBercario",
  "estudantesMaternal",
  "estudantesPreEscola",
  "estudantesRegular",
  "estudantesIntegral",
  "estudantesEja",
] as const;

const LARGURAS_COLUNAS_UNIDADES = [
  { wch: 16 },
  { wch: 36 },
  { wch: 30 },
  { wch: 18 },
  { wch: 36 },
  { wch: 10 },
  { wch: 20 },
  { wch: 20 },
  { wch: 21 },
  { wch: 19 },
  { wch: 19 },
  { wch: 16 },
];

// GET /api/unidades/template
app.get("/api/unidades/template", authenticateToken, async (_req: Request, res: Response) => {
  try {
    const workbook = xlsx.utils.book_new();

    const wsUnidades = xlsx.utils.aoa_to_sheet([[...COLUNAS_PLANILHA_UNIDADES]]);
    wsUnidades["!cols"] = LARGURAS_COLUNAS_UNIDADES;
    xlsx.utils.book_append_sheet(workbook, wsUnidades, "Unidades");

    const instrucoes = [
      ["Coluna", "Obrigatoriedade", "Descrição / Exemplo"],
      ["codigo", "Obrigatório", "Código único da unidade (usado para criar ou atualizar). Ex.: ESC-001"],
      ["nome", "Obrigatório", "Nome completo da unidade educacional. Ex.: EMEF Exemplo"],
      ["email", "Obrigatório", "E-mail único da unidade. Ex.: escola001@municipio.gov.br"],
      ["telefone", "Opcional", "Telefone de contato. Ex.: (83) 99999-0000"],
      ["endereco", "Opcional", "Endereço da unidade. Ex.: Rua Principal, 100 - Centro"],
      ["ativo", "Opcional", "Use 'Sim' ou 'Não'. Se ficar em branco, será cadastrado como 'Sim' (Ativo)."],
      ["estudantesBercario", "Opcional", "Número inteiro de estudantes de Berçário (padrão: 0)."],
      ["estudantesMaternal", "Opcional", "Número inteiro de estudantes de Maternal (padrão: 0)."],
      ["estudantesPreEscola", "Opcional", "Número inteiro de estudantes de Pré-Escola (padrão: 0)."],
      ["estudantesRegular", "Opcional", "Número inteiro de estudantes de Turmas Regulares (padrão: 0)."],
      ["estudantesIntegral", "Opcional", "Número inteiro de estudantes de Turmas Integrais (padrão: 0)."],
      ["estudantesEja", "Opcional", "Número inteiro de estudantes de EJA (padrão: 0)."],
    ];
    const wsInstrucoes = xlsx.utils.aoa_to_sheet(instrucoes);
    wsInstrucoes["!cols"] = [{ wch: 22 }, { wch: 18 }, { wch: 72 }];
    xlsx.utils.book_append_sheet(workbook, wsInstrucoes, "Instrucoes");

    const excelBuffer = xlsx.write(workbook, { bookType: "xlsx", type: "buffer" });

    res.setHeader("Content-Disposition", 'attachment; filename="template_unidades.xlsx"');
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.send(excelBuffer);
  } catch (error) {
    console.error("Erro ao gerar planilha modelo de unidades:", error);
    res.status(500).json({ error: "Falha ao gerar a planilha modelo de unidades." });
  }
});

// GET /api/unidades/exportar-dados
app.get("/api/unidades/exportar-dados", authenticateToken, async (req: Request, res: Response) => {
  try {
    const unidades = await prisma.unidadeEducacional.findMany({
      orderBy: { nome: "asc" },
    });

    const rows = unidades.map((u) => ({
      codigo: u.codigo,
      nome: u.nome,
      email: u.email,
      telefone: u.telefone || "",
      endereco: u.endereco || "",
      ativo: u.ativo ? "Sim" : "Não",
      estudantesBercario: u.estudantesBercario,
      estudantesMaternal: u.estudantesMaternal,
      estudantesPreEscola: u.estudantesPreEscola,
      estudantesRegular: u.estudantesRegular,
      estudantesIntegral: u.estudantesIntegral,
      estudantesEja: u.estudantesEja,
    }));

    const worksheet = xlsx.utils.json_to_sheet(rows, {
      header: [...COLUNAS_PLANILHA_UNIDADES],
    });
    worksheet["!cols"] = LARGURAS_COLUNAS_UNIDADES;
    const workbook = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(workbook, worksheet, "Unidades");

    const excelBuffer = xlsx.write(workbook, { bookType: "xlsx", type: "buffer" });

    res.setHeader("Content-Disposition", 'attachment; filename="unidades_exportadas.xlsx"');
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.send(excelBuffer);
  } catch (error) {
    console.error("Erro ao exportar unidades:", error);
    res.status(500).json({ error: "Falha ao exportar as unidades." });
  }
});

// ROTA 2: Buscar uma única Unidade pelo ID
// GET /api/unidades/:id
app.get("/api/unidades/:id", async (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    const unidade = await prisma.unidadeEducacional.findUnique({
      where: { id },
    });
    if (unidade) {
      res.json(unidade);
    } else {
      res.status(404).json({ error: "Unidade Educacional não encontrada." });
    }
  } catch (error) {
    console.error("Erro ao buscar unidade:", error);
    res.status(500).json({ error: "Não foi possível buscar a unidade." });
  }
});

// ROTA 3: Criar uma nova Unidade
// POST /api/unidades
app.post("/api/unidades", async (req: Request, res: Response) => {
  const { nome, codigo, email, telefone, endereco, ativo, ...estudantes } =
    req.body;
  try {
    const novaUnidade = await prisma.unidadeEducacional.create({
      data: { nome, codigo, email, telefone, endereco, ativo, ...estudantes },
    });
    res.status(201).json(novaUnidade);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === "P2002") {
        return res.status(409).json({
          error: `O campo ${error.meta?.target} já está em uso.`,
        });
      }
    }
    console.error("Erro ao criar unidade:", error);
    res.status(500).json({ error: "Não foi possível criar a unidade." });
  }
});

// ROTA 4: Atualizar uma Unidade existente
// PUT /api/unidades/:id
app.put("/api/unidades/:id", async (req: Request, res: Response) => {
  const { id } = req.params;
  const { nome, codigo, email, telefone, endereco, ativo, ...estudantes } =
    req.body;
  try {
    const unidadeAtualizada = await prisma.unidadeEducacional.update({
      where: { id },
      data: { nome, codigo, email, telefone, endereco, ativo, ...estudantes },
    });
    res.json(unidadeAtualizada);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === "P2002") {
        return res.status(409).json({
          error: `O campo ${error.meta?.target} já está em uso.`,
        });
      }
    }
    console.error("Erro ao atualizar unidade:", error);
    res.status(500).json({ error: "Não foi possível atualizar a unidade." });
  }
});

// ROTA 5: Deletar uma Unidade
// DELETE /api/unidades/:id
app.delete("/api/unidades/:id", async (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    // Adicionar lógica para deletar dependências se houver (ex: recibos, etc)
    await prisma.unidadeEducacional.delete({
      where: { id },
    });
    res.status(204).send();
  } catch (error) {
    console.error("Erro ao deletar unidade:", error);
    res.status(500).json({ error: "Não foi possível deletar a unidade." });
  }
});



// ROTA 6: Importar Unidades via Planilha (VERSÃO APRIMORADA: CRIA OU ATUALIZA)
// POST /api/unidades/importar

const MAPA_COLUNAS_UNIDADES: Record<string, keyof PlanilhaUnidadeRow> = {
  codigo: "codigo",
  nome: "nome",
  email: "email",
  telefone: "telefone",
  endereco: "endereco",
  ativo: "ativo",
  estudantesbercario: "estudantesBercario",
  estudantesmaternal: "estudantesMaternal",
  estudantespreescola: "estudantesPreEscola",
  estudantesregular: "estudantesRegular",
  estudantesintegral: "estudantesIntegral",
  estudanteseja: "estudantesEja",
};

const extrairLinhaUnidade = (rawRow: Record<string, unknown>): PlanilhaUnidadeRow => {
  const resultado: Record<string, unknown> = {};
  for (const [chave, valor] of Object.entries(rawRow)) {
    const campo = MAPA_COLUNAS_UNIDADES[normalizarChavePlanilha(chave)];
    if (campo) {
      resultado[campo] = valor;
    }
  }
  return resultado as PlanilhaUnidadeRow;
};

const parseAtivoUnidade = (
  valor: unknown,
  rowErrors: string[]
): boolean => {
  if (valor === undefined || valor === null || String(valor).trim() === "") {
    return true;
  }
  if (typeof valor === "boolean") {
    return valor;
  }
  const norm = String(valor)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
  if (["sim", "s", "true", "1", "ativo", "yes"].includes(norm)) return true;
  if (["nao", "n", "false", "0", "inativo", "no"].includes(norm)) return false;

  rowErrors.push("Valor inválido na coluna 'ativo' (use 'Sim' ou 'Não').");
  return true;
};

const parseEstudantes = (
  valor: unknown,
  nomeColuna: string,
  rowErrors: string[]
): number => {
  if (valor === undefined || valor === null || String(valor).trim() === "") {
    return 0;
  }
  const numero = Number(String(valor).trim().replace(",", "."));
  if (!Number.isFinite(numero) || numero < 0 || !Number.isInteger(numero)) {
    rowErrors.push(
      `A coluna '${nomeColuna}' deve conter um número inteiro maior ou igual a zero.`
    );
    return 0;
  }
  return numero;
};

app.post(
  "/api/unidades/importar",
  authenticateToken,
  upload.single("file"),
  async (req: Request, res: Response) => {
    if (!req.file) {
      return res.status(400).json({ error: "Nenhum arquivo enviado." });
    }

    const errors: { row: number; messages: string[] }[] = [];
    let unidadesCriadas = 0;
    let unidadesAtualizadas = 0;

    const transacoesPrisma: Prisma.PrismaPromise<unknown>[] = [];

    try {
      const workbook = lerPlanilhaBuffer(req.file.buffer);
      const sheetName = workbook.SheetNames[0];
      if (!sheetName) {
        return res.status(400).json({ error: "A planilha não possui abas válidas." });
      }
      const sheet = workbook.Sheets[sheetName];
      const rawData = xlsx.utils.sheet_to_json<Record<string, unknown>>(sheet, {
        defval: "",
      });

      const linhasPreenchidas = rawData
        .map((row, idx) => ({ row, rowIndex: idx + 2 }))
        .filter(({ row }) =>
          Object.values(row).some(
            (v) => v !== undefined && v !== null && String(v).trim() !== ""
          )
        );

      if (linhasPreenchidas.length === 0) {
        return res.status(400).json({
          error: "A planilha não contém linhas de dados para importar.",
        });
      }

      const unidadesExistentes = await prisma.unidadeEducacional.findMany();
      const mapaUnidadesPorCodigo = new Map(
        unidadesExistentes.map((u) => [u.codigo.trim(), u])
      );
      const mapaUnidadesPorEmail = new Map(
        unidadesExistentes.map((u) => [u.email.trim().toLowerCase(), u])
      );

      const codigosNaPlanilha = new Map<string, number>();
      const emailsNaPlanilha = new Map<string, number>();

      for (const { row, rowIndex } of linhasPreenchidas) {
        const rowErrors: string[] = [];
        const typedRow = extrairLinhaUnidade(row);

        const {
          nome,
          codigo,
          email,
          telefone,
          endereco,
          ativo,
          estudantesBercario,
          estudantesMaternal,
          estudantesPreEscola,
          estudantesRegular,
          estudantesIntegral,
          estudantesEja,
        } = typedRow;

        const codigoStr = codigo !== undefined && codigo !== null ? String(codigo).trim() : "";
        const nomeStr = nome !== undefined && nome !== null ? String(nome).trim() : "";
        const emailStr = email !== undefined && email !== null ? String(email).trim() : "";
        const emailNorm = emailStr.toLowerCase();

        if (!codigoStr) {
          rowErrors.push(
            "A coluna 'codigo' é obrigatória para criar ou atualizar."
          );
        }
        if (!nomeStr) {
          rowErrors.push("A coluna 'nome' é obrigatória.");
        }
        if (!emailStr) {
          rowErrors.push("A coluna 'email' é obrigatória.");
        }

        if (codigoStr) {
          const linhaAnterior = codigosNaPlanilha.get(codigoStr);
          if (linhaAnterior !== undefined) {
            rowErrors.push(
              `O código '${codigoStr}' está duplicado na planilha (já informado na linha ${linhaAnterior}).`
            );
          } else {
            codigosNaPlanilha.set(codigoStr, rowIndex);
          }
        }

        if (emailNorm) {
          const linhaAnterior = emailsNaPlanilha.get(emailNorm);
          if (linhaAnterior !== undefined) {
            rowErrors.push(
              `O e-mail '${emailStr}' está duplicado na planilha (já informado na linha ${linhaAnterior}).`
            );
          } else {
            emailsNaPlanilha.set(emailNorm, rowIndex);
          }
        }

        const unidadeExistente = codigoStr
          ? mapaUnidadesPorCodigo.get(codigoStr)
          : undefined;

        if (emailNorm) {
          const donoDoEmail = mapaUnidadesPorEmail.get(emailNorm);
          if (donoDoEmail && (!unidadeExistente || donoDoEmail.id !== unidadeExistente.id)) {
            rowErrors.push(
              `O e-mail '${emailStr}' já está em uso pela unidade '${donoDoEmail.nome}' (código ${donoDoEmail.codigo}).`
            );
          }
        }

        const ativoBool = parseAtivoUnidade(ativo, rowErrors);
        const dadosDaPlanilha = {
          nome: nomeStr,
          email: emailStr,
          telefone:
            telefone !== undefined && telefone !== null && String(telefone).trim() !== ""
              ? String(telefone).trim()
              : null,
          endereco:
            endereco !== undefined && endereco !== null && String(endereco).trim() !== ""
              ? String(endereco).trim()
              : null,
          ativo: ativoBool,
          estudantesBercario: parseEstudantes(estudantesBercario, "estudantesBercario", rowErrors),
          estudantesMaternal: parseEstudantes(estudantesMaternal, "estudantesMaternal", rowErrors),
          estudantesPreEscola: parseEstudantes(estudantesPreEscola, "estudantesPreEscola", rowErrors),
          estudantesRegular: parseEstudantes(estudantesRegular, "estudantesRegular", rowErrors),
          estudantesIntegral: parseEstudantes(estudantesIntegral, "estudantesIntegral", rowErrors),
          estudantesEja: parseEstudantes(estudantesEja, "estudantesEja", rowErrors),
        };

        if (rowErrors.length > 0) {
          errors.push({ row: rowIndex, messages: rowErrors });
          continue;
        }

        if (unidadeExistente) {
          transacoesPrisma.push(
            prisma.unidadeEducacional.update({
              where: { id: unidadeExistente.id },
              data: dadosDaPlanilha,
            })
          );
          unidadesAtualizadas++;
        } else {
          transacoesPrisma.push(
            prisma.unidadeEducacional.create({
              data: {
                ...dadosDaPlanilha,
                codigo: codigoStr,
              },
            })
          );
          unidadesCriadas++;
        }
      }

      if (errors.length > 0) {
        return res.status(400).json({
          error:
            "Foram encontrados erros na planilha. Nenhuma unidade foi importada.",
          details: errors,
        });
      }

      // Executa todas as operações em uma única transação sequencial
      if (transacoesPrisma.length > 0) {
        transacoesPrisma.push(
          prisma.metadado.upsert({
            where: { chave: "ultima_importacao_unidades" },
            update: { valor: new Date().toISOString() },
            create: {
              chave: "ultima_importacao_unidades",
              valor: new Date().toISOString(),
            },
          })
        );
        await prisma.$transaction(transacoesPrisma);
      }

      res.status(201).json({
        message: `Importação concluída: ${unidadesCriadas} criada(s) e ${unidadesAtualizadas} atualizada(s).`,
        details: {
          criadas: unidadesCriadas,
          atualizadas: unidadesAtualizadas,
        },
      });
    } catch (error: unknown) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return res.status(409).json({
          error: `Conflito de unicidade ao importar unidades (campo: ${error.meta?.target}). Verifique códigos e e-mails duplicados.`,
        });
      }
      console.error("Erro ao importar unidades:", error);
      const message =
        error instanceof Error ? error.message : "Erro desconhecido.";
      res.status(500).json({
        error: "Ocorreu um erro inesperado no servidor ao processar o arquivo.",
        details: message,
      });
    }
  }
);



// --- FIM DAS ROTAS DE UNIDADES EDUCACIONAIS ---

// =======================================================
// --- ROTAS DE ALMOXARIFADO (FLUXO SIMPLIFICADO E CORRETO) ---
// =======================================================

// --- CRUD COMPLETO PARA O CATÁLOGO DE INSUMOS ---

// Rota para listar ou buscar insumos do catálogo mestre
app.get('/api/almoxarifado/insumos', authenticateToken, async (req: Request, res: Response) => {
    const { q } = req.query;
    try {
        const insumos = await prisma.insumo.findMany({
            where: q ? { nome: { contains: q as string, mode: 'insensitive' } } : {},
            include: { unidadeMedida: true },
            orderBy: { nome: 'asc' },
        });
        res.json(insumos);
    } catch (error) {
        res.status(500).json({ error: "Não foi possível buscar os insumos." });
    }
});

// Rota para criar um novo insumo no catálogo mestre
app.post('/api/almoxarifado/insumos', authenticateToken, async (req: Request, res: Response) => {
    const { nome, descricao, unidadeMedidaId } = req.body;
    try {
        const novoInsumo = await prisma.insumo.create({ 
            data: { nome, descricao, unidadeMedidaId }
        });
        res.status(201).json(novoInsumo);
    } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
            return res.status(409).json({ error: 'Um insumo com este nome já existe.' });
        }
        res.status(500).json({ error: "Não foi possível criar o insumo." });
    }
});

// NOVO: Rota para atualizar um insumo do catálogo
app.put('/api/almoxarifado/insumos/:id', authenticateToken, async (req: Request, res: Response) => {
    const { id } = req.params;
    const { nome, descricao, unidadeMedidaId } = req.body;
    try {
        const insumoAtualizado = await prisma.insumo.update({
            where: { id },
            data: { nome, descricao, unidadeMedidaId }
        });
        res.json(insumoAtualizado);
    } catch (error) {
         if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
            return res.status(409).json({ error: 'Um insumo com este nome já existe.' });
        }
        res.status(500).json({ error: "Não foi possível atualizar o insumo." });
    }
});

// NOVO: Rota para deletar um insumo do catálogo
app.delete('/api/almoxarifado/insumos/:id', authenticateToken, async (req: Request, res: Response) => {
    const { id } = req.params;
    try {
        // Medida de segurança: verifica se o insumo já foi usado em alguma entrada.
        const usoEmEntradas = await prisma.itemEntradaEstoque.count({ where: { insumoId: id } });
        if (usoEmEntradas > 0) {
            return res.status(400).json({ error: 'Não é possível deletar este insumo, pois ele já foi utilizado em registros de entrada.' });
        }
        await prisma.insumo.delete({ where: { id } });
        res.status(204).send();
    } catch (error) {
        res.status(500).json({ error: "Não foi possível deletar o insumo." });
    }
});

// --- ROTAS PARA ENTRADA DE ESTOQUE ---
// Rota para registrar uma nova entrada de estoque (via Nota Fiscal)
app.post('/api/almoxarifado/entradas', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
    const { notaFiscal, dataEntrada, fornecedorId, itens, observacoes, valorTotal } = req.body;
    const responsavel = req.user?.nome || 'Usuário do Sistema';

    try {
        const result = await prisma.$transaction(async (tx) => {
            const novaEntrada = await tx.entradaEstoque.create({
                data: {
                    notaFiscal, dataEntrada: new Date(dataEntrada), fornecedorId, observacoes,
                    valorTotal: valorTotal ? Number(valorTotal) : null
                }
            });

            for (const item of itens) {
                // --- LÓGICA DE CRIAÇÃO INTELIGENTE DO INSUMO ---
                // 1. Verifica se o insumo existe pelo nome. Se não, cria um novo.
                const insumo = await tx.insumo.upsert({
                    where: { nome: item.nome },
                    update: {}, // Se já existe, não faz nada com ele.
                    create: {   // Se não existe, cria com o nome e a unidade de medida fornecidos.
                        nome: item.nome,
                        unidadeMedidaId: item.unidadeMedidaId,
                    }
                });
                
                // 2. Continua o fluxo usando o ID do insumo (existente ou recém-criado)
                await tx.itemEntradaEstoque.create({
                    data: {
                        entradaId: novaEntrada.id,
                        insumoId: insumo.id, // Usa o ID do insumo
                        quantidade: Number(item.quantidade),
                        valorUnitario: item.valorUnitario ? Number(item.valorUnitario) : null,
                    }
                });

                const estoqueCentralItem = await tx.estoqueCentral.upsert({
                    where: { insumoId: insumo.id },
                    update: { quantidadeAtual: { increment: Number(item.quantidade) } },
                    create: { insumoId: insumo.id, quantidadeAtual: Number(item.quantidade) }
                });
                
                await tx.movimentacaoEstoqueCentral.create({
                    data: { ...auditoriaDoRequest(req),
                        estoqueId: estoqueCentralItem.id, tipo: 'entrada',
                        quantidade: Number(item.quantidade),
                        quantidadeAnterior: estoqueCentralItem.quantidadeAtual - Number(item.quantidade),
                        quantidadeNova: estoqueCentralItem.quantidadeAtual,
                        responsavel, entradaEstoqueId: novaEntrada.id,
                        motivo: `Entrada via NF: ${notaFiscal}`,
                    }
                });
            }
            return novaEntrada;
        });

        res.status(201).json({ message: "Entrada de estoque registrada com sucesso!", entrada: result });

    } catch (error) {
        console.error("Erro ao registrar entrada de estoque:", error);
        const errorMessage = error instanceof Error ? error.message : "Erro desconhecido";
        res.status(500).json({ error: `Falha ao registrar entrada: ${errorMessage}` });
    }
});

// NOVO: Rota para listar todas as entradas de estoque com busca
app.get('/api/almoxarifado/entradas', authenticateToken, async (req: Request, res: Response) => {
    const { q } = req.query;
    try {
        const whereClause: Prisma.EntradaEstoqueWhereInput = {};
        if (q) {
            whereClause.OR = [
                { notaFiscal: { contains: q as string, mode: 'insensitive' } },
                { fornecedor: { nome: { contains: q as string, mode: 'insensitive' } } }
            ];
        }

        const entradas = await prisma.entradaEstoque.findMany({
            where: whereClause,
            include: {
                fornecedor: {
                    select: { nome: true }
                },
                _count: {
                    select: { itens: true }
                }
            },
            orderBy: {
                dataEntrada: 'desc'
            }
        });
        res.json(entradas);
    } catch (error) {
        res.status(500).json({ error: "Não foi possível buscar as entradas de estoque." });
    }
});

// NOVO: Rota para buscar os detalhes de uma única entrada de estoque
app.get('/api/almoxarifado/entradas/:id', authenticateToken, async (req: Request, res: Response) => {
    const { id } = req.params;
    try {
        const entrada = await prisma.entradaEstoque.findUnique({
            where: { id },
            include: {
                fornecedor: true,
                itens: {
                    include: { insumo: { include: { unidadeMedida: true } } },
                    orderBy: { insumo: { nome: 'asc' } }
                },
                // Busca as versões "filhas" (ajustes feitos a partir desta)
                entradasAjustadas: {
                    select: { id: true, notaFiscal: true, dataEntrada: true }
                },
                // Busca a versão "pai" (a original que esta ajustou)
                entradaOriginal: {
                    select: { id: true, notaFiscal: true, dataEntrada: true }
                }
            }
        });

        if (!entrada) return res.status(404).json({ error: 'Registro de entrada não encontrado.' });
        res.json(entrada);
    } catch (error) {
        res.status(500).json({ error: 'Não foi possível buscar os detalhes da entrada.' });
    }
});

// NOVO: Rota para "ajustar" uma entrada de estoque, criando uma nova versão.
app.post('/api/almoxarifado/entradas/:id/ajustar', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
    const { id: entradaOriginalId } = req.params;
    const { notaFiscal, dataEntrada, fornecedorId, itens, observacoes, valorTotal } = req.body;
    const responsavel = req.user?.nome || 'Usuário do Sistema';

    try {
        const entradaOriginal = await prisma.entradaEstoque.findUnique({
            where: { id: entradaOriginalId },
            include: { itens: true }
        });

        if (!entradaOriginal) {
            return res.status(404).json({ error: "Entrada original não encontrada." });
        }
        if (entradaOriginal.status === 'ajustada') {
            return res.status(400).json({ error: "Esta entrada já foi ajustada e não pode ser modificada novamente." });
        }

        const result = await prisma.$transaction(async (tx) => {
            // 1. "Estornar" o estoque da entrada original
            for (const itemOriginal of entradaOriginal.itens) {
                const estoqueCentralItem = await tx.estoqueCentral.findUnique({ where: { insumoId: itemOriginal.insumoId } });
                if (!estoqueCentralItem) continue; // Item pode não ter mais estoque, mas a lógica continua

                await tx.estoqueCentral.update({
                    where: { id: estoqueCentralItem.id },
                    data: { quantidadeAtual: { decrement: Number(itemOriginal.quantidade) } }
                });

                // Registra uma movimentação de "estorno"
                await tx.movimentacaoEstoqueCentral.create({
                    data: { ...auditoriaDoRequest(req),
                        estoqueId: estoqueCentralItem.id,
                        tipo: 'ajuste_estorno',
                        quantidade: Number(itemOriginal.quantidade),
                        quantidadeAnterior: estoqueCentralItem.quantidadeAtual,
                        quantidadeNova: estoqueCentralItem.quantidadeAtual - Number(itemOriginal.quantidade),
                        responsavel,
                        motivo: `Estorno referente ao ajuste da NF: ${entradaOriginal.notaFiscal}`,
                    }
                });
            }

            // 2. Marcar a entrada original como 'ajustada'
            await tx.entradaEstoque.update({
                where: { id: entradaOriginalId },
                data: { status: 'ajustada' }
            });
            
            // 3. Criar a NOVA entrada (a versão corrigida), vinculando-a à original
            const novaEntradaAjustada = await tx.entradaEstoque.create({
                data: {
                    notaFiscal, dataEntrada: new Date(dataEntrada), fornecedorId, observacoes, valorTotal,
                    status: 'ativo', // A nova entrada é a ativa
                    entradaOriginalId: entradaOriginalId, // Link para a versão anterior
                }
            });

            // 4. Aplicar o novo estoque e as novas movimentações
            for (const item of itens) {
                const insumo = await tx.insumo.upsert({
                    where: { nome: item.nome },
                    update: {},
                    create: { nome: item.nome, unidadeMedidaId: item.unidadeMedidaId }
                });
                
                await tx.itemEntradaEstoque.create({
                    data: {
                        entradaId: novaEntradaAjustada.id, insumoId: insumo.id,
                        quantidade: Number(item.quantidade),
                        valorUnitario: item.valorUnitario ? Number(item.valorUnitario) : null,
                    }
                });

                const estoqueCentralItem = await tx.estoqueCentral.upsert({
                    where: { insumoId: insumo.id },
                    update: { quantidadeAtual: { increment: Number(item.quantidade) } },
                    create: { insumoId: insumo.id, quantidadeAtual: Number(item.quantidade) }
                });

                await tx.movimentacaoEstoqueCentral.create({
                    data: { ...auditoriaDoRequest(req),
                        estoqueId: estoqueCentralItem.id, tipo: 'entrada',
                        quantidade: Number(item.quantidade),
                        quantidadeAnterior: estoqueCentralItem.quantidadeAtual - Number(item.quantidade),
                        quantidadeNova: estoqueCentralItem.quantidadeAtual,
                        responsavel, entradaEstoqueId: novaEntradaAjustada.id,
                        motivo: `Entrada ajustada da NF: ${notaFiscal}`,
                    }
                });
            }
            return novaEntradaAjustada;
        });

        res.status(201).json({ message: "Entrada ajustada com sucesso!", entrada: result });

    } catch (error) {
        const errorMessage = error instanceof Error ? error.message : "Erro desconhecido";
        res.status(500).json({ error: `Falha ao ajustar entrada: ${errorMessage}` });
    }
});

// NOVO: Rota para buscar o estado atual do Estoque Central
// UTILIZAÇÃO: Será a fonte de dados para a nova página principal do almoxarifado.
app.get('/api/almoxarifado/estoque-central', authenticateToken, async (req: Request, res: Response) => {
    const { q } = req.query;
    try {
        const estoque = await prisma.estoqueCentral.findMany({
            where: {
                // Apenas itens que realmente existem no estoque
                quantidadeAtual: { gt: 0 },
                // Filtro de busca opcional
                insumo: q ? { nome: { contains: q as string, mode: 'insensitive' } } : {}
            },
            include: {
                insumo: {
                    include: {
                        unidadeMedida: true
                    }
                }
            },
            orderBy: { insumo: { nome: 'asc' } }
        });
        res.json(estoque);
    } catch (error) {
        res.status(500).json({ error: "Não foi possível buscar o estoque central." });
    }
});

// NOVO: Rota para criar uma Guia de Remessa (o "pedido/recibo" para uma unidade)
// UTILIZAÇÃO: Chamada pelo novo diálogo de geração de guias.
app.post('/api/almoxarifado/guias-remessa', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
    const { unidadeEducacionalId, itens } = req.body;
    const responsavel = req.user?.nome || 'Usuário do Sistema';

    try {
        const result = await prisma.$transaction(async (tx) => {
            const numeroGuia = `GR-${new Date().getFullYear()}-${String(Date.now()).slice(-6)}`;

            // 1. Cria a "capa" da Guia de Remessa
            const novaGuia = await tx.guiaDeRemessa.create({
                data: {
                    numero: numeroGuia,
                    unidadeEducacionalId,
                    dataEmissao: new Date(),
                    status: 'pendente', // Status inicial
                }
            });

            // 2. Itera sobre os itens, valida o estoque, cria os itens da guia e movimenta o estoque
            for (const item of itens) {
                const estoqueCentral = await tx.estoqueCentral.findUnique({
                    where: { insumoId: item.insumoId }
                });

                if (!estoqueCentral || estoqueCentral.quantidadeAtual < Number(item.quantidadeEnviada)) {
                    throw new Error(`Estoque insuficiente para o item ID: ${item.insumoId}.`);
                }

                // Cria o item da guia
                await tx.itemGuiaDeRemessa.create({
                    data: {
                        guiaDeRemessaId: novaGuia.id,
                        insumoId: item.insumoId,
                        quantidadeEnviada: Number(item.quantidadeEnviada),
                    }
                });

                // Atualiza o estoque central
                const estoqueAtualizado = await tx.estoqueCentral.update({
                    where: { id: estoqueCentral.id },
                    data: {
                        quantidadeAtual: {
                            decrement: Number(item.quantidadeEnviada),
                        }
                    }
                });

                // Registra a movimentação de saída
                await tx.movimentacaoEstoqueCentral.create({
                    data: { ...auditoriaDoRequest(req),
                        estoqueId: estoqueCentral.id,
                        tipo: 'saida_para_unidade',
                        quantidade: Number(item.quantidadeEnviada),
                        quantidadeAnterior: estoqueCentral.quantidadeAtual,
                        quantidadeNova: estoqueAtualizado.quantidadeAtual,
                        responsavel,
                        guiaDeRemessaId: novaGuia.id,
                        motivo: `Envio para Unidade via Guia #${numeroGuia}`,
                    }
                });
            }
            return novaGuia;
        });
        res.status(201).json({ message: "Guia de Remessa gerada com sucesso!", guia: result });

    } catch (error) {
        const errorMessage = error instanceof Error ? error.message : "Erro desconhecido";
        res.status(500).json({ error: `Falha ao gerar Guia de Remessa: ${errorMessage}` });
    }
});

// NOVO: Rota para criar uma Guia de Remessa (o "pedido/recibo" para uma unidade)
app.post('/api/almoxarifado/guias-remessa', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
    const { unidadeEducacionalId, itens } = req.body;
    const responsavel = req.user?.nome || 'Usuário do Sistema';

    // Validação de entrada
    if (!unidadeEducacionalId || !itens || !Array.isArray(itens) || itens.length === 0) {
        return res.status(400).json({ error: "Dados inválidos. Unidade de destino e itens são obrigatórios." });
    }

    try {
        const result = await prisma.$transaction(async (tx) => {
            const numeroGuia = `GR-${new Date().getFullYear()}-${String(Date.now()).slice(-6)}`;

            // 1. Cria a "capa" da Guia de Remessa
            const novaGuia = await tx.guiaDeRemessa.create({
                data: {
                    numero: numeroGuia,
                    unidadeEducacionalId,
                    dataEmissao: new Date(),
                    status: 'pendente', // Status inicial
                }
            });

            // 2. Itera sobre os itens, valida o estoque, cria os itens da guia e movimenta o estoque
            for (const item of itens) {
                if(!item.insumoId || !item.quantidadeEnviada || Number(item.quantidadeEnviada) <= 0) {
                    throw new Error(`Item inválido no payload: ${JSON.stringify(item)}`);
                }
                
                const quantidadeEnviadaNum = Number(item.quantidadeEnviada);

                const estoqueCentral = await tx.estoqueCentral.findUnique({
                    where: { insumoId: item.insumoId }
                });

                if (!estoqueCentral || estoqueCentral.quantidadeAtual < quantidadeEnviadaNum) {
                    throw new Error(`Estoque insuficiente para o item ID: ${item.insumoId}. Disponível: ${estoqueCentral?.quantidadeAtual}, Solicitado: ${quantidadeEnviadaNum}`);
                }

                // 2.1. Cria o item da guia
                await tx.itemGuiaDeRemessa.create({
                    data: {
                        guiaDeRemessaId: novaGuia.id,
                        insumoId: item.insumoId,
                        quantidadeEnviada: quantidadeEnviadaNum,
                    }
                });

                // 2.2. Atualiza (debita) o estoque central
                const estoqueAtualizado = await tx.estoqueCentral.update({
                    where: { id: estoqueCentral.id },
                    data: {
                        quantidadeAtual: {
                            decrement: quantidadeEnviadaNum,
                        }
                    }
                });

                // 2.3. Registra a movimentação de saída do estoque central
                await tx.movimentacaoEstoqueCentral.create({
                    data: { ...auditoriaDoRequest(req),
                        estoqueId: estoqueCentral.id,
                        tipo: 'saida_para_unidade',
                        quantidade: quantidadeEnviadaNum,
                        quantidadeAnterior: estoqueCentral.quantidadeAtual,
                        quantidadeNova: estoqueAtualizado.quantidadeAtual,
                        responsavel,
                        guiaDeRemessaId: novaGuia.id,
                        motivo: `Envio para Unidade via Guia #${numeroGuia}`,
                    }
                });
            }

            // (Opcional, mas recomendado) Gerar QR Code e atualizar a Guia
            const urlConfirmacao = `${process.env.FRONTEND_URL || 'http://localhost:8080'}/confirmacao-guia/${novaGuia.id}`;
            // ...lógica para gerar o QR Code (usaremos um placeholder por enquanto)

            return novaGuia;
        });

        res.status(201).json({ message: "Guia de Remessa gerada com sucesso!", guia: result });

    } catch (error) {
        const errorMessage = error instanceof Error ? error.message : "Erro desconhecido";
        res.status(400).json({ error: `Falha ao gerar Guia de Remessa: ${errorMessage}` });
    }
});


// --- INÍCIO DAS ROTAS DE CONSULTA PARA PEDIDOS ---

// COMENTÁRIO: Retorna uma lista simplificada de contratos ativos.
// UTILIZAÇÃO: Usada para preencher o campo de seleção (<Select>) de contratos no `NovoPedidoDialog.tsx`.
app.get("/api/contratos-ativos", async (req: Request, res: Response) => {
  const { tipo } = req.query;
  try {
    const whereClause: Prisma.ContratoWhereInput = {
      status: "ativo",
    };

    if (tipo) {
      whereClause.tipo = tipo as string;
    }

    const contratos = await prisma.contrato.findMany({
      where: whereClause,
      select: {
        id: true,
        numero: true,
        fornecedor: {
          select: { nome: true },
        },
      },
      orderBy: { numero: "asc" },
    });
    res.json(contratos);
  } catch (error) {
    console.error("Erro ao buscar contratos ativos:", error);
    res.status(500).json({ error: "Não foi possível buscar os contratos." });
  }
});

// COMENTÁRIO: Retorna uma lista de todas as unidades educacionais ativas.
// UTILIZAÇÃO: Usada no `NovoPedidoDialog.tsx` para listar as escolas onde os itens podem ser entregues.
app.get("/api/unidades-ativas", async (req: Request, res: Response) => {
  try {
    const unidades = await prisma.unidadeEducacional.findMany({
      where: { ativo: true, ...filtroUnidadesDoUsuario(req) },
      select: { id: true, nome: true, codigo: true },
      orderBy: { nome: "asc" },
    });
    res.json(unidades);
  } catch (error) {
    console.error("Erro ao buscar unidades ativas:", error);
    res.status(500).json({ error: "Não foi possível buscar as unidades." });
  }
});

// --- INÍCIO DAS ROTAS DE PEDIDOS (CRUD E IMPORTAÇÃO DE PLANILHA) ---

// Tabela de preços unitários de referência caso um item da planilha precise ser criado do zero no contrato
const PRECOS_REFERENCIA_MERENDA: Record<string, number> = {
  ACUCAR: 4.5,
  "ARROZ BRANCO": 5.8,
  "ARROZ PARBOILIZADO": 5.6,
  "BISCOITO SALGADO": 4.2,
  "BISCOITO DOCE": 4.2,
  COLORIFICO: 2.5,
  "CONDIMENTO MISTO": 2.8,
  "EXTRATO DE TOMATE": 3.9,
  "FARINHA DE MILHO FLOCAO": 3.2,
  "FARINHA DE MILHO": 3.2,
  MARGARINA: 4.5,
  SAL: 1.8,
  VINAGRE: 2.9,
  CAFE: 12.5,
  "GOMA DE TAPIOCA": 7.5,
  "FEIJAO PRETO": 8.5,
  OVOS: 0.95,
  OVO: 0.95,
  "CARNE COM OSSO": 29.9,
  "CARNE DE CHARQUE": 44.9,
  "CANJICA AMARELA": 4.8,
};

function normalizarTextoPedido(str: unknown): string {
  return String(str ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();
}

function normalizarBaseUnidade(str: unknown): string {
  return normalizarTextoPedido(str)
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^A-Z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizarChaveCurtaUnidade(str: unknown): string {
  const base = normalizarBaseUnidade(str);
  const stopWords = new Set([
    "EMEF",
    "EMEI",
    "CEAI",
    "CRECHE",
    "COT",
    "ESCOLA",
    "MUNICIPAL",
    "PROF",
    "PROFESSOR",
    "PROFESSORA",
    "DR",
    "DOUTOR",
    "DEP",
    "DEPUTADO",
    "PE",
    "PADRE",
    "VEREADOR",
    "POETA",
    "ESCRITORA",
    "DE",
    "DA",
    "DO",
    "DOS",
    "DAS",
    "E",
  ]);
  const tokens = base.split(" ").filter((t) => t && !stopWords.has(t));
  return tokens.join(" ") || base;
}

function casarUnidadeEducacional<T extends { id: string; nome: string; codigo?: string }>(
  nomePlanilha: string,
  unidadesExistentes: T[],
  codigoPlanilha?: string
): T | null {
  if (codigoPlanilha) {
    const porCodigo = unidadesExistentes.find(
      (u) => u.codigo && u.codigo.toUpperCase() === codigoPlanilha.trim().toUpperCase()
    );
    if (porCodigo) return porCodigo;
  }

  const normPlanilha = normalizarTextoPedido(nomePlanilha);
  const basePlanilha = normalizarBaseUnidade(nomePlanilha);
  const curtaPlanilha = normalizarChaveCurtaUnidade(nomePlanilha);

  // 1. Casamento exato normalizado
  for (const u of unidadesExistentes) {
    if (normalizarTextoPedido(u.nome) === normPlanilha) return u;
  }
  // 2. Casamento sem sufixos (EJA)/(INTEGRAL) e pontuação
  for (const u of unidadesExistentes) {
    if (normalizarBaseUnidade(u.nome) === basePlanilha) return u;
  }
  // 3. Casamento pela chave curta (sem EMEF/PROF/DR/preposições)
  for (const u of unidadesExistentes) {
    if (normalizarChaveCurtaUnidade(u.nome) === curtaPlanilha) return u;
  }

  // 4. Casamento por inclusão de tokens (respeitando diferenciadores como números 1/2 e ANEXO)
  const tokensPlanilha = curtaPlanilha.split(" ").filter(Boolean);
  if (tokensPlanilha.length >= 2) {
    const numerosPlanilha = tokensPlanilha.filter((t) => /^\d+$/.test(t) || t === "ANEXO" || t === "NAY" || t === "JOELMA");
    for (const u of unidadesExistentes) {
      const curtaBanco = normalizarChaveCurtaUnidade(u.nome);
      const tokensBanco = curtaBanco.split(" ").filter(Boolean);
      if (tokensBanco.length < 2) continue;
      const numerosBanco = tokensBanco.filter((t) => /^\d+$/.test(t) || t === "ANEXO" || t === "NAY" || t === "JOELMA");
      if (numerosPlanilha.join(",") !== numerosBanco.join(",")) continue;

      const todosPlanilhaNoBanco = tokensPlanilha.every((t) => tokensBanco.includes(t));
      const todosBancoNaPlanilha = tokensBanco.every((t) => tokensPlanilha.includes(t));
      if (todosPlanilhaNoBanco || todosBancoNaPlanilha) {
        return u;
      }
    }
  }

  return null;
}

function tokenizarItemMerenda(str: string): string[] {
  const norm = normalizarTextoPedido(str)
    .replace(/[^A-Z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const stop = new Set(["DE", "DA", "DO", "DOS", "DAS", "COM", "SEM", "PARA", "POR", "EM", "NO", "NA", "TIPO", "A", "O", "E"]);
  return norm
    .split(" ")
    .filter((t) => t && !stop.has(t))
    .map((t) => {
      if (t === "OVOS") return "OVO";
      if (t === "FLOCADA" || t === "FLOCADO") return "FLOCAO";
      if (t === "COLORAU") return "COLORIFICO";
      if (t === "MACAXEIRA") return "MANDIOCA";
      return t;
    });
}

function casarItemContrato<T extends { id: string; nome: string }>(
  nomePlanilha: string,
  itensContrato: T[]
): T | null {
  const normPlanilha = normalizarTextoPedido(nomePlanilha)
    .replace(/[^A-Z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const tokensPlanilha = tokenizarItemMerenda(nomePlanilha);
  if (tokensPlanilha.length === 0) return null;

  // 1. Casamento exato
  for (const item of itensContrato) {
    const normItem = normalizarTextoPedido(item.nome)
      .replace(/[^A-Z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (normItem === normPlanilha) return item;
  }

  // 2. Casamento por todos os tokens (com o primeiro token principal igual, ex: ARROZ, BISCOITO, FARINHA, SAL)
  let melhorCandidato: T | null = null;
  let melhorPontuacao = 0;

  for (const item of itensContrato) {
    const tokensItem = tokenizarItemMerenda(item.nome);
    if (tokensItem.length === 0) continue;

    // O substantivo principal (primeiro token) deve coincidir para evitar que "SAL" case com "BISCOITO SALGADO"
    if (tokensItem[0] !== tokensPlanilha[0]) continue;

    const todosTokensPresentes = tokensPlanilha.every((tp) => tokensItem.includes(tp));
    if (todosTokensPresentes) {
      // Quanto menor a diferença de tokens extras, mais específico é o casamento
      const pontuacao = 100 - Math.min(50, Math.abs(tokensItem.length - tokensPlanilha.length));
      if (pontuacao > melhorPontuacao) {
        melhorPontuacao = pontuacao;
        melhorCandidato = item;
      }
    }
  }

  return melhorCandidato;
}

function interpretarEmbalagemPlanilha(
  embalagemRaw: unknown,
  qtdPctRaw: unknown,
  nomeItem: string
): { siglaUnidade: string; gramagemPorPacote: number | null; descricaoEmbalagem: string } {
  const embStr = String(embalagemRaw ?? "").trim();
  const qtdPctStr = String(qtdPctRaw ?? "").trim();
  const fonte = embStr || qtdPctStr;
  const upper = normalizarTextoPedido(fonte);
  const nomeNorm = normalizarTextoPedido(nomeItem);

  if (upper === "UND" || upper === "UN" || upper === "UNID" || upper === "UNIDADE" || nomeNorm === "OVOS" || nomeNorm === "OVO") {
    return { siglaUnidade: "Un", gramagemPorPacote: null, descricaoEmbalagem: embStr || "UND" };
  }

  if (upper === "KG" || upper === "QUILO" || upper === "QUILOGRAMA") {
    return { siglaUnidade: "Kg", gramagemPorPacote: 1000, descricaoEmbalagem: embStr || "Kg" };
  }

  // Ex: "1kg", "1 kg"
  const matchKg = upper.match(/^(\d+(?:[.,]\d+)?)\s*KG$/);
  if (matchKg) {
    const kgVal = parseFloat(matchKg[1].replace(",", "."));
    return {
      siglaUnidade: "Kg",
      gramagemPorPacote: Math.round(kgVal * 1000),
      descricaoEmbalagem: embStr,
    };
  }

  // Ex: "350g", "100g", "500g", "250g"
  const matchG = upper.match(/^(\d+(?:[.,]\d+)?)\s*G$/);
  if (matchG) {
    const gVal = parseFloat(matchG[1].replace(",", "."));
    return {
      siglaUnidade: "Pct",
      gramagemPorPacote: gVal,
      descricaoEmbalagem: embStr,
    };
  }

  // Ex: "340 ml", "500ml"
  const matchMl = upper.match(/^(\d+(?:[.,]\d+)?)\s*ML$/);
  if (matchMl) {
    const mlVal = parseFloat(matchMl[1].replace(",", "."));
    return {
      siglaUnidade: "Pct",
      gramagemPorPacote: mlVal,
      descricaoEmbalagem: embStr,
    };
  }

  // Ex: número puro como 1000 (1000g por pacote) ou 350
  const matchNum = upper.match(/^(\d+(?:[.,]\d+)?)$/);
  if (matchNum) {
    const numVal = parseFloat(matchNum[1].replace(",", "."));
    return {
      siglaUnidade: "Pct",
      gramagemPorPacote: numVal,
      descricaoEmbalagem: `${numVal}g`,
    };
  }

  // Fallback por tipo de item conhecido
  if (nomeNorm.includes("BISCOITO")) {
    return { siglaUnidade: "Pct", gramagemPorPacote: 350, descricaoEmbalagem: "350g" };
  }
  if (nomeNorm.includes("ACUCAR") || nomeNorm.includes("ARROZ") || nomeNorm.includes("FEIJAO") || nomeNorm.includes("SAL")) {
    return { siglaUnidade: "Kg", gramagemPorPacote: 1000, descricaoEmbalagem: "1kg" };
  }

  return { siglaUnidade: "Pct", gramagemPorPacote: null, descricaoEmbalagem: embStr || "Pct" };
}

function extrairNumeroLimpo(val: unknown): number {
  if (typeof val === "number") return isFinite(val) ? val : 0;
  const str = String(val ?? "").trim();
  if (!str) return 0;
  const match = str.match(/(\d+(?:[.,]\d+)?)/);
  if (!match) return 0;
  const parsed = parseFloat(match[1].replace(",", "."));
  return isFinite(parsed) ? parsed : 0;
}

interface EscolaPlanilhaPedido {
  colIndex: number;
  nomePlanilha: string;
  codigoPlanilha?: string;
  rota: string;
  totalAlunos: number;
  estudantesRegular: number;
  estudantesIntegral: number;
  estudantesEja: number;
  estudantesPreEscola: number;
}

interface ItemPlanilhaPedido {
  rowIndex: number;
  nomePlanilha: string;
  secao: string;
  oculto: boolean;
  embalagem: string;
  siglaUnidade: string;
  gramagemPorPacote: number | null;
  percaptaGramas: number;
  frequenciaMensal: number;
  valorUnitarioPlanilha?: number;
  escolasAtendidas: number;
  quantidadeTotal: number;
  consolidadoPlanilha: number;
  distribuicao: {
    colIndex: number;
    escolaNome: string;
    rota: string;
    quantidade: number;
  }[];
}

interface ResultadoParsePlanilhaPedido {
  formato: "matriz" | "tabular";
  titulo: string;
  fornecedorDetectado: string;
  tipoPublico: "escola" | "creche";
  dataEntregaSugerida: string;
  escolas: EscolaPlanilhaPedido[];
  itens: ItemPlanilhaPedido[];
  totaisAlunos: {
    matriculados: number;
    regular: number;
    integral: number;
    eja: number;
  };
}

function parsePlanilhaPedidoBuffer(buffer: Buffer): ResultadoParsePlanilhaPedido {
  const workbook = xlsx.read(buffer, { type: "buffer", cellStyles: true });
  const sheetName = workbook.SheetNames[0];
  const worksheet = workbook.Sheets[sheetName];
  const rows: unknown[][] = xlsx.utils.sheet_to_json(worksheet, { header: 1, defval: "" });

  if (!rows || rows.length === 0) {
    throw new Error("A planilha enviada está vazia.");
  }

  const headerRow = (rows[0] || []).map((c) => String(c ?? "").trim());
  const headerUpper = headerRow.map((c) => normalizarTextoPedido(c));

  // Verifica se é o formato Tabular (exportado pelo sistema)
  const isTabular =
    headerUpper.includes("ITEMNOME") ||
    headerUpper.includes("UNIDADENOME") ||
    headerUpper.includes("CONTRATONUMERO") ||
    headerUpper.includes("PEDIDONUMERO");

  const dataSugeridaDate = new Date();
  dataSugeridaDate.setDate(dataSugeridaDate.getDate() + 7);
  const dataEntregaSugerida = dataSugeridaDate.toISOString().split("T")[0];

  if (isTabular) {
    const jsonRows = xlsx.utils.sheet_to_json<Record<string, unknown>>(worksheet, { defval: "" });
    const escolasMap = new Map<string, EscolaPlanilhaPedido>();
    const itensMap = new Map<string, ItemPlanilhaPedido>();
    let fornecedorDetectado = "";
    let titulo = "Planilha Tabular de Pedidos";

    jsonRows.forEach((r, idx) => {
      const escolaNome = String(r.UnidadeNome || r.Unidade || r.Escola || "").trim();
      const escolaCodigo = String(r.UnidadeCodigo || r.CodigoUnidade || "").trim();
      const itemNome = String(r.ItemNome || r.Item || r.Produto || "").trim();
      const qtd = Number(r.Quantidade ?? r.Qtd ?? 0) || 0;
      const sigla = String(r.ItemUnidadeSigla || r.UnidadeMedida || "Pct").trim();
      const valUnit = Number(r.ItemValorUnitario ?? r.ValorUnitario ?? 0) || undefined;
      const forn = String(r.FornecedorNome || r.Fornecedor || "").trim();
      const contratoNum = String(r.ContratoNumero || r.Contrato || "").trim();

      if (forn && !fornecedorDetectado) fornecedorDetectado = forn;
      if (contratoNum && titulo === "Planilha Tabular de Pedidos") {
        titulo = `Contrato ${contratoNum}${forn ? ` - ${forn}` : ""}`;
      }

      if (!escolaNome || !itemNome || qtd <= 0) return;

      let esc = escolasMap.get(escolaNome);
      if (!esc) {
        esc = {
          colIndex: escolasMap.size + 1,
          nomePlanilha: escolaNome,
          codigoPlanilha: escolaCodigo || undefined,
          rota: String(r.Rota || "").trim(),
          totalAlunos: 0,
          estudantesRegular: 0,
          estudantesIntegral: 0,
          estudantesEja: 0,
          estudantesPreEscola: 0,
        };
        escolasMap.set(escolaNome, esc);
      }

      let item = itensMap.get(itemNome);
      if (!item) {
        item = {
          rowIndex: idx + 2,
          nomePlanilha: itemNome,
          secao: "REGULAR",
          oculto: false,
          embalagem: sigla,
          siglaUnidade: sigla,
          gramagemPorPacote: null,
          percaptaGramas: 0,
          frequenciaMensal: 0,
          valorUnitarioPlanilha: valUnit,
          escolasAtendidas: 0,
          quantidadeTotal: 0,
          consolidadoPlanilha: 0,
          distribuicao: [],
        };
        itensMap.set(itemNome, item);
      }

      item.distribuicao.push({
        colIndex: esc.colIndex,
        escolaNome: esc.nomePlanilha,
        rota: esc.rota,
        quantidade: qtd,
      });
      item.quantidadeTotal += qtd;
      item.consolidadoPlanilha += qtd;
      item.escolasAtendidas = item.distribuicao.length;
    });

    return {
      formato: "tabular",
      titulo,
      fornecedorDetectado,
      tipoPublico: "escola",
      dataEntregaSugerida,
      escolas: Array.from(escolasMap.values()),
      itens: Array.from(itensMap.values()),
      totaisAlunos: { matriculados: 0, regular: 0, integral: 0, eja: 0 },
    };
  }

  // --- FORMATO MATRIZ (Ex: PEDIDO MAXXI CEREAIS ESCOLAS OUTUBRO) ---
  const titulo = headerRow[0] || "Pedido Importado via Planilha";
  const tituloNorm = normalizarTextoPedido(titulo);
  const tipoPublico: "escola" | "creche" = tituloNorm.includes("CRECHE") ? "creche" : "escola";

  // Extrair nome do fornecedor a partir da célula A1 (ex: "MAXXI  ESCOLAS OUTUBRO 2026" -> "MAXXI")
  const palavrasIgnorarTitulo = new Set([
    "PEDIDO",
    "PEDIDOS",
    "ESCOLAS",
    "ESCOLA",
    "CRECHES",
    "CRECHE",
    "JANEIRO",
    "FEVEREIRO",
    "MARCO",
    "ABRIL",
    "MAIO",
    "JUNHO",
    "JULHO",
    "AGOSTO",
    "SETEMBRO",
    "OUTUBRO",
    "NOVEMBRO",
    "DEZEMBRO",
  ]);
  const tokensTitulo = tituloNorm
    .split(" ")
    .filter((t) => t && !palavrasIgnorarTitulo.has(t) && !/^\d{4}$/.test(t));
  const fornecedorDetectado = tokensTitulo.join(" ").trim() || "MAXXI";

  // Encontrar coluna CONSOLIDADO (ou última coluna de escola)
  let consolidadoCol = headerUpper.findIndex((c) => c === "CONSOLIDADO" || c === "TOTAL");
  if (consolidadoCol === -1) {
    consolidadoCol = headerRow.length;
  }

  const metadataHeaders = [
    "QUANTIDADE PCT",
    "PERCAPTA",
    "PERCAPITA",
    "FRENQUENCIA",
    "FREQUENCIA",
    "EMBALAGEM",
  ];

  // Localizar linhas de quantidade de alunos (linha 1: NUMERO DE ALUNOS MATR., e bloco PARCIAL/INTEGRAL/EJA)
  let rowAlunosMatr: unknown[] | null = null;
  let rowIntegralAlunos: unknown[] | null = null;
  let rowEjaAlunos: unknown[] | null = null;
  let indiceParcial = -1;

  for (let r = 1; r < rows.length; r++) {
    const label = normalizarTextoPedido(rows[r]?.[0]);
    if (!rowAlunosMatr && (label.startsWith("NUMERO DE ALUNOS") || label.startsWith("ALUNOS MATR"))) {
      rowAlunosMatr = rows[r];
    }
    if (label === "PARCIAL") {
      indiceParcial = r;
      for (let sub = r + 1; sub < Math.min(rows.length, r + 5); sub++) {
        const subLabel = normalizarTextoPedido(rows[sub]?.[0]);
        if (subLabel === "INTEGRAL") rowIntegralAlunos = rows[sub];
        if (subLabel === "EJA") rowEjaAlunos = rows[sub];
      }
      break;
    }
  }

  // Identificar todas as colunas de Unidades Educacionais e suas Rotas
  const escolas: EscolaPlanilhaPedido[] = [];
  let rotaAtual = "";

  for (let c = 1; c < consolidadoCol; c++) {
    const rawHeader = headerRow[c];
    if (!rawHeader) continue;
    const upper = headerUpper[c];

    if (metadataHeaders.some((m) => upper.includes(m))) continue;
    if (upper.startsWith("ROTA ")) {
      rotaAtual = rawHeader.replace(/\s+/g, " ").trim();
      continue;
    }

    const totalAlunos = Math.round(extrairNumeroLimpo(rowAlunosMatr?.[c]));
    const integral = Math.round(extrairNumeroLimpo(rowIntegralAlunos?.[c]));
    const eja = Math.round(extrairNumeroLimpo(rowEjaAlunos?.[c]));
    const regular = tipoPublico === "escola" ? Math.max(0, totalAlunos - integral - eja) : 0;
    const preEscola = tipoPublico === "creche" ? Math.max(0, totalAlunos) : 0;

    escolas.push({
      colIndex: c,
      nomePlanilha: rawHeader.replace(/\s+/g, " ").trim(),
      rota: rotaAtual,
      totalAlunos,
      estudantesRegular: regular,
      estudantesIntegral: integral,
      estudantesEja: eja,
      estudantesPreEscola: preEscola,
    });
  }

  const limiteLinhas = indiceParcial !== -1 ? indiceParcial : rows.length;
  const itens: ItemPlanilhaPedido[] = [];
  const itensVistos = new Set<string>();
  let secaoAtual = "REGULAR";

  for (let r = 1; r < limiteLinhas; r++) {
    const row = rows[r] || [];
    const rawNome = String(row[0] ?? "").replace(/\s+/g, " ").trim();
    if (!rawNome) continue;

    const upperNome = normalizarTextoPedido(rawNome);
    if (
      upperNome.startsWith("NUMERO DE ALUNOS") ||
      upperNome.startsWith("ALUNOS MATR") ||
      upperNome === "PARCIAL" ||
      upperNome === "EJA"
    ) {
      continue;
    }

    if (upperNome === "INTEGRAL" || upperNome.startsWith("PEDIDO DE PROTE")) {
      secaoAtual = upperNome;
      continue;
    }

    // Evita reprocessar rascunhos duplicados caso a planilha tenha uma segunda tabela abaixo
    if (itensVistos.has(upperNome)) {
      continue;
    }

    const isHidden = Boolean((worksheet["!rows"] as { hidden?: boolean }[] | undefined)?.[r]?.hidden);

    const qtdPctRaw = row[1];
    const percapta1Raw = row[2];
    const freq1Raw = row[3];
    const embalagemRaw = row[4];
    const percapta2Raw = row[5];
    const freq2Raw = row[6];

    const infoEmb = interpretarEmbalagemPlanilha(embalagemRaw, qtdPctRaw, rawNome);
    let percaptaGramas = extrairNumeroLimpo(percapta2Raw !== "" ? percapta2Raw : percapta1Raw);
    let frequenciaMensal = Math.round(extrairNumeroLimpo(freq2Raw !== "" ? freq2Raw : freq1Raw));

    if (percaptaGramas <= 0) {
      if (upperNome.includes("ACUCAR")) {
        percaptaGramas = 15;
        frequenciaMensal = frequenciaMensal > 0 ? frequenciaMensal : 10;
      } else if (upperNome.includes("ARROZ")) {
        percaptaGramas = 30;
        frequenciaMensal = frequenciaMensal > 0 ? frequenciaMensal : 10;
      } else if (upperNome.includes("BISCOITO")) {
        percaptaGramas = 30;
        frequenciaMensal = frequenciaMensal > 0 ? frequenciaMensal : 13;
      } else if (upperNome.includes("FEIJAO")) {
        percaptaGramas = 35;
        frequenciaMensal = frequenciaMensal > 0 ? frequenciaMensal : 4;
      } else if (upperNome.includes("CANJICA")) {
        percaptaGramas = 30;
        frequenciaMensal = frequenciaMensal > 0 ? frequenciaMensal : 4;
      }
    }

    const distribuicao: ItemPlanilhaPedido["distribuicao"] = [];
    let somaQuantidades = 0;

    for (const esc of escolas) {
      const cellVal = row[esc.colIndex];
      if (cellVal === "" || cellVal === null || cellVal === undefined) continue;

      // Ignora marcações textuais nas células (ex: "F", "E", "C", "H", "A", "D", "A" de escola FECHADA)
      let numVal = NaN;
      if (typeof cellVal === "number") {
        numVal = cellVal;
      } else if (typeof cellVal === "string") {
        const trimmed = cellVal.trim();
        if (/^\d+(?:[.,]\d+)?$/.test(trimmed)) {
          numVal = parseFloat(trimmed.replace(",", "."));
        }
      }

      if (!isNaN(numVal) && numVal > 0) {
        distribuicao.push({
          colIndex: esc.colIndex,
          escolaNome: esc.nomePlanilha,
          rota: esc.rota,
          quantidade: numVal,
        });
        somaQuantidades += numVal;
      }
    }

    const consolidadoPlanilha = extrairNumeroLimpo(row[consolidadoCol]) || somaQuantidades;

    // Ignora linhas sem nenhuma distribuição e sem consolidado (ex: linhas divisórias vazias)
    if (somaQuantidades <= 0 && consolidadoPlanilha <= 0) {
      continue;
    }

    itensVistos.add(upperNome);

    // Verificar se há valor unitário anotado na coluna após o consolidado (ex: linha Carne com Osso tem 59 na col 136)
    const possivelPrecoCol = extrairNumeroLimpo(row[consolidadoCol + 1]);

    itens.push({
      rowIndex: r + 1,
      nomePlanilha: rawNome,
      secao: secaoAtual,
      oculto: isHidden,
      embalagem: infoEmb.descricaoEmbalagem,
      siglaUnidade: infoEmb.siglaUnidade,
      gramagemPorPacote: infoEmb.gramagemPorPacote,
      percaptaGramas,
      frequenciaMensal,
      valorUnitarioPlanilha: possivelPrecoCol > 0 ? possivelPrecoCol : undefined,
      escolasAtendidas: distribuicao.length,
      quantidadeTotal: somaQuantidades,
      consolidadoPlanilha,
      distribuicao,
    });
  }

  const totaisAlunos = escolas.reduce(
    (acc, e) => {
      acc.matriculados += e.totalAlunos;
      acc.regular += e.estudantesRegular;
      acc.integral += e.estudantesIntegral;
      acc.eja += e.estudantesEja;
      return acc;
    },
    { matriculados: 0, regular: 0, integral: 0, eja: 0 }
  );

  return {
    formato: "matriz",
    titulo,
    fornecedorDetectado,
    tipoPublico,
    dataEntregaSugerida,
    escolas,
    itens,
    totaisAlunos,
  };
}

interface OpcoesAlimentacaoPedido {
  // Empenho que custeia o pedido: define o contrato, o tipo de unidade e os itens aceitos.
  empenhoId?: string;
  dataPedido?: string;
  dataEntregaPrevista?: string;
  incluirLinhasOcultas?: boolean;
  itensSelecionados?: string[];
  atualizarUnidades?: boolean;
  atualizarPercapitas?: boolean;
  modo: "importar" | "formulario";
}

async function alimentarDadosPlanilhaPedido(
  parsed: ResultadoParsePlanilhaPedido,
  opcoes: OpcoesAlimentacaoPedido
) {
  const {
    empenhoId,
    dataPedido,
    dataEntregaPrevista,
    incluirLinhasOcultas = false,
    itensSelecionados,
    atualizarUnidades = true,
    atualizarPercapitas = true,
    modo,
  } = opcoes;

  // Filtra os itens que serão processados
  const filtroNomes =
    itensSelecionados && itensSelecionados.length > 0
      ? new Set(itensSelecionados.map((n) => normalizarTextoPedido(n)))
      : null;

  const itensParaProcessar = parsed.itens.filter((it) => {
    if (filtroNomes) {
      return filtroNomes.has(normalizarTextoPedido(it.nomePlanilha));
    }
    if (!incluirLinhasOcultas && it.oculto) {
      return false;
    }
    return it.quantidadeTotal > 0;
  });

  if (itensParaProcessar.length === 0) {
    throw new Error("Nenhum item com quantidade válida foi selecionado para importação.");
  }

  return await prisma.$transaction(
    async (tx) => {
      // 1. Garantir Unidades de Medida básicas
      const unidadesMedidaPadrao = [
        { nome: "Quilograma", sigla: "Kg" },
        { nome: "Grama", sigla: "g" },
        { nome: "Pacote", sigla: "Pct" },
        { nome: "Litro", sigla: "L" },
        { nome: "Unidade", sigla: "Un" },
        { nome: "Caixa", sigla: "Cx" },
      ];
      const mapaUnidadesMedida = new Map<string, { id: string; sigla: string; nome: string }>();
      const existentesUM = await tx.unidadeMedida.findMany();
      existentesUM.forEach((um) => mapaUnidadesMedida.set(um.sigla.toUpperCase(), um));

      for (const umPadrao of unidadesMedidaPadrao) {
        if (!mapaUnidadesMedida.has(umPadrao.sigla.toUpperCase())) {
          const criada = await tx.unidadeMedida.create({ data: umPadrao });
          mapaUnidadesMedida.set(criada.sigla.toUpperCase(), criada);
        }
      }

      // 2. Garantir Tipos de Estudante básicos (para alimentar Percápitas)
      const tiposPadrao = [
        { id: "bercario", nome: "Berçário", sigla: "BER", categoria: "creche", ordem: 1 },
        { id: "maternal", nome: "Maternal", sigla: "MAT", categoria: "creche", ordem: 2 },
        { id: "pre", nome: "Pré-Escola", sigla: "PRE", categoria: "creche", ordem: 3 },
        { id: "regular", nome: "Turmas Regulares", sigla: "REG", categoria: "escola", ordem: 4 },
        { id: "integral", nome: "Turmas Integrais", sigla: "INT", categoria: "escola", ordem: 5 },
        { id: "eja", nome: "Educação de Jovens e Adultos", sigla: "EJA", categoria: "escola", ordem: 6 },
      ];
      const tiposExistentes = await tx.tipoEstudante.findMany();
      const idsTiposExistentes = new Set(tiposExistentes.map((t) => t.id));
      for (const tp of tiposPadrao) {
        if (!idsTiposExistentes.has(tp.id)) {
          await tx.tipoEstudante.create({ data: tp }).catch(() => null);
        }
      }

      // 3. Resolver o empenho e, por ele, o contrato. O tipo de unidade do empenho
      // define o público da planilha (a detecção pelo título é só uma estimativa).
      if (!empenhoId) {
        throw new ErroNegocio("Selecione o empenho que vai custear o pedido.");
      }
      const empenho = await tx.empenho.findUnique({
        where: { id: empenhoId },
        include: {
          itens: { select: { itemContratoId: true } },
          contrato: {
            include: { fornecedor: true, itens: { include: { unidadeMedida: true } } },
          },
        },
      });
      if (!empenho) throw new ErroNegocio("Empenho não encontrado.");
      if (empenho.status !== "ativo") {
        throw new ErroNegocio(`O empenho ${empenho.numero} está anulado.`);
      }
      parsed.tipoPublico = empenho.tipoUnidade as "escola" | "creche";
      const contrato = empenho.contrato;
      const idsItensEmpenhados = new Set(empenho.itens.map((i) => i.itemContratoId));

      // 4. Alimentar / Casar Unidades Educacionais
      const unidadesNoBanco = await tx.unidadeEducacional.findMany();
      const codigosUsados = new Set(unidadesNoBanco.map((u) => u.codigo.toUpperCase()));
      const emailsUsados = new Set(unidadesNoBanco.map((u) => u.email.toLowerCase()));
      const mapaColunaParaUnidade = new Map<number, UnidadeEducacional>();

      let unidadesCriadas = 0;
      let unidadesAtualizadas = 0;
      let seqCodigo = unidadesNoBanco.length + 1;

      for (const escPlanilha of parsed.escolas) {
        const existente = casarUnidadeEducacional(
          escPlanilha.nomePlanilha,
          unidadesNoBanco,
          escPlanilha.codigoPlanilha
        );

        if (existente) {
          if (atualizarUnidades && escPlanilha.totalAlunos > 0) {
            const dadosUpdate: Prisma.UnidadeEducacionalUpdateInput = {};
            if (parsed.tipoPublico === "creche") {
              dadosUpdate.estudantesPreEscola = escPlanilha.estudantesPreEscola;
            } else {
              dadosUpdate.estudantesRegular = escPlanilha.estudantesRegular;
              dadosUpdate.estudantesIntegral = escPlanilha.estudantesIntegral;
              dadosUpdate.estudantesEja = escPlanilha.estudantesEja;
            }
            if (escPlanilha.rota && (!existente.endereco || existente.endereco === "Endereço não informado")) {
              dadosUpdate.endereco = escPlanilha.rota;
            }

            const atualizada = await tx.unidadeEducacional.update({
              where: { id: existente.id },
              data: dadosUpdate,
            });
            mapaColunaParaUnidade.set(escPlanilha.colIndex, atualizada);
            unidadesAtualizadas++;
          } else {
            mapaColunaParaUnidade.set(escPlanilha.colIndex, existente);
          }
        } else {
          // Gerar código e e-mail únicos para criar a Unidade Educacional
          let novoCodigo = escPlanilha.codigoPlanilha?.trim() || "";
          while (!novoCodigo || codigosUsados.has(novoCodigo.toUpperCase())) {
            novoCodigo = `UNID-${String(seqCodigo).padStart(3, "0")}`;
            seqCodigo++;
          }
          codigosUsados.add(novoCodigo.toUpperCase());

          const slugBase =
            normalizarBaseUnidade(escPlanilha.nomePlanilha)
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, "")
              .slice(0, 32) || `unidade${seqCodigo}`;
          let novoEmail = `contato@${slugBase}.edu.br`;
          let sufixoEmail = 1;
          while (emailsUsados.has(novoEmail.toLowerCase())) {
            novoEmail = `contato${sufixoEmail}@${slugBase}.edu.br`;
            sufixoEmail++;
          }
          emailsUsados.add(novoEmail.toLowerCase());

          const criada = await tx.unidadeEducacional.create({
            data: {
              nome: escPlanilha.nomePlanilha,
              codigo: novoCodigo,
              email: novoEmail,
              telefone: "(83) 3310-6000",
              endereco: escPlanilha.rota || "Campina Grande - PB",
              ativo: true,
              estudantesBercario: 0,
              estudantesMaternal: 0,
              estudantesPreEscola: escPlanilha.estudantesPreEscola,
              estudantesRegular: escPlanilha.estudantesRegular,
              estudantesIntegral: escPlanilha.estudantesIntegral,
              estudantesEja: escPlanilha.estudantesEja,
            },
          });

          unidadesNoBanco.push(criada);
          mapaColunaParaUnidade.set(escPlanilha.colIndex, criada);
          unidadesCriadas++;
        }
      }

      // 5. Casar os itens da planilha com os itens do empenho e alimentar Percápitas.
      // Itens fora do empenho não são criados nem pedidos: ficam em itensNaoEncontrados.
      const itensContratoAtuais = contrato.itens.filter((i) => idsItensEmpenhados.has(i.id));
      const itensNaoEncontrados: string[] = [];
      let itensContratoAssociados = 0;
      let percapitasAtualizadas = 0;

      const itensResolvidos: {
        itemPlanilha: ItemPlanilhaPedido;
        itemContrato: typeof itensContratoAtuais[number];
      }[] = [];

      for (const itemPlan of itensParaProcessar) {
        let itemContrato = casarItemContrato(itemPlan.nomePlanilha, itensContratoAtuais);
        if (!itemContrato) {
          itensNaoEncontrados.push(itemPlan.nomePlanilha);
          continue;
        }
        itensContratoAssociados++;

        // Só completa a gramagem do pacote quando o contrato não a tem.
        if (itemContrato.gramagemPorPacote == null && itemPlan.gramagemPorPacote) {
          itemContrato = await tx.itemContrato.update({
            where: { id: itemContrato.id },
            data: { gramagemPorPacote: itemPlan.gramagemPorPacote },
            include: { unidadeMedida: true },
          });
        }

        // Alimentar Percápitas do item se a planilha informou percápita/frequência
        if (atualizarPercapitas && itemPlan.percaptaGramas > 0) {
          const tiposAlvo =
            itemPlan.secao === "INTEGRAL"
              ? ["integral"]
              : parsed.tipoPublico === "creche"
              ? ["bercario", "maternal", "pre"]
              : ["regular", "integral", "eja"];

          const freqVal = itemPlan.frequenciaMensal > 0 ? itemPlan.frequenciaMensal : 5;
          for (const tipoEstudanteId of tiposAlvo) {
            await tx.percapitaItem.upsert({
              where: {
                itemContratoId_tipoEstudanteId: {
                  itemContratoId: itemContrato.id,
                  tipoEstudanteId,
                },
              },
              update: {
                gramagemPorEstudante: itemPlan.percaptaGramas,
                frequenciaMensal: freqVal,
                ativo: true,
              },
              create: {
                itemContratoId: itemContrato.id,
                tipoEstudanteId,
                gramagemPorEstudante: itemPlan.percaptaGramas,
                frequenciaMensal: freqVal,
                ativo: true,
              },
            });
            percapitasAtualizadas++;
          }
        }

        itensResolvidos.push({ itemPlanilha: itemPlan, itemContrato });
      }

      // 6. Se for modo "formulario", retorna toda a estrutura pronta para alimentar o NovoPedidoDialog
      if (modo === "formulario") {
        const contratoCompleto = await tx.contrato.findUnique({
          where: { id: contrato.id },
          include: {
            fornecedor: true,
            itens: { include: { unidadeMedida: true } },
          },
        });

        const itensComPercapita = await tx.itemContrato.findMany({
          where: { contratoId: contrato.id, id: { in: [...idsItensEmpenhados] } },
          include: {
            unidadeMedida: true,
            contrato: { select: { id: true, numero: true, fornecedor: { select: { nome: true } } } },
            percapitas: { include: { tipoEstudante: true } },
          },
          orderBy: { nome: "asc" },
        });

        const todasUnidadesAtivas = await tx.unidadeEducacional.findMany({
          where: { ativo: true },
          orderBy: { nome: "asc" },
        });

        return {
          modo: "formulario" as const,
          empenhoId: empenho.id,
          itensNaoEncontrados,
          contrato: contratoCompleto,
          itensContratoComPercapita: itensComPercapita,
          unidades: todasUnidadesAtivas,
          tipoPublico: parsed.tipoPublico,
          dataEntregaSugerida: dataEntregaPrevista || parsed.dataEntregaSugerida,
          mapeamentoItens: itensResolvidos.map(({ itemPlanilha, itemContrato }) => {
            const quantidadesPorUnidadeId: Record<string, number> = {};
            for (const dist of itemPlanilha.distribuicao) {
              const un = mapaColunaParaUnidade.get(dist.colIndex);
              if (un) {
                quantidadesPorUnidadeId[un.id] =
                  (quantidadesPorUnidadeId[un.id] || 0) + dist.quantidade;
              }
            }
            return {
              itemContratoId: itemContrato.id,
              nomePlanilha: itemPlanilha.nomePlanilha,
              quantidadeTotal: itemPlanilha.quantidadeTotal,
              quantidadesPorUnidadeId,
            };
          }),
          resumo: {
            tituloPlanilha: parsed.titulo,
            contratoNumero: contrato.numero,
            fornecedorNome: contrato.fornecedor.nome,
            unidadesCriadas,
            unidadesAtualizadas,
            itensContratoCriados: 0,
            itensContratoAssociados,
            percapitasAtualizadas,
          },
        };
      }

      // Importação direta: itens fora do empenho são recusados (sem pedido parcial).
      if (itensNaoEncontrados.length > 0) {
        throw new ErroNegocio(
          `Itens da planilha que não estão no empenho ${empenho.numero}: ${itensNaoEncontrados.join(", ")}. Desmarque-os ou use outro empenho.`
        );
      }

      // 7. Modo "importar": criar o Pedido e todos os registros de ItemPedido
      const itensPedidoCreateMany: {
        pedidoId: string;
        itemContratoId: string;
        unidadeEducacionalId: string;
        quantidade: number;
      }[] = [];

      let somaUnidadesPedidas = 0;

      for (const { itemPlanilha, itemContrato } of itensResolvidos) {
        // Agrupa caso duas colunas apontem para a mesma unidade
        const qtdPorUnidade = new Map<string, number>();
        for (const dist of itemPlanilha.distribuicao) {
          const unidade = mapaColunaParaUnidade.get(dist.colIndex);
          if (!unidade || dist.quantidade <= 0) continue;
          qtdPorUnidade.set(unidade.id, (qtdPorUnidade.get(unidade.id) || 0) + dist.quantidade);
        }

        for (const [unidadeEducacionalId, quantidade] of qtdPorUnidade.entries()) {
          itensPedidoCreateMany.push({
            pedidoId: "", // preenchido logo após criar o pedido
            itemContratoId: itemContrato.id,
            unidadeEducacionalId,
            quantidade,
          });
          somaUnidadesPedidas += quantidade;
        }
      }

      const numeroPedido = `PD-${new Date().getFullYear()}-${String(Date.now()).slice(-6)}`;
      const dtPedido = dataPedido ? new Date(dataPedido) : new Date();
      const dtEntrega = dataEntregaPrevista
        ? new Date(dataEntregaPrevista)
        : new Date(parsed.dataEntregaSugerida);

      const { valorConsumido: valorTotalPedido } = await consumirSaldoEmpenho(
        tx,
        empenho.id,
        itensPedidoCreateMany
      );

      const novoPedido = await tx.pedido.create({
        data: {
          numero: numeroPedido,
          contratoId: contrato.id,
          empenhoId: empenho.id,
          dataPedido: dtPedido,
          dataEntregaPrevista: dtEntrega,
          valorTotal: valorTotalPedido,
          status: "pendente",
        },
      });

      if (itensPedidoCreateMany.length > 0) {
        await tx.itemPedido.createMany({
          data: itensPedidoCreateMany.map((ip) => ({
            ...ip,
            pedidoId: novoPedido.id,
          })),
        });
      }

      await tx.metadado.upsert({
        where: { chave: "ultima_importacao_pedidos" },
        update: { valor: new Date().toISOString() },
        create: {
          chave: "ultima_importacao_pedidos",
          valor: new Date().toISOString(),
        },
      });

      return {
        modo: "importar" as const,
        pedido: novoPedido,
        resumo: {
          tituloPlanilha: parsed.titulo,
          numeroPedido: novoPedido.numero,
          contratoId: contrato.id,
          contratoNumero: contrato.numero,
          fornecedorNome: contrato.fornecedor.nome,
          totalProdutosImportados: itensResolvidos.length,
          totalRegistrosItemPedido: itensPedidoCreateMany.length,
          quantidadeTotalUnidades: somaUnidadesPedidas,
          valorTotal: valorTotalPedido,
          unidadesCriadas,
          unidadesAtualizadas,
          itensContratoCriados: 0,
          itensContratoAssociados,
          percapitasAtualizadas,
        },
      };
    },
    { timeout: 120000 }
  );
}

// COMENTÁRIO: Retorna as estatísticas principais para os cards no topo da página de Pedidos.
// UTILIZAÇÃO: Chamada pela página `Pedidos.tsx` para obter os totais.
app.get("/api/pedidos/stats", async (req: Request, res: Response) => {
  try {
    const totalCount = await prisma.pedido.count();
    const pendingCount = await prisma.pedido.count({
      where: { status: "pendente" },
    });
    const deliveredCount = await prisma.pedido.count({
      where: { status: "entregue" },
    });
    const totalValue = await prisma.pedido.aggregate({
      _sum: { valorTotal: true },
    });

    res.json({
      total: totalCount,
      pendentes: pendingCount,
      entregues: deliveredCount,
      valorTotal: totalValue._sum.valorTotal || 0,
    });
  } catch (error) {
    console.error("Erro ao buscar estatísticas dos pedidos:", error);
    res.status(500).json({ error: "Não foi possível buscar as estatísticas." });
  }
});

// COMENTÁRIO: Exporta os pedidos cadastrados em formato XLSX.
app.get("/api/pedidos/exportar-dados", authenticateToken, async (req: Request, res: Response) => {
  try {
    const pedidos = await prisma.pedido.findMany({
      include: {
        contrato: { include: { fornecedor: true } },
        itens: {
          include: {
            itemContrato: { include: { unidadeMedida: true } },
            unidadeEducacional: true,
          },
        },
      },
      orderBy: { dataPedido: "desc" },
    });

    const rows: Record<string, unknown>[] = [];
    for (const p of pedidos) {
      if (p.itens.length === 0) {
        rows.push({
          PedidoNumero: p.numero,
          Status: p.status,
          DataPedido: p.dataPedido.toISOString().substring(0, 10),
          DataEntregaPrevista: p.dataEntregaPrevista.toISOString().substring(0, 10),
          ContratoNumero: p.contrato.numero,
          FornecedorNome: p.contrato.fornecedor.nome,
          UnidadeCodigo: "",
          UnidadeNome: "",
          Rota: "",
          ItemNome: "",
          ItemUnidadeSigla: "",
          Quantidade: 0,
          ItemValorUnitario: 0,
          Subtotal: 0,
        });
        continue;
      }

      for (const item of p.itens) {
        rows.push({
          PedidoNumero: p.numero,
          Status: p.status,
          DataPedido: p.dataPedido.toISOString().substring(0, 10),
          DataEntregaPrevista: p.dataEntregaPrevista.toISOString().substring(0, 10),
          ContratoNumero: p.contrato.numero,
          FornecedorNome: p.contrato.fornecedor.nome,
          UnidadeCodigo: item.unidadeEducacional.codigo,
          UnidadeNome: item.unidadeEducacional.nome,
          Rota: item.unidadeEducacional.endereco || "",
          ItemNome: item.itemContrato.nome,
          ItemUnidadeSigla: item.itemContrato.unidadeMedida?.sigla || "Un",
          Quantidade: item.quantidade,
          ItemValorUnitario: item.itemContrato.valorUnitario,
          Subtotal: Number((item.quantidade * item.itemContrato.valorUnitario).toFixed(2)),
        });
      }
    }

    const worksheet = xlsx.utils.json_to_sheet(rows);
    const workbook = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(workbook, worksheet, "Pedidos");

    const excelBuffer = xlsx.write(workbook, { bookType: "xlsx", type: "buffer" });
    res.setHeader("Content-Disposition", "attachment; filename=pedidos_exportados.xlsx");
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.send(excelBuffer);
  } catch (error) {
    console.error("Erro ao exportar pedidos:", error);
    res.status(500).json({ error: "Falha ao exportar os pedidos." });
  }
});

// COMENTÁRIO: Analisa previamente a planilha de pedido (.xlsx / .csv) e retorna a pré-visualização
// com o casamento automático de Contrato, Unidades Educacionais e Itens.
app.post(
  "/api/pedidos/analisar-planilha",
  optionalAuthenticateToken,
  upload.single("file"),
  async (req: Request, res: Response) => {
    if (!req.file) {
      return res.status(400).json({ error: "Nenhum arquivo enviado." });
    }

    try {
      const parsed = parsePlanilhaPedidoBuffer(req.file.buffer);
      const empenhoIdReq = req.body?.empenhoId as string | undefined;
      const empenhoReq = empenhoIdReq
        ? await prisma.empenho.findUnique({
            where: { id: empenhoIdReq },
            include: { itens: true },
          })
        : null;
      const contratoIdReq = empenhoReq?.contratoId ?? (req.body?.contratoId as string | undefined);
      const saldoEmpenhoPorItem = new Map(
        (empenhoReq?.itens ?? []).map((i) => [i.itemContratoId, i.saldo])
      );

      const [contratos, unidadesNoBanco] = await Promise.all([
        prisma.contrato.findMany({
          where: { tipo: "nutricao" },
          include: { fornecedor: true, itens: { include: { unidadeMedida: true } } },
          orderBy: { createdAt: "desc" },
        }),
        prisma.unidadeEducacional.findMany(),
      ]);

      let contratoMatch =
        contratoIdReq && contratoIdReq !== "auto"
          ? contratos.find((c) => c.id === contratoIdReq) || null
          : null;

      if (!contratoMatch && parsed.fornecedorDetectado) {
        const fornNorm = normalizarTextoPedido(parsed.fornecedorDetectado);
        contratoMatch =
          contratos.find(
            (c) =>
              normalizarTextoPedido(c.fornecedor.nome).includes(fornNorm) ||
              normalizarTextoPedido(c.numero).includes(fornNorm)
          ) || null;
      }

      let escolasEncontradasNoBanco = 0;
      const escolasDetalhadas = parsed.escolas.map((esc) => {
        const match = casarUnidadeEducacional(esc.nomePlanilha, unidadesNoBanco, esc.codigoPlanilha);
        if (match) escolasEncontradasNoBanco++;
        return {
          ...esc,
          unidadeMatch: match ? { id: match.id, nome: match.nome, codigo: match.codigo } : null,
        };
      });

      // Com empenho, só os itens empenhados são aceitos.
      const itensCandidatos = contratoMatch
        ? empenhoReq
          ? contratoMatch.itens.filter((i) => saldoEmpenhoPorItem.has(i.id))
          : contratoMatch.itens
        : [];
      const itensDetalhados = parsed.itens.map((it) => {
        const match = contratoMatch ? casarItemContrato(it.nomePlanilha, itensCandidatos) : null;
        const chavePreco = normalizarTextoPedido(it.nomePlanilha)
          .replace(/[^A-Z0-9\s]/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        const valorUnitarioEstimado =
          match?.valorUnitario ||
          it.valorUnitarioPlanilha ||
          PRECOS_REFERENCIA_MERENDA[chavePreco] ||
          5.0;

        return {
          ...it,
          valorUnitarioEstimado,
          subtotalEstimado: Number((it.quantidadeTotal * valorUnitarioEstimado).toFixed(2)),
          itemContratoMatch: match
            ? {
                id: match.id,
                nome: match.nome,
                valorUnitario: match.valorUnitario,
                // Com empenho, o saldo relevante é o do empenho.
                saldoAtual: empenhoReq ? saldoEmpenhoPorItem.get(match.id) ?? 0 : match.saldoAtual,
                unidadeSigla: match.unidadeMedida?.sigla || it.siglaUnidade,
              }
            : null,
        };
      });

      res.json({
        formato: parsed.formato,
        titulo: parsed.titulo,
        fornecedorDetectado: parsed.fornecedorDetectado,
        tipoPublico: empenhoReq ? empenhoReq.tipoUnidade : parsed.tipoPublico,
        dataEntregaSugerida: parsed.dataEntregaSugerida,
        empenho: empenhoReq
          ? { id: empenhoReq.id, numero: empenhoReq.numero, tipoUnidade: empenhoReq.tipoUnidade }
          : null,
        contratoSugerido: contratoMatch
          ? {
              id: contratoMatch.id,
              numero: contratoMatch.numero,
              fornecedorNome: contratoMatch.fornecedor.nome,
            }
          : null,
        totalEscolas: parsed.escolas.length,
        escolasEncontradasNoBanco,
        escolasNovas: parsed.escolas.length - escolasEncontradasNoBanco,
        totaisAlunos: parsed.totaisAlunos,
        itens: itensDetalhados,
        escolas: escolasDetalhadas,
      });
    } catch (error) {
      console.error("Erro ao analisar planilha de pedido:", error);
      res.status(400).json({
        error:
          error instanceof Error
            ? error.message
            : "Não foi possível analisar a planilha enviada.",
      });
    }
  }
);

// COMENTÁRIO: Alimenta o formulário de Novo Pedido (`NovoPedidoDialog.tsx`) a partir da planilha,
// garantindo que o Contrato, as Unidades Educacionais e os Itens/Percápitas existam no banco.
app.post(
  "/api/pedidos/alimentar-formulario",
  optionalAuthenticateToken,
  upload.single("file"),
  async (req: Request, res: Response) => {
    if (!req.file) {
      return res.status(400).json({ error: "Nenhum arquivo enviado." });
    }

    try {
      const parsed = parsePlanilhaPedidoBuffer(req.file.buffer);
      const incluirLinhasOcultas =
        req.body?.incluirLinhasOcultas === "true" || req.body?.incluirLinhasOcultas === true;
      const itensSelecionados = req.body?.itensSelecionados
        ? JSON.parse(req.body.itensSelecionados)
        : undefined;

      const resultado = await alimentarDadosPlanilhaPedido(parsed, {
        empenhoId: req.body?.empenhoId,
        dataEntregaPrevista: req.body?.dataEntregaPrevista,
        incluirLinhasOcultas,
        itensSelecionados,
        atualizarUnidades: true,
        atualizarPercapitas: true,
        modo: "formulario",
      });

      res.status(200).json(resultado);
    } catch (error) {
      console.error("Erro ao alimentar formulário de pedido via planilha:", error);
      res.status(error instanceof ErroNegocio ? error.status : 500).json({
        error:
          error instanceof Error
            ? error.message
            : "Erro ao processar a planilha para o formulário de pedido.",
      });
    }
  }
);

// COMENTÁRIO: Importa a planilha de pedido (matriz ou tabular), alimenta Unidades Educacionais,
// Itens do Contrato, Percápitas, cria o Pedido com todos os seus Itens e atualiza os saldos.
app.post(
  "/api/pedidos/importar",
  optionalAuthenticateToken,
  upload.single("file"),
  async (req: Request, res: Response) => {
    if (!req.file) {
      return res.status(400).json({ error: "Nenhum arquivo enviado." });
    }

    try {
      const parsed = parsePlanilhaPedidoBuffer(req.file.buffer);
      const incluirLinhasOcultas =
        req.body?.incluirLinhasOcultas === "true" || req.body?.incluirLinhasOcultas === true;
      const atualizarUnidades =
        req.body?.atualizarUnidades !== "false" && req.body?.atualizarUnidades !== false;
      const atualizarPercapitas =
        req.body?.atualizarPercapitas !== "false" && req.body?.atualizarPercapitas !== false;
      const itensSelecionados = req.body?.itensSelecionados
        ? JSON.parse(req.body.itensSelecionados)
        : undefined;

      const resultado = await alimentarDadosPlanilhaPedido(parsed, {
        empenhoId: req.body?.empenhoId,
        dataPedido: req.body?.dataPedido,
        dataEntregaPrevista: req.body?.dataEntregaPrevista,
        incluirLinhasOcultas,
        itensSelecionados,
        atualizarUnidades,
        atualizarPercapitas,
        modo: "importar",
      });

      res.status(201).json({
        message: "Planilha de pedido importada e informações alimentadas com sucesso!",
        ...resultado,
      });
    } catch (error) {
      console.error("Erro ao importar planilha de pedido:", error);
      res.status(error instanceof ErroNegocio ? error.status : 500).json({
        error:
          error instanceof Error
            ? error.message
            : "Não foi possível importar a planilha de pedido.",
      });
    }
  }
);

// COMENTÁRIO: Lista todos os pedidos com filtros.
// UTILIZAÇÃO: Usada na tabela principal da página `Pedidos.tsx`.
// PARÂMETROS: Aceita `?q=` para busca e `?status=` para filtrar por status.
app.get("/api/pedidos", async (req: Request, res: Response) => {
  const { q, status } = req.query;
  try {
    const pedidos = await prisma.pedido.findMany({
      where: {
        AND: [
          status && status !== "todos" ? { status: status as string } : {},
          q
            ? {
                OR: [
                  { numero: { contains: q as string, mode: "insensitive" } },
                  {
                    contrato: {
                      fornecedor: {
                        nome: { contains: q as string, mode: "insensitive" },
                      },
                    },
                  },
                ],
              }
            : {},
        ],
      },
      include: {
        contrato: { select: { fornecedor: { select: { nome: true } } } },
        empenho: { select: { id: true, numero: true, tipoUnidade: true, status: true } },
        _count: { select: { itens: true } },
      },
      orderBy: { dataPedido: "desc" },
    });
    res.json(pedidos);
  } catch (error) {
    console.error("Erro ao buscar pedidos:", error);
    res.status(500).json({ error: "Não foi possível buscar os pedidos." });
  }
});

// COMENTÁRIO: Busca os detalhes completos de um único pedido.
// UTILIZAÇÃO: Chamada pelo `PedidoDetailDialog.tsx` quando o utilizador clica para ver um pedido.
app.get("/api/pedidos/:id", async (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    const pedido = await prisma.pedido.findUnique({
      where: { id },
      include: {
        contrato: { include: { fornecedor: true } },
        empenho: { select: { id: true, numero: true, tipoUnidade: true, status: true } },
        recibos: {
          select: {
            id: true,
            numero: true,
            status: true,
            dataEntrega: true,
            unidadeEducacionalId: true,
            reciboOriginalId: true,
          },
          orderBy: { createdAt: "asc" },
        },
        itens: {
          include: {
            itemContrato: { include: { unidadeMedida: true } },
            unidadeEducacional: true,
            // Recebimentos já confirmados pelas unidades (recibos fora de "pendente").
            itensRecibo: {
              where: { recibo: { status: { not: "pendente" } } },
              select: { quantidadeRecebida: true },
            },
          },
          orderBy: { itemContrato: { nome: "asc" } },
        },
      },
    });
    if (!pedido)
      return res.status(404).json({ error: "Pedido não encontrado." });
    // quantidadeEntregue: soma do recebido nas confirmações de recebimento
    // (recibo original e complementares) de cada item do pedido.
    const { itens, ...dados } = pedido;
    res.json({
      ...dados,
      itens: itens.map(({ itensRecibo, ...item }) => ({
        ...item,
        quantidadeEntregue: arredondarQtd(
          itensRecibo.reduce((soma, ir) => soma + ir.quantidadeRecebida, 0)
        ),
      })),
    });
  } catch (error) {
    console.error("Erro ao buscar detalhes do pedido:", error);
    res
      .status(500)
      .json({ error: "Não foi possível buscar os detalhes do pedido." });
  }
});

// COMENTÁRIO: Cria um novo pedido consumindo o saldo de um empenho.
// UTILIZAÇÃO: Chamada pelo `NovoPedidoDialog.tsx` ao submeter o formulário.
// Todo pedido pertence a um empenho ativo: as quantidades e o valor saem do
// saldo do empenho, e todas as unidades devem ser do tipo do empenho.
app.post("/api/pedidos", async (req: Request, res: Response) => {
  const { empenhoId, dataEntregaPrevista, itens } = req.body;

  // Gera um número de pedido único.
  const numeroPedido = `PD-${new Date().getFullYear()}-${String(
    Date.now()
  ).slice(-6)}`;

  try {
    if (!empenhoId) {
      throw new ErroNegocio("Selecione o empenho que vai custear o pedido.");
    }
    if (!dataEntregaPrevista || Number.isNaN(new Date(dataEntregaPrevista).getTime())) {
      throw new ErroNegocio("Informe a data de entrega prevista.");
    }

    const itensValidos = ((itens || []) as {
      itemContratoId: string;
      unidadeEducacionalId: string;
      quantidade: number;
    }[])
      .filter((item) => Number(item.quantidade) > 0)
      .map((item) => ({
        itemContratoId: item.itemContratoId,
        unidadeEducacionalId: item.unidadeEducacionalId,
        quantidade: Number(item.quantidade),
      }));

    const result = await prisma.$transaction(
      async (tx) => {
        const { empenho, valorConsumido } = await consumirSaldoEmpenho(
          tx,
          empenhoId,
          itensValidos
        );

        const novoPedido = await tx.pedido.create({
          data: {
            numero: numeroPedido,
            contratoId: empenho.contratoId,
            empenhoId: empenho.id,
            dataPedido: new Date(),
            dataEntregaPrevista: new Date(dataEntregaPrevista),
            // Valor calculado no servidor com os preços do contrato.
            valorTotal: valorConsumido,
            status: "pendente",
          },
        });

        await tx.itemPedido.createMany({
          data: itensValidos.map((item) => ({ ...item, pedidoId: novoPedido.id })),
        });

        return novoPedido;
      },
      { timeout: 60000 }
    );

    res.status(201).json(result);
  } catch (error) {
    if (error instanceof ErroNegocio) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error("Erro ao criar pedido:", error);
    res.status(500).json({ error: "Não foi possível criar o pedido." });
  }
});

// --- FIM DAS ROTAS DE PEDIDOS ---

// --- INÍCIO DAS ROTAS DE CONSULTA PARA RECIBOS ---

// COMENTÁRIO: Retorna uma lista de pedidos com o status 'confirmado' ou 'pendente'.
// UTILIZAÇÃO: Usada para preencher o campo de seleção (<Select>) de pedidos no `GerarReciboDialog.tsx`.
app.get("/api/pedidos-para-recibo", async (req: Request, res: Response) => {
  try {
    const pedidos = await prisma.pedido.findMany({
      where: {
        status: {
          in: ["confirmado", "pendente"],
        },
      },
      select: {
        id: true,
        numero: true,
        contrato: {
          select: {
            fornecedor: {
              select: { nome: true },
            },
          },
        },
      },
      orderBy: { dataPedido: "desc" },
    });
    res.json(pedidos);
  } catch (error) {
    console.error("Erro ao buscar pedidos para recibo:", error);
    res.status(500).json({ error: "Não foi possível buscar os pedidos." });
  }
});

// --- INÍCIO DAS ROTAS DE RECIBOS (CRUD) ---

// COMENTÁRIO: Retorna as estatísticas principais para os cards no topo da página de Recibos.
// UTILIZAÇÃO: Chamada pela página `Recibos.tsx` para obter os totais.
app.get(
  "/api/recibos/stats",
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      // NOVO: Define uma cláusula 'where' base para o filtro de unidades.
      const whereClause: Prisma.ReciboWhereInput = {};

      // NOVO: Se o usuário tem um array de 'unidadesPermitidas' (vindo do middleware),
      // adiciona o filtro ao 'whereClause'.
      if (req.unidadesPermitidas && req.unidadesPermitidas.length > 0) {
        whereClause.unidadeEducacionalId = { in: req.unidadesPermitidas };
      }

      // ALTERAÇÃO: Todas as contagens agora usam a 'whereClause'.
      // Para usuários sem restrição, a 'whereClause' estará vazia, retornando a contagem global.
      // Para usuários restritos, ela conterá o filtro das unidades.
      const totalCount = await prisma.recibo.count({ where: whereClause });

      const pendingCount = await prisma.recibo.count({
        where: { ...whereClause, status: "pendente" },
      });

      const confirmedCount = await prisma.recibo.count({
        where: { ...whereClause, status: "confirmado" },
      });

      const partialCount = await prisma.recibo.count({
        where: { ...whereClause, status: "parcial" },
      });

      const ajustedCount = await prisma.recibo.count({
        where: { ...whereClause, status: "ajustado" },
      });

      const complementarCount = await prisma.recibo.count({
        where: { ...whereClause, status: "complementar" },
      });

      res.json({
        total: totalCount,
        pendentes: pendingCount,
        confirmados: confirmedCount,
        parciais: partialCount,
        ajustados: ajustedCount,
        complementares: complementarCount,
      });
    } catch (error) {
      console.error("Erro ao buscar estatísticas dos recibos:", error);
      res
        .status(500)
        .json({ error: "Não foi possível buscar as estatísticas." });
    }
  }
);

// COMENTÁRIO: Lista todos os recibos com filtros.
// UTILIZAÇÃO: Usada na tabela principal da página `Recibos.tsx`.
// PARÂMETROS: Aceita `?q=` para busca e `?status=` para filtrar por status.
app.get(
  "/api/recibos",
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    const { q, status } = req.query;
    try {
      const whereClause: Prisma.ReciboWhereInput = {};

      // ALTERAÇÃO: Adicionado filtro de segurança para usuários com acesso restrito a unidades.
      if (req.unidadesPermitidas) {
        whereClause.unidadeEducacionalId = { in: req.unidadesPermitidas };
      }

      if (status && status !== "todos") {
        whereClause.status = status as string;
      }

      if (q) {
        whereClause.OR = [
          { numero: { contains: q as string, mode: "insensitive" } },
          {
            pedido: { numero: { contains: q as string, mode: "insensitive" } },
          },
          {
            pedido: {
              contrato: {
                fornecedor: {
                  nome: { contains: q as string, mode: "insensitive" },
                },
              },
            },
          },
          {
            unidadeEducacional: {
              nome: { contains: q as string, mode: "insensitive" },
            },
          },
          {
            unidadeEducacional: {
              codigo: { contains: q as string, mode: "insensitive" },
            },
          },
        ];
      }

      const recibos = await prisma.recibo.findMany({
        where: whereClause, // A cláusula where agora contém o filtro de unidade, se aplicável.
        include: {
          unidadeEducacional: {
            select: {
              id: true,
              nome: true,
              codigo: true,
            },
          },
          pedido: {
            select: {
              numero: true,
              contrato: { select: { fornecedor: { select: { nome: true } } } },
              dataPedido: true,
            },
          },
          _count: { select: { itens: true } },
          historicoAjustes: {
            orderBy: { dataAjuste: "desc" },
            take: 1,
          },
          recibosComplementares: {
            select: { id: true, numero: true, status: true },
          },
          reciboOriginal: {
            select: { id: true, numero: true },
          },
        },
        orderBy: { dataEntrega: "desc" },
      });
      res.json(recibos);
    } catch (error) {
      console.error("Erro ao buscar recibos:", error);
      res.status(500).json({ error: "Não foi possível buscar os recibos." });
    }
  }
);

// ATUALIZAÇÃO: Definir um tipo recursivo seguro para a estrutura aninhada
type ReciboComFilhos = Recibo & {
  recibosComplementares?: ReciboComFilhos[];
};

// COMENTÁRIO: Busca os detalhes completos de um único recibo.
// UTILIZAÇÃO: Chamada pelo `ReciboDetailDialog.tsx` quando o utilizador clica para ver um recibo.
app.get("/api/recibos/:id", async (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    // 1. Busca o recibo que foi solicitado na URL com todos os seus detalhes.
    const reciboSolicitado = await prisma.recibo.findUnique({
      where: { id },
      include: {
        reciboOriginal: true,
        pedido: { include: { contrato: { include: { fornecedor: true } } } },
        unidadeEducacional: true,
        itens: {
          include: {
            itemPedido: {
              include: {
                itemContrato: { include: { unidadeMedida: true } },
                unidadeEducacional: true,
              },
            },
          },
        },
      },
    });

    if (!reciboSolicitado) {
      return res.status(404).json({ error: "Recibo não encontrado." });
    }
    if (!podeVerUnidade(req, reciboSolicitado.unidadeEducacionalId)) {
      return res.status(403).json({ error: "Você não tem acesso aos dados desta unidade." });
    }

    // ==================================================================
    // ATUALIZAÇÃO CRÍTICA: Loop corrigido para evitar erro de tipo
    // ==================================================================
    let idRaiz = reciboSolicitado.id;
    let parentId = reciboSolicitado.reciboOriginalId;

    // Continua subindo na hierarquia enquanto houver um ID de pai
    while (parentId) {
      idRaiz = parentId; // O ID do pai atual é o novo candidato a raiz
      const proximoPai = await prisma.recibo.findUnique({
        where: { id: parentId },
        select: { reciboOriginalId: true }, // Pega apenas o ID do próximo pai
      });
      // Atualiza o parentId para a próxima iteração do loop, ou null para sair
      parentId = proximoPai?.reciboOriginalId ?? null;
    }
    // ==================================================================

    // A partir daqui, o resto do código funciona perfeitamente com o 'idRaiz' correto
    const reciboRaizComTodaFamilia = await prisma.recibo.findUnique({
      where: { id: idRaiz },
      include: {
        recibosComplementares: {
          orderBy: { createdAt: "asc" },
          include: {
            recibosComplementares: {
              orderBy: { createdAt: "asc" },
              include: {
                recibosComplementares: {
                  orderBy: { createdAt: "asc" },
                  include: {
                    recibosComplementares: { orderBy: { createdAt: "asc" } },
                  },
                },
              },
            },
          },
        },
      },
    });

    // 4. "Achata" a árvore em uma lista plana para enviar ao frontend.
    const familiaRecibos: Recibo[] = [];
    if (reciboRaizComTodaFamilia) {
      const extrairRecibosRecursivamente = (recibo: ReciboComFilhos) => {
        const { recibosComplementares, ...restoDoRecibo } = recibo;
        familiaRecibos.push(restoDoRecibo as Recibo);
        if (recibosComplementares) {
          recibosComplementares.forEach(extrairRecibosRecursivamente);
        }
      };
      extrairRecibosRecursivamente(reciboRaizComTodaFamilia);
    }

    // 5. Envia a resposta final.
    const responseData = {
      ...reciboSolicitado,
      familiaRecibos,
    };

    res.json(responseData);
  } catch (error) {
    console.error("Erro ao buscar detalhes do recibo:", error);
    res
      .status(500)
      .json({ error: "Não foi possível buscar os detalhes do recibo." });
  }
});

// COMENTÁRIO: Cria um ou mais recibos a partir de um pedido.
// UTILIZAÇÃO: Chamada pelo `GerarReciboDialog.tsx`.
app.post("/api/recibos", async (req: Request, res: Response) => {
  const { pedidoId, dataEntrega } = req.body;

  try {
    const result = await prisma.$transaction(async (tx) => {
      // 1. Encontrar o pedido e os seus itens.
      const pedido = await tx.pedido.findUnique({
        where: { id: pedidoId },
        include: { itens: true },
      });

      if (!pedido) throw new Error("Pedido não encontrado.");
      if (pedido.status === "entregue" || pedido.status === "cancelado") {
        throw new Error(`Este pedido já foi ${pedido.status}.`);
      }

      // 2. Agrupar itens por unidade educacional.
      const itensPorUnidade = pedido.itens.reduce((acc, item) => {
        const unidadeId = item.unidadeEducacionalId;
        if (!acc[unidadeId]) {
          acc[unidadeId] = [];
        }
        acc[unidadeId].push(item);
        return acc;
      }, {} as Record<string, typeof pedido.itens>);

      // 3. Criar um recibo para cada unidade educacional.
      const recibosCriados = [];

      for (const unidadeId in itensPorUnidade) {
        const itensDaUnidade = itensPorUnidade[unidadeId];
        const numeroRecibo = `RB-${new Date().getFullYear()}-${String(
          Date.now()
        ).slice(-6)}-${unidadeId.slice(0, 4)}`;

        // 3.1 Criar recibo inicialmente sem QR Code
        const reciboCriado = await tx.recibo.create({
          data: {
            numero: numeroRecibo,
            pedidoId: pedido.id,
            unidadeEducacionalId: unidadeId,
            dataEntrega: new Date(dataEntrega),
            responsavelRecebimento: "",
            status: "pendente",
            qrcode: "", // será atualizado depois
            itens: {
              create: itensDaUnidade.map((itemPedido) => ({
                itemPedidoId: itemPedido.id,
                quantidadeSolicitada: itemPedido.quantidade,
                quantidadeRecebida: 0,
                conforme: false,
              })),
            },
          },
        });

        // 3.2 Gerar URL de confirmação com ID do recibo
        const urlConfirmacao = `${
          process.env.FRONTEND_URL || "http://localhost:8080"
        }/confirmacao-recebimento/${reciboCriado.id}`;

        // O campo guarda o link que o QR abre; o front desenha a imagem
        // (antes era um link do api.qrserver.com, serviço de terceiros).
        const qrCodeUrl = urlConfirmacao;

        // 3.3 Atualizar recibo com o QR Code
        const reciboAtualizado = await tx.recibo.update({
          where: { id: reciboCriado.id },
          data: { qrcode: qrCodeUrl },
        });

        recibosCriados.push(reciboAtualizado);
      }

      // 4. Atualizar status do pedido
      await tx.pedido.update({
        where: { id: pedidoId },
        data: { status: "entregue" },
      });

      return recibosCriados;
    }, { timeout: 120000 });

    res
      .status(201)
      .json({ message: `${result.length} recibo(s) gerado(s) com sucesso.` });
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : "Ocorreu um erro desconhecido.";
    console.error("Erro ao gerar recibo:", error);
    res
      .status(500)
      .json({ error: `Não foi possível gerar o recibo: ${errorMessage}` });
  }
});

// --- INÍCIO DAS ROTAS DE CONFIRMAÇÃO DE RECEBIMENTO ---

// COMENTÁRIO: Retorna os dados para a página de confirmação de um recibo específico.
// UTILIZAÇÃO: Usada pela página pública `ConfirmacaoRecebimento.tsx` para carregar os dados do recibo.
app.get(
  "/api/recibos/confirmacao/:id",
  optionalAuthenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    const { id } = req.params;
    try {
      const recibo = await prisma.recibo.findUnique({
        where: { id },
        include: {
          unidadeEducacional: true,
          pedido: {
            select: { numero: true, dataEntregaPrevista: true },
          },
          itens: {
            include: {
              itemPedido: {
                include: {
                  itemContrato: {
                    select: {
                      nome: true,
                      unidadeMedida: { select: { sigla: true } },
                    },
                  },
                },
              },
            },
          },
          assinaturaDigital: true, // Incluir no retorno
          fotoReciboAssinado: true, // Incluir no retorno
        },
      });

      if (!recibo) {
        return res.status(404).json({ error: "Recibo não encontrado." });
      }
      // Perfis presos a unidades (inclusive a comissão de recebimento) só abrem
      // recibos das unidades vinculadas. Conferido antes do status, para não revelar
      // a situação de recibos de outras escolas.
      if (!podeVerUnidade(req, recibo.unidadeEducacionalId)) {
        return res.status(403).json({
          error:
            "Acesso negado. Você não tem permissão para visualizar o recibo desta unidade.",
        });
      }

      if (!["pendente"].includes(recibo.status)) {
        return res
          .status(409)
          .json({ error: "Este recibo já foi processado." });
      }
      res.json(recibo);
    } catch (error) {
      console.error("Erro ao buscar recibo para confirmação:", error);
      res
        .status(500)
        .json({ error: "Não foi possível carregar os dados do recibo." });
    }
  }
);

interface ItemConfirmacaoPayload {
  itemId: string;
  conforme: boolean;
  quantidadeRecebida: number;
  observacoes?: string;
  fotosNaoConforme?: string[];
}

// COMENTÁRIO: Processa a submissão de uma confirmação de recebimento.
// UTILIZAÇÃO: Chamada pelo `ConfirmacaoRecebimento.tsx` ao clicar em "Confirmar Recebimento".
app.post(
  "/api/recibos/confirmacao/:id",
  async (req: Request, res: Response) => {
    const {
      id,
      responsavel,
      observacoes,
      itensConfirmacao,
      assinaturaDigital,
      fotoReciboAssinado,
    } = req.body;

    const typedItensConfirmacao = itensConfirmacao as ItemConfirmacaoPayload[];

    try {
      const result = await prisma.$transaction(async (tx) => {
        // CORREÇÃO: Busca o recibo com as relações necessárias para evitar erros de tipagem
        const recibo = await tx.recibo.findUnique({
          where: { id },
          include: {
            unidadeEducacional: true,
            pedido: { select: { empenhoId: true } },
            itens: {
              include: {
                itemPedido: {
                  include: {
                    itemContrato: true,
                  },
                },
                fotosNaoConforme: true,
              },
            },
          },
        });

        if (!recibo) {
          throw new ErroNegocio("Recibo não encontrado.", 404);
        }
        // Administração confirma qualquer recibo; comissão de recebimento e nutrição
        // interna, só os das unidades vinculadas ao usuário.
        const categoriaUsuario = (req as AuthenticatedRequest).user?.categoria;
        if (categoriaUsuario !== CATEGORIA_ADMIN) {
          const vinculo = await tx.usuario.count({
            where: {
              id: (req as AuthenticatedRequest).userId,
              unidadesEducacionais: { some: { id: recibo.unidadeEducacionalId } },
            },
          });
          if (!vinculo) {
            throw new ErroNegocio(
              "Você só pode confirmar recibos das unidades vinculadas ao seu usuário.",
              403
            );
          }
        }
        // Mesma regra da tela: só recibos pendentes são confirmados. Confirmar de
        // novo duplicaria a entrada no estoque e a devolução de saldo ao empenho.
        if (recibo.status !== "pendente") {
          throw new ErroNegocio("Este recibo já foi confirmado.", 409);
        }

        const motivoBaseDaMovimentacao = recibo.reciboOriginalId
          ? `Recebimento complementar - Recibo #${recibo.numero}`
          : `Recebimento confirmado - Recibo #${recibo.numero}`;

        const unidade = recibo.unidadeEducacional;
        const isCreche =
          (unidade.estudantesBercario || 0) > 0 ||
          (unidade.estudantesMaternal || 0) > 0 ||
          (unidade.estudantesPreEscola || 0) > 0;
        const tipoEstoque = isCreche ? "creche" : "escola";

        for (const item of itensConfirmacao) {
          const itemReciboOriginal = recibo.itens.find(
            (i) => i.id === item.itemId
          );
          if (!itemReciboOriginal) continue;

          // Lógica para lidar com as fotos de itens não conformes
          const fotosUrls = item.fotosNaoConforme || [];
          if (item.conforme) {
            await tx.fotoNaoConforme.deleteMany({
              where: {
                itemReciboId: item.itemId,
              },
            });
          } else if (fotosUrls.length > 0) {
            await tx.fotoNaoConforme.deleteMany({
              where: { itemReciboId: item.itemId },
            });
            await tx.fotoNaoConforme.createMany({
              data: fotosUrls.map((url: string) => ({
                itemReciboId: item.itemId,
                url,
              })),
            });
          }

          const itemRecibo = await tx.itemRecibo.update({
            where: { id: item.itemId },
            data: {
              conforme: item.conforme,
              quantidadeRecebida: Number(item.quantidadeRecebida),
              observacoes: item.observacoes,
            },
            include: { itemPedido: true },
          });

          // O que não foi entregue volta ao saldo do empenho do pedido (ou ao
          // contrato, em pedidos antigos ou de empenho anulado). Usa a quantidade
          // solicitada NESTE recibo: num recibo complementar, ela é só a sobra.
          const diferenca =
            itemRecibo.quantidadeSolicitada - Number(item.quantidadeRecebida);
          if (diferenca > 0) {
            await devolverSaldoNaoEntregue(
              tx,
              recibo.pedido.empenhoId,
              itemRecibo.itemPedido.itemContratoId,
              diferenca
            );
          }

          if (Number(item.quantidadeRecebida) > 0) {
            const estoqueExistente = await tx.estoque.findUnique({
              where: {
                unidadeEducacionalId_itemContratoId_tipoEstoque: {
                  unidadeEducacionalId: recibo.unidadeEducacional.id,
                  itemContratoId: itemRecibo.itemPedido.itemContratoId,
                  tipoEstoque: tipoEstoque,
                },
              },
            });

            const quantidadeRecebida = Number(item.quantidadeRecebida);
            let estoqueAtualizado;

            if (estoqueExistente) {
              estoqueAtualizado = await tx.estoque.update({
                where: { id: estoqueExistente.id },
                data: {
                  quantidadeAtual: {
                    increment: quantidadeRecebida,
                  },
                  ultimaAtualizacao: new Date(),
                },
              });
            } else {
              estoqueAtualizado = await tx.estoque.create({
                data: {
                  unidadeEducacionalId: recibo.unidadeEducacional.id,
                  itemContratoId: itemRecibo.itemPedido.itemContratoId,
                  quantidadeAtual: quantidadeRecebida,
                  quantidadeMinima: 0,
                  ultimaAtualizacao: new Date(),
                  tipoEstoque: tipoEstoque,
                },
              });
            }

            await tx.movimentacaoEstoque.create({
              data: {
                estoqueId: estoqueAtualizado.id,
                tipo: "entrada",
                quantidade: quantidadeRecebida,
                quantidadeAnterior: estoqueExistente?.quantidadeAtual || 0,
                quantidadeNova: estoqueAtualizado.quantidadeAtual,
                motivo: motivoBaseDaMovimentacao,
                reciboId: id,
                responsavel: responsavel,
                dataMovimentacao: new Date(),
                origem: "recibo",
                ...auditoriaDoRequest(req),
              },
            });
          }
        }

        // ==================================================================
        // COMENTÁRIO: Início da nova lógica para definição do status do recibo.
        // Esta seção foi reescrita para atender às novas regras de negócio.
        // ==================================================================

        let statusFinal: string;

        // 1. Verifica se algum item foi efetivamente recebido. Se não, o recibo é rejeitado.
        const algumRecebido = typedItensConfirmacao.some(
          (item) => Number(item.quantidadeRecebida) > 0
        );
        if (!algumRecebido) {
          statusFinal = "rejeitado";
        } else {
          // 2. Filtra os itens que foram marcados como não conformes na submissão.
          const itensNaoConformes = typedItensConfirmacao.filter(
            (item) => !item.conforme
          );

          // 3. Verifica se o recibo é um complemento de um anterior.
          if (recibo.reciboOriginalId) {
            // LÓGICA PARA RECIBO COMPLEMENTAR

            // 3.1. Dentre os não conformes, verifica se algum tem divergência de QUANTIDADE.
            const temDivergenciaDeQuantidade = itensNaoConformes.some(
              (item) => {
                // Encontra o item original no recibo para pegar a quantidade solicitada DESTE recibo.
                const itemOriginal = recibo.itens.find(
                  (i) => i.id === item.itemId
                );
                const quantidadeSolicitadaNesteRecibo =
                  itemOriginal?.quantidadeSolicitada ?? 0;
                return (
                  item.quantidadeRecebida < quantidadeSolicitadaNesteRecibo
                );
              }
            );

            if (temDivergenciaDeQuantidade) {
              // Se houver não conformidade E falta de quantidade, o recibo fica 'parcial',
              // indicando que ainda há pendências para um futuro recibo.
              statusFinal = "parcial";
            } else {
              // Se todos os itens não conformes foram entregues na quantidade correta (problema apenas de qualidade)
              // ou se não há itens não conformes, o ciclo deste complemento se encerra.
              statusFinal = "complementar";
            }
          } else {
            // LÓGICA PARA RECIBO ORIGINAL (mantida como antes)
            if (itensNaoConformes.length > 0) {
              statusFinal = "parcial";
            } else {
              statusFinal = "confirmado";
            }
          }
        }

        // ==================================================================
        // COMENTÁRIO: Fim da nova lógica de status.
        // ==================================================================

        const dataParaUpdate: Prisma.ReciboUpdateInput = {
          responsavelRecebimento: responsavel,
          observacoes,
          status: statusFinal, // ATUALIZAÇÃO: Usa o status final calculado pela nova lógica.
        };

        if (assinaturaDigital) {
          const novaAssinatura = await tx.assinaturaDigital.create({
            data: {
              imagemBase64: assinaturaDigital,
            },
          });
          dataParaUpdate.assinaturaDigital = {
            connect: { id: novaAssinatura.id },
          };
        }

        if (fotoReciboAssinado) {
          const novaFoto = await tx.fotoReciboAssinado.create({
            data: {
              url: fotoReciboAssinado,
            },
          });
          dataParaUpdate.fotoReciboAssinado = { connect: { id: novaFoto.id } };
        }

        const reciboAtualizado = await tx.recibo.update({
          where: { id },
          data: dataParaUpdate,
        });

        return reciboAtualizado;
      });

      res.status(200).json({
        message: "Recebimento confirmado com sucesso!",
        recibo: result,
      });
    } catch (error) {
      if (error instanceof ErroNegocio) {
        return res.status(error.status).json({ error: error.message });
      }
      console.error("Erro ao confirmar recebimento:", error);
      const errorMessage =
        error instanceof Error ? error.message : "Erro desconhecido";
      res.status(500).json({ error: errorMessage });
    }
  }
);

// COMENTÁRIO: Rota para buscar os detalhes completos de um recibo para impressão
app.get("/api/recibos/imprimir/:id", async (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    const recibo = await prisma.recibo.findUnique({
      where: { id },
      include: {
        pedido: {
          include: {
            contrato: { include: { fornecedor: true } },
          },
        },
        reciboOriginal: {
          select: {
            numero: true,
          },
        },
        unidadeEducacional: true,
        itens: {
          include: {
            itemPedido: {
              include: {
                itemContrato: { include: { unidadeMedida: true } },
                unidadeEducacional: true,
              },
            },
          },
        },
        assinaturaDigital: true, // Incluir no retorno
        fotoReciboAssinado: true, // Incluir no retorno
      },
    });

    if (recibo && !podeVerUnidade(req, recibo.unidadeEducacionalId)) {
      return res.status(403).json({ error: "Você não tem acesso aos dados desta unidade." });
    }
    if (!recibo) {
      return res
        .status(404)
        .json({ error: "Recibo não encontrado para impressão." });
    }
    res.json(recibo);
  } catch (error) {
    console.error("Erro ao buscar recibo para impressão:", error);
    res
      .status(500)
      .json({ error: "Não foi possível carregar o recibo para impressão." });
  }
});

// NOVA ROTA: Rota para buscar todos os recibos de um pedido específico para impressão em lote
app.get(
  "/api/recibos/imprimir-pedido/:pedidoId",
  async (req: Request, res: Response) => {
    const { pedidoId } = req.params;
    // ?unidadeEducacionalId= limita a impressão aos recibos de uma unidade.
    const unidadeEducacionalId =
      typeof req.query.unidadeEducacionalId === "string" &&
      req.query.unidadeEducacionalId
        ? req.query.unidadeEducacionalId
        : undefined;
    try {
      const recibosDoPedido = await prisma.recibo.findMany({
        where: {
          pedidoId,
          AND: [
            unidadeEducacionalId ? { unidadeEducacionalId } : {},
            // Perfis presos a unidades recebem só os recibos das suas unidades.
            (req as AuthenticatedRequest).unidadesPermitidas
              ? { unidadeEducacionalId: { in: (req as AuthenticatedRequest).unidadesPermitidas } }
              : {},
          ],
        },
        include: {
          pedido: {
            include: {
              contrato: { include: { fornecedor: true } },
            },
          },
          reciboOriginal: {
            select: {
              numero: true,
            },
          },
          unidadeEducacional: true,
          itens: {
            include: {
              itemPedido: {
                include: {
                  itemContrato: { include: { unidadeMedida: true } },
                  unidadeEducacional: true,
                },
              },
            },
          },
          assinaturaDigital: true,
          fotoReciboAssinado: true,
        },
        orderBy: { unidadeEducacional: { nome: "asc" } }, // Ordena por unidade para impressão
      });

      if (recibosDoPedido.length === 0) {
        return res
          .status(404)
          .json({ error: "Nenhum recibo encontrado para este pedido." });
      }
      res.json(recibosDoPedido);
    } catch (error) {
      console.error(
        "Erro ao buscar recibos do pedido para impressão em lote:",
        error
      );
      res.status(500).json({
        error: "Não foi possível carregar os recibos para impressão em lote.",
      });
    }
  }
);

// COMENTÁRIO: Retorna os dados para a página de dashboard de Confirmações.
// UTILIZAÇÃO: Chamada pela página `Confirmacoes.tsx` para popular as tabelas.
app.get("/api/confirmacoes", async (req: Request, res: Response) => {
  try {
    // Dados para a tabela de consolidações
    const pedidos = await prisma.pedido.findMany({
      include: {
        contrato: { select: { fornecedor: { select: { nome: true } } } },
        _count: { select: { itens: true } },
        recibos: {
          // Precisamos de todos os recibos para a lógica
          select: { status: true, id: true },
        },
      },
      orderBy: { dataPedido: "desc" },
    });

    const consolidacoes = pedidos.map((pedido) => {
      const totalRecibos = pedido.recibos.length;
      // Um recibo confirmado é aquele que está finalizado (confirmado, ajustado, rejeitado)
      // Recibos pendentes (pendente, pendente_ajuste) não contam como confirmados.
      const recibosConfirmados = pedido.recibos.filter((r) =>
        [
          "confirmado",
          "ajustado",
          "rejeitado",
          "parcial",
          "complementar",
        ].includes(r.status)
      ).length;

      let statusConsolidacao: "pendente" | "parcial" | "completo" = "pendente";
      if (totalRecibos > 0) {
        if (recibosConfirmados === totalRecibos) {
          statusConsolidacao = "completo";
        } else if (recibosConfirmados > 0) {
          statusConsolidacao = "parcial";
        }
      }
      return {
        pedidoId: pedido.id,
        pedido,
        statusConsolidacao,
        totalUnidades: totalRecibos, // Simplificação: um recibo por unidade
        unidadesConfirmadas: recibosConfirmados,
        percentualConfirmacao:
          totalRecibos > 0 ? (recibosConfirmados / totalRecibos) * 100 : 0,
      };
    });

    // Dados para a tabela de recibos individuais
    const recibos = await prisma.recibo.findMany({
      include: {
        unidadeEducacional: { select: { nome: true } },
        pedido: {
          include: {
            contrato: { select: { fornecedor: { select: { nome: true } } } },
          },
        },
        itens: true,
      },
      orderBy: { dataEntrega: "desc" },
    });

    const confirmacoesDetalhadas = recibos.map((recibo) => {
      const itensConformes = recibo.itens.filter(
        (item) => item.conforme
      ).length;
      const totalItens = recibo.itens.length;
      const percentualConformidade =
        totalItens > 0 ? (itensConformes / totalItens) * 100 : 0;
      const totalSolicitado = recibo.itens.reduce(
        (sum, item) => sum + item.quantidadeSolicitada,
        0
      );
      const totalRecebido = recibo.itens.reduce(
        (sum, item) => sum + item.quantidadeRecebida,
        0
      );
      const eficienciaEntrega =
        totalSolicitado > 0 ? (totalRecebido / totalSolicitado) * 100 : 0;

      return {
        ...recibo,
        percentualConformidade,
        eficienciaEntrega,
        totalRecebido,
        totalSolicitado,
      };
    });

    res.json({ consolidacoes, confirmacoesDetalhadas });
  } catch (error) {
    console.error("Erro ao buscar dados de confirmações:", error);
    res.status(500).json({ error: "Não foi possível buscar os dados." });
  }
});

// COMENTÁRIO: NOVA ROTA: Busca os detalhes de um recibo específico para a tela de ajuste
app.get("/api/recibos/ajuste/:id", async (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    const recibo = await prisma.recibo.findUnique({
      where: { id },
      include: {
        unidadeEducacional: true,
        pedido: {
          include: {
            contrato: {
              include: {
                fornecedor: true,
              },
            },
          },
        },
        itens: {
          include: {
            itemPedido: {
              include: {
                itemContrato: {
                  include: {
                    unidadeMedida: true,
                  },
                },
                unidadeEducacional: true,
              },
            },
          },
        },
        assinaturaDigital: true,
        fotoReciboAssinado: true,
      },
    });

    if (!recibo) {
      return res.status(404).json({ error: "Recibo não encontrado." });
    }
    res.json(recibo);
  } catch (error) {
    console.error("Erro ao buscar recibo para ajuste:", error);
    res
      .status(500)
      .json({ error: "Não foi possível carregar o recibo para ajuste." });
  }
});

interface AjusteReciboBody {
  responsavel: string;
  observacoes: string;
  itensAjuste: {
    itemId: string;
    quantidadeRecebida: number;
  }[];
}

//ROTA cria recibos ou ajusta caso necessario
app.post("/api/recibos/ajuste/:id", async (req: Request, res: Response) => {
  const { id } = req.params;
  const { responsavel, observacoes, itensAjuste }: AjusteReciboBody = req.body;

  try {
    const reciboComplementar = await prisma.$transaction(async (tx) => {
      // 1. Buscar o recibo original que está sendo ajustado
      const reciboOriginal = await tx.recibo.findUnique({
        where: { id },
        include: {
          pedido: { select: { empenhoId: true } },
          itens: {
            include: {
              itemPedido: true,
            },
          },
        },
      });

      if (!reciboOriginal) {
        throw new Error("Recibo original não encontrado.");
      }
      if (reciboOriginal.status === "ajustado") {
        throw new Error("Este recibo já foi ajustado e possui um complemento.");
      }

      // O complemento parte do que foi confirmado: o recebido já está no estoque
      // e a sobra voltou ao saldo do empenho. Vale o que foi gravado no recibo.
      if (reciboOriginal.status === "pendente") {
        throw new ErroNegocio(
          "Confirme o recebimento antes de gerar o recibo complementar."
        );
      }

      // 2. Determinar os itens e quantidades para o novo recibo complementar
      // ATUALIZAÇÃO: Declarar com o tipo correto do Prisma
      const itensParaComplemento: Prisma.ItemReciboCreateWithoutReciboInput[] =
        [];
      const sobrasAConsumir: {
        itemContratoId: string;
        unidadeEducacionalId: string;
        quantidade: number;
      }[] = [];

      for (const itemAjuste of itensAjuste) {
        const itemOriginal = reciboOriginal.itens.find(
          (i) => i.id === itemAjuste.itemId
        );
        if (!itemOriginal) continue;

        const quantidadeRecebida = Number(itemOriginal.quantidadeRecebida ?? 0);
        itemAjuste.quantidadeRecebida = quantidadeRecebida;
        const quantidadeSolicitada = itemOriginal.quantidadeSolicitada;
        const diferenca = quantidadeSolicitada - quantidadeRecebida;

        if (diferenca > 0) {
          sobrasAConsumir.push({
            itemContratoId: itemOriginal.itemPedido.itemContratoId,
            unidadeEducacionalId: reciboOriginal.unidadeEducacionalId,
            quantidade: diferenca,
          });
          itensParaComplemento.push({
            // O objeto aqui agora corresponde perfeitamente ao tipo esperado
            quantidadeSolicitada: diferenca,
            quantidadeRecebida: 0,
            conforme: false,
            itemPedido: {
              // Conectamos ao item de pedido existente
              connect: {
                id: itemOriginal.itemPedidoId,
              },
            },
          });
        }
      }

      if (itensParaComplemento.length === 0) {
        throw new Error(
          "Nenhuma divergência encontrada para gerar um recibo complementar."
        );
      }

      // A sobra devolvida na confirmação volta a ser consumida pela nova entrega.
      await consumirSaldoComplementar(
        tx,
        reciboOriginal.pedido.empenhoId,
        sobrasAConsumir
      );

      // ATUALIZAÇÃO: Corrigido o objeto de criação para usar 'connect'
      await tx.recibo.update({
        where: { id: reciboOriginal.id },
        data: {
          status: "ajustado",
          responsavelRecebimento: responsavel,
          observacoes,
          // Atualiza os itens do recibo original com os valores recebidos
          itens: {
            update: itensAjuste.map((item) => ({
              where: { id: item.itemId },
              data: {
                quantidadeRecebida: item.quantidadeRecebida,
                conforme:
                  (reciboOriginal.itens.find((i) => i.id === item.itemId)
                    ?.quantidadeSolicitada ?? 0) -
                    item.quantidadeRecebida <=
                  0,
              },
            })),
          },
        },
      });

      // 4. Criar o novo recibo complementar
      const numeroReciboComplementar = `RB-COMP-${new Date().getFullYear()}-${String(
        Date.now()
      ).slice(-6)}`;

      const novoRecibo = await tx.recibo.create({
        data: {
          numero: numeroReciboComplementar,
          pedidoId: reciboOriginal.pedidoId,
          unidadeEducacionalId: reciboOriginal.unidadeEducacionalId,
          dataEntrega: new Date(),
          responsavelRecebimento: "",
          status: "pendente",
          qrcode: "",
          reciboOriginalId: reciboOriginal.id,
          itens: {
            create: itensParaComplemento,
          },
        },
      });

      // 5. Gerar o QR Code para o novo recibo e atualizá-lo
      const urlConfirmacao = `${
        process.env.FRONTEND_URL || "http://localhost:8080"
      }/confirmacao-recebimento/${novoRecibo.id}`;
      // O campo guarda o link que o QR abre; o front desenha a imagem.
      const qrCodeUrl = urlConfirmacao;

      const reciboFinal = await tx.recibo.update({
        where: { id: novoRecibo.id },
        data: { qrcode: qrCodeUrl },
      });

      return reciboFinal;
    });

    res.status(201).json({
      message: "Recibo de ajuste complementar gerado com sucesso!",
      recibo: reciboComplementar,
    });
  } catch (error) {
    if (error instanceof ErroNegocio) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error("Erro ao gerar recibo de ajuste complementar:", error);
    const errorMessage =
      error instanceof Error ? error.message : "Erro desconhecido";
    res.status(500).json({ error: errorMessage });
  }
});

// --- ROTAS DE ESTOQUE ---

// COMENTÁRIO: Lista o estoque de uma unidade específica
app.get(
  "/api/estoque/unidade/:unidadeId",
  async (req: Request, res: Response) => {
    const { unidadeId } = req.params;
    const { q } = req.query;
    if (!podeVerUnidade(req, unidadeId)) {
      return res.status(403).json({ error: "Você não tem acesso aos dados desta unidade." });
    }

    try {
      const estoque = await prisma.estoque.findMany({
        where: {
          unidadeEducacionalId: unidadeId,
          ...(q
            ? {
                itemContrato: {
                  nome: { contains: q as string, mode: "insensitive" },
                },
              }
            : {}),
        },
        include: {
          itemContrato: {
            include: {
              unidadeMedida: true,
              contrato: {
                select: {
                  numero: true,
                  fornecedor: { select: { nome: true } },
                },
              },
            },
          },
          unidadeEducacional: { select: { nome: true, codigo: true } },
        },
        orderBy: { itemContrato: { nome: "asc" } },
      });

      res.json(estoque);
    } catch (error) {
      console.error("Erro ao buscar estoque:", error);
      res.status(500).json({ error: "Não foi possível buscar o estoque." });
    }
  }
);

// COMENTÁRIO: Rota de estoque consolidado. Aplicado filtro por unidade para usuários restritos.
app.get(
  "/api/estoque/consolidado",
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    const { q, unidadeId, estoqueId, tipoEstoque } = req.query;

    try {
      const whereClause: Prisma.EstoqueWhereInput = {};

      // ALTERAÇÃO: Aplica o filtro de unidades permitidas se o usuário for de uma categoria restrita.
      if (req.unidadesPermitidas) {
        whereClause.unidadeEducacionalId = { in: req.unidadesPermitidas };
      }

      if (unidadeId) {
        whereClause.unidadeEducacionalId = unidadeId as string;
      }
      if (tipoEstoque && tipoEstoque !== "todos") {
        whereClause.tipoEstoque = tipoEstoque as "creche" | "escola";
      }
      if (q) {
        whereClause.itemContrato = {
          nome: { contains: q as string, mode: "insensitive" },
        };
      }
      if (estoqueId) {
        whereClause.id = estoqueId as string;
      }

      const estoque = await prisma.estoque.findMany({
        where: whereClause,
        include: {
          itemContrato: {
            include: {
              unidadeMedida: true,
              contrato: {
                select: {
                  numero: true,
                  fornecedor: { select: { nome: true } },
                },
              },
            },
          },
          unidadeEducacional: { select: { nome: true, codigo: true } },
        },
        orderBy: [
          { unidadeEducacional: { nome: "asc" } },
          { itemContrato: { nome: "asc" } },
        ],
      });

      res.json(estoque);
    } catch (error) {
      console.error("Erro ao buscar estoque consolidado:", error);
      res
        .status(500)
        .json({ error: "Não foi possível buscar o estoque consolidado." });
    }
  }
);

// COMENTÁRIO: Rota de movimentações de estoque. Aplicado filtro por unidade para usuários restritos.
app.get(
  "/api/estoque/movimentacoes",
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    const { estoqueId, unidadeId, dataInicio, dataFim, tipoEstoque } =
      req.query;

    try {
      const whereClause: Prisma.MovimentacaoEstoqueWhereInput = {};
      const estoqueWhereClause: Prisma.EstoqueWhereInput = {};

      // ALTERAÇÃO: Aplica o filtro de unidades permitidas se o usuário for de uma categoria restrita.
      if (req.unidadesPermitidas) {
        estoqueWhereClause.unidadeEducacionalId = {
          in: req.unidadesPermitidas,
        };
      }

      if (estoqueId) {
        whereClause.estoqueId = estoqueId as string;
      }

      if (unidadeId) {
        estoqueWhereClause.unidadeEducacionalId = unidadeId as string;
      }

      if (tipoEstoque && tipoEstoque !== "todos") {
        estoqueWhereClause.tipoEstoque = tipoEstoque as "creche" | "escola";
      }

      if (Object.keys(estoqueWhereClause).length > 0) {
        whereClause.estoque = estoqueWhereClause;
      }

      if (dataInicio && dataFim) {
        whereClause.dataMovimentacao = {
          gte: new Date(dataInicio as string),
          lte: new Date(dataFim as string),
        };
      }

      const movimentacoes = await prisma.movimentacaoEstoque.findMany({
        where: whereClause,
        include: {
          estoque: {
            include: {
              itemContrato: {
                include: {
                  unidadeMedida: true,
                },
              },
              unidadeEducacional: { select: { nome: true, codigo: true } },
            },
          },
          recibo: { select: { numero: true } },
          unidadeDestino: { select: { nome: true } },
          fotoDescarte: { select: { url: true } },
        },
        orderBy: { dataMovimentacao: "desc" },
        take: 100,
      });

      res.json(movimentacoes);
    } catch (error) {
      console.error("Erro ao buscar movimentações:", error);
      res
        .status(500)
        .json({ error: "Não foi possível buscar as movimentações." });
    }
  }
);

// COMENTÁRIO: Registra uma movimentação manual de estoque (saída, ajuste, remanejamento, descarte)
app.post(
  "/api/estoque/movimentacao",
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    const {
      estoqueId,
      tipo,
      quantidade,
      motivo,
      responsavel,
      unidadeDestinoId,
      fotoDescarte,
    } = req.body;

    try {
      const result = await prisma.$transaction(async (tx) => {
        const estoqueOrigem = await tx.estoque.findUnique({
          where: { id: estoqueId },
          include: {
            itemContrato: true,
            unidadeEducacional: true,
          },
        });

        if (!estoqueOrigem) {
          throw new Error("Estoque de origem não encontrado");
        }

        // ALTERAÇÃO: Verifica se o usuário tem permissão para movimentar estoque nesta unidade.
        if (
          req.unidadesPermitidas &&
          !req.unidadesPermitidas.includes(estoqueOrigem.unidadeEducacionalId)
        ) {
          throw new ErroNegocio(
            "Usuário não tem permissão para acessar o estoque desta unidade.",
            403
          );
        }

        const quantidadeNum = Number(quantidade);
        const tipoMovimentacao = tipo as
          | "entrada"
          | "saida"
          | "ajuste"
          | "remanejamento"
          | "descarte";

        // Quantidade negativa invertia o sentido: uma "saída" de -50 somava 50 ao estoque.
        if (!["entrada", "saida", "ajuste", "remanejamento", "descarte"].includes(tipoMovimentacao)) {
          throw new ErroNegocio("Tipo de movimentação inválido.");
        }
        if (!Number.isFinite(quantidadeNum) || quantidadeNum < 0 || (tipoMovimentacao !== "ajuste" && quantidadeNum === 0)) {
          throw new ErroNegocio("Informe uma quantidade maior que zero.");
        }
        if (tipoMovimentacao === "remanejamento" && unidadeDestinoId === estoqueOrigem.unidadeEducacionalId) {
          throw new ErroNegocio("A unidade de destino deve ser diferente da de origem.");
        }

        // 2. Validações gerais
        if (
          (tipoMovimentacao === "saida" ||
            tipoMovimentacao === "remanejamento" ||
            tipoMovimentacao === "descarte") &&
          quantidadeNum > estoqueOrigem.quantidadeAtual
        ) {
          throw new Error("Quantidade insuficiente em estoque");
        }
        if (tipoMovimentacao === "remanejamento" && !unidadeDestinoId) {
          throw new Error(
            "Unidade de destino é obrigatória para remanejamento."
          );
        }
        if (tipoMovimentacao === "descarte" && !fotoDescarte) {
          throw new Error("A foto do descarte é obrigatória.");
        }

        // ==================================================================
        // NOVA LÓGICA: SALVAR A FOTO ANTES DE CRIAR A MOVIMENTAÇÃO
        // ==================================================================
        let fotoCriadaId: string | null = null;
        if (tipoMovimentacao === "descarte" && fotoDescarte) {
          const novaFoto = await tx.fotoDescarte.create({
            data: {
              url: fotoDescarte, // Salva a string base64 diretamente no campo URL
              motivo: motivo,
              responsavel: responsavel,
            },
          });
          fotoCriadaId = novaFoto.id;
        }
        // ==================================================================

        // 3. Atualiza a quantidade no estoque de ORIGEM
        const quantidadeAnteriorOrigem = estoqueOrigem.quantidadeAtual;
        let quantidadeNovaOrigem = quantidadeAnteriorOrigem;

        switch (tipoMovimentacao) {
          case "entrada":
            quantidadeNovaOrigem += quantidadeNum;
            break;
          case "saida":
          case "remanejamento":
          case "descarte":
            quantidadeNovaOrigem -= quantidadeNum;
            break;
          case "ajuste":
            quantidadeNovaOrigem = quantidadeNum;
            break;
        }

        await tx.estoque.update({
          where: { id: estoqueId },
          data: {
            quantidadeAtual: quantidadeNovaOrigem,
            ultimaAtualizacao: new Date(),
          },
        });

        // Movimentações do estoque físico da unidade (saída, ajuste, descarte,
        // remanejamento) não alteram saldos de contrato nem de empenho: esses saldos
        // só mudam com empenhos, pedidos e confirmações de recebimento.

        // 4. Cria o registro de movimentação de SAÍDA (na origem)
        const movimentacaoSaida = await tx.movimentacaoEstoque.create({
          data: {
            origem: "manual",
            ...auditoriaDoRequest(req),
            estoqueId,
            tipo: tipoMovimentacao,
            quantidade: Math.abs(quantidadeNum),
            quantidadeAnterior: quantidadeAnteriorOrigem,
            quantidadeNova: quantidadeNovaOrigem,
            motivo,
            responsavel,
            dataMovimentacao: new Date(),
            unidadeDestinoId:
              tipoMovimentacao === "remanejamento" ? unidadeDestinoId : null,
            fotoDescarteId: fotoCriadaId,
          },
        });

        // Lógica de remanejamento
        if (tipoMovimentacao === "remanejamento" && unidadeDestinoId) {
          // A. Busca a unidade de destino para saber seu tipo de estoque
          const unidadeDestino = await tx.unidadeEducacional.findUnique({
            where: { id: unidadeDestinoId },
          });
          if (!unidadeDestino) {
            throw new Error(
              "Unidade de destino não encontrada para obter o tipo de estoque."
            );
          }

          /*
           ******************************************************************
           * CORREÇÃO:
           * A propriedade 'tipoEstoque' não existe diretamente no modelo UnidadeEducacional.
           * A lógica agora determina o tipo com base na contagem de estudantes,
           * assumindo que unidades com alunos em berçário ou maternal são "creches".
           ******************************************************************
           */
          const tipoEstoqueDestino =
            unidadeDestino.estudantesBercario > 0 ||
            unidadeDestino.estudantesMaternal > 0
              ? "creche"
              : "escola";

          // B. Procura por um estoque existente para o item no destino, usando o TIPO DE ESTOQUE DO DESTINO
          let estoqueDestino = await tx.estoque.findUnique({
            where: {
              unidadeEducacionalId_itemContratoId_tipoEstoque: {
                unidadeEducacionalId: unidadeDestinoId,
                itemContratoId: estoqueOrigem.itemContratoId,
                tipoEstoque: tipoEstoqueDestino, // <-- PONTO CHAVE: Usa o tipo do destino
              },
            },
          });

          const quantidadeAnteriorDestino =
            estoqueDestino?.quantidadeAtual || 0;
          const quantidadeNovaDestino =
            quantidadeAnteriorDestino + quantidadeNum;

          if (estoqueDestino) {
            // C. Se o estoque já existe no destino, apenas atualiza a quantidade
            estoqueDestino = await tx.estoque.update({
              where: { id: estoqueDestino.id },
              data: {
                quantidadeAtual: { increment: quantidadeNum },
                ultimaAtualizacao: new Date(),
              },
            });
          } else {
            // D. Se não existe, cria um novo registro de estoque com o TIPO DE ESTOQUE DO DESTINO
            estoqueDestino = await tx.estoque.create({
              data: {
                unidadeEducacionalId: unidadeDestinoId,
                itemContratoId: estoqueOrigem.itemContratoId,
                quantidadeAtual: quantidadeNum,
                quantidadeMinima: 0,
                ultimaAtualizacao: new Date(),
                tipoEstoque: tipoEstoqueDestino, // <-- PONTO CHAVE: Usa o tipo do destino
              },
            });
          }

          // F. Cria o registro da movimentação de ENTRADA no destino
          await tx.movimentacaoEstoque.create({
            data: {
              estoqueId: estoqueDestino.id,
              origem: "manual",
              ...auditoriaDoRequest(req),
              tipo: "remanejamento",
              quantidade: quantidadeNum,
              quantidadeAnterior: quantidadeAnteriorDestino,
              quantidadeNova: quantidadeNovaDestino,
              motivo: `Recebido de: ${estoqueOrigem.unidadeEducacional.nome}`,
              responsavel,
              dataMovimentacao: new Date(),
            },
          });
        }

        return { movimentacao: movimentacaoSaida };
      });

      res.status(201).json({
        message: "Movimentação registrada com sucesso",
        data: result,
      });
    } catch (error) {
      if (error instanceof ErroNegocio) {
        return res.status(error.status).json({ error: error.message });
      }
      console.error("Erro ao registrar movimentação:", error);
      const errorMessage =
        error instanceof Error ? error.message : "Erro desconhecido";
      res.status(500).json({ error: errorMessage });
    }
  }
);

// COMENTÁRIO: Atualiza a quantidade mínima de um item no estoque
app.put(
  "/api/estoque/:id/quantidade-minima",
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const { quantidadeMinima } = req.body;
    const minima = Number(quantidadeMinima);
    if (!Number.isFinite(minima) || minima < 0) {
      return res.status(400).json({ error: "Quantidade mínima inválida." });
    }

    try {
      const atual = await prisma.estoque.findUnique({
        where: { id },
        select: { unidadeEducacionalId: true },
      });
      if (!atual) return res.status(404).json({ error: "Item de estoque não encontrado." });
      if (!podeVerUnidade(req, atual.unidadeEducacionalId)) {
        return res.status(403).json({ error: "Você não tem acesso aos dados desta unidade." });
      }
      const estoque = await prisma.estoque.update({
        where: { id },
        data: {
          quantidadeMinima: minima,
          ultimaAtualizacao: new Date(),
        },
        include: {
          itemContrato: { include: { unidadeMedida: true } },
          unidadeEducacional: { select: { nome: true } },
        },
      });

      res.json(estoque);
    } catch (error) {
      console.error("Erro ao atualizar quantidade mínima:", error);
      res
        .status(500)
        .json({ error: "Não foi possível atualizar a quantidade mínima." });
    }
  }
);

// COMENTÁRIO: Processa a saída de estoque via QR Code
app.post(
  "/api/estoque/saida-qrcode/:estoqueId",
  authenticateToken,
  async (req: Request, res: Response) => {
    const { estoqueId } = req.params;
    const { quantidade } = req.body;
    const quantidadeSaida = Number(quantidade);
    const motivo = "Consumo diário (QR Code)";
    const responsavel = "Merendeira (QR Code)";

    if (!Number.isFinite(quantidadeSaida) || quantidadeSaida <= 0) {
      return res.status(400).json({ error: "Quantidade de saída inválida." });
    }
    // O QR code leva o id do estoque: sem esta checagem, qualquer perfil por unidade
    // daria saída no estoque de outra escola.
    const alvo = await prisma.estoque.findUnique({
      where: { id: estoqueId },
      select: { unidadeEducacionalId: true },
    });
    if (!alvo) return res.status(404).json({ error: "Item de estoque não encontrado." });
    if (!podeVerUnidade(req, alvo.unidadeEducacionalId)) {
      return res.status(403).json({ error: "Você não tem acesso aos dados desta unidade." });
    }

    try {
      const result = await prisma.$transaction(async (tx) => {
        const estoque = await tx.estoque.findUnique({
          where: { id: estoqueId },
          include: {
            itemContrato: {
              // Incluir para poder atualizar o saldo do contrato
              include: {
                contrato: true,
              },
            },
          },
        });

        if (!estoque) {
          throw new Error("Item de estoque não encontrado.");
        }

        const quantidadeAnterior = estoque.quantidadeAtual;
        const quantidadeNova = quantidadeAnterior - quantidadeSaida;

        if (quantidadeNova < 0) {
          throw new Error("Quantidade insuficiente em estoque para a saída.");
        }

        const estoqueAtualizado = await tx.estoque.update({
          where: { id: estoqueId },
          data: {
            quantidadeAtual: quantidadeNova,
            ultimaAtualizacao: new Date(),
          },
        });

        // A saída do estoque da unidade não altera saldo de contrato nem de empenho.

        const movimentacao = await tx.movimentacaoEstoque.create({
          data: {
            origem: "qrcode",
            ...auditoriaDoRequest(req),
            estoqueId,
            tipo: "saida",
            quantidade: quantidadeSaida,
            quantidadeAnterior,
            quantidadeNova,
            motivo,
            responsavel,
            dataMovimentacao: new Date(),
          },
        });

        return { estoque: estoqueAtualizado, movimentacao };
      });

      res.status(200).json({
        message: "Saída de estoque registrada com sucesso via QR Code.",
        data: result,
      });
    } catch (error) {
      console.error("Erro ao registrar saída via QR Code:", error);
      const errorMessage =
        error instanceof Error ? error.message : "Erro desconhecido";
      res.status(500).json({ error: errorMessage });
    }
  }
);

// COMENTÁRIO: NOVA ROTA: Retorna todos os itens de estoque de uma unidade para o catálogo de QR Code
app.get(
  "/api/estoque/catalogo-qrcode/:unidadeId",
  async (req: Request, res: Response) => {
    const { unidadeId } = req.params;
    if (!podeVerUnidade(req, unidadeId)) {
      return res.status(403).json({ error: "Você não tem acesso aos dados desta unidade." });
    }
    try {
      const itensEstoque = await prisma.estoque.findMany({
        where: {
          unidadeEducacionalId: unidadeId,
          quantidadeAtual: { gt: 0 }, // Apenas itens com estoque
        },
        select: {
          id: true,
          itemContrato: {
            select: {
              nome: true,
              unidadeMedida: { select: { sigla: true } },
            },
          },
          unidadeEducacional: {
            select: { nome: true },
          },
        },
        orderBy: { itemContrato: { nome: "asc" } },
      });

      res.json(itensEstoque);
    } catch (error) {
      console.error("Erro ao buscar itens para catálogo de QR Code:", error);
      res
        .status(500)
        .json({ error: "Não foi possível gerar o catálogo de QR Code." });
    }
  }
);

/// --- FIM ROTA ESTOQUES --- ///

/// --- ROTAS DE RELATÓRIOS --- ///

// COMENTÁRIO: Rota de relatório de movimentação. Aplicado filtro por unidade para usuários restritos.
app.get(
  "/api/relatorios/movimentacao-responsavel",
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    const { responsavel, dataInicio, dataFim, tipoMovimentacao, unidadeId } =
      req.query;

    try {
      const whereClause: Prisma.MovimentacaoEstoqueWhereInput = {};
      const estoqueWhereClause: Prisma.EstoqueWhereInput = {};

      // ALTERAÇÃO: Aplica o filtro de unidades permitidas se o usuário for de uma categoria restrita.
      if (req.unidadesPermitidas) {
        estoqueWhereClause.unidadeEducacionalId = {
          in: req.unidadesPermitidas,
        };
      }

      if (responsavel && responsavel !== "all") {
        whereClause.responsavel = responsavel as string;
      }

      if (unidadeId && unidadeId !== "all") {
        estoqueWhereClause.unidadeEducacionalId = unidadeId as string;
      }

      if (tipoMovimentacao && tipoMovimentacao !== "all") {
        whereClause.tipo = tipoMovimentacao as string;
      }

      if (Object.keys(estoqueWhereClause).length > 0) {
        whereClause.estoque = estoqueWhereClause;
      }

      if (dataInicio && dataFim) {
        // Dia inicial e final inclusos por inteiro, no horário de Brasília.
        whereClause.dataMovimentacao = intervaloDatas(dataInicio, dataFim);
      }

      const movimentacoes = await prisma.movimentacaoEstoque.findMany({
        where: whereClause,
        include: {
          estoque: {
            include: {
              itemContrato: {
                select: {
                  nome: true,
                  unidadeMedida: { select: { sigla: true } },
                  contrato: {
                    select: {
                      numero: true,
                      fornecedor: { select: { nome: true } },
                    },
                  },
                },
              },
              unidadeEducacional: { select: { nome: true } },
            },
          },
          recibo: { select: { numero: true } },
          unidadeDestino: { select: { nome: true } },
          fotoDescarte: { select: { url: true } },
        },
        orderBy: { dataMovimentacao: "desc" },
      });

      const totalMovimentacoes = movimentacoes.length;
      const totalEntradas = movimentacoes
        .filter((m) => m.tipo === "entrada")
        .reduce((sum, m) => sum + m.quantidade, 0);
      const totalSaidas = movimentacoes
        .filter((m) => m.tipo === "saida")
        .reduce((sum, m) => sum + m.quantidade, 0);
      const totalRemanejamentos = movimentacoes
        .filter((m) => m.tipo === "remanejamento")
        .reduce((sum, m) => sum + m.quantidade, 0);
      const totalDescartes = movimentacoes
        .filter((m) => m.tipo === "descarte")
        .reduce((sum, m) => sum + m.quantidade, 0);
      const totalAjustes = movimentacoes
        .filter((m) => m.tipo === "ajuste")
        .reduce((sum, m) => sum + m.quantidade, 0);
      const contaEntradas = movimentacoes.filter(
        (m) => m.tipo === "entrada"
      ).length;
      const contaSaidas = movimentacoes.filter(
        (m) => m.tipo === "saida"
      ).length;
      const contaDescartes = movimentacoes.filter(
        (m) => m.tipo === "descarte"
      ).length;
      const contaRemanejamentos = movimentacoes.filter(
        (m) => m.tipo === "remanejamento"
      ).length;
      const contaAjustes = movimentacoes.filter(
        (m) => m.tipo === "ajuste"
      ).length;

      res.json({
        movimentacoes,
        estatisticas: {
          totalMovimentacoes,
          totalEntradas,
          totalSaidas,
          totalRemanejamentos,
          totalDescartes,
          totalAjustes,
          contaAjustes,
          contaDescartes,
          contaRemanejamentos,
          contaSaidas,
          contaEntradas,
        },
      });
    } catch (error) {
      console.error(
        "Erro ao gerar relatório de movimentação por responsável:",
        error
      );
      res.status(500).json({
        error:
          "Não foi possível gerar o relatório de movimentação por responsável.",
      });
    }
  }
);

// COMENTÁRIO: Retorna uma lista de todos os responsáveis por movimentações de estoque
app.get(
  "/api/movimentacoes/responsaveis",
  async (req: Request, res: Response) => {
    try {
      const responsaveis = await prisma.movimentacaoEstoque.findMany({
        distinct: ["responsavel"],
        select: { responsavel: true },
        where: {
          responsavel: {
            not: "",
          },
        },
        orderBy: { responsavel: "asc" },
      });
      res.json(responsaveis.map((r) => r.responsavel));
    } catch (error) {
      console.error("Erro ao buscar responsáveis por movimentação:", error);
      res
        .status(500)
        .json({ error: "Não foi possível buscar a lista de responsáveis." });
    }
  }
);

// COMENTÁRIO: Rota de relatório de estoque por unidade. Aplicado filtro para usuários restritos.
app.get(
  "/api/relatorios/estoque-unidade",
  authenticateToken,
  async (req: AuthenticatedRequest, res: Response) => {
    const { unidadeId, dataInicio, dataFim, itemId } = req.query;

    try {
      const whereClause: Prisma.EstoqueWhereInput = {};
      const movimentacoesWhere: Prisma.MovimentacaoEstoqueWhereInput = {};

      // ALTERAÇÃO: Aplica o filtro de unidades permitidas se o usuário for de uma categoria restrita.
      // Se um 'unidadeId' específico for passado na query, ele prevalece, mas apenas se o usuário tiver permissão.
      if (req.unidadesPermitidas) {
        if (unidadeId && unidadeId !== "all") {
          if (req.unidadesPermitidas.includes(unidadeId as string)) {
            whereClause.unidadeEducacionalId = unidadeId as string;
            movimentacoesWhere.estoque = {
              unidadeEducacionalId: unidadeId as string,
            };
          } else {
            // Se o usuário não tem permissão para a unidade específica, retorna um resultado vazio.
            return res.json({
              estoque: [],
              movimentacoes: [],
              estatisticas: {},
            });
          }
        } else {
          whereClause.unidadeEducacionalId = { in: req.unidadesPermitidas };
          movimentacoesWhere.estoque = {
            unidadeEducacionalId: { in: req.unidadesPermitidas },
          };
        }
      } else if (unidadeId && unidadeId !== "all") {
        whereClause.unidadeEducacionalId = unidadeId as string;
        movimentacoesWhere.estoque = {
          unidadeEducacionalId: unidadeId as string,
        };
      }

      if (itemId && itemId !== "all") {
        whereClause.itemContratoId = itemId as string;
        movimentacoesWhere.estoque = {
          ...(movimentacoesWhere.estoque as object),
          itemContratoId: itemId as string,
        };
      }

      if (dataInicio && dataFim) {
        movimentacoesWhere.dataMovimentacao = {
          gte: new Date(dataInicio as string),
          lte: new Date(dataFim as string),
        };
      }

      const [estoque, movimentacoes] = await Promise.all([
        prisma.estoque.findMany({
          where: whereClause,
          include: {
            itemContrato: {
              include: {
                unidadeMedida: true,
                contrato: {
                  select: {
                    numero: true,
                    fornecedor: { select: { nome: true } },
                  },
                },
              },
            },
            unidadeEducacional: { select: { nome: true, codigo: true } },
          },
          orderBy: { itemContrato: { nome: "asc" } },
        }),
        prisma.movimentacaoEstoque.findMany({
          where: movimentacoesWhere,
          include: {
            estoque: {
              include: {
                itemContrato: { include: { unidadeMedida: true } },
                unidadeEducacional: { select: { nome: true } },
              },
            },
          },
          orderBy: { dataMovimentacao: "desc" },
        }),
      ]);

      const totalItens = estoque.length;
      const itensComEstoque = estoque.filter(
        (e) => e.quantidadeAtual > 0
      ).length;
      const itensAbaixoMinimo = estoque.filter(
        (e) => e.quantidadeMinima > 0 && e.quantidadeAtual < e.quantidadeMinima
      ).length;
      const valorTotalEstoque = estoque.reduce(
        (sum, e) => sum + e.quantidadeAtual * e.itemContrato.valorUnitario,
        0
      );
      const entradas = movimentacoes.filter((m) => m.tipo === "entrada");
      const saidas = movimentacoes.filter((m) => m.tipo === "saida");
      const descartes = movimentacoes.filter((m) => m.tipo === "descarte");
      const remanejamentos = movimentacoes.filter(
        (m) => m.tipo === "remanejamento"
      );
      const ajustes = movimentacoes.filter((m) => m.tipo === "ajuste");
      const totalEntradas = entradas.reduce((sum, m) => sum + m.quantidade, 0);
      const totalSaidas = saidas.reduce((sum, m) => sum + m.quantidade, 0);
      const totalDescartes = descartes.reduce(
        (sum, m) => sum + m.quantidade,
        0
      );
      const totalRemanejamentos = remanejamentos.reduce(
        (sum, m) => sum + m.quantidade,
        0
      );
      const totalAjustes = ajustes.reduce((sum, m) => sum + m.quantidade, 0);
      const contaEntradas = entradas.length;
      const contaSaidas = saidas.length;
      const contaDescartes = descartes.length;
      const contaRemanejamentos = remanejamentos.length;
      const contaAjustes = ajustes.length;

      res.json({
        estoque,
        movimentacoes,
        estatisticas: {
          totalItens,
          itensComEstoque,
          itensAbaixoMinimo,
          valorTotalEstoque,
          totalEntradas,
          totalSaidas,
          totalDescartes,
          totalRemanejamentos,
          totalAjustes,
          contaEntradas,
          contaSaidas,
          contaDescartes,
          contaRemanejamentos,
          contaAjustes,
          totalMovimentacoes: movimentacoes.length,
        },
      });
    } catch (error) {
      console.error("Erro ao gerar relatório de estoque:", error);
      res
        .status(500)
        .json({ error: "Não foi possível gerar o relatório de estoque." });
    }
  }
);

// COMENTÁRIO: Gera um relatório consolidado de pedidos por contrato em PDF
// UTILIZAÇÃO: Chamada pela página `Relatorios.tsx` ao clicar em "Exportar PDF"
app.post(
  "/api/relatorios/consolidado-pedidos/:contratoId",
  async (req: Request, res: Response) => {
    const { contratoId } = req.params;

    try {
      // Buscar dados do contrato e pedidos
      const contrato = await prisma.contrato.findUnique({
        where: { id: contratoId },
        include: {
          fornecedor: true,
          itens: { include: { unidadeMedida: true } },
        },
      });

      if (!contrato) {
        return res.status(404).json({ error: "Contrato não encontrado" });
      }

      const pedidos = await prisma.pedido.findMany({
        where: { contratoId },
        include: {
          itens: {
            include: {
              itemContrato: { include: { unidadeMedida: true } },
              unidadeEducacional: true,
            },
          },
        },
      });

      // Simular geração de PDF (em produção, usar biblioteca como puppeteer ou PDFKit)
      // NOVO: A lógica de consolidação de dados para o PDF foi movida para esta rota
      const itensPorContrato = contrato.itens.map((itemContrato) => {
        const quantidadePedida = pedidos
          .flatMap((p) => p.itens)
          .filter((item) => item.itemContratoId === itemContrato.id)
          .reduce((sum, item) => sum + item.quantidade, 0);

        const valorConsumido = quantidadePedida * itemContrato.valorUnitario;
        const percentualConsumido =
          itemContrato.quantidadeOriginal > 0
            ? (quantidadePedida / itemContrato.quantidadeOriginal) * 100
            : 0;

        return {
          ...itemContrato,
          quantidadePedida,
          valorConsumido,
          percentualConsumido,
          saldoRestante: itemContrato.quantidadeOriginal - quantidadePedida,
        };
      });

      const unidadesAtendidas = [
        ...new Set(
          pedidos.flatMap((p) => p.itens.map((i) => i.unidadeEducacional.nome))
        ),
      ];

      const pedidosPorStatus = {
        pendente: pedidos.filter((p) => p.status === "pendente").length,
        confirmado: pedidos.filter((p) => p.status === "confirmado").length,
        entregue: pedidos.filter((p) => p.status === "entregue").length,
        cancelado: pedidos.filter((p) => p.status === "cancelado").length,
      };

      const reportData = {
        contrato,
        pedidos,
        totalPedidos: pedidos.length,
        valorTotalPedidos: pedidos.reduce((sum, p) => sum + p.valorTotal, 0),
        dataGeracao: new Date(),
        itensPorContrato, // Incluir dados consolidados por item
        unidadesAtendidas,
        pedidosPorStatus,
      };

      // Por enquanto, retornar JSON (em produção seria um PDF)
      res.setHeader("Content-Type", "application/json");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="relatorio-${contrato.numero}.json"`
      );
      res.json(reportData);
    } catch (error) {
      console.error("Erro ao gerar relatório:", error);
      res.status(500).json({ error: "Não foi possível gerar o relatório" });
    }
  }
);

// NOVA ROTA: Rota para buscar dados consolidados de pedidos para exibição no frontend
app.get(
  "/api/relatorios/consolidado-pedidos-data/:contratoId",
  async (req: Request, res: Response) => {
    const { contratoId } = req.params;
    try {
      const contrato = await prisma.contrato.findUnique({
        where: { id: contratoId },
        include: {
          fornecedor: true,
          itens: { include: { unidadeMedida: true } },
        },
      });

      if (!contrato) {
        return res.status(404).json({ error: "Contrato não encontrado." });
      }

      const pedidos = await prisma.pedido.findMany({
        where: { contratoId },
        include: {
          itens: {
            include: {
              itemContrato: { include: { unidadeMedida: true } },
              unidadeEducacional: true,
            },
          },
          // NOVO: Inclui os recibos e seus itens
          recibos: {
            include: {
              unidadeEducacional: { select: { nome: true } },
              itens: {
                include: {
                  itemPedido: {
                    include: {
                      itemContrato: {
                        select: {
                          nome: true,
                          unidadeMedida: { select: { sigla: true } },
                        },
                      },
                    },
                  },
                },
              },
              reciboOriginal: { select: { numero: true } }, // Inclui o link para o original
            },
          },
        },
      });

      const itensPorContrato = contrato.itens.map((itemContrato) => {
        const quantidadePedida = pedidos
          .flatMap((p) => p.itens)
          .filter((item) => item.itemContratoId === itemContrato.id)
          .reduce((sum, item) => sum + item.quantidade, 0);

        const valorConsumido = quantidadePedida * itemContrato.valorUnitario;
        const percentualConsumido =
          itemContrato.quantidadeOriginal > 0
            ? (quantidadePedida / itemContrato.quantidadeOriginal) * 100
            : 0;

        return {
          ...itemContrato,
          quantidadePedida,
          valorConsumido,
          percentualConsumido,
          saldoRestante: itemContrato.quantidadeOriginal - quantidadePedida,
        };
      });

      const unidadesAtendidas = [
        ...new Set(
          pedidos.flatMap((p) => p.itens.map((i) => i.unidadeEducacional.nome))
        ),
      ];

      const pedidosPorStatus = {
        pendente: pedidos.filter((p) => p.status === "pendente").length,
        confirmado: pedidos.filter((p) => p.status === "confirmado").length,
        entregue: pedidos.filter((p) => p.status === "entregue").length,
        cancelado: pedidos.filter((p) => p.status === "cancelado").length,
      };

      res.json({
        contrato,
        pedidos,
        totalPedidos: pedidos.length,
        valorTotalPedidos: pedidos.reduce((sum, p) => sum + p.valorTotal, 0),
        unidadesAtendidas,
        pedidosPorStatus,
        itensPorContrato,
      });
    } catch (error) {
      console.error("Erro ao buscar dados consolidados do relatório:", error);
      res.status(500).json({
        error: "Não foi possível carregar os dados consolidados do relatório.",
      });
    }
  }
);

// COMENTÁRIO: Relatório de entregas por período
app.get("/api/relatorios/entregas", async (req: Request, res: Response) => {
  const { dataInicio, dataFim, unidadeId } = req.query;

  try {
    const whereClause: Prisma.ReciboWhereInput = {};

    if (dataInicio && dataFim) {
      whereClause.dataEntrega = {
        gte: new Date(dataInicio as string),
        lte: new Date(dataFim as string),
      };
    }

    if (unidadeId && unidadeId !== "all") {
      whereClause.unidadeEducacionalId = unidadeId as string;
    }

    const recibos = await prisma.recibo.findMany({
      where: whereClause,
      include: {
        unidadeEducacional: true,
        pedido: {
          include: {
            contrato: { include: { fornecedor: true } },
          },
        },
        itens: {
          include: {
            itemPedido: {
              include: {
                itemContrato: { include: { unidadeMedida: true } },
              },
            },
          },
        },
      },
      orderBy: { dataEntrega: "desc" },
    });

    const estatisticas = {
      totalEntregas: recibos.length,
      entregasConfirmadas: recibos.filter((r) => r.status === "confirmado")
        .length,
      entregasPendentes: recibos.filter((r) => r.status === "pendente").length,
      entregasAjustadas: recibos.filter((r) => r.status === "ajustado").length,
      valorTotalEntregue: recibos.reduce((sum, r) => {
        return (
          sum +
          r.itens.reduce((itemSum, item) => {
            const quantidadeRecebida = item.quantidadeRecebida ?? 0;
            const valorUnitario =
              item.itemPedido?.itemContrato?.valorUnitario ?? 0;
            return itemSum + quantidadeRecebida * valorUnitario;
          }, 0)
        );
      }, 0),
    };

    res.json({ recibos, estatisticas });
  } catch (error) {
    console.error("Erro ao gerar relatório de entregas:", error);
    res
      .status(500)
      .json({ error: "Não foi possível gerar o relatório de entregas" });
  }
});

// COMENTÁRIO: Relatório de conformidade das entregas
app.get("/api/relatorios/conformidade", async (req: Request, res: Response) => {
  const { dataInicio, dataFim, unidadeId } = req.query;

  try {
    // Tipagem explícita para o objeto whereClause
    const whereClause: Prisma.ReciboWhereInput = {};

    if (dataInicio && dataFim) {
      whereClause.dataEntrega = {
        gte: new Date(dataInicio as string),
        lte: new Date(dataFim as string),
      };
    }

    if (unidadeId && unidadeId !== "all") {
      whereClause.unidadeEducacionalId = unidadeId as string;
    }

    const recibos = await prisma.recibo.findMany({
      where: whereClause,
      include: {
        unidadeEducacional: true,
        pedido: {
          include: {
            contrato: { include: { fornecedor: true } },
          },
        },
        itens: true,
      },
    });

    const analiseConformidade = recibos.map((recibo) => {
      const totalItens = recibo.itens.length;
      const itensConformes = recibo.itens.filter(
        (item) => item.conforme
      ).length;
      const percentualConformidade =
        totalItens > 0 ? (itensConformes / totalItens) * 100 : 0;

      return {
        ...recibo,
        totalItens,
        itensConformes,
        percentualConformidade,
      };
    });

    const mediaConformidade =
      analiseConformidade.length > 0
        ? analiseConformidade.reduce(
            (sum, r) => sum + r.percentualConformidade,
            0
          ) / analiseConformidade.length
        : 0;

    res.json({
      analiseConformidade,
      estatisticas: {
        totalRecibos: recibos.length,
        mediaConformidade,
        recibosConformes: analiseConformidade.filter(
          (r) => r.percentualConformidade === 100
        ).length,
        recibosParciais: analiseConformidade.filter(
          (r) => r.percentualConformidade > 0 && r.percentualConformidade < 100
        ).length,
        recibosNaoConformes: analiseConformidade.filter(
          (r) => r.percentualConformidade === 0
        ).length,
      },
    });
  } catch (error) {
    console.error("Erro ao gerar relatório de conformidade:", error);
    res
      .status(500)
      .json({ error: "Não foi possível gerar o relatório de conformidade" });
  }
});

// COMENTÁRIO: Relatório de gastos por fornecedor
app.get(
  "/api/relatorios/gastos-fornecedor",
  async (req: Request, res: Response) => {
    const { dataInicio, dataFim, fornecedorId } = req.query; // Adicionado fornecedorId

    try {
      // Tipagem explícita para o objeto whereClause
      const whereClause: Prisma.PedidoWhereInput = {};

      if (dataInicio && dataFim) {
        whereClause.dataPedido = {
          gte: new Date(dataInicio as string),
          lte: new Date(dataFim as string),
        };
      }

      // Adiciona filtro por fornecedorId
      if (fornecedorId) {
        whereClause.contrato = {
          fornecedorId: fornecedorId as string,
        };
      }

      const pedidos = await prisma.pedido.findMany({
        where: whereClause,
        include: {
          contrato: { include: { fornecedor: true } },
        },
      });

      // Interface para o objeto de gastos por fornecedor
      interface GastoFornecedor {
        fornecedorId: string;
        fornecedorNome: string;
        totalGasto: number;
        totalPedidos: number;
      }

      const gastosPorFornecedor = pedidos.reduce(
        (acc: Record<string, GastoFornecedor>, pedido) => {
          const fornecedorId = pedido.contrato.fornecedorId;
          const fornecedorNome = pedido.contrato.fornecedor.nome;

          if (!acc[fornecedorId]) {
            acc[fornecedorId] = {
              fornecedorId,
              fornecedorNome,
              totalGasto: 0,
              totalPedidos: 0,
            };
          }

          acc[fornecedorId].totalGasto += pedido.valorTotal;
          acc[fornecedorId].totalPedidos += 1;

          return acc;
        },
        {}
      );

      const relatorio = Object.values(gastosPorFornecedor).sort(
        (a, b) => b.totalGasto - a.totalGasto
      );

      res.json({
        gastosPorFornecedor: relatorio,
        estatisticas: {
          totalFornecedores: relatorio.length,
          gastoTotal: relatorio.reduce((sum, f) => sum + f.totalGasto, 0),
          pedidosTotal: relatorio.reduce((sum, f) => sum + f.totalPedidos, 0),
        },
      });
    } catch (error) {
      console.error("Erro ao gerar relatório de gastos:", error);
      res
        .status(500)
        .json({ error: "Não foi possível gerar o relatório de gastos" });
    }
  }
);

/// --- FIM ROTA DE RELATORIOS --- ///

/// --- ROTAS DE PERCAPITA --- ///

// COMENTÁRIO: Retorna uma lista de ItemContrato ativos para o formulário de Percápita
app.get(
  "/api/percapita/itens-contrato-ativos",
  async (req: Request, res: Response) => {
    try {
      const itensContrato = await prisma.itemContrato.findMany({
        where: {
          contrato: {
            status: "ativo",
          },
        },
        include: {
          unidadeMedida: true,
          contrato: {
            include: {
              fornecedor: true,
            },
          },
        },
        orderBy: {
          nome: "asc",
        },
      });

      res.json(itensContrato);
    } catch (error) {
      console.error("Erro ao buscar itens de contrato para per cápita:", error);
      res
        .status(500)
        .json({ error: "Não foi possível buscar os itens de contrato." });
    }
  }
);

// COMENTÁRIO: Rotas de Percápita de Estudantes
// ROTA 1: Listar todas as percápitas com filtros
app.get("/api/percapita", async (req: Request, res: Response) => {
  const { q } = req.query;
  try {
    const whereClause: Prisma.PercapitaItemWhereInput = {};
    if (q) {
      whereClause.OR = [
        {
          itemContrato: {
            nome: { contains: q as string, mode: "insensitive" },
          },
        },
        {
          tipoEstudante: {
            nome: { contains: q as string, mode: "insensitive" },
          },
        },
      ];
    }
    const percapitas = await prisma.percapitaItem.findMany({
      where: whereClause,
      include: {
        itemContrato: {
          include: {
            unidadeMedida: true,
            contrato: {
              select: {
                numero: true,
                fornecedor: { select: { nome: true } },
              },
            },
          },
        },
        tipoEstudante: true,
      },
      orderBy: { itemContrato: { nome: "asc" } },
    });
    res.json(percapitas);
  } catch (error) {
    console.error("Erro ao buscar per cápitas:", error);
    res.status(500).json({ error: "Não foi possível buscar as per cápitas." });
  }
});

// ROTA 2: Criar uma nova percápita
app.post("/api/percapita", async (req: Request, res: Response) => {
  try {
    const novaPercapita = await prisma.percapitaItem.create({
      data: dadosPercapita(req.body) as Prisma.PercapitaItemUncheckedCreateInput,
    });
    res.status(201).json(novaPercapita);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === "P2002") {
        return res.status(409).json({ error: "Esta per cápita já existe." });
      }
    }
    if (error instanceof ErroValidacao) {
      return res.status(400).json({ error: error.message });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
      return res.status(400).json({ error: "Item do contrato ou tipo de estudante não encontrado." });
    }
    console.error("Erro ao criar per cápita:", error);
    res.status(500).json({ error: "Não foi possível criar a per cápita." });
  }
});

// ROTA 3: Atualizar uma percápita
app.put("/api/percapita/:id", async (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    const percapitaAtualizada = await prisma.percapitaItem.update({
      where: { id },
      data: dadosPercapita(req.body, { edicao: true }),
    });
    res.json(percapitaAtualizada);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === "P2002") {
        return res.status(409).json({ error: "Esta per cápita já existe." });
      }
    }
    if (error instanceof ErroValidacao) {
      return res.status(400).json({ error: error.message });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
      return res.status(404).json({ error: "Per cápita não encontrada." });
    }
    console.error("Erro ao atualizar per cápita:", error);
    res.status(500).json({ error: "Não foi possível atualizar a per cápita." });
  }
});

// ROTA 4: Deletar uma percápita
app.delete("/api/percapita/:id", async (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    await prisma.percapitaItem.delete({ where: { id } });
    res.status(204).send();
  } catch (error) {
    console.error("Erro ao deletar per cápita:", error);
    res.status(500).json({ error: "Não foi possível deletar a per cápita." });
  }
});

// COMENTÁRIO: Retorna a lista de Tipos de Estudante
app.get("/api/tipos-estudante", async (req: Request, res: Response) => {
  try {
    const tiposEstudante = await prisma.tipoEstudante.findMany({
      orderBy: { ordem: "asc" },
    });
    res.json(tiposEstudante);
  } catch (error) {
    console.error("Erro ao buscar tipos de estudante:", error);
    res
      .status(500)
      .json({ error: "Não foi possível buscar os tipos de estudante." });
  }
});

// NOVO: Rota para criar percápitas em lote
app.post("/api/percapita/create-batch", async (req: Request, res: Response) => {
  const { itemContratoId, percapitas } = req.body;
  try {
    const result = await prisma.$transaction(async (tx) => {
      // Primeiro, deleta as percápitas existentes para o item de contrato,
      // para evitar duplicatas e lidar com o "upsert" de forma mais simples
      await tx.percapitaItem.deleteMany({
        where: {
          itemContratoId: itemContratoId,
        },
      });

      // Defina a interface para o objeto percápita
      interface PercapitaInput {
        tipoEstudanteId: string;
        gramagemPorEstudante: number;
        frequenciaMensal: number;
        ativo: boolean;
      }

      // Em seguida, cria os novos registros
      const novasPercapitas = await tx.percapitaItem.createMany({
        data: (percapitas as PercapitaInput[]).map((p) => ({
          itemContratoId,
          tipoEstudanteId: p.tipoEstudanteId,
          gramagemPorEstudante: p.gramagemPorEstudante,
          frequenciaMensal: p.frequenciaMensal,
          ativo: p.ativo,
        })),
        skipDuplicates: true, // Garante que não haja duplicatas
      });
      return novasPercapitas;
    });

    res.status(201).json({
      message: `Foram cadastradas ${result.count} per cápita(s) com sucesso.`,
    });
  } catch (error) {
    console.error("Erro ao criar per cápita em lote:", error);
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === "P2002") {
        return res.status(409).json({
          error: "Uma per cápita para este tipo de estudante já existe.",
        });
      }
    }
    res.status(500).json({ error: "Não foi possível criar as per cápitas." });
  }
});

// COMENTÁRIO: Nova Rota: Retorna uma lista de ItemContrato ativos e suas percápitas
// UTILIZAÇÃO: Usada pelo NovoPedidoDialog para pré-preencher a quantidade sugerida
app.get(
  "/api/percapita/itens-por-contrato/:contratoId",
  async (req: Request, res: Response) => {
    const { contratoId } = req.params;
    try {
      const [itensContrato, ultimoPedido] = await Promise.all([
        prisma.itemContrato.findMany({
          where: {
            contratoId,
            contrato: {
              status: "ativo",
            },
          },
          include: {
            unidadeMedida: true,
            percapitas: {
              include: {
                tipoEstudante: true,
              },
            },
          },
          orderBy: { nome: "asc" },
        }),
        prisma.pedido.findFirst({
          where: { contratoId },
          orderBy: { createdAt: "desc" },
          include: {
            itens: {
              select: {
                itemContratoId: true,
                unidadeEducacionalId: true,
                quantidade: true,
              },
            },
          },
        }),
      ]);

      // Mapa de sugestões históricas do último pedido deste contrato (útil quando um item da planilha não tinha percápita informada)
      const mapaHistoricoPorItem = new Map<string, Record<string, number>>();
      if (ultimoPedido?.itens) {
        for (const ip of ultimoPedido.itens) {
          if (ip.quantidade <= 0) continue;
          let porUnidade = mapaHistoricoPorItem.get(ip.itemContratoId);
          if (!porUnidade) {
            porUnidade = {};
            mapaHistoricoPorItem.set(ip.itemContratoId, porUnidade);
          }
          porUnidade[ip.unidadeEducacionalId] =
            (porUnidade[ip.unidadeEducacionalId] || 0) + ip.quantidade;
        }
      }

      const resultado = itensContrato.map((item) => ({
        ...item,
        sugestoesPorUnidade: mapaHistoricoPorItem.get(item.id) || {},
      }));

      res.json(resultado);
    } catch (error) {
      console.error("Erro ao buscar itens de contrato com per cápita:", error);
      res.status(500).json({
        error: "Não foi possível buscar os itens de contrato para per cápita.",
      });
    }
  }
);

// NOVO: Rota para buscar unidades ativas com o tipo de estoque
app.get(
  "/api/unidades-com-tipo-estoque",
  async (req: Request, res: Response) => {
    try {
      const unidades = await prisma.unidadeEducacional.findMany({
        where: { ativo: true, ...filtroUnidadesDoUsuario(req) },
        select: {
          id: true,
          nome: true,
          estudantesBercario: true,
          estudantesMaternal: true,
          estudantesPreEscola: true,
          estudantesRegular: true,
          estudantesIntegral: true,
          estudantesEja: true,
        },
        orderBy: { nome: "asc" },
      });

      // Anexar o tipo de estoque a cada unidade
      const unidadesComTipoEstoque = unidades.map((unidade) => {
        const isCreche =
          unidade.estudantesBercario > 0 ||
          unidade.estudantesMaternal > 0 ||
          unidade.estudantesPreEscola > 0;
        const tipoEstoque = isCreche ? "creche" : "escola";
        return {
          ...unidade,
          tipoEstoque,
        };
      });

      res.json(unidadesComTipoEstoque);
    } catch (error) {
      console.error("Erro ao buscar unidades com tipo de estoque:", error);
      res.status(500).json({ error: "Não foi possível buscar as unidades." });
    }
  }
);

// COMENTÁRIO: Nova Rota: Retorna uma lista de todas as unidades educacionais ativas com detalhes de estudantes
// UTILIZAÇÃO: Usada pelo NovoPedidoDialog para o cálculo da percápita
app.get(
  "/api/unidades-ativas-detalhes",
  async (req: Request, res: Response) => {
    try {
      const unidades = await prisma.unidadeEducacional.findMany({
        where: { ativo: true, ...filtroUnidadesDoUsuario(req) },
        select: {
          id: true,
          nome: true,
          codigo: true,
          estudantesBercario: true,
          estudantesMaternal: true,
          estudantesPreEscola: true,
          estudantesRegular: true,
          estudantesIntegral: true,
          estudantesEja: true,
        },
        orderBy: { nome: "asc" },
      });
      res.json(unidades);
    } catch (error) {
      console.error("Erro ao buscar unidades ativas com detalhes:", error);
      res.status(500).json({ error: "Não foi possível buscar as unidades." });
    }
  }
);

/// --- FIM ROTA DE PERCAPITA --- ///

/// --- ROTA DE DASHBOARD --- ///
// COMENTÁRIO: Rota para buscar todos os dados do Dashboard
// Dashboard de quem é preso a unidades (comissão, nutricionistas externas): só os
// recibos e o estoque das unidades vinculadas; nada de contratos e valores da rede.
async function dashboardDasUnidades(unidadeIds: string[]) {
  const daUnidade = { unidadeEducacionalId: { in: unidadeIds } };
  const trintaDiasAtras = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

  const [unidades, recibosPendentes, recibosConfirmados30d, proximasEntregas, estoques, ultimasMovimentacoes] =
    await Promise.all([
      prisma.unidadeEducacional.findMany({
        where: { id: { in: unidadeIds } },
        select: { id: true, nome: true, codigo: true },
        orderBy: { nome: "asc" },
      }),
      prisma.recibo.count({ where: { ...daUnidade, status: "pendente" } }),
      prisma.recibo.count({
        where: { ...daUnidade, status: { in: ["confirmado", "parcial"] }, createdAt: { gte: trintaDiasAtras } },
      }),
      prisma.recibo.findMany({
        where: { ...daUnidade, status: "pendente" },
        select: {
          id: true,
          numero: true,
          dataEntrega: true,
          unidadeEducacional: { select: { nome: true } },
          pedido: { select: { numero: true } },
        },
        orderBy: { dataEntrega: "asc" },
        take: 5,
      }),
      prisma.estoque.findMany({
        where: daUnidade,
        select: {
          id: true,
          quantidadeAtual: true,
          quantidadeMinima: true,
          unidadeEducacional: { select: { nome: true } },
          itemContrato: { select: { nome: true, unidadeMedida: { select: { sigla: true } } } },
        },
      }),
      prisma.movimentacaoEstoque.findMany({
        where: { estoque: daUnidade },
        select: {
          id: true,
          tipo: true,
          quantidade: true,
          dataMovimentacao: true,
          estoque: {
            select: {
              unidadeEducacional: { select: { nome: true } },
              itemContrato: { select: { nome: true, unidadeMedida: { select: { sigla: true } } } },
            },
          },
        },
        orderBy: { dataMovimentacao: "desc" },
        take: 5,
      }),
    ]);

  const abaixoDoMinimo = estoques
    .filter((e) => e.quantidadeMinima > 0 && e.quantidadeAtual <= e.quantidadeMinima)
    .sort((a, b) => a.quantidadeAtual / a.quantidadeMinima - b.quantidadeAtual / b.quantidadeMinima);

  return {
    escopo: "unidade" as const,
    unidades,
    metrics: {
      recibosPendentes,
      recibosConfirmados30d,
      itensEmEstoque: estoques.filter((e) => e.quantidadeAtual > 0).length,
      itensAbaixoDoMinimo: abaixoDoMinimo.length,
    },
    proximasEntregas,
    estoqueBaixo: abaixoDoMinimo.slice(0, 5),
    ultimasMovimentacoes,
  };
}

app.get("/api/dashboard-data", async (req: Request, res: Response) => {
  try {
    const unidadesPermitidas = (req as AuthenticatedRequest).unidadesPermitidas;
    if (unidadesPermitidas) {
      return res.json(await dashboardDasUnidades(unidadesPermitidas));
    }

    // Métricas Principais
    const totalContratos = await prisma.contrato.count();
    const contratosAtivos = await prisma.contrato.count({
      where: { status: "ativo" },
    });
    const totalFornecedores = await prisma.fornecedor.count({
      where: { ativo: true },
    });
    const totalPedidos = await prisma.pedido.count();

    const valorTotalContratosResult = await prisma.contrato.aggregate({
      _sum: { valorTotal: true },
      where: { status: "ativo" },
    });
    const valorTotalContratos = valorTotalContratosResult._sum.valorTotal || 0;

    const consolidacoesPendentes = await prisma.recibo.count({
      where: { status: "pendente" },
    });

    // Cálculo da Eficiência de Entrega (Média de Conformidade)
    const allRecibosForConformity = await prisma.recibo.findMany({
      where: {
        status: {
          in: ["confirmado", "parcial", "rejeitado"],
        },
      },
      include: {
        itens: true,
      },
    });

    let mediaConformidade = 0;
    if (allRecibosForConformity.length > 0) {
      const totalPercent = allRecibosForConformity.reduce((sum, recibo) => {
        const itensConformes = recibo.itens.filter(
          (item) => item.conforme
        ).length;
        const totalItens = recibo.itens.length;
        return sum + (totalItens > 0 ? (itensConformes / totalItens) * 100 : 0);
      }, 0);
      mediaConformidade = totalPercent / allRecibosForConformity.length;
    }

    // Alertas e Informações Importantes
    // Itens com Saldo Baixo: o estoque disponível para pedidos é o dos empenhos
    // ativos, então o alerta compara o saldo de cada item empenhado com o total
    // empenhado. Mantém o formato (id, nome, saldoAtual, quantidadeOriginal,
    // unidadeMedida) esperado pelo dashboard.
    const itensEmpenhados = await prisma.itemEmpenho.findMany({
      where: { quantidade: { gt: 0 }, empenho: { status: "ativo" } },
      include: {
        empenho: { select: { numero: true, tipoUnidade: true } },
        itemContrato: {
          include: {
            unidadeMedida: true,
            contrato: { select: { fornecedor: { select: { nome: true } } } },
          },
        },
      },
    });

    const itensComSaldoBaixo = itensEmpenhados
      .filter((item) => item.saldo / item.quantidade < 0.2)
      .sort((a, b) => a.saldo / a.quantidade - b.saldo / b.quantidade)
      .slice(0, 3) // Limitar a 3 para o dashboard
      .map((item) => ({
        ...item.itemContrato,
        id: item.id,
        saldoAtual: item.saldo,
        quantidadeOriginal: item.quantidade,
        empenho: item.empenho,
      }));

    // Contratos Próximos do Vencimento (30 dias)
    const today = new Date();
    const thirtyDaysLater = new Date();
    thirtyDaysLater.setDate(today.getDate() + 30);

    const contratosVencendo = await prisma.contrato.findMany({
      where: {
        dataFim: {
          lte: thirtyDaysLater,
          gte: today,
        },
        status: "ativo",
      },
      include: {
        fornecedor: { select: { nome: true } },
      },
      orderBy: { dataFim: "asc" },
      take: 3, // Limitar a 3 para o dashboard
    });

    // Contratos Recentes
    const contratosRecentes = await prisma.contrato.findMany({
      include: {
        fornecedor: { select: { nome: true } },
        _count: { select: { itens: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 5,
    });

    res.json({
      escopo: "rede",
      metrics: {
        totalContratos,
        contratosAtivos,
        totalFornecedores,
        totalPedidos,
        valorTotalContratos,
        consolidacoesPendentes,
        eficienciaEntrega: mediaConformidade,
      },
      alerts: {
        itensComSaldoBaixo,
        contratosVencendo,
      },
      recentContracts: contratosRecentes,
    });
  } catch (error) {
    console.error("Erro ao buscar dados do dashboard:", error);
    res
      .status(500)
      .json({ error: "Não foi possível carregar os dados do dashboard." });
  }
});

/// --- ROTAS DE RELATÓRIOS PDF --- ///

app.post(
  "/api/relatorios/consolidado-pedidos-pdf/:contratoId",
  async (req: Request, res: Response) => {
    const { contratoId } = req.params;

    try {
      const browser = await puppeteer.launch({
        executablePath: process.env.CHROME_BIN || "/usr/bin/chromium-browser",
        args: ["--no-sandbox", "--disable-setuid-sandbox"],
      });
      const page = await browser.newPage();
      const backendUrl = process.env.BACKEND_URL || "http://localhost:3001";

      // Busca os dados do relatório a partir da rota de dados existente
      const reportDataResponse = await fetch(
        `${backendUrl}/api/relatorios/consolidado-pedidos-data/${contratoId}`,
        // A API exige login: repassa o token de quem pediu o PDF.
        { headers: { Authorization: req.headers.authorization ?? "" } }
      );
      if (!reportDataResponse.ok) {
        throw new Error("Falha ao buscar dados do relatório.");
      }
      const reportData = await reportDataResponse.json();

      // CORREÇÃO: Tipagem para a nova estrutura de dados
      interface RelatorioItemConsolidado {
        nome: string;
        unidadeMedida: { sigla: string };
        quantidadeOriginal: number;
        quantidadePedida: number;
        saldoRestante: number;
      }

      interface ReciboDetalhes {
        id: string;
        numero: string;
        unidadeEducacional: { nome: string };
        itens: {
          conforme: boolean;
          quantidadeSolicitada: number;
          quantidadeRecebida: number;
          itemPedido: {
            itemContrato: {
              nome: string;
              unidadeMedida: { sigla: string };
            };
          };
        }[];
      }

      interface PedidoDetalhes {
        id: string;
        numero: string;
        status: string;
        dataPedido: string;
        valorTotal: number;
        recibos: ReciboDetalhes[];
      }

      interface ReportData {
        contrato: {
          numero: string;
          fornecedor: { nome: string };
          valorTotal: number;
        };
        pedidos: PedidoDetalhes[];
        totalPedidos: number;
        valorTotalPedidos: number;
        unidadesAtendidas: string[];
        itensPorContrato: RelatorioItemConsolidado[];
        pedidosPorStatus: Record<string, number>;
      }

      const typedReportData: ReportData = reportData;

      // NOVO: Renderiza os detalhes de cada pedido
      const pedidosHtml = typedReportData.pedidos
        .map((pedido) => {
          const recibosHtml = pedido.recibos
            .map((recibo) => {
              const itensDoReciboHtml = recibo.itens
                .map((item) => {
                  const status = item.conforme ? "Conforme" : "Não Conforme";
                  const statusColor = item.conforme ? "green" : "red";
                  return `
                    <tr>
                        <td>${item.itemPedido.itemContrato.nome}</td>
                        <td>${item.quantidadeSolicitada} ${item.itemPedido.itemContrato.unidadeMedida.sigla}</td>
                        <td>${item.quantidadeRecebida} ${item.itemPedido.itemContrato.unidadeMedida.sigla}</td>
                        <td style="color: ${statusColor};">${status}</td>
                    </tr>
                `;
                })
                .join("");

              return `
                <div class="subsection">
                    <h3>Recibo #${recibo.numero} - Unidade: ${recibo.unidadeEducacional.nome}</h3>
                    <table>
                        <thead>
                            <tr>
                                <th>Item</th>
                                <th>Qtd. Solicitada</th>
                                <th>Qtd. Recebida</th>
                                <th>Status</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${itensDoReciboHtml}
                        </tbody>
                    </table>
                </div>
                <br/>
            `;
            })
            .join("");

          return `
            <div class="section" style="page-break-inside: avoid;">
                <h2>Pedido: ${pedido.numero}</h2>
                <p>Status: ${pedido.status}</p>
                <p>Data do Pedido: ${new Date(
                  pedido.dataPedido
                ).toLocaleDateString("pt-BR")}</p>
                <p>Valor Total: R$ ${pedido.valorTotal.toFixed(2)}</p>
                ${recibosHtml}
            </div>
        `;
        })
        .join("");

      const htmlContent = `
        <!DOCTYPE html>
        <html>
        <head>
            <title>Relatório Consolidado de Pedidos</title>
            <style>${CSS_PDF_RELATORIO}</style>
        </head>
        <body>
            <h1>Relatório Consolidado de Pedidos</h1>
            <div class="section">
                <h2>Contrato: ${typedReportData.contrato.numero}</h2>
                <p>Fornecedor: ${typedReportData.contrato.fornecedor.nome}</p>
                <p>Valor Total do Contrato: R$ ${typedReportData.contrato.valorTotal.toFixed(
                  2
                )}</p>
            </div>
            
            ${pedidosHtml}

        </body>
        </html>
    `;

      await page.setContent(htmlContent, { waitUntil: "load" });
      const pdfBuffer = await page.pdf(opcoesPdfRelatorio(false));

      await browser.close();

      res.set({
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="relatorio-consolidado-${typedReportData.contrato.numero}.pdf"`,
        "Content-Length": pdfBuffer.length,
      });
      res.send(pdfBuffer);
    } catch (error) {
      console.error("Erro ao gerar PDF do relatório:", error);
      res
        .status(500)
        .json({ error: "Não foi possível gerar o relatório PDF." });
    }
  }
);

app.post(
  "/api/relatorios/entregas-pdf",
  async (req: Request, res: Response) => {
    const { dataInicio, dataFim, unidadeId } = req.body;

    try {
      const browser = await puppeteer.launch({
        executablePath: process.env.CHROME_BIN || "/usr/bin/chromium-browser",
        args: ["--no-sandbox", "--disable-setuid-sandbox"],
      });
      const page = await browser.newPage();

      // CORREÇÃO: Definição das interfaces para o relatório
      interface ReciboRelatorioEntregas {
        id: string;
        numero: string;
        dataEntrega: string;
        status: string;
        responsavelRecebimento: string;
        unidadeEducacional: {
          nome: string;
        };
        pedido: {
          contrato: {
            fornecedor: {
              nome: string;
            };
          };
        };
      }

      interface RelatorioEntregasData {
        recibos: ReciboRelatorioEntregas[];
        estatisticas: {
          totalEntregas: number;
          entregasConfirmadas: number;
          entregasPendentes: number;
          entregasAjustadas: number;
          valorTotalEntregue: number;
        };
      }

      // Busca os dados do relatório a partir da rota de dados existente
      const params = new URLSearchParams({
        dataInicio,
        dataFim,
        ...(unidadeId && unidadeId !== "all" && { unidadeId }),
      });

      const backendUrl = process.env.BACKEND_URL || "http://localhost:3001";

      console.log(
        "➡️ URL chamada para relatório:",
        `${backendUrl}/api/relatorios/entregas?${params}`
      );

      const reportDataResponse = await fetch(
        `${backendUrl}/api/relatorios/entregas?${params}`,
        // A API exige login: repassa o token de quem pediu o PDF.
        { headers: { Authorization: req.headers.authorization ?? "" } }
      );
      if (!reportDataResponse.ok) {
        throw new Error("Falha ao buscar dados do relatório.");
      }
      const reportData: RelatorioEntregasData = await reportDataResponse.json();

      // NOVO: Renderiza o HTML para o PDF
      const recibosHtml = reportData.recibos
        .map(
          (recibo) => `
            <tr>
              <td>${recibo.numero}</td>
              <td>${recibo.unidadeEducacional.nome}</td>
              <td>${recibo.pedido.contrato.fornecedor.nome}</td>
              <td>${new Date(recibo.dataEntrega).toLocaleDateString(
                "pt-BR"
              )}</td>
              <td>${recibo.status}</td>
              <td>${recibo.responsavelRecebimento}</td>
            </tr>
          `
        )
        .join("");

      const htmlContent = `
        <!DOCTYPE html>
        <html>
        <head>
            <title>Relatório de Entregas</title>
            <style>${CSS_PDF_RELATORIO}</style>
        </head>
        <body>
            <h1>Relatório de Entregas por Período</h1>
            <div class="section">
                <h2>Estatísticas</h2>
                <p>Total de Entregas: ${
                  reportData.estatisticas.totalEntregas
                }</p>
                <p>Confirmadas: ${
                  reportData.estatisticas.entregasConfirmadas
                }</p>
                <p>Pendentes: ${reportData.estatisticas.entregasPendentes}</p>
                <p>Ajustadas: ${reportData.estatisticas.entregasAjustadas}</p>
                <p>Valor Total Entregue: R$ ${reportData.estatisticas.valorTotalEntregue.toFixed(
                  2
                )}</p>
            </div>
            <div class="section">
                <h2>Detalhes das Entregas</h2>
                <table>
                    <thead>
                        <tr>
                            <th>Recibo</th>
                            <th>Unidade</th>
                            <th>Fornecedor</th>
                            <th>Data Entrega</th>
                            <th>Status</th>
                            <th>Responsável</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${recibosHtml}
                    </tbody>
                </table>
            </div>
        </body>
        </html>
    `;

      await page.setContent(htmlContent, { waitUntil: "load" });
      const pdfBuffer = await page.pdf(opcoesPdfRelatorio(false));

      await browser.close();

      res.set({
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="relatorio-entregas-${dataInicio}_${dataFim}.pdf"`,
        "Content-Length": pdfBuffer.length,
      });
      res.send(pdfBuffer);
    } catch (error) {
      console.error("Erro ao gerar PDF do relatório:", error);
      res
        .status(500)
        .json({ error: "Não foi possível gerar o relatório PDF." });
    }
  }
);

app.post(
  "/api/relatorios/conformidade-pdf",
  async (req: Request, res: Response) => {
    const { dataInicio, dataFim, unidadeId } = req.body;

    try {
      const browser = await puppeteer.launch({
        executablePath: process.env.CHROME_BIN || "/usr/bin/chromium-browser",
        args: ["--no-sandbox", "--disable-setuid-sandbox"],
      });
      const page = await browser.newPage();

      // Busca os dados do relatório a partir da rota de dados existente
      const params = new URLSearchParams({
        dataInicio,
        dataFim,
        ...(unidadeId && unidadeId !== "all" && { unidadeId }),
      });

      const backendUrl = process.env.BACKEND_URL || "http://localhost:3001";
      if (!backendUrl) {
        throw new Error("Variável BACKEND_URL não definida no ambiente.");
      }
      const reportDataResponse = await fetch(
        `${backendUrl}/api/relatorios/conformidade?${params}`,
        // A API exige login: repassa o token de quem pediu o PDF.
        { headers: { Authorization: req.headers.authorization ?? "" } }
      );
      if (!reportDataResponse.ok) {
        throw new Error("Falha ao buscar dados do relatório.");
      }
      const reportData = await reportDataResponse.json();

      interface ReciboConformidadeDetalhado {
        id: string;
        numero: string;
        dataEntrega: string;
        totalItens: number;
        itensConformes: number;
        percentualConformidade: number;
        unidadeEducacional: { nome: string };
        pedido: {
          contrato: {
            fornecedor: { nome: string };
          };
        };
      }

      interface RelatorioConformidadeData {
        analiseConformidade: ReciboConformidadeDetalhado[];
        estatisticas: {
          totalRecibos: number;
          mediaConformidade: number;
          recibosConformes: number;
          recibosParciais: number;
          recibosNaoConformes: number;
        };
      }

      const typedReportData: RelatorioConformidadeData = reportData;

      const analiseConformidadeHtml = typedReportData.analiseConformidade
        .map(
          (recibo) => `
        <tr>
          <td>${recibo.numero}</td>
          <td>${recibo.unidadeEducacional.nome}</td>
          <td>${recibo.pedido.contrato.fornecedor.nome}</td>
          <td>${new Date(recibo.dataEntrega).toLocaleDateString("pt-BR")}</td>
          <td>${recibo.itensConformes}/${recibo.totalItens}</td>
          <td>${recibo.percentualConformidade.toFixed(2)}%</td>
        </tr>
      `
        )
        .join("");

      const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
          <title>Relatório de Conformidade</title>
          <style>${CSS_PDF_RELATORIO}</style>
      </head>
      <body>
          <h1>Relatório de Conformidade das Entregas</h1>
          <div class="section">
              <h2>Estatísticas</h2>
              <p>Total de Recibos: ${
                typedReportData.estatisticas.totalRecibos
              }</p>
              <p>Média de Conformidade: ${typedReportData.estatisticas.mediaConformidade.toFixed(
                2
              )}%</p>
              <p>Recibos Totalmente Conformes: ${
                typedReportData.estatisticas.recibosConformes
              }</p>
              <p>Recibos Parcialmente Conformes: ${
                typedReportData.estatisticas.recibosParciais
              }</p>
              <p>Recibos Não Conformes: ${
                typedReportData.estatisticas.recibosNaoConformes
              }</p>
          </div>
          <div class="section">
              <h2>Análise Detalhada</h2>
              <table>
                  <thead>
                      <tr>
                          <th>Recibo</th>
                          <th>Unidade</th>
                          <th>Fornecedor</th>
                          <th>Data Entrega</th>
                          <th>Itens Conformes</th>
                          <th>% Conformidade</th>
                      </tr>
                  </thead>
                  <tbody>
                      ${analiseConformidadeHtml}
                  </tbody>
              </table>
          </div>
      </body>
      </html>
    `;

      await page.setContent(htmlContent, { waitUntil: "load" });
      const pdfBuffer = await page.pdf(opcoesPdfRelatorio(false));

      await browser.close();

      res.set({
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="relatorio-conformidade-${dataInicio}_${dataFim}.pdf"`,
        "Content-Length": pdfBuffer.length,
      });
      res.send(pdfBuffer);
    } catch (error) {
      console.error("Erro ao gerar PDF do relatório de conformidade:", error);
      res
        .status(500)
        .json({ error: "Não foi possível gerar o relatório PDF." });
    }
  }
);

app.post(
  "/api/relatorios/gastos-fornecedor-pdf",
  async (req: Request, res: Response) => {
    const { dataInicio, dataFim, fornecedorId } = req.body;

    try {
      const browser = await puppeteer.launch({
        executablePath: process.env.CHROME_BIN || "/usr/bin/chromium-browser",
        args: ["--no-sandbox", "--disable-setuid-sandbox"],
      });
      const page = await browser.newPage();

      // Busca os dados do relatório a partir da rota de dados existente
      const params = new URLSearchParams({
        dataInicio,
        dataFim,
        ...(fornecedorId && fornecedorId !== "all" && { fornecedorId }),
      });

      const backendUrl = process.env.BACKEND_URL || "http://localhost:3001";

      const reportDataResponse = await fetch(
        `${backendUrl}/api/relatorios/gastos-fornecedor?${params}`,
        // A API exige login: repassa o token de quem pediu o PDF.
        { headers: { Authorization: req.headers.authorization ?? "" } }
      );
      if (!reportDataResponse.ok) {
        throw new Error("Falha ao buscar dados do relatório.");
      }
      const reportData = await reportDataResponse.json();

      // Definição das interfaces para tipagem dos dados do relatório
      interface GastoFornecedor {
        fornecedorId: string;
        fornecedorNome: string;
        totalGasto: number;
        totalPedidos: number;
      }

      interface RelatorioGastosData {
        gastosPorFornecedor: GastoFornecedor[];
        estatisticas: {
          totalFornecedores: number;
          gastoTotal: number;
          pedidosTotal: number;
        };
      }

      const typedReportData: RelatorioGastosData = reportData;

      const rankingHtml = typedReportData.gastosPorFornecedor
        .map((fornecedor, index) => {
          const ticketMedio =
            fornecedor.totalPedidos > 0
              ? fornecedor.totalGasto / fornecedor.totalPedidos
              : 0;
          const percentualParticipacao =
            typedReportData.estatisticas.gastoTotal > 0
              ? (fornecedor.totalGasto /
                  typedReportData.estatisticas.gastoTotal) *
                100
              : 0;
          return `
            <tr>
                <td>#${index + 1}</td>
                <td>${fornecedor.fornecedorNome}</td>
                <td>R$ ${fornecedor.totalGasto.toFixed(2)}</td>
                <td>${fornecedor.totalPedidos}</td>
                <td>R$ ${ticketMedio.toFixed(2)}</td>
                <td>${percentualParticipacao.toFixed(1)}%</td>
            </tr>
        `;
        })
        .join("");

      const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
          <title>Relatório de Gastos por Fornecedor</title>
          <style>${CSS_PDF_RELATORIO}</style>
      </head>
      <body>
          <h1>Relatório de Gastos por Fornecedor</h1>
          <div class="section">
              <h2>Estatísticas</h2>
              <p>Gasto Total: R$ ${typedReportData.estatisticas.gastoTotal.toFixed(
                2
              )}</p>
              <p>Total de Fornecedores: ${
                typedReportData.estatisticas.totalFornecedores
              }</p>
              <p>Total de Pedidos: ${
                typedReportData.estatisticas.pedidosTotal
              }</p>
          </div>
          <div class="section">
              <h2>Ranking de Gastos</h2>
              <table>
                  <thead>
                      <tr>
                          <th>Posição</th>
                          <th>Fornecedor</th>
                          <th>Total Gasto</th>
                          <th>Total Pedidos</th>
                          <th>Ticket Médio</th>
                          <th>% do Total</th>
                      </tr>
                  </thead>
                  <tbody>
                      ${rankingHtml}
                  </tbody>
              </table>
          </div>
      </body>
      </html>
    `;

      await page.setContent(htmlContent, { waitUntil: "load" });
      const pdfBuffer = await page.pdf(opcoesPdfRelatorio(false));

      await browser.close();

      res.set({
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="relatorio-gastos-${dataInicio}_${dataFim}.pdf"`,
        "Content-Length": pdfBuffer.length,
      });
      res.send(pdfBuffer);
    } catch (error) {
      console.error("Erro ao gerar PDF do relatório de gastos:", error);
      res
        .status(500)
        .json({ error: "Não foi possível gerar o relatório PDF." });
    }
  }
);

app.post(
  "/api/relatorios/estoque-unidade-pdf",
  authenticateToken,
  async (req: Request, res: Response) => {
    const { dataInicio, dataFim, unidadeId } = req.body;

    // CORREÇÃO: Mover as interfaces para o mesmo arquivo para evitar erros de tipagem
    interface EstoqueDetalhadoRelatorio {
      id: string;
      quantidadeAtual: number;
      quantidadeMinima: number;
      itemContrato: {
        nome: string;
        valorUnitario: number;
        unidadeMedida: { sigla: string };
        contrato: {
          numero: string;
          fornecedor: { nome: string };
        };
      };
      unidadeEducacional: { nome: string };
    }

    interface MovimentacaoEstoqueDetalhadaRelatorio {
      id: string;
      dataMovimentacao: string;
      tipo: string;
      quantidade: number;
      responsavel: string;
      motivo: string;
      estoque: {
        itemContrato: {
          nome: string;
          unidadeMedida: { sigla: string };
        };
        unidadeEducacional: { nome: string };
      };
    }

    interface RelatorioEstoqueData {
      estoque: EstoqueDetalhadoRelatorio[];
      movimentacoes: MovimentacaoEstoqueDetalhadaRelatorio[];
      estatisticas: {
        totalItens: number;
        itensComEstoque: number;
        itensAbaixoMinimo: number;
        valorTotalEstoque: number;
        totalEntradas: number;
        totalSaidas: number;
      };
    }

    try {
      const browser = await puppeteer.launch({
        executablePath: process.env.CHROME_BIN || "/usr/bin/chromium-browser",
        args: ["--no-sandbox", "--disable-setuid-sandbox"],
      });
      const page = await browser.newPage();

      const params = new URLSearchParams({
        dataInicio,
        dataFim,
        ...(unidadeId && unidadeId !== "all" && { unidadeId }),
      });
      const backendUrl = process.env.BACKEND_URL || "http://localhost:3001";

      // A rota de dados exige login: repassa o token de quem pediu o PDF.
      const reportDataResponse = await fetch(
        `${backendUrl}/api/relatorios/estoque-unidade?${params}`,
        { headers: { Authorization: req.headers.authorization ?? "" } }
      );
      if (!reportDataResponse.ok) {
        throw new Error("Falha ao buscar dados do relatório.");
      }
      const reportData = await reportDataResponse.json();

      const typedReportData: RelatorioEstoqueData = reportData;

      const estoqueHtml = typedReportData.estoque
        .map(
          (item) => `
        <tr>
            <td>${item.itemContrato.nome}</td>
            <td>${item.unidadeEducacional.nome}</td>
            <td>${item.itemContrato.contrato.fornecedor.nome}</td>
            <td>${item.quantidadeAtual} ${
            item.itemContrato.unidadeMedida.sigla
          }</td>
            <td>${item.quantidadeMinima} ${
            item.itemContrato.unidadeMedida.sigla
          }</td>
            <td>R$ ${(
              item.quantidadeAtual * item.itemContrato.valorUnitario
            ).toFixed(2)}</td>
        </tr>
    `
        )
        .join("");

      const movimentacoesHtml = typedReportData.movimentacoes
        .map(
          (mov) => `
        <tr>
            <td>${new Date(mov.dataMovimentacao).toLocaleDateString(
              "pt-BR"
            )}</td>
            <td>${mov.tipo}</td>
            <td>${mov.estoque.itemContrato.nome}</td>
            <td>${mov.estoque.unidadeEducacional.nome}</td>
            <td>${mov.quantidade} ${
            mov.estoque.itemContrato.unidadeMedida.sigla
          }</td>
            <td>${mov.responsavel}</td>
            <td>${mov.motivo}</td>
        </tr>
    `
        )
        .join("");

      const htmlContent = `
        <!DOCTYPE html>
        <html>
        <head>
            <title>Relatório de Estoque</title>
            <style>${CSS_PDF_RELATORIO}</style>
        </head>
        <body>
            <h1>Relatório de Estoque por Unidade</h1>
            <div class="section">
                <h2>Estatísticas Gerais</h2>
                <p>Total de Itens em Estoque: ${
                  typedReportData.estatisticas.totalItens
                }</p>
                <p>Itens Abaixo do Mínimo: ${
                  typedReportData.estatisticas.itensAbaixoMinimo
                }</p>
                <p>Valor Total do Estoque: R$ ${typedReportData.estatisticas.valorTotalEstoque.toFixed(
                  2
                )}</p>
                <p>Total de Entradas: ${
                  typedReportData.estatisticas.totalEntradas
                }</p>
                <p>Total de Saídas: ${
                  typedReportData.estatisticas.totalSaidas
                }</p>
            </div>

            <div class="section" style="page-break-inside: avoid;">
                <h2>Estoque Atual</h2>
                <table>
                    <thead>
                        <tr>
                            <th>Item</th>
                            <th>Unidade</th>
                            <th>Fornecedor</th>
                            <th>Quantidade</th>
                            <th>Mínimo</th>
                            <th>Valor Total</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${estoqueHtml}
                    </tbody>
                </table>
            </div>

            <div class="section" style="page-break-inside: avoid;">
                <h2>Histórico de Movimentações</h2>
                <table>
                    <thead>
                        <tr>
                            <th>Data</th>
                            <th>Tipo</th>
                            <th>Item</th>
                            <th>Unidade</th>
                            <th>Quantidade</th>
                            <th>Responsável</th>
                            <th>Motivo</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${movimentacoesHtml}
                    </tbody>
                </table>
            </div>
        </body>
        </html>
    `;

      await page.setContent(htmlContent, { waitUntil: "load" });
      const pdfBuffer = await page.pdf(opcoesPdfRelatorio(true));

      await browser.close();

      res.set({
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="relatorio-estoque-${dataInicio}_${dataFim}.pdf"`,
        "Content-Length": pdfBuffer.length,
      });
      res.send(pdfBuffer);
    } catch (error) {
      console.error("Erro ao gerar PDF do relatório de estoque:", error);
      res
        .status(500)
        .json({ error: "Não foi possível gerar o relatório PDF." });
    }
  }
);

app.post(
  "/api/relatorios/movimentacao-responsavel-pdf",
  authenticateToken,
  async (req: Request, res: Response) => {
    const { dataInicio, dataFim, responsavel, unidadeId, tipoMovimentacao } =
      req.body;

    try {
      const browser = await puppeteer.launch({
        executablePath: process.env.CHROME_BIN || "/usr/bin/chromium-browser",
        args: ["--no-sandbox", "--disable-setuid-sandbox"],
      });
      const page = await browser.newPage();

      interface MovimentacaoEstoqueRelatorioPDF {
        id: string;
        dataMovimentacao: string;
        tipo: string;
        quantidade: number;
        quantidadeAnterior: number;
        quantidadeNova: number;
        motivo: string;
        responsavel: string;
        estoque: {
          itemContrato: {
            nome: string;
            unidadeMedida: { sigla: string };
          };
          unidadeEducacional: { nome: string };
        };
        unidadeDestino?: { nome: string } | null;
        fotoDescarte?: { url: string } | null;
      }

      interface RelatorioMovimentacaoDataPDF {
        movimentacoes: MovimentacaoEstoqueRelatorioPDF[];
        estatisticas: {
          totalMovimentacoes: number;
          totalEntradas: number;
          totalSaidas: number;
          totalAjustes: number;
          totalDescartes: number;
          totalRemanejamentos: number;
          contaEntradas: number;
          contaSaidas: number;
          contaDescartes: number;
          contaRemanejamentos: number;
          contaAjustes: number;
        };
      }

      const params = new URLSearchParams({
        dataInicio,
        dataFim,
        ...(responsavel && responsavel !== "all" && { responsavel }),
        ...(unidadeId && unidadeId !== "all" && { unidadeId }),
        ...(tipoMovimentacao &&
          tipoMovimentacao !== "all" && { tipoMovimentacao }),
      });

      const backendUrl = process.env.BACKEND_URL || "http://localhost:3001";
      // A rota de dados exige login: repassa o token de quem pediu o PDF (assim o filtro por
      // unidade dos usuários restritos também vale aqui).
      const reportDataResponse = await fetch(
        `${backendUrl}/api/relatorios/movimentacao-responsavel?${params}`,
        { headers: { Authorization: req.headers.authorization ?? "" } }
      );
      if (!reportDataResponse.ok) {
        throw new Error("Falha ao buscar dados do relatório.");
      }
      const reportData: RelatorioMovimentacaoDataPDF =
        await reportDataResponse.json();

      const movimentacoesHtml = reportData.movimentacoes
        .map((mov) => {
          const unidadeInfo =
            mov.tipo === "remanejamento" && mov.unidadeDestino
              ? `Remanejado para: ${mov.unidadeDestino.nome}`
              : `Origem: ${mov.estoque.unidadeEducacional.nome}`;

          const quantidadeSinal =
            mov.tipo === "saida" ||
            mov.tipo === "remanejamento" ||
            mov.tipo === "descarte"
              ? "-"
              : "+";
          const fotoHtml = mov.fotoDescarte?.url
            ? `<a href="${mov.fotoDescarte.url}" target="_blank">Ver Foto</a>`
            : "-";

          return `
            <tr>
                <td>${new Date(mov.dataMovimentacao).toLocaleDateString(
                  "pt-BR"
                )}</td>
                <td>${mov.tipo}</td>
                <td>${mov.estoque.itemContrato.nome}</td>
                <td>${unidadeInfo}</td>
                <td>${quantidadeSinal}${mov.quantidade} ${
            mov.estoque.itemContrato.unidadeMedida.sigla
          }</td>
                <td>${mov.quantidadeAnterior} ${
            mov.estoque.itemContrato.unidadeMedida.sigla
          }</td>
                <td>${mov.quantidadeNova} ${
            mov.estoque.itemContrato.unidadeMedida.sigla
          }</td>
                <td>${mov.responsavel}</td>
                <td>${mov.motivo}</td>
                <td>${fotoHtml}</td>
            </tr>
        `;
        })
        .join("");

      const htmlContent = `
        <!DOCTYPE html>
        <html>
        <head>
            <title>Relatório de Movimentação por Responsável</title>
            <style>${CSS_PDF_RELATORIO}</style>
        </head>
        <body>
            <h1>Relatório de Movimentação por Responsável</h1>
            <div class="section">
                <h2>Estatísticas Gerais</h2>
                <p>Total de Movimentações: ${reportData.estatisticas.totalMovimentacoes}</p>
                <p>Total de Entradas: ${reportData.estatisticas.contaEntradas}</p>
                <p>Total de Saídas: ${reportData.estatisticas.contaSaidas}</p>
                <p>Total de Descartes: ${reportData.estatisticas.contaDescartes}</p>
                <p>Total de Remanejamentos: ${reportData.estatisticas.contaRemanejamentos}</p>
            </div>
            <div class="section">
                <h2>Detalhes das Movimentações</h2>
                <table>
                    <thead>
                        <tr>
                            <th>Data</th>
                            <th>Tipo</th>
                            <th>Item</th>
                            <th>Unidade</th>
                            <th>Quantidade</th>
                            <th>Saldo Anterior</th>
                            <th>Saldo Novo</th>
                            <th>Responsável</th>
                            <th>Motivo</th>
                            <th>Foto</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${movimentacoesHtml}
                    </tbody>
                </table>
            </div>
        </body>
        </html>
    `;

      await page.setContent(htmlContent, { waitUntil: "load" });
      const pdfBuffer = await page.pdf(opcoesPdfRelatorio(true));

      await browser.close();

      res.set({
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="relatorio-movimentacao-${dataInicio}_${dataFim}.pdf"`,
        "Content-Length": pdfBuffer.length,
      });
      res.send(pdfBuffer);
    } catch (error) {
      console.error("Erro ao gerar PDF do relatório de movimentação:", error);
      res
        .status(500)
        .json({ error: "Não foi possível gerar o relatório PDF." });
    }
  }
);

// ALTERAÇÃO: Interface para a linha da planilha de percápita (template e importação)
interface TemplatePercapitaRow {
  item_id: string;
  item_nome: string;
  unidade_medida: string;
  [key: string]: string | number | boolean; // Para colunas dinâmicas
}

// ALTERAÇÃO: Interface para os dados de percápita processados da planilha
interface PercapitaImportData {
  tipoEstudanteId: string;
  gramagemPorEstudante?: number;
  frequenciaMensal?: number;
  ativo?: boolean;
}

// ROTA NOVA: Gerar e baixar a planilha de modelo para preenchimento de percápitas
app.get(
  "/api/percapita/template/:contratoId",
  authenticateToken,
  async (req, res) => {
    const { contratoId } = req.params;
    try {
      // 1. Buscar os itens do contrato e todos os tipos de estudante
      const [itensContrato, tiposEstudante] = await Promise.all([
        prisma.itemContrato.findMany({
          where: { contratoId },
          include: { percapitas: true, unidadeMedida: true },
          orderBy: { nome: "asc" },
        }),
        prisma.tipoEstudante.findMany({ orderBy: { ordem: "asc" } }),
      ]);

      if (itensContrato.length === 0) {
        return res
          .status(404)
          .json({ error: "Nenhum item encontrado para este contrato." });
      }

      // 2. Montar a estrutura de dados para o JSON que será convertido em planilha
      const jsonData = itensContrato.map((item) => {
        const row: TemplatePercapitaRow = {
          item_id: item.id,
          item_nome: item.nome,
          unidade_medida: item.unidadeMedida.sigla,
        };

        // 3. Criar colunas dinâmicas para cada tipo de estudante (ex: Bercario_gramagem, Bercario_frequencia)
        tiposEstudante.forEach((tipo) => {
          const percapitaExistente = item.percapitas.find(
            (p) => p.tipoEstudanteId === tipo.id
          );
          const prefixo = tipo.nome.replace(/\s+/g, "_"); // Ex: "Pré Escola" vira "Pré_Escola"

          row[`${prefixo}_gramagem_g`] =
            percapitaExistente?.gramagemPorEstudante ?? 0;
          row[`${prefixo}_frequencia_mensal`] =
            percapitaExistente?.frequenciaMensal ?? 5;
          row[`${prefixo}_ativo`] = percapitaExistente?.ativo ?? true;
        });

        return row;
      });

      // 4. Criar a planilha em memória usando a biblioteca xlsx
      const worksheet = xlsx.utils.json_to_sheet(jsonData);
      const workbook = xlsx.utils.book_new();
      xlsx.utils.book_append_sheet(workbook, worksheet, "Percapitas");

      // 5. Enviar o arquivo para o navegador para download
      const buffer = xlsx.write(workbook, { bookType: "xlsx", type: "buffer" });
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="template-percapita-contrato-${contratoId}.xlsx"`
      );
      res.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      );
      res.send(buffer);
    } catch (error) {
      console.error("Erro ao gerar template de percápita:", error);
      res
        .status(500)
        .json({ error: "Não foi possível gerar a planilha de modelo." });
    }
  }
);

// ROTA NOVA: Processar a importação da planilha de percápitas preenchida
app.post(
  "/api/percapita/importar",
  authenticateToken,
  upload.single("file"),
  async (req, res) => {
    if (!req.file) {
      return res.status(400).json({ error: "Nenhum arquivo enviado." });
    }

    try {
      // 1. Ler e processar a planilha enviada
      const workbook = lerPlanilhaBuffer(req.file.buffer);
      const sheetName = workbook.SheetNames[0];
      const data: TemplatePercapitaRow[] = xlsx.utils.sheet_to_json(
        workbook.Sheets[sheetName]
      );

      const tiposEstudante = await prisma.tipoEstudante.findMany();
      const mapaTiposEstudante = new Map(
        tiposEstudante.map((t) => [t.nome.replace(/\s+/g, "_"), t.id])
      );

      // 2. Agrupar todas as atualizações em uma única transação
      const resultado = await prisma.$transaction(async (tx) => {
        let itensAtualizados = 0;
        for (const row of data) {
          const itemContratoId = row.item_id;
          if (!itemContratoId) continue;

          const percapitasParaSalvar: PercapitaImportData[] = [];

          // 3. Iterar pelas chaves da linha para encontrar as colunas de percápita
          for (const key in row) {
            const parts = key.match(
              /(.+)_(gramagem_g|frequencia_mensal|ativo)$/
            );
            if (parts) {
              const nomeTipoEstudante = parts[1];
              const tipoDado = parts[2];
              const tipoEstudanteId = mapaTiposEstudante.get(nomeTipoEstudante);

              if (tipoEstudanteId) {
                let percapita = percapitasParaSalvar.find(
                  (p) => p.tipoEstudanteId === tipoEstudanteId
                );
                if (!percapita) {
                  percapita = { tipoEstudanteId };
                  percapitasParaSalvar.push(percapita);
                }
                if (tipoDado === "gramagem_g")
                  percapita.gramagemPorEstudante = Number(row[key]) || 0;
                if (tipoDado === "frequencia_mensal")
                  percapita.frequenciaMensal = Number(row[key]) || 0;
                if (tipoDado === "ativo") percapita.ativo = Boolean(row[key]);
              }
            }
          }

          // 4. Usar a lógica de "create-batch" para substituir as percápitas do item
          if (percapitasParaSalvar.length > 0) {
            await tx.percapitaItem.deleteMany({ where: { itemContratoId } });
            await tx.percapitaItem.createMany({
              data: percapitasParaSalvar.map((p) => ({ ...p, itemContratoId })),
              skipDuplicates: true,
            });
            itensAtualizados++;
          }
        }
        return { count: itensAtualizados };
      });

      res.status(200).json({
        message: `Percápitas para ${resultado.count} itens foram importadas com sucesso.`,
      });
    } catch (error) {
      console.error("Erro ao importar percápitas:", error);
      res
        .status(500)
        .json({ error: "Ocorreu um erro ao processar a planilha." });
    }
  }
);

/// --- FIM ROTA DE PDFs --- ///
// Rota de teste
app.get("/api/test-db", async (req: Request, res: Response) => {
  try {
    const result: unknown = await prisma.$queryRaw`SELECT NOW()`;

    if (
      Array.isArray(result) &&
      result.length > 0 &&
      result[0] &&
      "now" in result[0]
    ) {
      const currentTime = (result[0] as { now: Date }).now;
      res.json({ status: "sucesso", horario_do_banco: currentTime });
    } else {
      throw new Error(
        "Formato de resultado inesperado da consulta ao banco de dados."
      );
    }
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : "Ocorreu um erro desconhecido.";
    res.status(500).json({
      status: "erro",
      message: "Falha ao comunicar com o banco.",
      detalhes: errorMessage,
    });
  }
});

// Assistente de voz (entradas e saídas de estoque) e configuração da chave da OpenAI.
registrarAssistente({
  app,
  prisma,
  authenticateToken: authenticateToken as unknown as RequestHandler,
  requireAdmin: requireAdmin as unknown as RequestHandler,
  requireCategoria: requireCategoria as unknown as (...c: string[]) => RequestHandler,
});

// Fichas financeiras (QDD) e empenhos (administração e financeiro).
registrarFinanceiro({
  app,
  prisma,
  authenticateToken: authenticateToken as unknown as RequestHandler,
  requireCategoria: requireCategoria as unknown as (...c: string[]) => RequestHandler,
  uploadSingleFile: upload.single("file") as unknown as RequestHandler,
});

// Auditoria de entradas e saídas de estoque (somente administrador).
registrarAuditoria({
  app,
  prisma,
  authenticateToken: authenticateToken as unknown as RequestHandler,
  requireAdmin: requireAdmin as unknown as RequestHandler,
});

// Erros que escapam das rotas: corpo grande demais, JSON malformado e upload
// acima do limite viram resposta JSON curta, sem detalhes internos.
const tratarErro: ErrorRequestHandler = (erro, req, res, next) => {
  if (res.headersSent) return next(erro);
  if (erro?.type === "entity.too.large" || erro?.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({ error: "O arquivo ou os dados enviados passam do tamanho permitido." });
  }
  if (erro instanceof multer.MulterError) {
    return res.status(400).json({ error: "Envie um único arquivo por vez." });
  }
  if (erro?.type === "entity.parse.failed") {
    return res.status(400).json({ error: "Dados enviados em formato inválido." });
  }
  console.error("Erro não tratado:", erro);
  return res.status(500).json({ error: "Erro interno do servidor." });
};
app.use(tratarErro);

const server = app.listen(3001, () =>
  console.log(
    `🚀 Servidor pronto em: ${
      process.env.FRONTEND_URL || "http://localhost:8080"
    } e ${process.env.BACKEND_URL || "http://localhost:3001"}`
  )
);

// Garante que a conexão com o banco é fechada ao encerrar o processo
process.on("SIGTERM", () => {
  server.close(() => {
    prisma.$disconnect();
  });
});
