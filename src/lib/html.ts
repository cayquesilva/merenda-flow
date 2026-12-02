// Escapa texto vindo do banco antes de montá-lo em HTML (janelas de impressão
// abertas com document.write). Sem isso, um nome cadastrado com <img onerror=...>
// rodaria script na janela, que tem a mesma origem do sistema.
export const escaparHtml = (valor: unknown): string =>
  String(valor ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
