export interface Conta {
  id: number;
  user_id: string;
  nome: string;
  cor: string;
  saldo_inicial: number;
  arquivado: boolean;
  compartilhado: boolean;
  version: number;
}

export interface Categoria {
  id: number;
  user_id: string;
  nome: string;
  cor: string;
  icone: string;
  tipo: "receita" | "despesa" | "ambos";
  ativa: number | boolean;
  bloqueado_plano?: boolean;
  version: number;
  /** Meta mensal (categorias de receita), opcional. */
  meta_mensal?: number | null;
  /** Limite mensal (categorias de despesa), opcional. */
  limite_mensal?: number | null;
}

export interface Caixinha {
  id: number;
  user_id: string;
  nome: string;
  meta_valor: number;
  saldo_atual: number;
  cor: string;
  icone: string;
  compartilhado: boolean;
  data_prazo: string | null;
  arquivado: boolean;
  version: number;
  /** 'concluido' é conquista permanente; só reabrir_objetivo volta a 'ativo'. */
  status?: StatusObjetivo | null;
  /** Data (AAAA-MM-DD) em que o objetivo foi concluído. */
  concluido_em?: string | null;
  /** Retrato do saldo, em reais, no momento da conclusão. */
  valor_concluido?: number | string | null;
}

export type StatusObjetivo = "ativo" | "concluido";

export interface Cartao {
  id: number;
  user_id: string;
  nome: string;
  cor: string;
  limite: number;
  dia_vencimento: number;
  dia_fechamento: number;
  ativo: boolean;
  version: number;
}

export interface FaturaItem {
  id: number;
  cartao_id: number;
  user_id: string;
  descricao: string;
  valor: number;
  data_compra: string;
  mes_fatura: string;
  parcela_atual: number;
  total_parcelas: number;
  categoria_id: number | null;
  pago: boolean;
  grupo_parcela_id: number | null;
  contato_id?: number | null;
}

export interface Transacao {
  id: number;
  user_id: string;
  conta_id: number;
  categoria_id: number | null;
  tipo: "receita" | "despesa";
  valor: number;
  descricao: string;
  data_vencimento: string;
  data_realizacao: string | null;
  status: "pendente" | "paga";
  version: number;
  transacao_pai_id: number | null;
  /** Receita ou despesa única pendente marcada como "não tenho certeza". */
  incerta?: boolean;
  /** Cliente (receita) ou fornecedor (despesa), em empresa. */
  contato_id?: number | null;
}

export interface Parceria {
  id: number;
  solicitante_id: string | null;
  convidado_id: string | null;
  convidado_email: string;
  status: "pendente" | "aceito" | string | null;
}

export interface NotificacaoSistema {
  id: number;
  tipo: string;
  titulo: string;
  mensagem: string;
  referencia_id: number;
  dados: Record<string, unknown> | null;
  criada_em: string;
  lida_em: string | null;
}
