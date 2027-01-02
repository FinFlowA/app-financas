function luminancia(rgb: number[]) {
  const [r, g, b] = rgb.map((canal) => {
    const v = canal / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ajustar(rgb: number[], escuro: boolean) {
  // Limites conservadores de --surface-muted no claro e --surface-raised no escuro.
  const limite = escuro ? 4.5 * (0.029 + 0.05) - 0.05 : (0.88 + 0.05) / 4.5 - 0.05;
  const passa = (cor: number[]) => escuro ? luminancia(cor) >= limite : luminancia(cor) <= limite;
  const extremo = escuro ? 255 : 0;
  const misturar = (peso: number) =>
    rgb.map((canal) => Math.round(canal + (extremo - canal) * peso / 255));

  // Busca a menor mistura que passa já com os canais arredondados.
  let inicio = 0;
  let fim = passa(rgb) ? 0 : 255;
  while (inicio < fim) {
    const meio = Math.floor((inicio + fim) / 2);
    if (passa(misturar(meio))) fim = meio;
    else inicio = meio + 1;
  }
  return "#" + misturar(fim).map((v) => v.toString(16).padStart(2, "0")).join("");
}

export function corTextoPersonalizada(cor: string) {
  if (!/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(cor)) return "var(--foreground)";
  const hex = cor.length === 4 ? cor.slice(1).replace(/./g, "$&$&") : cor.slice(1);
  const rgb = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `light-dark(${ajustar(rgb, false)}, ${ajustar(rgb, true)})`;
}
