"use server";

import { revalidatePath } from "next/cache";
import { espacoAtual } from "@/lib/espaco-servidor";
import type { Contato, TipoContato } from "@/lib/contatos";
import { createClient } from "@/lib/supabase/server";

export type ContatoActionState = { erro: string | null; sucesso?: string };

const TIPOS: TipoContato[] = ["cliente", "fornecedor", "ambos"];
const CAMPOS = "id, empresa_id, tipo, nome, documento, email, telefone, observacao, arquivado";

/** Contatos da empresa aberta. No Pessoal, a lista vem vazia e `empresa` é falso. */
export async function listarContatosDoEspaco(): Promise<{ empresa: boolean; contatos: Contato[] }> {
  const { espaco } = await espacoAtual();
  if (espaco.empresaId === null) return { empresa: false, contatos: [] };
  const supabase = await createClient();
  const { data, error } = await supabase.from("contatos").select(CAMPOS).eq("empresa_id", espaco.empresaId).order("nome");
  return { empresa: true, contatos: error ? [] : ((data ?? []) as Contato[]) };
}

function refresh() {
  revalidatePath("/contatos");
  revalidatePath("/transacoes");
  revalidatePath("/cartoes", "layout");
}

function lerCampos(formData: FormData) {
  const texto = (nome: string) => String(formData.get(nome) ?? "").trim();
  const campos = {
    tipo: texto("tipo") as TipoContato,
    nome: texto("nome"),
    documento: texto("documento") || null,
    email: texto("email") || null,
    telefone: texto("telefone") || null,
    observacao: texto("observacao") || null,
  };
  if (!TIPOS.includes(campos.tipo)) return { erro: "Escolha se é cliente, fornecedor ou os dois." };
  if (!campos.nome || campos.nome.length > 100) return { erro: "Informe um nome de até 100 caracteres." };
  if ((campos.documento?.length ?? 0) > 20) return { erro: "O CNPJ ou CPF pode ter até 20 caracteres." };
  if ((campos.email?.length ?? 0) > 120) return { erro: "O e-mail pode ter até 120 caracteres." };
  if ((campos.telefone?.length ?? 0) > 30) return { erro: "O telefone pode ter até 30 caracteres." };
  if ((campos.observacao?.length ?? 0) > 300) return { erro: "A observação pode ter até 300 caracteres." };
  return { campos };
}

export async function criarContato(_: ContatoActionState, formData: FormData): Promise<ContatoActionState> {
  const { espaco } = await espacoAtual();
  if (espaco.empresaId === null) return { erro: "Abra uma empresa para cadastrar clientes e fornecedores." };
  const lido = lerCampos(formData);
  if ("erro" in lido) return { erro: lido.erro ?? null };
  const supabase = await createClient();
  const { error } = await supabase.from("contatos").insert({ ...lido.campos, empresa_id: espaco.empresaId });
  if (error) return { erro: "Não foi possível cadastrar agora." };
  refresh();
  return { erro: null, sucesso: `${lido.campos.nome} cadastrado.` };
}

export async function editarContato(_: ContatoActionState, formData: FormData): Promise<ContatoActionState> {
  const id = Number(formData.get("contato_id"));
  if (!Number.isSafeInteger(id) || id <= 0) return { erro: "Contato inválido." };
  const lido = lerCampos(formData);
  if ("erro" in lido) return { erro: lido.erro ?? null };
  const supabase = await createClient();
  // Um contato com despesas não pode virar "só cliente" (e vice-versa).
  if (lido.campos.tipo !== "ambos") {
    const outroTipo = lido.campos.tipo === "cliente" ? "despesa" : "receita";
    const { count, error: erroContagem } = await supabase.from("transacoes").select("id", { count: "exact", head: true }).eq("contato_id", id).eq("tipo", outroTipo);
    if (erroContagem) return { erro: "Não foi possível conferir os lançamentos agora." };
    let compras = 0;
    if (outroTipo === "despesa") {
      const { count: contagemCompras, error: erroCompras } = await supabase.from("fatura_itens").select("id", { count: "exact", head: true }).eq("contato_id", id);
      if (erroCompras) return { erro: "Não foi possível conferir as compras no cartão agora." };
      compras = contagemCompras ?? 0;
    }
    if ((count ?? 0) + compras > 0) return { erro: `Este contato já tem ${outroTipo === "despesa" ? "despesas" : "receitas"}. Escolha "Cliente e fornecedor".` };
  }
  const { error } = await supabase.from("contatos").update(lido.campos).eq("id", id);
  if (error) return { erro: "Não foi possível salvar agora." };
  refresh();
  return { erro: null, sucesso: "Contato atualizado." };
}

export async function arquivarContato(id: number, arquivar: boolean): Promise<ContatoActionState> {
  if (!Number.isSafeInteger(id) || id <= 0) return { erro: "Contato inválido." };
  const supabase = await createClient();
  const { error } = await supabase.from("contatos").update({ arquivado: arquivar }).eq("id", id);
  if (error) return { erro: "Não foi possível salvar agora." };
  refresh();
  return { erro: null, sucesso: arquivar ? "Contato arquivado. Os lançamentos continuam com ele." : "Contato reativado." };
}

/** Só exclui contato sem lançamentos; com lançamentos, a tela oferece arquivar. */
export async function excluirContato(id: number): Promise<ContatoActionState> {
  if (!Number.isSafeInteger(id) || id <= 0) return { erro: "Contato inválido." };
  const supabase = await createClient();
  const [{ count, error: erroContagem }, { count: compras, error: erroCompras }] = await Promise.all([
    supabase.from("transacoes").select("id", { count: "exact", head: true }).eq("contato_id", id),
    supabase.from("fatura_itens").select("id", { count: "exact", head: true }).eq("contato_id", id),
  ]);
  if (erroContagem || erroCompras) return { erro: "Não foi possível conferir os lançamentos agora." };
  if ((count ?? 0) + (compras ?? 0) > 0) return { erro: "Este contato tem lançamentos. Arquive-o para tirá-lo das listas sem perder o histórico." };
  const { error } = await supabase.from("contatos").delete().eq("id", id);
  if (error) return { erro: "Não foi possível excluir agora." };
  refresh();
  return { erro: null, sucesso: "Contato excluído." };
}
