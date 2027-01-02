// Pares de marca compartilhados pelos chips e pelo filtro de contas.
const onLightBank = "#071A1D";
const onDarkBank = "#FFFFFF";

export const getEstiloBanco = (nome: string, isDark: boolean) => {
  const n = nome.toLowerCase();
  if (n.includes("nu") || n.includes("nubank")) return { bg: "#8A05BE", text: onDarkBank };
  if (n.includes("itaú") || n.includes("itau")) return { bg: "#EC7000", text: onLightBank };
  if (n.includes("inter")) return { bg: "#FF7A00", text: onLightBank };
  if (n.includes("bradesco")) return { bg: "#CC092F", text: onDarkBank };
  if (n.includes("brasil") || n.includes("bb")) return { bg: "#F9D300", text: "#0038A8" };
  if (n.includes("santander")) return { bg: "#EC0000", text: onDarkBank };
  if (n.includes("caixa")) return { bg: "#005CA9", text: onDarkBank };
  if (n.includes("c6")) return { bg: "#242424", text: onDarkBank };
  if (n.includes("carteira") || n.includes("dinheiro")) return { bg: "#2A9D8F", text: onLightBank };
  return { bg: isDark ? "#333333" : "#E3F2FD", text: isDark ? onDarkBank : "#175781" };
};
