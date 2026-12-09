/**
 * Espaços do FinFlow (site e app): o Pessoal e cada empresa. Contas,
 * categorias, cartões e objetivos têm `empresa_id` (vazio = Pessoal);
 * lançamentos herdam o espaço da conta, e itens de fatura, o do cartão.
 * Uma transferência entre espaços aparece nos dois: saída num, entrada no
 * outro (pela marca [Destino:id]).
 */
export type Espaco = { empresaId: number | null };
export const ESPACO_PESSOAL: Espaco = { empresaId: null };

/** Valor guardado (cookie no site, armazenamento no app): "pessoal" ou o id da empresa. */
export function lerValorEspaco(valor: string | null | undefined): Espaco {
  const id = Number(valor);
  return valor && valor !== "pessoal" && Number.isSafeInteger(id) && id > 0 ? { empresaId: id } : ESPACO_PESSOAL;
}

export function valorDoEspaco(espaco: Espaco): string {
  return espaco.empresaId === null ? "pessoal" : String(espaco.empresaId);
}

export function noEspaco(recurso: { empresa_id?: number | null }, espaco: Espaco): boolean {
  return (recurso.empresa_id ?? null) === espaco.empresaId;
}

export function doEspaco<T extends { empresa_id?: number | null }>(recursos: readonly T[], espaco: Espaco): T[] {
  return recursos.filter((recurso) => noEspaco(recurso, espaco));
}

const DESTINO = /\[Destino:(\d+)\]/;

/** Lançamento do espaço: da conta do espaço ou transferência que chega numa conta dele. */
export function lancamentoNoEspaco(
  lancamento: { conta_id: number; descricao?: string | null },
  idsContasDoEspaco: ReadonlySet<number>,
): boolean {
  if (idsContasDoEspaco.has(Number(lancamento.conta_id))) return true;
  const destino = DESTINO.exec(lancamento.descricao ?? "");
  return destino !== null && idsContasDoEspaco.has(Number(destino[1]));
}

/**
 * Filtro PostgREST (`.or(...)`) dos lançamentos do espaço: os das contas dele
 * e as transferências que chegam nelas de outro espaço.
 */
export function filtroLancamentosDoEspaco(idsContasDoEspaco: readonly number[]): string {
  const ids = [...new Set(idsContasDoEspaco.filter((id) => Number.isSafeInteger(id) && id > 0))];
  if (!ids.length) return "id.eq.0";
  return [`conta_id.in.(${ids.join(",")})`, ...ids.map((id) => `descricao.like."*[Destino:${id}]*"`)].join(",");
}

/** Itens de fatura só dos cartões do espaço (os cartões já vêm filtrados). */
export function itensDosCartoes<T extends { cartao_id: number }>(itens: T[], cartoes: { id: number }[] | null | undefined): T[] {
  const ids = new Set((cartoes ?? []).map((cartao) => Number(cartao.id)));
  return itens.filter((item) => ids.has(Number(item.cartao_id)));
}
