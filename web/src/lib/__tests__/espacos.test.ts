import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { doEspaco, filtroLancamentosDoEspaco, itensDosCartoes, lancamentoNoEspaco, lerValorEspaco, valorDoEspaco } from "../espacos";

describe("espaços (Pessoal e empresas)", () => {
  it("lê o cookie e volta ao Pessoal quando o valor é inválido", () => {
    expect(lerValorEspaco("pessoal")).toEqual({ empresaId: null });
    expect(lerValorEspaco("12")).toEqual({ empresaId: 12 });
    expect(lerValorEspaco("abc")).toEqual({ empresaId: null });
    expect(lerValorEspaco(undefined)).toEqual({ empresaId: null });
    expect(valorDoEspaco({ empresaId: 7 })).toBe("7");
  });

  it("separa recursos do Pessoal e da empresa", () => {
    const contas = [{ id: 1, empresa_id: null }, { id: 2, empresa_id: 5 }];
    expect(doEspaco(contas, { empresaId: null }).map((c) => c.id)).toEqual([1]);
    expect(doEspaco(contas, { empresaId: 5 }).map((c) => c.id)).toEqual([2]);
  });

  it("mostra a transferência que chega de outro espaço", () => {
    const daEmpresa = new Set([2]);
    expect(lancamentoNoEspaco({ conta_id: 2, descricao: "Venda" }, daEmpresa)).toBe(true);
    expect(lancamentoNoEspaco({ conta_id: 1, descricao: "[Transf.] Aporte [Destino:2]" }, daEmpresa)).toBe(true);
    expect(lancamentoNoEspaco({ conta_id: 1, descricao: "Mercado" }, daEmpresa)).toBe(false);
    expect(filtroLancamentosDoEspaco([])).toBe("id.eq.0");
    expect(filtroLancamentosDoEspaco([2])).toContain("conta_id.in.(2)");
  });

  it("mantém só os itens de fatura dos cartões do espaço", () => {
    expect(itensDosCartoes([{ cartao_id: 1 }, { cartao_id: 3 }], [{ id: 3 }])).toEqual([{ cartao_id: 3 }]);
  });

  it("as páginas carregam contas, categorias, cartões e objetivos só do espaço aberto", () => {
    const paginas = [
      readFileSync("src/app/(dashboard)/page.tsx", "utf8"),
      readFileSync("src/app/(dashboard)/transacoes/page.tsx", "utf8"),
      readFileSync("src/app/(dashboard)/relatorios/page.tsx", "utf8"),
      readFileSync("src/app/(dashboard)/exportar/page.tsx", "utf8"),
      readFileSync("src/app/(dashboard)/calendario/page.tsx", "utf8"),
      readFileSync("src/app/(dashboard)/contas/page.tsx", "utf8"),
      readFileSync("src/app/(dashboard)/objetivos/page.tsx", "utf8"),
    ];
    for (const pagina of paginas) {
      expect(pagina).toContain("espacoAtual()");
      expect(pagina).not.toMatch(/(?<!noEspacoDaConsulta\()supabase\.from\("(contas|categorias|cartoes|caixinhas)"\)\.select/);
    }
  });
});
