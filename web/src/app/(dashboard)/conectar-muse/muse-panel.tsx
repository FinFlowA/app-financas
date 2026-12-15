"use client";

import { useMemo, useState, type FormEvent } from "react";
import { isMfaPending, totpErrorMessage, verifyTotpCode } from "@/lib/auth/mfa";
import { mensagemErroMuse, MUSE_PASSOS, MUSE_PERMISSOES, textoDeConexao, type MuseConexao, type MusePermissao } from "@/lib/muse-conexao";
import { createClient } from "@/lib/supabase/client";

const INPUT = "mt-2 w-full rounded-ff-sm border border-border bg-surface-muted/70 px-3.5 py-3 text-foreground outline-none";

function dataHora(valor: string) {
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" }).format(new Date(valor));
}

export default function MusePanel({ email, exigeCodigo, conexoesIniciais, supabaseUrl }: {
  email: string;
  exigeCodigo: boolean;
  conexoesIniciais: MuseConexao[] | null;
  supabaseUrl: string;
}) {
  const supabase = useMemo(() => createClient(), []);
  const [conexoes, setConexoes] = useState(conexoesIniciais);
  const [permissao, setPermissao] = useState<MusePermissao>("leitura");
  // A chave fica só na memória desta tela.
  const [gerado, setGerado] = useState<{ texto: string; chave: string } | null>(null);
  const [copiado, setCopiado] = useState<"texto" | "chave" | null>(null);
  const [confirmando, setConfirmando] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  async function conectar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formulario = event.currentTarget;
    const campos = new FormData(formulario);
    setOcupado(true);
    setErro(null);
    try {
      const { error: erroSenha } = await supabase.auth.signInWithPassword({ email, password: String(campos.get("senha") ?? "") });
      if (erroSenha) {
        setErro(erroSenha.code === "over_request_rate_limit" ? "Muitas tentativas. Aguarde alguns minutos." : "A senha não confere. Nada foi conectado.");
        return;
      }
      const { data: { user } } = await supabase.auth.getUser();
      if (await isMfaPending(supabase, user)) {
        const resultado = await verifyTotpCode(supabase, String(campos.get("codigo") ?? ""));
        if (resultado !== "ok") {
          setErro(`${totpErrorMessage(resultado)} Nada foi conectado.`);
          return;
        }
      }
      const { data, error } = await supabase.rpc("criar_conexao_muse", { p_permissao: permissao });
      if (error || !data) {
        setErro(mensagemErroMuse(error?.message));
        return;
      }
      const { token, ...conexao } = data as MuseConexao & { token: string };
      formulario.reset();
      setConexoes((atuais) => [conexao, ...(atuais ?? [])]);
      setCopiado(null);
      setGerado({ texto: textoDeConexao(supabaseUrl, permissao), chave: token });
    } finally {
      setOcupado(false);
    }
  }

  async function copiar(qual: "texto" | "chave") {
    if (!gerado) return;
    try {
      await navigator.clipboard.writeText(gerado[qual]);
      setCopiado(qual);
    } catch {
      setErro("Não foi possível copiar. Selecione o conteúdo e copie manualmente.");
    }
  }

  async function desconectar(id: string) {
    setOcupado(true);
    setErro(null);
    const { error } = await supabase.rpc("desconectar_muse", { p_id: id });
    if (error) setErro(mensagemErroMuse(error.message));
    else {
      setConexoes((atuais) => (atuais ?? []).filter((item) => item.id !== id));
      setGerado(null);
    }
    setConfirmando(null);
    setOcupado(false);
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <section className="ff-page-hero px-5 py-5 sm:px-7 sm:py-6">
        <div>
          <h1 className="text-3xl font-black tracking-tight">Conectar o Muse</h1>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-white/80">O Muse é um assistente pessoal. Conectado, ele responde sobre suas finanças e, se você permitir, faz lançamentos por você.</p>
        </div>
      </section>

      {erro && <p role="alert" className="rounded-ff-sm border border-red/30 bg-red/10 p-3.5 text-sm font-semibold text-red">{erro}</p>}

      <section className="ff-card p-5 sm:p-6">
        <h2 className="text-lg font-extrabold text-foreground">Passo a passo</h2>
        <ol className="mt-4 space-y-3">
          {MUSE_PASSOS.map((passo, indice) => (
            <li key={passo} className="flex gap-3 text-sm leading-6 text-foreground">
              <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-primary-soft text-xs font-extrabold text-primary-dark" aria-hidden="true">{indice + 1}</span>
              <span>{passo}</span>
            </li>
          ))}
        </ol>
      </section>

      {gerado ? (
        <section className="ff-card border-primary/40 p-5 sm:p-6" aria-live="polite">
          <h2 className="text-lg font-extrabold text-foreground">1. Cole este texto na conversa com o Muse</h2>
          <p className="mt-1 text-sm leading-6 text-foreground-muted">O texto não contém a chave. Depois de ler, o Muse abre um campo seguro para ela.</p>
          <textarea readOnly value={gerado.texto} rows={14} aria-label="Texto de conexão" onFocus={(event) => event.currentTarget.select()} className={`${INPUT} resize-y font-mono text-xs leading-5`} />
          <button type="button" onClick={() => copiar("texto")} className="ff-focus mt-4 rounded-ff-sm bg-primary px-5 py-3 text-sm font-extrabold text-white hover:bg-primary/90">{copiado === "texto" ? "Texto copiado" : "Copiar texto"}</button>

          <h2 className="mt-7 text-lg font-extrabold text-foreground">2. Cole a chave no campo seguro do Muse</h2>
          <p className="mt-1 text-sm leading-6 text-foreground-muted">Use só o campo “Chave da API” que o Muse abrir. Não envie na conversa: o Muse recusa chaves que passaram pelo chat. Ela não aparece de novo.</p>
          <input readOnly value={gerado.chave} aria-label="Chave da API" onFocus={(event) => event.currentTarget.select()} className={`${INPUT} font-mono text-xs`} />
          <div className="mt-4 flex flex-wrap gap-3">
            <button type="button" onClick={() => copiar("chave")} className="ff-focus rounded-ff-sm bg-primary px-5 py-3 text-sm font-extrabold text-white hover:bg-primary/90">{copiado === "chave" ? "Chave copiada" : "Copiar chave"}</button>
            <button type="button" onClick={() => setGerado(null)} className="ff-focus rounded-ff-sm border border-border bg-surface px-5 py-3 text-sm font-bold text-foreground">Já conectei o Muse</button>
          </div>
        </section>
      ) : (
        <section className="ff-card p-5 sm:p-6">
          <h2 className="text-lg font-extrabold text-foreground">Nova conexão</h2>
          <form onSubmit={conectar} className="mt-4">
            <fieldset>
              <legend className="text-sm font-bold text-foreground">O que o Muse pode fazer</legend>
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                {MUSE_PERMISSOES.map((opcao) => (
                  <label key={opcao.valor} className={`flex cursor-pointer gap-3 rounded-ff-md border p-4 ${permissao === opcao.valor ? "border-primary bg-primary-soft/50" : "border-border bg-surface-muted"}`}>
                    <input type="radio" name="permissao" value={opcao.valor} checked={permissao === opcao.valor} onChange={() => setPermissao(opcao.valor)} className="mt-1 accent-primary" />
                    <span>
                      <span className="block text-sm font-extrabold text-foreground">{opcao.titulo}</span>
                      <span className="mt-1 block text-xs leading-5 text-foreground-muted">{opcao.descricao}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="mt-5 block text-sm font-bold text-foreground">Senha do FinFlow
              <input type="password" name="senha" required maxLength={128} autoComplete="current-password" className={INPUT} />
            </label>
            {exigeCodigo && (
              <label className="mt-4 block text-sm font-bold text-foreground">Código do app autenticador
                <input type="text" name="codigo" inputMode="numeric" autoComplete="one-time-code" required maxLength={7} className={`${INPUT} text-center tracking-[.35em]`} />
              </label>
            )}
            <button disabled={ocupado} className="ff-focus mt-4 rounded-ff-sm bg-primary px-5 py-3 text-sm font-extrabold text-white hover:bg-primary/90 disabled:opacity-60">{ocupado ? "Conectando..." : "Gerar texto e chave"}</button>
          </form>
        </section>
      )}

      <section className="ff-card p-5 sm:p-6">
        <h2 className="text-lg font-extrabold text-foreground">Conexões ativas</h2>
        {conexoes === null ? (
          <p className="mt-3 text-sm text-foreground-muted">Não foi possível carregar suas conexões. Atualize a página.</p>
        ) : conexoes.length === 0 ? (
          <p className="mt-3 text-sm text-foreground-muted">Nenhuma conexão. Gere o texto acima para conectar.</p>
        ) : (
          <ul className="mt-4 space-y-3">
            {conexoes.map((conexao) => (
              <li key={conexao.id} className="flex flex-wrap items-center justify-between gap-3 rounded-ff-md border border-border bg-surface-muted p-4">
                <div>
                  <p className="text-sm font-extrabold text-foreground">{conexao.permissao === "completa" ? "Consultar e alterar" : "Só consultar"}</p>
                  <p className="mt-1 text-xs leading-5 text-foreground-muted">Chave com final {conexao.final_do_token}, criado em {dataHora(conexao.criada_em)}. {conexao.ultimo_uso_em ? `Último uso em ${dataHora(conexao.ultimo_uso_em)}.` : "Ainda não foi usado."}</p>
                </div>
                {confirmando === conexao.id ? (
                  <div className="flex gap-2">
                    <button type="button" disabled={ocupado} onClick={() => desconectar(conexao.id)} className="ff-focus rounded-ff-sm bg-red px-4 py-2 text-sm font-bold text-white">Desconectar agora</button>
                    <button type="button" onClick={() => setConfirmando(null)} className="ff-focus rounded-ff-sm border border-border bg-surface px-4 py-2 text-sm font-bold text-foreground">Manter</button>
                  </div>
                ) : (
                  <button type="button" onClick={() => setConfirmando(conexao.id)} className="ff-focus rounded-ff-sm border border-red/30 px-4 py-2 text-sm font-bold text-red">Desconectar</button>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="mt-4 text-xs leading-5 text-foreground-muted">A chave funciona como uma senha da sua conta e não pede a verificação em duas etapas. Se achar que alguém a viu, desconecte e gere outra.</p>
      </section>
    </div>
  );
}
