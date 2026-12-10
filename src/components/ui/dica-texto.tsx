import * as React from "react";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

// Algum texto dentro do elemento (ou ele próprio) está cortado com "..."?
const textoCortado = (el: HTMLElement | null) =>
  !!el &&
  [el, ...Array.from(el.querySelectorAll<HTMLElement>("*"))].some(
    (no) =>
      getComputedStyle(no).overflowX === "hidden" &&
      (no.scrollWidth > no.clientWidth || no.scrollHeight > no.clientHeight + 1)
  );

interface DicaTextoProps {
  /** Um único elemento, que aceite ref. */
  children: React.ReactElement;
  /** O que mostrar; por padrão, o próprio texto do elemento. */
  conteudo?: React.ReactNode;
  /** Mostra mesmo quando o texto cabe (ex.: dados extras do contrato). */
  sempre?: boolean;
  /** Impede de abrir (ex.: enquanto a lista do combobox está aberta). */
  desativada?: boolean;
  side?: "top" | "right" | "bottom" | "left";
}

/** Balão ao passar o mouse, mostrado só quando o texto do elemento não cabe. */
export function DicaTexto({ children, conteudo, sempre, desativada, side = "top" }: DicaTextoProps) {
  const ref = React.useRef<HTMLButtonElement>(null);
  const [aberta, setAberta] = React.useState(false);
  const [texto, setTexto] = React.useState("");

  return (
    <Tooltip
      open={aberta && !desativada}
      onOpenChange={(abrir) => {
        if (abrir) {
          if (!sempre && !textoCortado(ref.current)) return;
          setTexto(ref.current?.textContent ?? "");
        }
        setAberta(abrir);
      }}
      delayDuration={300}
      disableHoverableContent
    >
      {/* Só o mouse abre: sem isto o balão apareceria sozinho quando o foco
          volta ao campo depois de escolher uma opção. */}
      <TooltipTrigger asChild ref={ref} onFocus={(e) => e.preventDefault()}>
        {children}
      </TooltipTrigger>
      {/* Portal: sem ele o balão seria cortado pela lista com rolagem. */}
      <TooltipPrimitive.Portal>
        <TooltipContent
          side={side}
          collisionPadding={8}
          className="pointer-events-none max-w-[min(24rem,90vw)] whitespace-normal break-words"
        >
          {conteudo ?? texto}
        </TooltipContent>
      </TooltipPrimitive.Portal>
    </Tooltip>
  );
}
