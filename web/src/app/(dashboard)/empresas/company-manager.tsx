"use client";

import { useActionState, useState, useTransition } from "react";
import { arquivarEmpresa, criarEmpresa, editarEmpresa, trocarEspaco, type EmpresaActionState } from "../espaco-actions";

type Empresa = { id: number; nome: string; cor: string; arquivada: boolean; documento: string | null };

const CORES = ["#34A164", "#286771", "#3B82F6", "#8B5CF6", "#E0663A", "#D9A21B", "#E24C6B", "#475569"];
const INICIAL: EmpresaActionState = { erro: null };
const campo = "ff-focus mt-1.5 w-full rounded-xl border border-border bg-surface-muted px-3.5 py-3 font-normal outline-none transition focus:border-primary";

function Mensagem({ state }: { state: EmpresaActionState }) {
  if (state.erro) return <p role="alert" className="mt-3 rounded-xl bg-red/10 p-3 text-sm font-semibold text-red">{state.erro}</p>;
  if (state.sucesso) return <p role="status" className="mt-3 rounded-xl bg-primary/10 p-3 text-sm font-semibold text-primary">{state.sucesso}</p>;
  return null;
}

function Campos({ empresa }: { empresa?: Empresa }) {
  const [cor, setCor] = useState(empresa?.cor ?? CORES[0]);
  return (
    <>
      <label className="text-sm font-bold text-foreground">Nome<input name="nome" required maxLength={80} defaultValue={empresa?.nome} className={campo} /></label>
      <label className="text-sm font-bold text-foreground">CNPJ ou CPF <span className="font-normal text-foreground-muted">(opcional)</span><input name="documento" maxLength={20} defaultValue={empresa?.documento ?? ""} className={campo} /></label>
      <div className="sm:col-span-2">
        <p className="text-sm font-bold text-foreground">Cor</p>
        <input type="hidden" name="cor" value={cor} />
        <div className="mt-2 flex flex-wrap gap-2.5">
          {CORES.map((opcao) => <button key={opcao} type="button" aria-label={`Usar cor ${opcao}`} aria-pressed={cor === opcao} onClick={() => setCor(opcao)} className="ff-focus h-9 w-9 rounded-full border-2 border-surface shadow-sm transition hover:scale-110" style={{ backgroundColor: opcao, outline: cor === opcao ? "2px solid var(--color-foreground)" : "none", outlineOffset: 2 }} />)}
        </div>
      </div>
    </>
  );
}

function Cartao({ empresa, aberta }: { empresa: Empresa; aberta: boolean }) {
  const [editando, setEditando] = useState(false);
  const [state, action, salvando] = useActionState(editarEmpresa, INICIAL);
  const [aviso, setAviso] = useState<EmpresaActionState>(INICIAL);
  const [pending, startTransition] = useTransition();
  return (
    <article className="ff-card relative overflow-hidden p-5 pl-6">
      <span aria-hidden="true" className="absolute inset-y-0 left-0 w-1.5" style={{ backgroundColor: empresa.cor }} />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-lg font-extrabold text-foreground">{empresa.nome}</h3>
          <p className="text-xs text-foreground-muted">{empresa.documento || "Sem documento"}{empresa.arquivada ? " · arquivada" : aberta ? " · aberta agora" : ""}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {!empresa.arquivada && !aberta && <button type="button" disabled={pending} onClick={() => startTransition(() => trocarEspaco(String(empresa.id)))} className="ff-focus rounded-ff-sm border border-primary px-3 py-2 text-xs font-bold text-primary disabled:opacity-50">Abrir</button>}
          {!empresa.arquivada && <button type="button" onClick={() => setEditando((v) => !v)} className="ff-focus rounded-ff-sm border border-border px-3 py-2 text-xs font-bold text-foreground-muted">{editando ? "Fechar" : "Editar"}</button>}
          <button type="button" disabled={pending} onClick={() => startTransition(async () => setAviso(await arquivarEmpresa(empresa.id, !empresa.arquivada)))} className={`ff-focus rounded-ff-sm border px-3 py-2 text-xs font-bold disabled:opacity-50 ${empresa.arquivada ? "border-primary text-primary" : "border-red/40 text-red"}`}>{empresa.arquivada ? "Reativar" : "Arquivar"}</button>
        </div>
      </div>
      {editando && (
        <form action={action} className="mt-4 grid gap-4 sm:grid-cols-2">
          <input type="hidden" name="empresa_id" value={empresa.id} />
          <Campos empresa={empresa} />
          <div className="sm:col-span-2"><button disabled={salvando} className="ff-focus rounded-full bg-primary px-5 py-2.5 text-sm font-bold text-white transition hover:bg-primary-dark disabled:opacity-50">{salvando ? "Salvando..." : "Salvar alterações"}</button></div>
        </form>
      )}
      <Mensagem state={state} />
      <Mensagem state={aviso} />
    </article>
  );
}

export default function CompanyManager({ empresas, atual, disponivel }: { empresas: Empresa[]; atual: string; disponivel: boolean }) {
  const [aberto, setAberto] = useState(empresas.length === 0);
  const [state, action, criando] = useActionState(criarEmpresa, INICIAL);
  const ativas = empresas.filter((empresa) => !empresa.arquivada);
  const arquivadas = empresas.filter((empresa) => empresa.arquivada);
  return (
    <div className="grid gap-6">
      {disponivel ? (
        <section className="ff-card p-5">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="text-lg font-extrabold text-foreground">Nova empresa</h2>
            <button type="button" onClick={() => setAberto((v) => !v)} aria-expanded={aberto} className="ff-focus rounded-full bg-primary px-5 py-2.5 text-sm font-extrabold text-white transition hover:bg-primary-dark">{aberto ? "Fechar cadastro" : "+ Nova empresa"}</button>
          </div>
          {aberto && (
            <form action={action} className="grid gap-4 sm:grid-cols-2">
              <Campos />
              <div className="sm:col-span-2"><button disabled={criando} className="ff-focus rounded-full bg-primary px-6 py-3 text-sm font-extrabold text-white transition hover:bg-primary-dark disabled:opacity-50">{criando ? "Criando..." : "Criar empresa"}</button></div>
            </form>
          )}
          <Mensagem state={state} />
        </section>
      ) : (
        <p className="rounded-xl border border-orange/35 bg-orange/10 px-4 py-3 text-sm leading-5 text-foreground">O controle de empresas ainda não está disponível para a sua conta.</p>
      )}
      {ativas.length > 0 && <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{ativas.map((empresa) => <Cartao key={empresa.id} empresa={empresa} aberta={String(empresa.id) === atual} />)}</div>}
      {arquivadas.length > 0 && (
        <details className="ff-card p-5">
          <summary className="cursor-pointer text-sm font-bold text-foreground">Empresas arquivadas · {arquivadas.length}</summary>
          <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{arquivadas.map((empresa) => <Cartao key={empresa.id} empresa={empresa} aberta={false} />)}</div>
        </details>
      )}
    </div>
  );
}
