import * as React from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { DicaTexto } from "@/components/ui/dica-texto";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

export interface ComboboxOption {
  value: string;
  label: string;
  /** Linha secundária, mostrada abaixo do rótulo na lista. */
  description?: string;
  /** Texto extra considerado na busca (ex.: nome do fornecedor). */
  keywords?: string;
  disabled?: boolean;
  /** Balão ao passar o mouse, sempre mostrado. Sem ele, só textos cortados ganham balão. */
  dica?: React.ReactNode;
}

const conteudoDica = (opcao: ComboboxOption) =>
  opcao.dica ?? (
    <>
      <div>{opcao.label}</div>
      {opcao.description && (
        <div className="text-xs text-muted-foreground">{opcao.description}</div>
      )}
    </>
  );

export interface ComboboxProps {
  options: ComboboxOption[];
  value: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyMessage?: string;
  disabled?: boolean;
  id?: string;
  className?: string;
  /** Classe da lista aberta; por padrão ela tem a largura do campo. */
  contentClassName?: string;
}

// Busca sem diferenciar maiúsculas nem acentos ("feijao" acha "Feijão").
const normalizar = (texto: string) =>
  texto.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// O id vem depois do separador só para o valor ser único; não entra na busca.
const SEPARADOR_ID = "§§";

const filtrar = (valor: string, busca: string) => {
  const alvo = normalizar(valor.split(SEPARADOR_ID)[0]);
  return normalizar(busca)
    .split(/\s+/)
    .filter(Boolean)
    .every((termo) => alvo.includes(termo))
    ? 1
    : 0;
};

/**
 * Seleção com busca digitada, no lugar do Select para listas de cadastros
 * (contratos, empenhos, fichas, unidades...).
 */
export function Combobox({
  options,
  value,
  onValueChange,
  placeholder = "Selecione",
  searchPlaceholder = "Digite para buscar...",
  emptyMessage = "Nenhum resultado encontrado.",
  disabled,
  id,
  className,
  contentClassName,
}: ComboboxProps) {
  const [open, setOpen] = React.useState(false);
  const selecionada = options.find((o) => o.value === value);

  return (
    // modal: permite rolar a lista mesmo quando o combobox está dentro de um Dialog.
    <Popover open={open} onOpenChange={setOpen} modal>
      <DicaTexto
        conteudo={selecionada && conteudoDica(selecionada)}
        sempre={!!selecionada?.dica}
        desativada={open}
      >
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            disabled={disabled}
            className={cn(
              "h-10 w-full min-w-0 justify-between px-3 font-normal",
              // Desabilitado ainda recebe o mouse, para o balão aparecer.
              "disabled:pointer-events-auto disabled:cursor-not-allowed disabled:hover:bg-background disabled:hover:text-inherit",
              !selecionada && "text-muted-foreground",
              className
            )}
          >
            <span className="truncate">{selecionada?.label ?? placeholder}</span>
            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
      </DicaTexto>
      <PopoverContent
        align="start"
        className={cn(
          "w-[var(--radix-popover-trigger-width)] min-w-[16rem] max-w-[90vw] p-0",
          contentClassName
        )}
      >
        <Command filter={filtrar}>
          <CommandInput placeholder={searchPlaceholder} />
          <CommandList>
            <CommandEmpty>{emptyMessage}</CommandEmpty>
            <CommandGroup>
              {options.map((opcao) => (
                <CommandItem
                  key={opcao.value}
                  // O valor do cmdk é o texto pesquisável; o id garante que seja único.
                  value={`${opcao.label} ${opcao.description ?? ""} ${
                    opcao.keywords ?? ""
                  }${SEPARADOR_ID}${opcao.value}`}
                  disabled={opcao.disabled}
                  onSelect={() => {
                    onValueChange(opcao.value);
                    setOpen(false);
                  }}
                >
                  <Check
                    className={cn(
                      "mr-2 h-4 w-4 shrink-0",
                      value === opcao.value ? "opacity-100" : "opacity-0"
                    )}
                  />
                  <DicaTexto conteudo={conteudoDica(opcao)} sempre={!!opcao.dica} side="right">
                    <div className="min-w-0 flex-1">
                      <div className="truncate">{opcao.label}</div>
                      {opcao.description && (
                        <div className="truncate text-xs text-muted-foreground">
                          {opcao.description}
                        </div>
                      )}
                    </div>
                  </DicaTexto>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
