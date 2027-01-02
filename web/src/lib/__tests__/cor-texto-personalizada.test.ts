import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { corTextoPersonalizada } from "../cor-texto-personalizada";

const css = readFileSync("src/app/globals.css", "utf8");

function luminancia(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

it.each(["#26835b", "#fff", "#000", "#FF0000", "#00ff00", "#0000ff", "#ff0"])(
  "mantém contraste de texto para %s nos dois temas",
  (cor) => {
    const cores = corTextoPersonalizada(cor).match(/#[\da-f]{6}/g);
    expect(cores).toHaveLength(2);
    for (const [i, seletor] of [":root:not(.dark)", "html.dark"].entries()) {
      const bloco = (s: string) => css.split(s + " {")[1].split("}")[0];
      const fundos = Object.fromEntries(
        Array.from((bloco(":root") + bloco(seletor)).matchAll(/--(surface(?:-raised|-muted)?): (#[\da-f]{6});/gi),
          ([, nome, hex]) => [nome, luminancia(hex)]),
      );
      const texto = luminancia(cores![i]);
      for (const nome of ["surface", "surface-raised", "surface-muted"]) {
        const fundo = fundos[nome];
        expect((Math.max(texto, fundo) + 0.05) / (Math.min(texto, fundo) + 0.05)).toBeGreaterThanOrEqual(4.5);
      }
    }
  },
);

it("preserva cores legíveis e usa o token de texto para valores inválidos", () => {
  expect(corTextoPersonalizada("#00f")).toMatch(/^light-dark\(#0000ff, /);
  expect(corTextoPersonalizada("#0f0")).toContain(", #00ff00)");
  expect(corTextoPersonalizada("inválida")).toBe("var(--foreground)");
});
