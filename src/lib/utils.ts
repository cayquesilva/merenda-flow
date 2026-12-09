import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Remove todos os caracteres não numéricos de uma string.
 * @param value A string para limpar (ex: "(11) 99999-9999")
 * @returns Apenas os números (ex: "11999999999")
 */
export function unmask(value: string | null | undefined): string {
  return value?.replace(/\D/g, "") || "";
}

/**
 * CPF/CNPJ sem pontuação e em maiúsculas. Mantém as letras do CNPJ alfanumérico
 * (Receita Federal, a partir de julho de 2026).
 */
export function normalizarCNPJ(cnpj: string | null | undefined): string {
  return (cnpj ?? "").toUpperCase().replace(/[^0-9A-Z]/g, "");
}

/**
 * Formata uma string de CPF (11 dígitos) ou CNPJ (14 caracteres, numérico ou alfanumérico).
 * @param valor A string de CPF ou CNPJ (com ou sem máscara)
 * @returns O documento formatado ou a string original se inválido.
 */
export function formatCpfCnpj(valor: string | null | undefined): string {
  const cleaned = normalizarCNPJ(valor);
  if (/^\d{11}$/.test(cleaned)) {
    return cleaned.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4");
  }
  if (/^[0-9A-Z]{12}\d{2}$/.test(cleaned)) {
    return cleaned.replace(/(.{2})(.{3})(.{3})(.{4})(.{2})/, "$1.$2.$3/$4-$5");
  }
  return valor || "";
}

export const formatCNPJ = formatCpfCnpj;

/**
 * Aplica máscara dinâmica de CPF (até 11 dígitos) ou CNPJ (12 a 14 caracteres) durante a digitação.
 */
export function formatarCpfCnpjInput(valor: string): string {
  const cleaned = normalizarCNPJ(valor).slice(0, 14);
  if (cleaned.length <= 11 && /^\d*$/.test(cleaned)) {
    if (cleaned.length > 9) {
      return `${cleaned.slice(0, 3)}.${cleaned.slice(3, 6)}.${cleaned.slice(6, 9)}-${cleaned.slice(9)}`;
    }
    if (cleaned.length > 6) {
      return `${cleaned.slice(0, 3)}.${cleaned.slice(3, 6)}.${cleaned.slice(6)}`;
    }
    if (cleaned.length > 3) {
      return `${cleaned.slice(0, 3)}.${cleaned.slice(3)}`;
    }
    return cleaned;
  }

  if (cleaned.length > 12) {
    return `${cleaned.slice(0, 2)}.${cleaned.slice(2, 5)}.${cleaned.slice(5, 8)}/${cleaned.slice(8, 12)}-${cleaned.slice(12)}`;
  }
  if (cleaned.length > 8) {
    return `${cleaned.slice(0, 2)}.${cleaned.slice(2, 5)}.${cleaned.slice(5, 8)}/${cleaned.slice(8)}`;
  }
  if (cleaned.length > 5) {
    return `${cleaned.slice(0, 2)}.${cleaned.slice(2, 5)}.${cleaned.slice(5)}`;
  }
  if (cleaned.length > 2) {
    return `${cleaned.slice(0, 2)}.${cleaned.slice(2)}`;
  }
  return cleaned;
}

/**
 * Formata uma string de telefone.
 * @param telefone A string de telefone (com ou sem máscara)
 * @returns O telefone formatado (ex: "(11) 99999-9999") ou a string original se inválida.
 */
export function formatTelefone(telefone: string | null | undefined): string {
  const cleaned = unmask(telefone);
  if (cleaned.length === 11) {
    return cleaned.replace(/(\d{2})(\d{5})(\d{4})/, "($1) $2-$3");
  }
  if (cleaned.length === 10) {
    return cleaned.replace(/(\d{2})(\d{4})(\d{4})/, "($1) $2-$3");
  }
  return telefone || "";
}
