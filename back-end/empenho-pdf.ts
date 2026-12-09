import { PrismaClient } from "@prisma/client";
import { PDFParse } from "pdf-parse";
import { normalizarCNPJ } from "./validacao";
import { arredondarQtd, arredondarReais, ErroNegocio, TipoUnidade, TOLERANCIA_REAIS } from "./financeiro";

export interface DadosPdfEmpenhoExtraidos {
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
}

const normalizarTexto = (valor: string) =>
  valor
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[_\-.]+/g, " ")
    .toLowerCase();

const parseValorBr = (valor: string): number | null => {
  const num = Number(valor.replace(/\./g, "").replace(",", "."));
  return Number.isFinite(num) ? arredondarReais(num) : null;
};

const brParaIso = (dataBr: string): string | null => {
  const m = dataBr.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return null;
  return `${m[3]}-${m[2]}-${m[1]}`;
};

const esqueletoNumeroContrato = (numero: string): string =>
  numero.replace(/[^0-9A-Za-z]/g, "").replace(/^0+/, "").toLowerCase();

export function detectarTipoUnidadeNoTexto(texto: string): TipoUnidade | null {
  const norm = normalizarTexto(texto);
  const temCreche =
    /\b(creche|creches|educacao infantil|primeira infancia|bercario|maternal|pre-escola|pre escola)\b/.test(
      norm
    );
  const temEscola =
    /\b(escola|escolas|ensino fundamental|fundamental)\b/.test(norm);

  if (temCreche && !temEscola) return "creche";
  if (temEscola && !temCreche) return "escola";
  return null;
}

function inferirFonteSistema(fontePdf: string | null): "QSE" | "ORDINARIO" | "PNAI" | null {
  if (!fontePdf) return null;
  const norm = normalizarTexto(fontePdf);
  if (/\b(1552\d*|pnae|pnai|fnde|alimentacao escolar)\b/.test(norm)) return "PNAI";
  if (/\b(1550\d*|qse|salario[- ]educacao)\b/.test(norm)) return "QSE";
  if (/\b(1500\d*|ordinario|recursos proprios|tesouro)\b/.test(norm)) return "ORDINARIO";
  return null;
}

export function extrairCamposNotaEmpenhoTexto(
  textoBruto: string,
  nomeArquivo: string
): DadosPdfEmpenhoExtraidos {
  const linhas = textoBruto.split(/\r?\n/).map((l) => l.trim());

  // 1. Número, Data e Valor Global da Nota de Empenho
  let numero: string | null = null;
  let dataEmpenho: string | null = null;
  let valorGlobal: number | null = null;

  const neInline = textoBruto.match(
    /NE-Nota\s+de\s+Empenho\s+N[ºo°]*\s*[:\-]?\s*(\d{1,12})/i
  );
  if (neInline) numero = neInline[1];

  const dataInline = textoBruto.match(/Data:\s*(\d{2}\/\d{2}\/\d{4})/i);
  if (dataInline) dataEmpenho = brParaIso(dataInline[1]);

  const valorInline = textoBruto.match(/Valor:\s*(?:R\$\s*)?([\d.]+,\d{2})/i);
  if (valorInline) valorGlobal = parseValorBr(valorInline[1]);

  // Layout PublicSoft em colunas separadas: linha "15880" seguida de "23/10/2026 1.348.156,03"
  for (let i = 0; i < linhas.length; i++) {
    const parDataValor = linhas[i].match(
      /^(\d{2}\/\d{2}\/\d{4})\s+([\d.]+,\d{2})$/
    );
    if (parDataValor) {
      if (!dataEmpenho) dataEmpenho = brParaIso(parDataValor[1]);
      if (!valorGlobal) valorGlobal = parseValorBr(parDataValor[2]);
      if (!numero && i > 0 && /^\d{2,12}$/.test(linhas[i - 1])) {
        numero = linhas[i - 1];
      }
      break;
    }
  }

  if (!valorGlobal) {
    const liquidoMatch = textoBruto.match(/L[íi]quido\s+([\d.]+,\d{2})/i);
    if (liquidoMatch) valorGlobal = parseValorBr(liquidoMatch[1]);
  }

  // 2. Número da Ficha e Fonte de Recurso
  const fichaMatch =
    textoBruto.match(/N[ºo°]?\s*da\s*Ficha\s*[:\-]?\s*(\d+)/i) ||
    textoBruto.match(/N[ºo°]?\s*da\s*Ficha\s*[:\-]?\s*\r?\n\s*(\d+)/i);
  const fichaNumero = fichaMatch ? fichaMatch[1] : null;

  const fonteMatch = textoBruto.match(/Fonte\s*de\s*Rec\.?\s*[:\-]?\s*([^\r\n]+)/i);
  const fontePdf = fonteMatch ? fonteMatch[1].trim() : null;
  const fonteSistemaSugerida = inferirFonteSistema(fontePdf);

  // 3. Programa, Proj/Ativ e Histórico
  const projMatch =
    textoBruto.match(/Proj\/Ativ\/Op\.Esp\s*:[ \t]*([^\r\n]+)/i) ||
    textoBruto.match(/^(\d{4}[ \t]+A[cç][õo]es\s+do\s+programa[^\r\n]+)/im);
  const projAtiv = projMatch ? projMatch[1].trim() : null;

  const progMatch = textoBruto.match(/\bPrograma\s*:[ \t]*([^\r\n]+)/i);
  const programa = progMatch ? progMatch[1].trim() : null;

  let historico: string | null = null;
  const histBloco = textoBruto.match(
    /(VALOR\s+QUE\s+SE\s+EMPENHA[\s\S]*?)(?=DESCONTOS\s+NA\s+FONTE|RAYMUNDO|Saldo\s+Ant\.)/i
  );
  if (histBloco) {
    historico = histBloco[1].replace(/\s+/g, " ").trim();
  }

  // 4. Número do Contrato
  let contratoNumeroPdf: string | null = null;
  const contratoInline = textoBruto.match(
    /N[ºo°]?\s*Contrato\s*[:\-]?\s*([0-9][0-9./-]{3,})/i
  );
  if (contratoInline) {
    contratoNumeroPdf = contratoInline[1].trim();
  } else {
    const idxCabecalho = linhas.findIndex((l) =>
      /N[ºo°]?\s*Licita[cç][aã]o\s+N[ºo°]?\s*Contrato/i.test(l)
    );
    if (idxCabecalho > 0) {
      const linhaValores = linhas[idxCabecalho - 1];
      const cols = linhaValores.match(
        /([0-9][0-9./-]+)\s+([0-9][0-9./-]+)\s+(\d{2}\/\d{2}\/\d{4})\s*$/
      );
      if (cols) {
        contratoNumeroPdf = cols[2].trim();
      }
    }
  }

  // 5. Favorecido (CPF/CNPJ e Nome) - ignora cabeçalho/rodapé da Prefeitura
  const idxFavorec = textoBruto.search(/Favorec\.?\s*:/i);
  const idxRodape = textoBruto.search(/www\.publicsoft/i);
  const trechoFavorecido = textoBruto.slice(
    idxFavorec >= 0 ? idxFavorec : 0,
    idxRodape > 0 ? idxRodape : textoBruto.length
  );

  const docMatch = trechoFavorecido.match(
    /([0-9A-Z]{2}\.[0-9A-Z]{3}\.[0-9A-Z]{3}\/[0-9A-Z]{4}-\d{2}|\d{3}\.\d{3}\.\d{3}-\d{2})/i
  );
  const fornecedorDocumentoPdf = docMatch ? docMatch[1] : null;

  const nomeFavMatch =
    trechoFavorecido.match(
      /^\d{3,10}[ \t]+([A-ZÀ-Ú][A-ZÀ-Ú0-9 .,/&()-]{4,})$/m
    ) ||
    textoBruto.match(
      /Favorec\.?\s*:[ \t]*\d*[ \t]*([A-ZÀ-Ú][^\r\n]{4,})/i
    );
  const fornecedorNomePdf = nomeFavMatch ? nomeFavMatch[1].trim() : null;

  // 6. Tipo de unidade: prioriza nome do arquivo; fallback pelo texto do PDF
  const tipoArquivo = detectarTipoUnidadeNoTexto(nomeArquivo);
  const tipoConteudo = detectarTipoUnidadeNoTexto(
    [projAtiv ?? "", programa ?? "", historico ?? "", textoBruto].join(" ")
  );

  const tipoUnidade = tipoArquivo ?? tipoConteudo;
  const origemTipoUnidade = tipoArquivo
    ? "arquivo"
    : tipoConteudo
      ? "conteudo_pdf"
      : null;

  return {
    numero,
    dataEmpenho,
    valorGlobal,
    fichaNumero,
    fontePdf,
    fonteSistemaSugerida,
    contratoNumeroPdf,
    fornecedorDocumentoPdf,
    fornecedorNomePdf,
    projAtiv,
    programa,
    historico,
    tipoUnidade,
    origemTipoUnidade,
  };
}

export async function analisarNotaEmpenhoPdf(
  prisma: PrismaClient,
  buffer: Buffer,
  nomeArquivo: string
) {
  let texto = "";
  const parser = new PDFParse({ data: buffer });
  try {
    const resultado = await parser.getText();
    texto = resultado.text ?? "";
  } catch {
    throw new ErroNegocio("Não foi possível ler o arquivo PDF enviado.", 400);
  } finally {
    await parser.destroy().catch(() => {});
  }

  if (!texto.trim()) {
    throw new ErroNegocio(
      "O PDF não possui texto extraível (pode estar digitalizado como imagem).",
      400
    );
  }

  const extraido = extrairCamposNotaEmpenhoTexto(texto, nomeArquivo);

  const erros: string[] = [];
  const alertas: string[] = [];

  // Verifica nome do arquivo vs conteúdo do PDF
  const tipoArquivo = detectarTipoUnidadeNoTexto(nomeArquivo);
  const tipoConteudo = detectarTipoUnidadeNoTexto(
    [extraido.projAtiv ?? "", extraido.programa ?? ""].join(" ")
  );
  if (!tipoArquivo) {
    alertas.push(
      "O nome do arquivo não informa 'creche' ou 'escola'; o tipo foi inferido pelo conteúdo da Nota de Empenho."
    );
  } else if (tipoConteudo && tipoArquivo !== tipoConteudo) {
    alertas.push(
      `O nome do arquivo indica '${tipoArquivo}', mas o conteúdo do PDF menciona '${tipoConteudo}'. Confira o tipo selecionado antes de registrar.`
    );
  }

  // Verifica se já existe empenho com este número
  if (extraido.numero) {
    const existente = await prisma.empenho.findUnique({
      where: { numero: extraido.numero },
      select: { id: true, numero: true, status: true },
    });
    if (existente) {
      erros.push(
        `Já existe o empenho nº ${existente.numero} (${existente.status}) cadastrado no sistema.`
      );
    }
  } else {
    erros.push("Não foi possível identificar o número do empenho (NE) no PDF.");
  }

  if (!extraido.valorGlobal || extraido.valorGlobal <= 0) {
    erros.push("Não foi possível identificar o valor do empenho no PDF.");
  }

  // Busca Ficha Financeira pelo número da ficha extraído
  const fichaEncontrada = extraido.fichaNumero
    ? await prisma.fichaFinanceira.findUnique({
        where: { numero: extraido.fichaNumero },
      })
    : null;

  let tipoUnidadeFinal = extraido.tipoUnidade;
  let origemTipoFinal = extraido.origemTipoUnidade;
  if (!tipoUnidadeFinal && fichaEncontrada) {
    tipoUnidadeFinal = fichaEncontrada.tipoUnidade as TipoUnidade;
    origemTipoFinal = "ficha";
  }

  if (extraido.fichaNumero && !fichaEncontrada) {
    erros.push(
      `A Ficha nº ${extraido.fichaNumero} informada no PDF não está cadastrada em Fichas Financeiras.`
    );
  } else if (fichaEncontrada) {
    if (!fichaEncontrada.ativo) {
      erros.push(`A Ficha ${fichaEncontrada.numero} está inativa.`);
    }
    if (tipoUnidadeFinal && fichaEncontrada.tipoUnidade !== tipoUnidadeFinal) {
      erros.push(
        `A Ficha ${fichaEncontrada.numero} é de ${
          fichaEncontrada.tipoUnidade === "creche" ? "creches" : "escolas"
        }, mas este empenho foi identificado como ${
          tipoUnidadeFinal === "creche" ? "creches" : "escolas"
        }.`
      );
    }
    if (
      extraido.valorGlobal &&
      extraido.valorGlobal > fichaEncontrada.saldoDisponivel + TOLERANCIA_REAIS
    ) {
      erros.push(
        `Saldo insuficiente na Ficha ${fichaEncontrada.numero} (${fichaEncontrada.fonteRecurso}): disponível R$ ${fichaEncontrada.saldoDisponivel.toFixed(2)}, valor do empenho R$ ${extraido.valorGlobal.toFixed(2)}.`
      );
    }
    if (
      extraido.fonteSistemaSugerida &&
      fichaEncontrada.fonteRecurso !== extraido.fonteSistemaSugerida
    ) {
      alertas.push(
        `A fonte detectada no PDF sugere '${extraido.fonteSistemaSugerida}', enquanto a Ficha ${fichaEncontrada.numero} está cadastrada como '${fichaEncontrada.fonteRecurso}'.`
      );
    }
  }

  // Busca Contrato ativo pelo número do contrato e/ou CPF/CNPJ do favorecido
  const contratosAtivos = await prisma.contrato.findMany({
    where: { status: "ativo", tipo: "nutricao" },
    include: {
      fornecedor: { select: { id: true, nome: true, cnpj: true } },
      itens: {
        include: { unidadeMedida: { select: { sigla: true } } },
        orderBy: { nome: "asc" },
      },
      empenhos: {
        where: { status: "ativo" },
        include: {
          fontes: { include: { ficha: { select: { fonteRecurso: true } } } },
        },
      },
    },
  });

  let contratoMatch: (typeof contratosAtivos)[number] | null = null;
  const docPdfNorm = extraido.fornecedorDocumentoPdf
    ? normalizarCNPJ(extraido.fornecedorDocumentoPdf)
    : null;

  if (extraido.contratoNumeroPdf) {
    const alvoExato = extraido.contratoNumeroPdf.trim();
    const alvoEsqueleto = esqueletoNumeroContrato(alvoExato);

    const candidatos = contratosAtivos.filter(
      (c) =>
        c.numero.trim() === alvoExato ||
        esqueletoNumeroContrato(c.numero) === alvoEsqueleto
    );

    if (candidatos.length === 1) {
      contratoMatch = candidatos[0];
    } else if (candidatos.length > 1 && docPdfNorm) {
      contratoMatch =
        candidatos.find((c) => normalizarCNPJ(c.fornecedor.cnpj) === docPdfNorm) ??
        candidatos[0];
    } else if (candidatos.length > 1) {
      contratoMatch = candidatos[0];
    }
  }

  if (!contratoMatch) {
    if (extraido.contratoNumeroPdf) {
      erros.push(
        `Contrato '${extraido.contratoNumeroPdf}' não encontrado entre os contratos ativos. Verifique o número ou selecione manualmente.`
      );
    } else {
      erros.push(
        "Não foi possível identificar o número do contrato no PDF. Selecione o contrato manualmente."
      );
    }
  } else {
    if (docPdfNorm && normalizarCNPJ(contratoMatch.fornecedor.cnpj) !== docPdfNorm) {
      alertas.push(
        `O CPF/CNPJ do favorecido no PDF (${extraido.fornecedorDocumentoPdf}) difere do fornecedor do contrato ${contratoMatch.numero} (${contratoMatch.fornecedor.nome}).`
      );
    }

    const saldoContratoReais = arredondarReais(
      contratoMatch.itens.reduce(
        (acc, it) => acc + Math.max(0, it.saldoAtual) * it.valorUnitario,
        0
      )
    );
    if (saldoContratoReais <= 0) {
      erros.push(
        `O contrato ${contratoMatch.numero} não possui saldo de itens disponível para empenhar.`
      );
    } else if (
      extraido.valorGlobal &&
      extraido.valorGlobal > saldoContratoReais + TOLERANCIA_REAIS
    ) {
      alertas.push(
        `O valor do empenho (R$ ${extraido.valorGlobal.toFixed(2)}) é maior que o saldo total disponível no contrato ${contratoMatch.numero} (R$ ${saldoContratoReais.toFixed(2)}).`
      );
    }

    // Regra de duplicidade de fonte no mesmo contrato + tipoUnidade
    if (fichaEncontrada && tipoUnidadeFinal) {
      const conflitante = contratoMatch.empenhos.find(
        (e) =>
          e.tipoUnidade === tipoUnidadeFinal &&
          e.fontes.some(
            (f) => f.ficha.fonteRecurso === fichaEncontrada.fonteRecurso
          )
      );
      if (conflitante) {
        erros.push(
          `O contrato ${contratoMatch.numero} já possui o empenho ativo ${conflitante.numero} para ${
            tipoUnidadeFinal === "creche" ? "creches" : "escolas"
          } com a fonte ${fichaEncontrada.fonteRecurso}.`
        );
      }
    }
  }

  const saldoContratoReais = contratoMatch
    ? arredondarReais(
        contratoMatch.itens.reduce(
          (acc, it) => acc + Math.max(0, it.saldoAtual) * it.valorUnitario,
          0
        )
      )
    : 0;

  return {
    extraido: {
      ...extraido,
      tipoUnidade: tipoUnidadeFinal,
      origemTipoUnidade: origemTipoFinal,
    },
    match: {
      contrato: contratoMatch
        ? {
            id: contratoMatch.id,
            numero: contratoMatch.numero,
            fornecedorNome: contratoMatch.fornecedor.nome,
            fornecedorCnpj: contratoMatch.fornecedor.cnpj,
            saldoDisponivelReais: saldoContratoReais,
            itensCount: contratoMatch.itens.length,
            itensComSaldo: contratoMatch.itens.filter((i) => i.saldoAtual > 0).length,
          }
        : null,
      ficha: fichaEncontrada
        ? {
            id: fichaEncontrada.id,
            numero: fichaEncontrada.numero,
            descricao: fichaEncontrada.descricao,
            fonteRecurso: fichaEncontrada.fonteRecurso,
            tipoUnidade: fichaEncontrada.tipoUnidade,
            valorTotal: fichaEncontrada.valorTotal,
            saldoDisponivel: fichaEncontrada.saldoDisponivel,
            ativo: fichaEncontrada.ativo,
          }
        : null,
    },
    validacoes: {
      erros,
      alertas,
    },
  };
}
