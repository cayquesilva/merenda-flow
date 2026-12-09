// ===================================================================
// Validação de dados de cadastro recebidos pela API.
// ===================================================================

// CPF/CNPJ sem pontuação e em maiúsculas. Aceita CPF (11 dígitos), CNPJ numérico
// e CNPJ alfanumérico (Receita Federal, a partir de julho de 2026): as 12
// primeiras posições podem ter letras, os 2 dígitos verificadores são números.
// Planilhas costumam perder os zeros à esquerda de CNPJ numérico; eles voltam.
export function normalizarCNPJ(valor: unknown): string {
  const limpo = String(valor ?? "").toUpperCase().replace(/[^0-9A-Z]/g, "");
  return /^\d{1,13}$/.test(limpo) && limpo.length >= 12 ? limpo.padStart(14, "0") : limpo;
}

export function cpfValido(valor: unknown): boolean {
  const cpf = normalizarCNPJ(valor);
  if (!/^\d{11}$/.test(cpf)) return false;
  if (/^(\d)\1{10}$/.test(cpf)) return false;

  const digito = (base: string, pesoInicial: number) => {
    let soma = 0;
    for (let i = 0; i < base.length; i++) {
      soma += Number(base[i]) * (pesoInicial - i);
    }
    const resto = soma % 11;
    return resto < 2 ? 0 : 11 - resto;
  };

  const d1 = digito(cpf.slice(0, 9), 10);
  const d2 = digito(cpf.slice(0, 9) + d1, 11);
  return cpf.endsWith(`${d1}${d2}`);
}

// Dígitos verificadores pelo módulo 11. Cada caractere vale o código ASCII
// menos 48: os números ficam iguais e "A" vale 17, como define a Receita.
export function cnpjValido(valor: unknown): boolean {
  const cnpj = normalizarCNPJ(valor);
  if (!/^[0-9A-Z]{12}\d{2}$/.test(cnpj)) return false;
  if (/^(.)\1{13}$/.test(cnpj)) return false;

  const digito = (base: string) => {
    let soma = 0;
    let peso = 2;
    for (let i = base.length - 1; i >= 0; i--) {
      soma += (base.charCodeAt(i) - 48) * peso;
      peso = peso === 9 ? 2 : peso + 1;
    }
    const resto = soma % 11;
    return resto < 2 ? 0 : 11 - resto;
  };

  const d1 = digito(cnpj.slice(0, 12));
  const d2 = digito(cnpj.slice(0, 12) + d1);
  return cnpj.endsWith(`${d1}${d2}`);
}

export function cpfOuCnpjValido(valor: unknown): boolean {
  return cpfValido(valor) || cnpjValido(valor);
}

export class ErroValidacao extends Error {}

const texto = (valor: unknown, campo: string, obrigatorio: boolean): string | undefined => {
  if (valor === undefined || valor === null || valor === "") {
    if (obrigatorio) throw new ErroValidacao(`Informe ${campo}.`);
    return valor === undefined ? undefined : "";
  }
  if (typeof valor !== "string") throw new ErroValidacao(`${campo} inválido.`);
  return valor.trim();
};

const numero = (valor: unknown, campo: string, { inteiro = false } = {}): number | undefined => {
  if (valor === undefined) return undefined;
  const n = typeof valor === "string" && valor.trim() !== "" ? Number(valor) : valor;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || (inteiro && !Number.isInteger(n))) {
    throw new ErroValidacao(`${campo} deve ser um número${inteiro ? " inteiro" : ""} maior ou igual a zero.`);
  }
  return n;
};

const booleano = (valor: unknown, campo: string): boolean | undefined => {
  if (valor === undefined) return undefined;
  if (typeof valor !== "boolean") throw new ErroValidacao(`${campo} inválido.`);
  return valor;
};

const semIndefinidos = <T extends object>(obj: T) =>
  Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;

// Campos que o cadastro de fornecedor aceita. Em edição todos são opcionais;
// o CNPJ só é conferido quando muda (há cadastros antigos fora do padrão).
export function dadosFornecedor(corpo: any, { edicao = false, cnpjAtual }: { edicao?: boolean; cnpjAtual?: string } = {}) {
  const b = corpo ?? {};
  const dados = semIndefinidos({
    nome: texto(b.nome, "o nome", !edicao),
    email: texto(b.email, "o e-mail", !edicao),
    telefone: texto(b.telefone, "o telefone", false),
    endereco: texto(b.endereco, "o endereço", false),
    ativo: booleano(b.ativo, "Ativo"),
    cnpj: undefined as string | undefined,
  });

  if (b.cnpj !== undefined || !edicao) {
    const cnpj = normalizarCNPJ(texto(b.cnpj, "o CPF/CNPJ", true));
    const mudou = !cnpjAtual || normalizarCNPJ(cnpjAtual) !== cnpj;
    if (mudou) {
      if (!cpfOuCnpjValido(cnpj)) throw new ErroValidacao("CPF/CNPJ inválido. Confira os números.");
      dados.cnpj = cnpj;
    }
  }
  if (dados.email !== undefined && dados.email !== "" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(dados.email)) {
    throw new ErroValidacao("E-mail inválido.");
  }
  return dados;
}

// Campos que uma per capita aceita. Item e tipo de estudante só na criação.
export function dadosPercapita(corpo: any, { edicao = false } = {}) {
  const b = corpo ?? {};
  return semIndefinidos({
    itemContratoId: edicao ? undefined : texto(b.itemContratoId, "o item do contrato", true),
    tipoEstudanteId: edicao ? undefined : texto(b.tipoEstudanteId, "o tipo de estudante", true),
    gramagemPorEstudante: numero(b.gramagemPorEstudante, "A gramagem"),
    frequenciaMensal: numero(b.frequenciaMensal, "A frequência mensal", { inteiro: true }),
    ativo: booleano(b.ativo, "Ativo"),
  });
}
