// Validação das URLs de imagem aceitas pelo painel e pelo banco.
//
// Formatos aceitos:
//   - vazio (sem imagem — o site exibe o espaço reservado);
//   - URL absoluta http(s):// (como já era aceito);
//   - caminho relativo servido pela própria aplicação:
//     /uploads/... (arquivos estáticos em desenvolvimento) e
//     /api/uploads/... (rota que serve imagens do Netlify Blobs).
//
// Tudo mais é rejeitado: esquemas perigosos (javascript:, data:, vbscript:…),
// caminhos relativos fora desses prefixos (incluindo protocol-relative "//…")
// e valores que não sejam URL válida.

const ALLOWED_PREFIXES = ["/uploads/", "/api/uploads/"];

const REJECTED =
  'Use uma URL começando com "https://" ou um caminho começando com "/uploads/" ou "/api/uploads/".';

/**
 * Retorna `null` quando o valor é aceito ou uma mensagem de erro (visível)
 * quando não é. Não altera o valor informado.
 */
export function imageURLValidationError(value: string): string | null {
  const v = value.trim();
  if (!v) return null; // sem imagem

  // Caminho relativo: só os prefixos de upload da aplicação são permitidos.
  if (v.startsWith("/") || v.startsWith("./") || v.startsWith("../")) {
    return ALLOWED_PREFIXES.some((p) => v.startsWith(p)) ? null : REJECTED;
  }

  try {
    const parsed = new URL(v);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") return null;
  } catch {
    /* não é URL absoluta válida */
  }
  return REJECTED;
}
