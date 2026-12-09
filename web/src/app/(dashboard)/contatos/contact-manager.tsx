"use client";

import { useActionState, useMemo, useState, useTransition } from "react";
import { ROTULO_TIPO_CONTATO, type Contato, type TipoContato, type TotaisContato } from "@/lib/contatos";
import { formatarReais } from "@/lib/format";
import { arquivarContato, criarContato, editarContato, excluirContato, type ContatoActionState } from "./actions";

const INICIAL: ContatoActionState = { erro: null };
const CAMPO = "ff-focus mt-1.5 w-full rounded-xl border border-border bg-surface-muted px-3.5 py-3 font-normal outline-none transition focus:border-primary";
type Filtro = "todos" | TipoContato;

function Mensagem({ state }: { state: ContatoActionState }) {
  if (state.erro) return <p role="alert" className="mt-3 rounded-xl bg-red/10 p-3 text-sm font-semibold text-red">{state.erro}</p>;
  if (state.sucesso) return <p role="status" className="mt-3 rounded-xl bg-primary/10 p-3 text-sm font-semibold text-primary">{state.sucesso}</p>;
  return null;
}

function Campos({ contato }: { contato?: Contato }) {
  const [tipo, setTipo] = useState<TipoContato>(contato?.tipo ?? "cliente");
  return (
    <>
      <fieldset className="sm:col-span-2">
        <legend className="mb-2 text-sm font-bold text-foreground">É</legend>
        <input type="hidden" name="tipo" value={tipo} />
        <div className="grid grid-cols-3 gap-2 rounded-2xl bg-surface-muted/65 p-1.5">
          {(["cliente", "fornecedor", "ambos"] as const).map((valor) => (
            <button key={valor} type="button" aria-pressed={tipo === valor} onClick={() => setTipo(valor)} className={`ff-focus rounded-xl border px-2 py-2.5 text-xs font-extrabold transition sm:text-sm ${tipo === valor ? "border-primary bg-primary text-white shadow-sm" : "border-transparent text-foreground-muted hover:bg-surface"}`}>
              {valor === "ambos" ? "Os dois" : ROTULO_TIPO_CONTATO[valor]}
            </button>
          ))}
        </div>
      </fieldset>
      <label className="text-sm font-bold text-foreground sm:col-span-2">Nome<input name="nome" required maxLength={100} defaultValue={contato?.nome} className={CAMPO} /></label>
      <label className="text-sm font-bold text-foreground">CNPJ ou CPF <span className="font-normal text-foreground-muted">(opcional)</span><input name="documento" maxLength={20} defaultValue={contato?.documento ?? ""} className={CAMPO} /></label>
      <label className="text-sm font-bold text-foreground">Telefone <span className="font-normal text-foreground-muted">(opcional)</span><input name="telefone" type="tel" maxLength={30} defaultValue={contato?.telefone ?? ""} className={CAMPO} /></label>
      <label className="text-sm font-bold text-foreground sm:col-span-2">E-mail <span className="font-normal text-foreground-muted">(opcional)</span><input name="email" type="email" maxLength={120} defaultValue={contato?.email ?? ""} className={CAMPO} /></label>
      <label className="text-sm font-bold text-foreground sm:col-span-2">Observação <span className="font-normal text-foreground-muted">(opcional)</span><textarea name="observacao" maxLength={300} rows={2} defaultValue={contato?.observacao ?? ""} className={CAMPO} /></label>
    </>
  );
}

function Cartao({ contato, totais }: { contato: Contato; totais?: TotaisContato }) {
  const [editando, setEditando] = useState(false);
  const [state, action, salvando] = useActionState(editarContato, INICIAL);
  const [aviso, setAviso] = useState<ContatoActionState>(INICIAL);
  const [pending, startTransition] = useTransition();
  const temLancamentos = (totais?.lancamentos ?? 0) > 0;
  const mostraReceitas = contato.tipo !== "fornecedor";
  const mostraDespesas = contato.tipo !== "cliente";
  return (
    <article className="ff-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-lg font-extrabold text-foreground">{contato.nome}</h3>
          <p className="text-xs text-foreground-muted">{ROTULO_TIPO_CONTATO[contato.tipo]}{contato.documento ? ` · ${contato.documento}` : ""}{contato.arquivado ? " · arquivado" : ""}</p>
          {(contato.telefone || contato.email) && <p className="mt-1 text-xs text-foreground-muted">{[contato.telefone, contato.email].filter(Boolean).join(" · ")}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {!contato.arquivado && <button type="button" onClick={() => setEditando((v) => !v)} className="ff-focus rounded-ff-sm border border-border px-3 py-2 text-xs font-bold text-foreground-muted">{editando ? "Fechar" : "Editar"}</button>}
          <button type="button" disabled={pending} onClick={() => startTransition(async () => setAviso(await arquivarContato(contato.id, !contato.arquivado)))} className="ff-focus rounded-ff-sm border border-border px-3 py-2 text-xs font-bold text-foreground-muted disabled:opacity-50">{contato.arquivado ? "Reativar" : "Arquivar"}</button>
          {!temLancamentos && <button type="button" disabled={pending} onClick={() => { if (window.confirm(`Excluir ${contato.nome}?`)) startTransition(async () => setAviso(await excluirContato(contato.id))); }} className="ff-focus rounded-ff-sm border border-red/40 px-3 py-2 text-xs font-bold text-red disabled:opacity-50">Excluir</button>}
        </div>
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
        {mostraReceitas && <div><dt className="text-xs text-foreground-muted">Recebido</dt><dd className="font-extrabold text-primary">{formatarReais(totais?.recebido ?? 0)}</dd></div>}
        {mostraReceitas && <div><dt className="text-xs text-foreground-muted">A receber</dt><dd className="font-bold text-foreground">{formatarReais(totais?.aReceber ?? 0)}</dd></div>}
        {mostraDespesas && <div><dt className="text-xs text-foreground-muted">Pago</dt><dd className="font-extrabold text-red">{formatarReais(totais?.pago ?? 0)}</dd></div>}
        {mostraDespesas && <div><dt className="text-xs text-foreground-muted">A pagar</dt><dd className="font-bold text-foreground">{formatarReais(totais?.aPagar ?? 0)}</dd></div>}
      </dl>
      <p className="mt-2 text-xs text-foreground-muted">{totais?.lancamentos ?? 0} lançamento(s)</p>
      {editando && (
        <form action={action} className="mt-4 grid gap-4 sm:grid-cols-2">
          <input type="hidden" name="contato_id" value={contato.id} />
          <Campos contato={contato} />
          <div className="sm:col-span-2"><button disabled={salvando} className="ff-focus rounded-full bg-primary px-5 py-2.5 text-sm font-bold text-white transition hover:bg-primary-dark disabled:opacity-50">{salvando ? "Salvando..." : "Salvar alterações"}</button></div>
        </form>
      )}
      <Mensagem state={state} />
      <Mensagem state={aviso} />
    </article>
  );
}

export default function ContactManager({ contatos, totais }: { contatos: Contato[]; totais: Record<number, TotaisContato> }) {
  const [aberto, setAberto] = useState(contatos.length === 0);
  const [filtro, setFiltro] = useState<Filtro>("todos");
  const [busca, setBusca] = useState("");
  const [state, action, criando] = useActionState(criarContato, INICIAL);
  const visiveis = useMemo(() => {
    const termo = busca.trim().toLocaleLowerCase("pt-BR");
    return contatos.filter((contato) => (filtro === "todos" || contato.tipo === filtro || contato.tipo === "ambos")
      && (!termo || contato.nome.toLocaleLowerCase("pt-BR").includes(termo) || (contato.documento ?? "").includes(termo)));
  }, [busca, contatos, filtro]);
  const ativos = visiveis.filter((contato) => !contato.arquivado);
  const arquivados = visiveis.filter((contato) => contato.arquivado);

  return (
    <div className="grid gap-6">
      <section className="ff-card p-5">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-lg font-extrabold text-foreground">Novo cadastro</h2>
          <button type="button" onClick={() => setAberto((v) => !v)} aria-expanded={aberto} className="ff-focus rounded-full bg-primary px-5 py-2.5 text-sm font-extrabold text-white transition hover:bg-primary-dark">{aberto ? "Fechar cadastro" : "+ Novo cliente ou fornecedor"}</button>
        </div>
        {aberto && (
          <form action={action} className="grid gap-4 sm:grid-cols-2">
            <Campos />
            <div className="sm:col-span-2"><button disabled={criando} className="ff-focus rounded-full bg-primary px-6 py-3 text-sm font-extrabold text-white transition hover:bg-primary-dark disabled:opacity-50">{criando ? "Salvando..." : "Cadastrar"}</button></div>
          </form>
        )}
        <Mensagem state={state} />
      </section>

      {contatos.length > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex flex-wrap gap-2">
            {(["todos", "cliente", "fornecedor"] as const).map((valor) => (
              <button key={valor} type="button" aria-pressed={filtro === valor} onClick={() => setFiltro(valor)} className={`ff-focus rounded-full border px-4 py-2 text-xs font-bold ${filtro === valor ? "border-primary bg-primary-soft text-primary-dark" : "border-border text-foreground-muted"}`}>
                {valor === "todos" ? "Todos" : valor === "cliente" ? "Clientes" : "Fornecedores"}
              </button>
            ))}
          </div>
          <input value={busca} onChange={(event) => setBusca(event.target.value)} placeholder="Buscar por nome ou documento" aria-label="Buscar contato" className="ff-focus min-w-[14rem] flex-1 rounded-xl border border-border bg-surface-muted px-3.5 py-2.5 text-sm outline-none focus:border-primary" />
        </div>
      )}

      {ativos.length > 0 && <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{ativos.map((contato) => <Cartao key={contato.id} contato={contato} totais={totais[contato.id]} />)}</div>}
      {contatos.length > 0 && ativos.length === 0 && arquivados.length === 0 && <p className="text-sm text-foreground-muted">Nenhum contato encontrado.</p>}
      {arquivados.length > 0 && (
        <details className="ff-card p-5">
          <summary className="cursor-pointer text-sm font-bold text-foreground">Arquivados · {arquivados.length}</summary>
          <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{arquivados.map((contato) => <Cartao key={contato.id} contato={contato} totais={totais[contato.id]} />)}</div>
        </details>
      )}
    </div>
  );
}
