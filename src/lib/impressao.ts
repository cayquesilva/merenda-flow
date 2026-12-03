// Estilos da página atual (o CSS do próprio app, com as classes do Tailwind já
// geradas no build) para levar à janela de impressão. Antes a janela carregava
// o Tailwind de cdn.tailwindcss.com: script de terceiros rodando com acesso à
// página e impressão sem estilo quando não havia internet.
export function estilosDaPagina(): string {
  return Array.from(document.querySelectorAll<HTMLLinkElement | HTMLStyleElement>('link[rel="stylesheet"], style'))
    .map((no) =>
      no instanceof HTMLLinkElement
        ? `<link rel="stylesheet" href="${no.href}">`
        : `<style>${no.textContent ?? ""}</style>`
    )
    .join("\n");
}
