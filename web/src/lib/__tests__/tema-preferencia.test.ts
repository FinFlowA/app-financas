import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CHAVE_TEMA, CHAVE_CARIMBO, cookieDoTema, gravarTema, readTheme,
  lerTema, resolverTema, temaDoCookie, THEME_INIT_SCRIPT,
} from "../tema-preferencia";

afterEach(() => vi.unstubAllGlobals());

function ambiente(local?: string, cookie?: string) {
  const valores = new Map<string, string>();
  const cookies = new Map<string, string>();
  if (local) valores.set(CHAVE_TEMA, local);
  if (cookie) cookies.set(CHAVE_TEMA, cookie);
  const localStorage = {
    getItem: (key: string) => valores.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => { valores.set(key, value); }),
  };
  const toggle = vi.fn();
  const document = {
    documentElement: { classList: { toggle, contains: () => true } },
    get cookie() { return Array.from(cookies, ([k, v]) => k + "=" + v).join("; "); },
    set cookie(value: string) {
      const [key, val] = value.split(";")[0].split("=");
      cookies.set(key, val);
    },
  };
  vi.stubGlobal("localStorage", localStorage);
  vi.stubGlobal("document", document);
  const iniciar = () => runInNewContext(THEME_INIT_SCRIPT, { document, localStorage });
  return { valores, cookies, localStorage, iniciar, toggle };
}

describe("preferência de tema", () => {
  it("ignora valores inválidos e usa escuro por padrão", () => {
    expect(resolverTema()).toBe("dark");
    expect(lerTema("")).toBeNull();
    expect(temaDoCookie("outro_finflow_web_theme=light; finflow_web_theme=auto")).toBeNull();
    const { iniciar, toggle, cookies } = ambiente("light.x", "LIGHT");
    iniciar();
    expect(toggle).not.toHaveBeenCalled();
    expect(cookies.size).toBe(1);
    expect(readTheme()).toBe("dark");
  });

  for (const tema of ["light", "dark"] as const) {
    it("mantém " + tema + " legível em rollback", () => {
      const { valores, cookies } = ambiente();
      gravarTema(tema);
      expect(valores.get(CHAVE_TEMA)).toBe(tema);
      expect(cookies.get(CHAVE_TEMA)).toBe(tema);
      expect(valores.get(CHAVE_CARIMBO)).toMatch(/^(dark|light)[.]\d{1,15}$/);
      expect(lerTema(valores.get(CHAVE_CARIMBO))).toBe(tema);
      expect(cookies.get(CHAVE_CARIMBO)).toBe(valores.get(CHAVE_CARIMBO));
      expect(cookieDoTema(tema)).toBe("finflow_web_theme=" + tema + "; Path=/; Max-Age=31536000; SameSite=Lax");
    });

    it("migra somente local e aplica antes da pintura " + tema, () => {
      const { iniciar, toggle, cookies } = ambiente(tema);
      iniciar();
      expect(toggle).toHaveBeenCalledWith("dark", tema === "dark");
      expect(cookies.get(CHAVE_TEMA)).toBe(tema);
      expect(readTheme()).toBe(tema);
    });

    it("migra somente cookie " + tema, () => {
      const { iniciar, toggle, valores } = ambiente(undefined, tema);
      iniciar();
      expect(toggle).not.toHaveBeenCalled();
      expect(valores.get(CHAVE_TEMA)).toBe(tema);
      expect(readTheme()).toBe(tema);
    });
  }

  it("prioriza a escrita da aba antiga mesmo com carimbo anterior", () => {
    const { valores, cookies, iniciar, toggle } = ambiente();
    gravarTema("light");
    valores.set(CHAVE_TEMA, "dark");
    expect(readTheme()).toBe("dark");
    iniciar();
    expect(toggle).toHaveBeenCalledWith("dark", true);
    expect(cookies.get(CHAVE_TEMA)).toBe("dark");
    expect(cookies.get(CHAVE_CARIMBO)).toBe(valores.get(CHAVE_CARIMBO));
    expect(readTheme()).toBe("dark");
  });

  it("respeita a aba antiga após falha de escrita com armazenamento vazio", () => {
    const { localStorage, iniciar, toggle, cookies, valores } = ambiente();
    localStorage.setItem.mockImplementationOnce(() => { throw new Error("QuotaExceededError"); });
    gravarTema("light");
    localStorage.setItem(CHAVE_TEMA, "dark");
    expect(readTheme()).toBe("dark");
    iniciar();
    expect(toggle).toHaveBeenCalledWith("dark", true);
    expect(valores.get(CHAVE_TEMA)).toBe("dark");
    expect(cookies.get(CHAVE_TEMA)).toBe("dark");
    expect(cookies.get(CHAVE_CARIMBO)).toBe(valores.get(CHAVE_CARIMBO));
  });

  it.each(["localAntigo", "localAntigo.light"])("preserva o legado sem correspondência com %s", marca => {
    const { cookies, iniciar, toggle } = ambiente("dark", "light");
    cookies.set(CHAVE_CARIMBO, "light.10." + marca);
    expect(readTheme()).toBe("dark");
    iniciar();
    expect(toggle).toHaveBeenCalledWith("dark", true);
    expect(cookies.get(CHAVE_TEMA)).toBe("dark");
  });

  it("não registra valor antigo quando a leitura falha", () => {
    const { localStorage, cookies } = ambiente();
    localStorage.getItem = () => { throw new Error("SecurityError"); };
    localStorage.setItem.mockImplementation(() => { throw new Error("SecurityError"); });
    gravarTema("light");
    expect(cookies.get(CHAVE_CARIMBO)).toMatch(/^light[.]\d+$/);
  });

  it.each(["dark", "dark.10"])("mantém cookie novo com local somente leitura %s", local => {
    const { localStorage, iniciar, toggle, cookies } = ambiente(local, "dark");
    localStorage.setItem.mockImplementation(() => { throw new Error("QuotaExceededError"); });
    gravarTema("light");
    if (local === "dark") expect(cookies.get(CHAVE_CARIMBO)).toMatch(/[.]localAntigo[.]dark$/);
    expect(readTheme()).toBe("light");
    iniciar();
    expect(toggle).not.toHaveBeenCalled();
    expect(cookies.get(CHAVE_TEMA)).toBe("light");
    expect(readTheme()).toBe("light");
  });

  it("compara numericamente e migra o formato combinado", () => {
    expect(resolverTema("dark.9", "light.10")).toBe("light");
    expect(resolverTema("dark.10", "light.9")).toBe("dark");
    expect(resolverTema("dark.x", "light.1")).toBe("light");
    expect(resolverTema("light", "dark.-1")).toBe("light");
    const { valores, cookies, iniciar } = ambiente("light.10", "dark.9");
    iniciar();
    expect(valores.get(CHAVE_TEMA)).toBe("light");
    expect(cookies.get(CHAVE_TEMA)).toBe("light");
    expect(valores.get(CHAVE_CARIMBO)).toBe("light.10");
  });

  it("ignora carimbos inválidos sem descartar a escolha legada", () => {
    const { valores, cookies, iniciar } = ambiente("light", "dark");
    valores.set(CHAVE_CARIMBO, "light.x");
    cookies.set(CHAVE_CARIMBO, "dark.-1");
    expect(readTheme()).toBe("light");
    iniciar();
    expect(cookies.get(CHAVE_TEMA)).toBe("light");
  });

  it("respeita o cookie com acesso local bloqueado", () => {
    const { localStorage, iniciar } = ambiente(undefined, "light");
    localStorage.getItem = () => { throw new Error("SecurityError"); };
    iniciar();
    expect(readTheme()).toBe("light");
  });

  it("mantém a escolha em memória se ambas as escritas falharem", () => {
    const { localStorage } = ambiente("light");
    localStorage.setItem.mockImplementation(() => { throw new Error("QuotaExceededError"); });
    vi.stubGlobal("document", { get cookie() { return ""; }, set cookie(valor: string) { void valor; } });
    gravarTema("dark");
    expect(readTheme()).toBe("dark");
  });
});
