"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { COOKIE_ESPACO } from "@/lib/espaco-servidor";
import { lerValorEspaco, valorDoEspaco } from "@/lib/espacos";
import { createClient } from "@/lib/supabase/server";

export type EmpresaActionState = { erro: string | null; sucesso?: string };

const CORES = /^#[0-9A-Fa-f]{6}$/;

async function gravarEspaco(valor: string) {
  (await cookies()).set(COOKIE_ESPACO, valor, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
  });
}

/** Troca o espaço aberto (Pessoal ou uma empresa). A validação final fica em espacoAtual(). */
export async function trocarEspaco(valor: string): Promise<void> {
  await gravarEspaco(valorDoEspaco(lerValorEspaco(valor)));
  revalidatePath("/", "layout");
}

function traduzir(message: string | undefined): string {
  if (message?.includes("FINFLOW_EMPRESAS_NAO_LIBERADAS")) return "O controle de empresas ainda não está liberado para a sua conta.";
  if (message?.includes("FINFLOW_EMPRESAS_LIMITE")) return "Você chegou ao limite de empresas.";
  return "Não foi possível salvar a empresa agora.";
}

function lerCampos(formData: FormData): { erro: string } | { nome: string; documento: string | null; cor: string } {
  const nome = String(formData.get("nome") ?? "").trim();
  const documento = String(formData.get("documento") ?? "").trim();
  const cor = String(formData.get("cor") ?? "#34A164");
  if (!nome || nome.length > 80) return { erro: "Informe um nome de até 80 caracteres." };
  if (documento.length > 20) return { erro: "O CNPJ ou CPF pode ter até 20 caracteres." };
  if (!CORES.test(cor)) return { erro: "Escolha uma cor disponível." };
  return { nome, documento: documento || null, cor };
}

export async function criarEmpresa(_: EmpresaActionState, formData: FormData): Promise<EmpresaActionState> {
  const campos = lerCampos(formData);
  if ("erro" in campos) return { erro: campos.erro };
  const supabase = await createClient();
  const { data, error } = await supabase.from("empresas").insert(campos).select("id").single();
  if (error || !data) return { erro: traduzir(error?.message) };
  await gravarEspaco(String(data.id));
  revalidatePath("/", "layout");
  return { erro: null, sucesso: `${campos.nome} criada. Ela já está aberta: as contas, categorias e cartões que você criar agora ficam nela.` };
}

export async function editarEmpresa(_: EmpresaActionState, formData: FormData): Promise<EmpresaActionState> {
  const id = Number(formData.get("empresa_id"));
  const campos = lerCampos(formData);
  if (!Number.isSafeInteger(id) || id <= 0) return { erro: "Empresa inválida." };
  if ("erro" in campos) return { erro: campos.erro };
  const supabase = await createClient();
  const { error } = await supabase.from("empresas").update(campos).eq("id", id);
  if (error) return { erro: traduzir(error.message) };
  revalidatePath("/", "layout");
  return { erro: null, sucesso: "Empresa atualizada." };
}

export async function arquivarEmpresa(id: number, arquivar: boolean): Promise<EmpresaActionState> {
  if (!Number.isSafeInteger(id) || id <= 0) return { erro: "Empresa inválida." };
  const supabase = await createClient();
  const { error } = await supabase.from("empresas").update({ arquivada: arquivar }).eq("id", id);
  if (error) return { erro: traduzir(error.message) };
  if (arquivar && (await cookies()).get(COOKIE_ESPACO)?.value === String(id)) await gravarEspaco("pessoal");
  revalidatePath("/", "layout");
  return { erro: null, sucesso: arquivar ? "Empresa arquivada. Os dados dela continuam guardados." : "Empresa reativada." };
}
