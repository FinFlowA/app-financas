/**
 * Clientes e fornecedores de uma empresa (tabela public.contatos). Regras
 * usadas pelo site e pelo app; o banco confere as mesmas regras.
 */
export type TipoContato = "cliente" | "fornecedor" | "ambos";

export type Contato = {
  id: number;
  empresa_id: number;
  tipo: TipoContato;
  nome: string;
  documento: string | null;
  email: string | null;
  telefone: string | null;
  observacao: string | null;
  arquivado: boolean;
};

export const ROTULO_TIPO_CONTATO: Record<TipoContato, string> = {
  cliente: "Cliente",
  fornecedor: "Fornecedor",
  ambos: "Cliente e fornecedor",
};

/** Cliente em receita, fornecedor em despesa; "ambos" vale nos dois. */
export function contatoServeParaTipo(contato: Pick<Contato, "tipo">, tipo: string): boolean {
  if (tipo === "receita") return contato.tipo !== "fornecedor";
  if (tipo === "despesa") return contato.tipo !== "cliente";
  return false;
}

/** Rótulo do campo no lançamento. */
export function rotuloCampoContato(tipo: string): string {
  return tipo === "receita" ? "Cliente" : "Fornecedor";
}

/** Contatos que aparecem no campo: ativos do tipo certo, mais o já escolhido. */
export function contatosParaLancamento<T extends Pick<Contato, "id" | "tipo" | "arquivado" | "nome">>(contatos: T[], tipo: string, atual?: number | null): T[] {
  return contatos
    .filter((contato) => (!contato.arquivado || contato.id === atual) && contatoServeParaTipo(contato, tipo))
    .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR", { sensitivity: "base" }));
}

export type TotaisContato = { recebido: number; aReceber: number; pago: number; aPagar: number; lancamentos: number };

/** Totais por contato: recebido e a receber (receitas), pago e a pagar (despesas). */
export function totaisPorContato(transacoes: { contato_id?: number | null; tipo: string; valor: number | string; status: string }[]): Map<number, TotaisContato> {
  const totais = new Map<number, TotaisContato>();
  for (const transacao of transacoes) {
    const id = transacao.contato_id;
    if (!id) continue;
    const total = totais.get(id) ?? { recebido: 0, aReceber: 0, pago: 0, aPagar: 0, lancamentos: 0 };
    const valor = Number(transacao.valor) || 0;
    const pago = transacao.status === "paga";
    if (transacao.tipo === "receita") {
      if (pago) total.recebido += valor;
      else total.aReceber += valor;
    } else if (transacao.tipo === "despesa") {
      if (pago) total.pago += valor;
      else total.aPagar += valor;
    }
    total.lancamentos += 1;
    totais.set(id, total);
  }
  return totais;
}
