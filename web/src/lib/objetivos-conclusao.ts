// Objetivo concluído: conquista permanente. Regras puras da tela de Objetivos
// (estado do card, histórico por ano, contador de metas alcançadas e o
// momento da celebração), separadas para serem testadas sem banco nem tela.
import type { Caixinha } from "./types";

export type ObjetivoConclusao = Pick<Caixinha, "id" | "meta_valor" | "saldo_atual" | "arquivado">
  & Partial<Pick<Caixinha, "nome" | "status" | "concluido_em" | "valor_concluido">>;

/**
 * - "ativo": em andamento, abaixo da meta.
 * - "meta_alcancada": em andamento e com saldo >= meta (só derivado do saldo,
 *   nada é gravado; some se o saldo cair abaixo antes de concluir).
 * - "concluido": conquista gravada; não depende mais do saldo.
 * - "arquivado": fora dos ativos e do histórico de concluídos.
 */
export type EstadoCardObjetivo = "ativo" | "meta_alcancada" | "concluido" | "arquivado";

function centavos(valor: number | string | null | undefined): number {
  const numero = Number(valor ?? 0);
  return Number.isFinite(numero) ? Math.round(numero * 100) : 0;
}

export function objetivoConcluido(objetivo: Pick<ObjetivoConclusao, "status">): boolean {
  return objetivo.status === "concluido";
}

/** Saldo atual >= meta, comparando em centavos para não errar por arredondamento. */
export function saldoAtingeMeta(objetivo: Pick<ObjetivoConclusao, "meta_valor" | "saldo_atual">): boolean {
  const meta = centavos(objetivo.meta_valor);
  return meta > 0 && centavos(objetivo.saldo_atual) >= meta;
}

export function estadoDoCard(objetivo: ObjetivoConclusao): EstadoCardObjetivo {
  if (objetivo.arquivado) return "arquivado";
  if (objetivoConcluido(objetivo)) return "concluido";
  return saldoAtingeMeta(objetivo) ? "meta_alcancada" : "ativo";
}

/**
 * Valor que o card mostra como alcançado: no concluído é o retrato gravado na
 * conclusão (resgatar depois não muda); no ativo é o saldo atual.
 */
export function valorAlcancado(objetivo: ObjetivoConclusao): number {
  if (objetivoConcluido(objetivo)) {
    return centavos(objetivo.valor_concluido) / 100;
  }
  return centavos(objetivo.saldo_atual) / 100;
}

/** Percentual da barra (0 a 100): concluído usa o retrato, ativo usa o saldo. */
export function progressoDoCard(objetivo: ObjetivoConclusao): number {
  const meta = centavos(objetivo.meta_valor);
  if (meta <= 0) return 0;
  const percentual = (centavos(valorAlcancado(objetivo)) / meta) * 100;
  return Math.min(100, Math.max(0, percentual));
}

/** Quanto falta para a meta (0 quando já chegou). */
export function faltaParaMeta(meta: number | string, saldo: number | string): number {
  return Math.max(0, centavos(meta) - centavos(saldo)) / 100;
}

export type GrupoConcluidos<T> = { ano: number; titulo: string; objetivos: T[] };

/**
 * Separa a tela: ativos (em andamento), concluídos agrupados pelo ano da
 * conclusão (mais recente primeiro) e arquivados (que não entram nos outros dois).
 */
export function separarObjetivos<T extends ObjetivoConclusao>(objetivos: T[]): {
  ativos: T[];
  concluidosPorAno: GrupoConcluidos<T>[];
  arquivados: T[];
} {
  const ativos: T[] = [];
  const arquivados: T[] = [];
  const concluidos: T[] = [];
  for (const objetivo of objetivos) {
    const estado = estadoDoCard(objetivo);
    if (estado === "arquivado") arquivados.push(objetivo);
    else if (estado === "concluido") concluidos.push(objetivo);
    else ativos.push(objetivo);
  }

  concluidos.sort((a, b) => (b.concluido_em ?? "").localeCompare(a.concluido_em ?? "") || b.id - a.id);
  const grupos = new Map<number, T[]>();
  for (const objetivo of concluidos) {
    const ano = Number((objetivo.concluido_em ?? "").slice(0, 4)) || 0;
    const lista = grupos.get(ano) ?? [];
    lista.push(objetivo);
    grupos.set(ano, lista);
  }
  const concluidosPorAno = [...grupos.entries()]
    .sort(([a], [b]) => b - a)
    .map(([ano, lista]) => ({
      ano,
      titulo: ano > 0 ? `Concluídos em ${ano}` : "Concluídos",
      objetivos: lista,
    }));

  return { ativos, concluidosPorAno, arquivados };
}

/**
 * Contador do topo: concluídos (não arquivados) contam sempre como alcançados,
 * mesmo depois de resgatar tudo; ativos contam quando o saldo chega na meta.
 */
export function contarMetasAlcancadas(objetivos: ObjetivoConclusao[]): { alcancadas: number; total: number } {
  let alcancadas = 0;
  let total = 0;
  for (const objetivo of objetivos) {
    const estado = estadoDoCard(objetivo);
    if (estado === "arquivado") continue;
    total += 1;
    if (estado === "concluido" || estado === "meta_alcancada") alcancadas += 1;
  }
  return { alcancadas, total };
}

export type Celebracao = {
  goalId: number;
  nome: string;
  valorAlcancado: number;
  meta: number;
};

/**
 * A celebração só nasce do sucesso da ação de concluir. Erro (ou nenhuma
 * ação) não celebra; carregar a tela não passa por aqui.
 */
export function celebracaoDaConclusao(
  resultado: { erro: string | null; data?: unknown } | null,
  objetivo: Pick<Caixinha, "id" | "nome">,
): Celebracao | null {
  if (!resultado || resultado.erro || !resultado.data || typeof resultado.data !== "object") return null;
  const dados = resultado.data as Record<string, unknown>;
  if (dados.status !== "concluido" || dados.goal_id !== objetivo.id) return null;
  return {
    goalId: objetivo.id,
    nome: objetivo.nome,
    valorAlcancado: centavos(Number(dados.valor_concluido)) / 100,
    meta: centavos(Number(dados.meta_valor)) / 100,
  };
}

export function mostrarConfete(celebracao: Celebracao | null, reduzirMovimento: boolean): boolean {
  return celebracao !== null && !reduzirMovimento;
}

export function textoCelebracao(celebracao: Celebracao, formatar: (valor: number) => string): {
  titulo: string;
  detalhe: string;
} {
  return {
    titulo: `${celebracao.nome} concluído!`,
    detalhe: `${formatar(celebracao.valorAlcancado)} de ${formatar(celebracao.meta)}`,
  };
}

/** Tradução das falhas das RPCs concluir_objetivo e reabrir_objetivo. */
export function mensagemErroConclusao(mensagem: string, operacao: "concluir" | "reabrir"): string {
  if (mensagem.includes("FINFLOW_GOAL_NOT_FOUND")) return "Objetivo não encontrado. Atualize a página e tente novamente.";
  if (mensagem.includes("FINFLOW_GOAL_ARCHIVED")) return "Este objetivo está arquivado. Reative-o antes de continuar.";
  if (mensagem.includes("FINFLOW_GOAL_ALREADY_COMPLETED")) return "Este objetivo já estava concluído. Atualize a página.";
  if (mensagem.includes("FINFLOW_GOAL_FUTURE_DATE")) return "A data da conclusão não pode ser futura.";
  if (mensagem.includes("FINFLOW_GOAL_NOT_COMPLETED")) return "Este objetivo não está concluído. Atualize a página.";
  return operacao === "concluir"
    ? "Não foi possível concluir o objetivo agora. Tente novamente."
    : "Não foi possível reabrir o objetivo agora. Tente novamente.";
}
