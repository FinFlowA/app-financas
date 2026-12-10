"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { createPortal } from "react-dom";
import { trocarEspaco } from "@/app/(dashboard)/espaco-actions";

type Empresa = { id: number; nome: string; cor: string; arquivada: boolean };

const COR_PESSOAL = "var(--color-primary)";

function Ponto({ cor }: { cor: string }) {
  return <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: cor }} />;
}

/** Seletor do espaço aberto: Pessoal, as empresas e, no fim, Gerenciar empresas. */
export default function SpaceSwitcher({ atual, empresas, disponivel, compacto = false }: { atual: string; empresas: Empresa[]; disponivel: boolean; compacto?: boolean }) {
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const id = useId();
  const [aberto, setAberto] = useState(false);
  const [posicao, setPosicao] = useState({ left: 0, top: 0, width: 0 });
  const botao = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const montado = useSyncExternalStore(() => () => undefined, () => true, () => false);
  const ativas = empresas.filter((empresa) => !empresa.arquivada);
  const empresaAtual = ativas.find((empresa) => String(empresa.id) === atual);

  useEffect(() => {
    if (!aberto) return;
    const fechar = (event: PointerEvent) => {
      const alvo = event.target as Node;
      if (!botao.current?.contains(alvo) && !menu.current?.contains(alvo)) setAberto(false);
    };
    const tecla = (event: KeyboardEvent) => { if (event.key === "Escape") { setAberto(false); botao.current?.focus(); } };
    const fecharAoRolar = () => setAberto(false);
    document.addEventListener("pointerdown", fechar);
    window.addEventListener("keydown", tecla);
    window.addEventListener("resize", fecharAoRolar);
    return () => {
      document.removeEventListener("pointerdown", fechar);
      window.removeEventListener("keydown", tecla);
      window.removeEventListener("resize", fecharAoRolar);
    };
  }, [aberto]);

  if (!disponivel && ativas.length === 0) return null;

  function alternar() {
    const caixa = botao.current?.getBoundingClientRect();
    if (caixa) {
      const largura = Math.min(Math.max(caixa.width, 220), window.innerWidth - 16);
      setPosicao({ left: Math.max(8, Math.min(caixa.left, window.innerWidth - largura - 8)), top: caixa.bottom + 6, width: largura });
    }
    setAberto((valor) => !valor);
  }

  function escolher(valor: string) {
    setAberto(false);
    if (valor === atual) return;
    startTransition(() => trocarEspaco(valor));
  }

  function gerenciar() {
    setAberto(false);
    router.push("/empresas");
  }

  const item = (selecionado: boolean) =>
    `ff-focus flex min-h-10 w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-semibold transition ${
      selecionado ? "bg-primary-soft text-primary-dark" : "text-foreground hover:bg-surface-muted"
    }`;

  return (
    <div className={compacto ? "ff-space-switcher ff-space-switcher--compact" : "ff-space-switcher"}>
      {!compacto && <span id={`${id}-rotulo`} className="ff-space-switcher__label">Espaço aberto</span>}
      <button
        ref={botao}
        type="button"
        disabled={pending}
        onClick={alternar}
        aria-haspopup="menu"
        aria-expanded={aberto}
        aria-controls={`${id}-menu`}
        aria-label="Trocar entre Pessoal e empresas"
        className="ff-space-switcher__button ff-focus"
      >
        <Ponto cor={empresaAtual?.cor ?? COR_PESSOAL} />
        <span className="min-w-0 flex-1 truncate text-left">{empresaAtual?.nome ?? "Pessoal"}</span>
        <span aria-hidden="true" className={`text-primary transition ${aberto ? "rotate-180" : ""}`}>⌄</span>
      </button>
      {aberto && montado && createPortal(
        <div
          ref={menu}
          id={`${id}-menu`}
          role="menu"
          style={{ left: posicao.left, top: posicao.top, width: posicao.width }}
          className="fixed z-[140] flex max-h-[min(22rem,calc(100dvh-2rem))] flex-col overflow-y-auto rounded-2xl border border-border bg-surface p-2 shadow-[0_22px_60px_rgba(0,0,0,.3)]"
        >
          <button type="button" role="menuitemradio" aria-checked={!empresaAtual} onClick={() => escolher("pessoal")} className={item(!empresaAtual)}>
            <Ponto cor={COR_PESSOAL} />
            <span className="truncate">Pessoal</span>
          </button>
          {ativas.length > 0 && <p className="px-3 pb-1 pt-3 text-[10px] font-extrabold uppercase tracking-widest text-foreground-muted">Empresas</p>}
          {ativas.map((empresa) => {
            const selecionada = String(empresa.id) === atual;
            return (
              <button key={empresa.id} type="button" role="menuitemradio" aria-checked={selecionada} onClick={() => escolher(String(empresa.id))} className={item(selecionada)}>
                <Ponto cor={empresa.cor} />
                <span className="truncate">{empresa.nome}</span>
              </button>
            );
          })}
          <div className="my-2 border-t border-border" />
          <button type="button" role="menuitem" onClick={gerenciar} className="ff-focus flex min-h-10 w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-bold text-primary transition hover:bg-primary-soft">
            <span aria-hidden="true" className="w-2.5 text-center">{ativas.length > 0 ? "⚙" : "+"}</span>
            <span>{ativas.length > 0 ? "Gerenciar empresas" : "Adicionar empresa"}</span>
          </button>
        </div>,
        document.body,
      )}
    </div>
  );
}
