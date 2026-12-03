import { useEffect, useState, type ImgHTMLAttributes } from "react";
import QRCode from "qrcode";

// QR Codes desenhados no próprio navegador. Antes a imagem vinha de
// api.qrserver.com: o link de cada recibo ia para um serviço de terceiros e,
// sem internet, o QR não aparecia.

export const gerarQRCode = (valor: string, tamanho = 200) =>
  QRCode.toDataURL(valor, { width: tamanho, margin: 1 });

// Endereço que o QR do recibo abre: a tela de confirmação de recebimento.
// Calculado pelo id, vale também para recibos antigos com link do qrserver.
export const urlConfirmacaoRecibo = (reciboId: string) =>
  `${window.location.origin}/confirmacao-recebimento/${reciboId}`;

type Props = { valor: string; tamanho?: number } & Omit<ImgHTMLAttributes<HTMLImageElement>, "src">;

export function QRCodeImagem({ valor, tamanho = 200, alt = "QR Code", ...img }: Props) {
  const [src, setSrc] = useState<string>();

  useEffect(() => {
    let ativo = true;
    gerarQRCode(valor, tamanho)
      .then((url) => ativo && setSrc(url))
      .catch(() => ativo && setSrc(undefined));
    return () => {
      ativo = false;
    };
  }, [valor, tamanho]);

  if (!src) return <div className={img.className} aria-hidden />;
  return <img src={src} alt={alt} {...img} />;
}
