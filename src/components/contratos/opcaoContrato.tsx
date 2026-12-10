import type { ComboboxOption } from "@/components/ui/combobox";

export interface ContratoOpcao {
  id: string;
  numero: string;
  fornecedor: { nome: string };
  tipo?: string;
  dataInicio?: string;
  dataFim?: string;
}

// As datas vêm em UTC; no fuso local, meia-noite cairia no dia anterior.
const dia = (data: string) => new Date(data).toLocaleDateString("pt-BR", { timeZone: "UTC" });

/** Opção de Combobox para um contrato, com o balão que o identifica por inteiro. */
export function opcaoContrato(c: ContratoOpcao): ComboboxOption {
  return {
    value: c.id,
    label: `${c.numero} - ${c.fornecedor.nome}`,
    dica: (
      <div className="space-y-0.5">
        <div className="font-semibold">Contrato {c.numero}</div>
        <div>{c.fornecedor.nome}</div>
        {c.dataInicio && c.dataFim && (
          <div className="text-xs text-muted-foreground">
            Vigência: {dia(c.dataInicio)} a {dia(c.dataFim)}
          </div>
        )}
        {c.tipo && (
          <div className="text-xs text-muted-foreground">
            Tipo: {c.tipo === "nutricao" ? "Nutrição" : "Almoxarifado"}
          </div>
        )}
      </div>
    ),
  };
}
