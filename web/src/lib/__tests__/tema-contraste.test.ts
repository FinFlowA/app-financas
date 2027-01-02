import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync("src/app/globals.css", "utf8");

function tokens(selector: string) {
  const block = css.split(selector + " {")[1]?.split("}")[0];
  if (!block) throw new Error(selector);
  return Object.fromEntries(
    Array.from(block.matchAll(/--([\w-]+):\s*#([\da-f]{6});/gi), ([, name, hex]) => [name, hex]),
  );
}

function luminance(hex: string) {
  const [r, g, b] = [0, 2, 4].map((offset) => {
    const v = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

for (const selector of [":root:not(.dark)", "html.dark"]) {
  const palette = { ...tokens(":root"), ...tokens(selector) };
  function check(ink: string, surface: string, minimum = 4.5) {
    const a = luminance(palette[ink]);
    const b = luminance(palette[surface]);
    expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), ink + " / " + surface)
      .toBeGreaterThanOrEqual(minimum);
  }

  it(selector + " mantém os textos legíveis no fundo e nos cards", () => {
    for (const surface of ["background", "surface", "surface-muted", "surface-raised"]) {
      check("foreground", surface);
      check("foreground-muted", surface, selector === "html.dark" ? 4.5 : 7);
    }
  });

  it(selector + " mantém o secundário nos extremos medidos dos cards", () => {
    const muted = luminance(palette["foreground-muted"]);
    if (selector === "html.dark") {
      // Saldo geral
      expect((muted + 0.05) / (0.091 + 0.05)).toBeGreaterThanOrEqual(4.5);
    } else {
      // Preferências de saldo previsto
      expect((0.748 + 0.05) / (muted + 0.05)).toBeGreaterThanOrEqual(7);
    }
  });

  it(selector + " mantém o contraste de ações, selos, campos e foco", () => {
    check("ff-on-action", "ff-action-primary");
    check("ff-on-action", "ff-action-primary-hover");
    check("ff-primary", "ff-primary-soft");
    check("ff-red", "ff-danger-soft");
    for (const surface of ["surface", "surface-muted"]) {
      check("border-strong", surface, 3);
      check("ff-focus", surface, 3);
      for (const tone of ["ff-primary", "ff-red", "ff-orange", "ff-blue", "ff-purple"]) {
        check(tone, surface);
      }
    }
    expect(css).toMatch(/html:root :is\(input, textarea\)::placeholder\s*\{\s*color: var\(--foreground-muted\);\s*opacity: 1;/);
  });
}

it("mint sobre o cabeçalho verde fixo da conciliação fica legível nos dois temas", () => {
  const claro = { ...tokens(":root"), ...tokens(":root:not(.dark)") };
  const escuro = { ...tokens(":root"), ...tokens("html.dark") };
  const heroMaisClaro = "075f50"; // início do gradiente fixo do cabeçalho
  for (const palette of [claro, escuro]) {
    const a = luminance(palette["ff-mint-on-dark"]);
    expect((a + 0.05) / (luminance(heroMaisClaro) + 0.05)).toBeGreaterThanOrEqual(4.5);
  }
  const conciliacao = readFileSync("src/app/(dashboard)/conciliacao/reconciliation-workspace.tsx", "utf8");
  expect(conciliacao).toContain('text-mint-on-dark">Conferência bancária');
});
