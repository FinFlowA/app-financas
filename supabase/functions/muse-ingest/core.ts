// Regras puras da ingestão do Muse (sem Deno nem rede), testadas em
// scripts/run-muse-ingest-tests.cjs.
//
// O Muse cria ou exclui receita ou despesa ÚNICA, lança compra ÚNICA no cartão
// e cria ou encerra compra FIXA no cartão, sempre com confirmação do dono da
// conta. Transferências, objetivos, parcelas, lançamentos fixos e pagamento de
// fatura não entram por aqui. Sem "acao", o pedido é de criação de lançamento
// (formato original).

export type MuseTransaction = {
  idempotencyKey: string;
  tipo: "receita" | "despesa";
  valorCentavos: number;
  dataVencimento: string;
  dataRealizacao: string | null;
  descricao: string;
  contaId: number;
  categoriaId: number;
  incerta: boolean;
};

export type MuseFailure = { ok: false; status: number; code: string };
export type MuseValidation = { ok: true; value: MuseTransaction } | MuseFailure;

/** Campos aceitos na criação. Qualquer outro recusa o pedido. */
export const MUSE_CREATE_FIELDS = [
  "acao",
  "idempotency_key",
  "tipo",
  "valor_centavos",
  "data_vencimento",
  "data_realizacao",
  "descricao",
  "conta_id",
  "categoria_id",
  "incerta",
  "origem",
  "confirmado_pelo_usuario",
] as const;

/** Campos aceitos na exclusão. */
export const MUSE_DELETE_FIELDS = ["acao", "idempotency_key", "transacao_id", "origem", "confirmado_pelo_usuario"] as const;

/** Campos aceitos no item de fatura. O mês da fatura é calculado no banco. */
export const MUSE_INVOICE_ITEM_FIELDS = [
  "acao",
  "idempotency_key",
  "descricao",
  "valor_centavos",
  "data_compra",
  "cartao_id",
  "categoria_id",
  "origem",
  "confirmado_pelo_usuario",
] as const;

/** Campos aceitos na compra fixa. A quantidade de meses é a do site. */
export const MUSE_RECURRING_ITEM_FIELDS = [
  "acao",
  "idempotency_key",
  "descricao",
  "valor_centavos",
  "data_inicio",
  "cartao_id",
  "categoria_id",
  "origem",
  "confirmado_pelo_usuario",
] as const;

/** Campos aceitos no encerramento da compra fixa. */
export const MUSE_END_RECURRING_FIELDS = ["acao", "idempotency_key", "grupo_parcela_id", "origem", "confirmado_pelo_usuario"] as const;

/** Todos os campos que o leitor do corpo deixa passar; cada ação confere os seus. */
export const MUSE_FIELDS = [...new Set([
  ...MUSE_CREATE_FIELDS, ...MUSE_DELETE_FIELDS, ...MUSE_INVOICE_ITEM_FIELDS, ...MUSE_RECURRING_ITEM_FIELDS, ...MUSE_END_RECURRING_FIELDS,
])];

const MUSE_ACTIONS = ["criar", "excluir", "criar_fatura_item", "criar_fatura_fixa", "encerrar_fatura_fixa"] as const;
export type MuseAction = (typeof MUSE_ACTIONS)[number];

/** Ação do pedido; sem "acao", é "criar". */
export function museAction(body: Record<string, unknown>): MuseAction | null {
  const acao = body.acao ?? "criar";
  return MUSE_ACTIONS.find((item) => item === acao) ?? null;
}

export type MuseDeletion = { idempotencyKey: string; transacaoId: number };
export type MuseDeleteValidation = { ok: true; value: MuseDeletion } | MuseFailure;

export type MuseInvoiceItem = {
  idempotencyKey: string;
  descricao: string;
  valorCentavos: number;
  dataCompra: string;
  cartaoId: number;
  categoriaId: number;
};
export type MuseInvoiceItemValidation = { ok: true; value: MuseInvoiceItem } | MuseFailure;

export type MuseRecurringItem = Omit<MuseInvoiceItem, "dataCompra"> & { dataInicio: string };
export type MuseRecurringItemValidation = { ok: true; value: MuseRecurringItem } | MuseFailure;

export type MuseEndRecurring = { idempotencyKey: string; grupoParcelaId: number };
export type MuseEndRecurringValidation = { ok: true; value: MuseEndRecurring } | MuseFailure;

const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,119}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_CENTS = 99_999_999_999_99; // R$ 999.999.999.999,99, o teto do campo de valor.

const fail = (status: number, code: string): MuseFailure => ({ ok: false, status, code });

function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function positiveId(value: unknown): number | null {
  const id = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** Valida o corpo inteiro antes de qualquer escrita. */
export function validateMusePayload(body: Record<string, unknown>): MuseValidation {
  const extra = Object.keys(body).filter((key) => !(MUSE_CREATE_FIELDS as readonly string[]).includes(key));
  if (extra.length) return fail(422, "MUSE_UNKNOWN_FIELD");
  // Sem confirmação explícita do dono, nada é criado.
  if (body.confirmado_pelo_usuario !== true) return fail(403, "MUSE_CONFIRMATION_REQUIRED");
  if (body.origem !== "muse") return fail(422, "MUSE_INVALID_ORIGIN");
  if (typeof body.idempotency_key !== "string" || !IDEMPOTENCY_PATTERN.test(body.idempotency_key)) {
    return fail(422, "MUSE_INVALID_IDEMPOTENCY_KEY");
  }
  if (body.tipo !== "receita" && body.tipo !== "despesa") return fail(422, "MUSE_INVALID_TYPE");
  if (!Number.isSafeInteger(body.valor_centavos) || (body.valor_centavos as number) <= 0 || (body.valor_centavos as number) > MAX_CENTS) {
    return fail(422, "MUSE_INVALID_VALUE");
  }
  if (!validDate(body.data_vencimento)) return fail(422, "MUSE_INVALID_DUE_DATE");
  const realizacao = body.data_realizacao ?? null;
  if (realizacao !== null && !validDate(realizacao)) return fail(422, "MUSE_INVALID_REALIZATION_DATE");
  const descricao = typeof body.descricao === "string" ? body.descricao.trim() : "";
  if (!descricao || descricao.length > 200 || /[[\]]/.test(descricao)) return fail(422, "MUSE_INVALID_DESCRIPTION");
  const contaId = positiveId(body.conta_id);
  const categoriaId = positiveId(body.categoria_id);
  if (!contaId) return fail(422, "MUSE_INVALID_ACCOUNT");
  if (!categoriaId) return fail(422, "MUSE_INVALID_CATEGORY");
  const incerta = body.incerta ?? false;
  if (typeof incerta !== "boolean") return fail(422, "MUSE_INVALID_UNCERTAIN");
  // Incerto só vale para o que ainda vai acontecer.
  if (incerta && realizacao !== null) return fail(422, "MUSE_UNCERTAIN_REQUIRES_PENDING");
  return {
    ok: true,
    value: {
      idempotencyKey: body.idempotency_key,
      tipo: body.tipo,
      valorCentavos: body.valor_centavos as number,
      dataVencimento: body.data_vencimento as string,
      dataRealizacao: realizacao as string | null,
      descricao,
      contaId,
      categoriaId,
      incerta,
    },
  };
}

/** Valida o pedido de exclusão antes de qualquer escrita. */
export function validateMuseDeletion(body: Record<string, unknown>): MuseDeleteValidation {
  const extra = Object.keys(body).filter((key) => !(MUSE_DELETE_FIELDS as readonly string[]).includes(key));
  if (extra.length) return fail(422, "MUSE_UNKNOWN_FIELD");
  if (body.acao !== "excluir") return fail(422, "MUSE_INVALID_ACTION");
  // Sem confirmação explícita do dono, nada é excluído.
  if (body.confirmado_pelo_usuario !== true) return fail(403, "MUSE_CONFIRMATION_REQUIRED");
  if (body.origem !== undefined && body.origem !== "muse") return fail(422, "MUSE_INVALID_ORIGIN");
  if (typeof body.idempotency_key !== "string" || !IDEMPOTENCY_PATTERN.test(body.idempotency_key)) {
    return fail(422, "MUSE_INVALID_IDEMPOTENCY_KEY");
  }
  const transacaoId = typeof body.transacao_id === "number" && Number.isSafeInteger(body.transacao_id) && body.transacao_id > 0 ? body.transacao_id : null;
  if (!transacaoId) return fail(422, "MUSE_INVALID_TRANSACTION_ID");
  return { ok: true, value: { idempotencyKey: body.idempotency_key, transacaoId } };
}

/** Data de hoje em Brasília (AAAA-MM-DD), a mesma referência do banco. */
export function todayInBrazil(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Valida a compra única no cartão antes de qualquer escrita. */
export function validateMuseInvoiceItem(body: Record<string, unknown>, today = todayInBrazil()): MuseInvoiceItemValidation {
  const extra = Object.keys(body).filter((key) => !(MUSE_INVOICE_ITEM_FIELDS as readonly string[]).includes(key));
  if (extra.length) return fail(422, "MUSE_UNKNOWN_FIELD");
  if (body.acao !== "criar_fatura_item") return fail(422, "MUSE_INVALID_ACTION");
  // Sem confirmação explícita do dono, nada é criado.
  if (body.confirmado_pelo_usuario !== true) return fail(403, "MUSE_CONFIRMATION_REQUIRED");
  if (body.origem !== "muse") return fail(422, "MUSE_INVALID_ORIGIN");
  if (typeof body.idempotency_key !== "string" || !IDEMPOTENCY_PATTERN.test(body.idempotency_key)) {
    return fail(422, "MUSE_INVALID_IDEMPOTENCY_KEY");
  }
  if (!Number.isSafeInteger(body.valor_centavos) || (body.valor_centavos as number) <= 0 || (body.valor_centavos as number) > MAX_CENTS) {
    return fail(422, "MUSE_INVALID_VALUE");
  }
  if (!validDate(body.data_compra)) return fail(422, "MUSE_INVALID_PURCHASE_DATE");
  if (body.data_compra > today) return fail(422, "MUSE_FUTURE_PURCHASE_DATE");
  const descricao = typeof body.descricao === "string" ? body.descricao.trim() : "";
  // 100 é o limite da RPC canônica (e do site) para compra no cartão.
  if (!descricao || descricao.length > 100 || /[[\]]/.test(descricao)) return fail(422, "MUSE_INVALID_DESCRIPTION");
  const cartaoId = positiveId(body.cartao_id);
  const categoriaId = positiveId(body.categoria_id);
  if (!cartaoId) return fail(422, "MUSE_INVALID_CARD");
  if (!categoriaId) return fail(422, "MUSE_INVALID_CATEGORY");
  return {
    ok: true,
    value: {
      idempotencyKey: body.idempotency_key,
      descricao,
      valorCentavos: body.valor_centavos as number,
      dataCompra: body.data_compra,
      cartaoId,
      categoriaId,
    },
  };
}

/** Valida a compra fixa no cartão. A primeira cobrança pode ser futura. */
export function validateMuseRecurringItem(body: Record<string, unknown>): MuseRecurringItemValidation {
  const extra = Object.keys(body).filter((key) => !(MUSE_RECURRING_ITEM_FIELDS as readonly string[]).includes(key));
  if (extra.length) return fail(422, "MUSE_UNKNOWN_FIELD");
  if (body.acao !== "criar_fatura_fixa") return fail(422, "MUSE_INVALID_ACTION");
  if (body.confirmado_pelo_usuario !== true) return fail(403, "MUSE_CONFIRMATION_REQUIRED");
  if (!validDate(body.data_inicio)) return fail(422, "MUSE_INVALID_START_DATE");
  // O banco acrescenta "(Fixa)"; mandado junto, ficaria repetido.
  if (typeof body.descricao === "string" && /\(fixa\)/i.test(body.descricao)) return fail(422, "MUSE_INVALID_DESCRIPTION");
  const { data_inicio: dataInicio, ...campos } = body;
  // Os demais campos seguem as regras do item único.
  const item = validateMuseInvoiceItem({ ...campos, acao: "criar_fatura_item", data_compra: dataInicio }, dataInicio);
  if (!item.ok) return item;
  const { dataCompra, ...value } = item.value;
  return { ok: true, value: { ...value, dataInicio: dataCompra } };
}

/** Valida o encerramento da compra fixa antes de qualquer escrita. */
export function validateMuseEndRecurring(body: Record<string, unknown>): MuseEndRecurringValidation {
  const extra = Object.keys(body).filter((key) => !(MUSE_END_RECURRING_FIELDS as readonly string[]).includes(key));
  if (extra.length) return fail(422, "MUSE_UNKNOWN_FIELD");
  if (body.acao !== "encerrar_fatura_fixa") return fail(422, "MUSE_INVALID_ACTION");
  // Sem confirmação explícita do dono, nada é apagado.
  if (body.confirmado_pelo_usuario !== true) return fail(403, "MUSE_CONFIRMATION_REQUIRED");
  if (body.origem !== undefined && body.origem !== "muse") return fail(422, "MUSE_INVALID_ORIGIN");
  if (typeof body.idempotency_key !== "string" || !IDEMPOTENCY_PATTERN.test(body.idempotency_key)) {
    return fail(422, "MUSE_INVALID_IDEMPOTENCY_KEY");
  }
  const grupoParcelaId = typeof body.grupo_parcela_id === "number" ? positiveId(body.grupo_parcela_id) : null;
  if (!grupoParcelaId) return fail(422, "MUSE_INVALID_GROUP_ID");
  return { ok: true, value: { idempotencyKey: body.idempotency_key, grupoParcelaId } };
}

/** Payload da RPC canônica `create_transaction` (o mesmo formato do site). */
export function rpcPayload(transaction: MuseTransaction): Record<string, unknown> {
  const pago = transaction.dataRealizacao !== null;
  return {
    type: transaction.tipo,
    value: transaction.valorCentavos / 100,
    description: transaction.descricao,
    status: pago ? "paga" : "pendente",
    scheduled_date: transaction.dataVencimento,
    ...(pago ? { realization_date: transaction.dataRealizacao } : {}),
    account_id: transaction.contaId,
    category_id: transaction.categoriaId,
    frequency: "unica",
  };
}

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

export async function sha256Hex(text: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return diff === 0;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Lê MUSE_INGEST_API_KEYS: entradas `usuario_id:sha256_do_token` separadas
 * por vírgula ou quebra de linha. Entradas malformadas são ignoradas.
 */
export function parseMuseKeys(secret: string | undefined): { userId: string; tokenHash: string }[] {
  return (secret ?? "")
    .split(/[,\n]/)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .flatMap((entry) => {
      const [userId, tokenHash] = entry.split(":");
      return userId && tokenHash && UUID.test(userId) && /^[0-9a-f]{64}$/i.test(tokenHash)
        ? [{ userId: userId.toLowerCase(), tokenHash: tokenHash.toLowerCase() }]
        : [];
    });
}

/** Token gerado na tela "Conectar o Muse" (criar_conexao_muse): só esse formato vai ao banco. */
export function isMuseConnectionToken(token: string): boolean {
  return /^ffm_[A-Za-z0-9_-]{43}$/.test(token);
}

/** Dono do token, comparando o hash em tempo constante; null se não bater. */
export async function userForToken(token: string, keys: { userId: string; tokenHash: string }[]): Promise<string | null> {
  if (!token || token.length < 32 || token.length > 512) return null;
  const hash = await sha256Hex(token);
  let found: string | null = null;
  for (const key of keys) if (constantTimeEqual(hash, key.tokenHash)) found = key.userId;
  return found;
}

/**
 * A RPC usa UUID como chave de idempotência. A chave de texto do Muse vira
 * um UUID fixo do par (usuário, chave): o mesmo pedido sempre cai no mesmo
 * recibo, e chaves iguais de usuários diferentes não se misturam.
 */
export async function idempotencyUuid(userId: string, key: string): Promise<string> {
  const digest = await sha256Hex(`muse-ingest:${userId}:${key}`);
  const chars = digest.slice(0, 32).split("");
  chars[12] = "5"; // versão 5 (derivado de nome)
  chars[16] = ["8", "9", "a", "b"][parseInt(chars[16], 16) % 4]; // variante RFC 4122
  const raw = chars.join("");
  return `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20, 32)}`;
}

/** Traduz o erro do banco em status HTTP, sem expor detalhes internos. */
export function mapDatabaseError(message: string): MuseFailure {
  const text = message ?? "";
  if (/OFFLINE_IDEMPOTENCY_CONFLICT|AI_IDEMPOTENCY_CONFLICT/.test(text)) return fail(409, "MUSE_IDEMPOTENCY_CONFLICT");
  if (/MUSE_TRANSACTION_NOT_FOUND|AI_TRANSACTION_NOT_FOUND/.test(text)) return fail(404, "MUSE_TRANSACTION_NOT_FOUND");
  if (/MUSE_TRANSACTION_NOT_ALLOWED/.test(text)) return fail(403, "MUSE_TRANSACTION_NOT_ALLOWED");
  if (/MUSE_DELETE_NOT_SUPPORTED|AI_USE_INVOICE_REVERSAL|AI_COMPLETED_SERIES_ITEM_IS_INDIVIDUAL|AI_CATEGORY_REQUIRED|AI_LEGACY_GOAL_TYPE_MISMATCH/.test(text)) {
    return fail(422, "MUSE_DELETE_NOT_SUPPORTED");
  }
  if (/FINFLOW_TETO_SEGURANCA|OFFLINE_RATE_LIMITED|AI_SAFETY_LIMIT_REACHED|AI_PLAN_RESOURCE_LIMIT|AI_DAILY_QUOTA_EXCEEDED|plan limit reached/i.test(text)) {
    return fail(429, "MUSE_LIMIT_REACHED");
  }
  if (/MUSE_RECURRENCE_NOT_FOUND|AI_CARD_PURCHASE_NOT_FOUND/.test(text)) return fail(404, "MUSE_RECURRENCE_NOT_FOUND");
  if (/MUSE_RECURRENCE_NOT_SUPPORTED/.test(text)) return fail(422, "MUSE_RECURRENCE_NOT_SUPPORTED");
  if (/MUSE_RECURRENCE_ALREADY_ENDED|AI_NO_OPEN_CARD_PURCHASES/.test(text)) return fail(422, "MUSE_RECURRENCE_ALREADY_ENDED");
  if (/AI_CARD_NOT_FOUND/.test(text)) return fail(403, "MUSE_CARD_NOT_ALLOWED");
  if (/AI_CARD_LIMIT_EXCEEDED/.test(text)) return fail(422, "MUSE_CARD_LIMIT_EXCEEDED");
  if (/AI_INVOICE_CLOSED/.test(text)) return fail(422, "MUSE_INVOICE_CLOSED");
  if (/MUSE_FUTURE_PURCHASE_DATE/.test(text)) return fail(422, "MUSE_FUTURE_PURCHASE_DATE");
  if (/FINFLOW_ESPACO_DIFERENTE/.test(text)) return fail(422, "MUSE_SPACE_MISMATCH");
  if (/AI_ACCOUNT_NOT_FOUND|FINFLOW_TRANSACTION_ACCOUNT_INVALID|AI_PARTNERSHIP_NOT_FOUND/.test(text)) return fail(403, "MUSE_ACCOUNT_NOT_ALLOWED");
  if (/AI_CATEGORY_NOT_FOUND_OR_INCOMPATIBLE|AI_CATEGORY_NOT_FOUND|FINFLOW_TRANSACTION_CATEGORY_INVALID/.test(text)) return fail(422, "MUSE_CATEGORY_NOT_ALLOWED");
  if (/AI_ACCOUNT_ARCHIVED|AI_ACCOUNT_NOT_ACTIVE|FINFLOW_RESOURCE_ARCHIVED/.test(text)) return fail(422, "MUSE_ACCOUNT_ARCHIVED");
  if (/AI_CATEGORY_NOT_ACTIVE/.test(text)) return fail(422, "MUSE_CATEGORY_ARCHIVED");
  if (/AI_FUTURE_REALIZATION_DATE/.test(text)) return fail(422, "MUSE_FUTURE_REALIZATION_DATE");
  if (/FINFLOW_PROFILE_REQUIRED|MUSE_USER_NOT_FOUND/.test(text)) return fail(403, "MUSE_ACCOUNT_NOT_READY");
  if (/AI_INVALID_|AI_DESCRIPTION_TOO_LONG|AI_RESERVED_DESCRIPTION_MARKER|OFFLINE_INVALID_PAYLOAD|MUSE_UNSUPPORTED_TRANSACTION|MUSE_INVALID_REQUEST/.test(text)) {
    return fail(422, "MUSE_INVALID_TRANSACTION");
  }
  return fail(500, "MUSE_INTERNAL_ERROR");
}
