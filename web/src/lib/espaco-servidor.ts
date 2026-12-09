import "server-only";

import { cookies } from "next/headers";
import { cache } from "react";
import { ESPACO_PESSOAL, lerValorEspaco, type Espaco } from "@/lib/espacos";
import { createClient } from "@/lib/supabase/server";

/** Cookie com o espaço aberto no site: "pessoal" ou o id da empresa. */
export const COOKIE_ESPACO = "finflow_espaco";

export type EmpresaResumo = { id: number; nome: string; cor: string; arquivada: boolean; documento: string | null };

/**
 * Espaço aberto (uma vez por requisição). Empresa que não existe, é de outra
 * pessoa ou está arquivada volta para o Pessoal. Antes da migration das
 * empresas, tudo continua no Pessoal.
 */
export const espacoAtual = cache(async (): Promise<{ espaco: Espaco; empresas: EmpresaResumo[]; disponivel: boolean }> => {
  const supabase = await createClient();
  const valor = (await cookies()).get(COOKIE_ESPACO)?.value;
  const [disponivel, empresas] = await Promise.all([
    supabase.rpc("empresas_disponiveis"),
    supabase.from("empresas").select("id, nome, cor, arquivada, documento").order("nome"),
  ]);
  const lista = empresas.error ? [] : ((empresas.data ?? []) as EmpresaResumo[]);
  let espaco = lerValorEspaco(valor);
  if (espaco.empresaId !== null && !lista.some((empresa) => empresa.id === espaco.empresaId && !empresa.arquivada)) {
    espaco = ESPACO_PESSOAL;
  }
  return { espaco, empresas: lista, disponivel: !disponivel.error && disponivel.data === true };
});

/** Restringe uma consulta de contas, categorias, cartões ou objetivos ao espaço. */
export function noEspacoDaConsulta<Q extends { filter(column: string, operator: string, value: unknown): Q }>(
  consulta: Q,
  espaco: Espaco,
): Q {
  return espaco.empresaId === null
    ? consulta.filter("empresa_id", "is", null)
    : consulta.filter("empresa_id", "eq", espaco.empresaId);
}

export type TipoRecursoDoEspaco = "conta" | "categoria" | "cartao" | "objetivo";

/**
 * Depois de criar uma conta, categoria, cartão ou objetivo, leva o recurso
 * para a empresa aberta. No Pessoal não faz nada. Devolve a mensagem de erro,
 * ou null quando deu certo.
 */
export async function levarParaEspacoAtual(tipo: TipoRecursoDoEspaco, resultado: unknown): Promise<string | null> {
  const { espaco } = await espacoAtual();
  if (espaco.empresaId === null) return null;
  const bruto = resultado && typeof resultado === "object" ? (resultado as Record<string, unknown>).result : null;
  const id = bruto && typeof bruto === "object" ? Number((bruto as Record<string, unknown>).id) : NaN;
  if (!Number.isSafeInteger(id) || id <= 0) return "Foi criado no Pessoal, porque não foi possível identificá-lo para levar à empresa.";
  const supabase = await createClient();
  const { error } = await supabase.rpc("definir_espaco_do_recurso", { p_tipo: tipo, p_id: id, p_empresa_id: espaco.empresaId });
  return error ? "Foi criado no Pessoal, porque não foi possível levá-lo à empresa agora." : null;
}

/** Recurso compartilhado com parceiro é sempre do Pessoal. */
export async function compartilharNoEspacoAtual(): Promise<string | null> {
  const { espaco } = await espacoAtual();
  return espaco.empresaId === null ? null : "Contas e objetivos de empresa não podem ser compartilhados com o parceiro.";
}

/** Ids de todos os cartões do espaço (ativos e arquivados), uma vez por requisição. */
export const cartoesDoEspaco = cache(async (): Promise<{ id: number }[]> => {
  const [{ espaco }, supabase] = await Promise.all([espacoAtual(), createClient()]);
  const { data, error } = await noEspacoDaConsulta(supabase.from("cartoes").select("id"), espaco);
  if (error) throw new Error("Não foi possível carregar seus cartões agora.");
  return (data ?? []) as { id: number }[];
});
