import AsyncStorage from "@react-native-async-storage/async-storage";
import { useSyncExternalStore } from "react";
import { IS_LOCAL_DEMO, supabase } from "./supabase";
import { ESPACO_PESSOAL, filtroLancamentosDoEspaco, lerValorEspaco, valorDoEspaco, type Espaco } from "../web/src/lib/espacos";
import { filtroTransacoesVisiveis } from "../web/src/lib/transacoes-visiveis";

/**
 * Espaço aberto no app (Pessoal ou uma empresa), o mesmo conceito do site
 * (web/src/lib/espaco-servidor.ts). Fica salvo por usuário no aparelho.
 */
export type EmpresaApp = { id: number; nome: string; cor: string; arquivada: boolean; documento: string | null };

type Estado = { espaco: Espaco; empresas: EmpresaApp[]; disponivel: boolean };

let estado: Estado = { espaco: ESPACO_PESSOAL, empresas: [], disponivel: false };
const ouvintes = new Set<() => void>();

function publicar(novo: Estado) {
  estado = novo;
  ouvintes.forEach((ouvinte) => ouvinte());
}

const chave = (userId: string) => `finflow:espaco:${userId}`;

/** Lê o espaço salvo e confere as empresas no banco. Empresa sumida ou arquivada volta ao Pessoal. */
export async function carregarEspaco(userId: string): Promise<void> {
  if (IS_LOCAL_DEMO) return;
  const [salvo, empresas, disponivel] = await Promise.all([
    AsyncStorage.getItem(chave(userId)).catch(() => null),
    supabase.from("empresas").select("id, nome, cor, arquivada, documento").order("nome"),
    supabase.rpc("empresas_disponiveis"),
  ]);
  const lista = empresas.error ? [] : ((empresas.data ?? []) as EmpresaApp[]);
  let espaco = lerValorEspaco(salvo);
  if (espaco.empresaId !== null && !lista.some((empresa) => empresa.id === espaco.empresaId && !empresa.arquivada)) {
    espaco = ESPACO_PESSOAL;
  }
  publicar({ espaco, empresas: lista, disponivel: !disponivel.error && disponivel.data === true });
}

export async function trocarEspaco(userId: string, espaco: Espaco): Promise<void> {
  publicar({ ...estado, espaco });
  await AsyncStorage.setItem(chave(userId), valorDoEspaco(espaco)).catch(() => {});
}

function assinar(ouvinte: () => void) {
  ouvintes.add(ouvinte);
  return () => ouvintes.delete(ouvinte);
}

export function useEspaco(): Estado {
  return useSyncExternalStore(assinar, () => estado, () => estado);
}

export function espacoAtualApp(): Espaco {
  return estado.espaco;
}

/** Restringe a consulta de contas, categorias, cartões ou objetivos ao espaço. No demo, não filtra. */
export function noEspacoApp<Q extends { filter(column: string, operator: string, value: unknown): Q }>(consulta: Q, espaco: Espaco): Q {
  if (IS_LOCAL_DEMO) return consulta;
  return espaco.empresaId === null
    ? consulta.filter("empresa_id", "is", null)
    : consulta.filter("empresa_id", "eq", espaco.empresaId);
}

/** Filtro das transações: as das contas do espaço e as transferências que chegam nelas. */
export function filtroTransacoesDoEspacoApp(userId: string, idsContasDoEspaco: number[]): string {
  return IS_LOCAL_DEMO ? filtroTransacoesVisiveis(userId, idsContasDoEspaco) : filtroLancamentosDoEspaco(idsContasDoEspaco);
}

/** Campo extra do insert: recurso criado numa empresa já nasce nela. */
export function campoDoEspaco(espaco: Espaco): { empresa_id?: number } {
  return !IS_LOCAL_DEMO && espaco.empresaId !== null ? { empresa_id: espaco.empresaId } : {};
}

type TipoRecurso = "conta" | "categoria" | "cartao" | "objetivo";

/**
 * A criação pela RPC financeira nasce no Pessoal. Com uma empresa aberta, leva o
 * recurso criado para ela. Devolve um aviso curto quando não consegue (ou null).
 */
export async function levarCriacaoParaEspaco(
  tipo: TipoRecurso,
  resultado: { state: string; result?: unknown },
  espaco: Espaco,
): Promise<string | null> {
  if (IS_LOCAL_DEMO || espaco.empresaId === null) return null;
  if (resultado.state === "queued") return "Salvo offline no Pessoal: ao reconectar, mova-o para a empresa pelo site.";
  const bruto = resultado.result && typeof resultado.result === "object" ? (resultado.result as Record<string, unknown>).id : null;
  const id = Number(bruto);
  if (!Number.isSafeInteger(id) || id <= 0) return "Criado no Pessoal: não foi possível levá-lo à empresa.";
  const { error } = await supabase.rpc("definir_espaco_do_recurso", { p_tipo: tipo, p_id: id, p_empresa_id: espaco.empresaId });
  return error ? "Criado no Pessoal: não foi possível levá-lo à empresa." : null;
}
