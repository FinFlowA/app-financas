"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { trocarEspaco } from "@/app/(dashboard)/espaco-actions";

type Empresa = { id: number; nome: string; cor: string; arquivada: boolean };

const GERENCIAR = "__gerenciar";

/** Seletor do espaço aberto: Pessoal, as empresas e, no fim, Gerenciar empresas. */
export default function SpaceSwitcher({ atual, empresas, disponivel, compacto = false }: { atual: string; empresas: Empresa[]; disponivel: boolean; compacto?: boolean }) {
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const ativas = empresas.filter((empresa) => !empresa.arquivada);
  if (!disponivel && ativas.length === 0) return null;
  const cor = ativas.find((empresa) => String(empresa.id) === atual)?.cor ?? "var(--color-primary)";
  return (
    <div className={compacto ? "ff-space-switcher ff-space-switcher--compact" : "ff-space-switcher"}>
      <label className="ff-space-switcher__label">
        <span>{compacto ? "Espaço" : "Espaço aberto"}</span>
        <span className="ff-space-switcher__field">
          <span aria-hidden="true" className="ff-space-switcher__dot" style={{ backgroundColor: cor }} />
          <select
            value={atual}
            disabled={pending}
            onChange={(event) => {
              const valor = event.target.value;
              if (valor === GERENCIAR) { router.push("/empresas"); return; }
              startTransition(() => trocarEspaco(valor));
            }}
            className="ff-focus"
            aria-label="Trocar entre Pessoal e empresas"
          >
            <option value="pessoal">Pessoal</option>
            {ativas.length > 0 && <optgroup label="Empresas">
              {ativas.map((empresa) => <option key={empresa.id} value={String(empresa.id)}>{empresa.nome}</option>)}
            </optgroup>}
            <option value={GERENCIAR}>{ativas.length > 0 ? "Gerenciar empresas…" : "Adicionar empresa…"}</option>
          </select>
        </span>
      </label>
    </div>
  );
}
