import * as React from "react";
import { Input } from "@/components/ui/input";

const formatador = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

/** Formata um valor em reais para exibição no campo ("R$ 1.234,56"). */
export function formatarMoedaInput(valor: number | null | undefined) {
  if (valor === null || valor === undefined || Number.isNaN(valor)) return "";
  return formatador.format(valor);
}

/** Converte o texto digitado em reais: os dígitos são lidos como centavos. */
export function lerMoedaInput(texto: string): number | null {
  const digitos = texto.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
  if (!digitos) return null;
  return Number(digitos) / 100;
}

export interface InputMoedaProps
  extends Omit<React.ComponentProps<typeof Input>, "value" | "onChange" | "type"> {
  /** Valor em reais; null deixa o campo vazio. */
  value: number | null | undefined;
  onValueChange: (valor: number | null) => void;
}

/**
 * Campo de valor em reais com máscara: o usuário digita só números, que
 * preenchem a partir dos centavos (1 → R$ 0,01; 12345 → R$ 123,45).
 */
export const InputMoeda = React.forwardRef<HTMLInputElement, InputMoedaProps>(
  ({ value, onValueChange, placeholder = "R$ 0,00", ...props }, ref) => (
    <Input
      ref={ref}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      placeholder={placeholder}
      value={formatarMoedaInput(value)}
      onChange={(e) => onValueChange(lerMoedaInput(e.target.value))}
      {...props}
    />
  )
);
InputMoeda.displayName = "InputMoeda";
