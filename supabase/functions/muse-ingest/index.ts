// POST /functions/v1/muse-ingest — o Muse cria (ou, com "acao": "excluir",
// exclui) receitas e despesas únicas, lança compra única no cartão
// ("criar_fatura_item") e cria ou encerra compra fixa ("criar_fatura_fixa",
// "encerrar_fatura_fixa"). Tudo confirmado pelo dono da conta. Autenticação: `Authorization: Bearer <token>`,
// conferido pelo hash no banco (muse_autenticar, tela "Conectar o Muse") ou em
// MUSE_INGEST_API_KEYS (nunca o token em si). A escrita
// passa por muse_ingest_transaction / muse_delete_transaction /
// muse_create_invoice_item / muse_create_recurring_invoice_item /
// muse_end_recurring_invoice_item, que chamam a RPC canônica do site
// (create_transaction / delete_transaction / create_card_purchase /
// delete_card_purchase).
// As demais funções do usuário (consultas, lançamentos, faturas, cadastros,
// parceria e conciliação) estão em api.ts e passam por muse_executar e
// muse_consultar, que agem como o dono do token, com RLS.
// Detalhes em docs/INTEGRACAO_MUSE.md.
import { HttpRequestError, json, readJsonRequest } from "../_shared/http.ts";
import { adminClient } from "../_shared/supabase.ts";
import { mapApiError, MUSE_API_FIELDS, MUSE_API_READS, museApiResult, readMuseApiRequest } from "./api.ts";
import {
  idempotencyUuid, isMuseConnectionToken, mapDatabaseError, museAction, MUSE_FIELDS, parseMuseKeys, rpcPayload, sha256Hex, userForToken,
  validateMuseDeletion, validateMuseEndRecurring, validateMuseInvoiceItem, validateMusePayload, validateMuseRecurringItem,
} from "./core.ts";

// Cabe um extrato de 100 movimentos (ignorar_movimentos).
const MAX_BYTES = 65_536;
const FIELDS = [...new Set([...MUSE_FIELDS, ...MUSE_API_FIELDS])];

Deno.serve(async (req) => {
  // Integração servidor a servidor: sem CORS nem pré-voo de navegador.
  if (req.method !== "POST") return json({ ok: false, error: "METHOD_NOT_ALLOWED" }, 405);

  const authorization = req.headers.get("Authorization") ?? "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  // Token do secret (conexão feita no servidor, com acesso completo) ou gerado
  // pela pessoa na tela "Conectar o Muse".
  let userId = await userForToken(token, parseMuseKeys(Deno.env.get("MUSE_INGEST_API_KEYS")));
  let somenteLeitura = false;
  if (!userId && isMuseConnectionToken(token)) {
    const { data, error } = await adminClient().rpc("muse_autenticar", { p_token_hash: await sha256Hex(token) });
    if (error) {
      console.error("[muse-ingest] falha ao conferir o token", { code: error.code ?? "unknown" });
      return json({ ok: false, error: "MUSE_UNAVAILABLE" }, 503);
    }
    const conexao = (data ?? null) as { usuario_id: string; permissao: string } | null;
    if (conexao) {
      userId = conexao.usuario_id;
      somenteLeitura = conexao.permissao !== "completa";
    }
  }
  if (!userId) return json({ ok: false, error: "MUSE_INVALID_TOKEN" }, 401);

  let body: Record<string, unknown>;
  try {
    body = (await readJsonRequest(req, { maxBytes: MAX_BYTES, allowedFields: FIELDS })).body;
  } catch (error) {
    if (error instanceof HttpRequestError) {
      // Campo fora da lista também é erro de validação, não de formato.
      const status = error.message === "INVALID_REQUEST_FIELDS" ? 422 : error.status;
      return json({ ok: false, error: `MUSE_${error.message}` }, status);
    }
    return json({ ok: false, error: "MUSE_INVALID_JSON" }, 400);
  }

  if (somenteLeitura && !MUSE_API_READS.includes(String(body.acao))) return json({ ok: false, error: "MUSE_READ_ONLY_TOKEN" }, 403);

  const pedido = await readMuseApiRequest(body, userId);
  if (pedido) {
    if (!pedido.ok) return json({ ok: false, error: pedido.code }, pedido.status);
    const { data, error } = pedido.leitura
      ? await adminClient().rpc("muse_consultar", { p_user_id: userId, p_consulta: pedido.consulta, p_filtros: pedido.filtros })
      : await adminClient().rpc("muse_executar", {
        p_user_id: userId,
        p_acao: pedido.acao,
        p_dados: pedido.dados,
        p_key: await idempotencyUuid(userId, pedido.idempotencyKey),
      });
    if (error) {
      const failure = mapApiError(error.message, error.code);
      if (failure.status >= 500) console.error("[muse-ingest] falha inesperada", { code: error.code ?? "unknown" });
      return json({ ok: false, error: failure.code }, failure.status);
    }
    const result = (data ?? {}) as Record<string, unknown>;
    if (pedido.leitura) return json({ ok: true, ...result }, 200);
    const replay = result.replayed === true;
    return json({
      ok: true,
      ...museApiResult((result.resultado ?? {}) as Record<string, unknown>),
      recibo_id: result.receipt_id,
      replay,
    }, !replay && /^(?:criar|convidar)_/.test(pedido.acao) ? 201 : 200);
  }

  const acao = museAction(body);
  if (!acao) return json({ ok: false, error: "MUSE_INVALID_ACTION" }, 422);

  if (acao === "excluir") {
    const deletion = validateMuseDeletion(body);
    if (!deletion.ok) return json({ ok: false, error: deletion.code }, deletion.status);
    const { data, error } = await adminClient().rpc("muse_delete_transaction", {
      p_user_id: userId,
      p_transaction_id: deletion.value.transacaoId,
      p_idempotency_key: await idempotencyUuid(userId, deletion.value.idempotencyKey),
    });
    if (error) {
      const failure = mapDatabaseError(error.message);
      if (failure.status >= 500) console.error("[muse-ingest] falha inesperada", { code: error.code ?? "unknown" });
      return json({ ok: false, error: failure.code }, failure.status);
    }
    const result = (data ?? {}) as Record<string, unknown>;
    if (result.ok !== true) {
      const failure = mapDatabaseError(String(result.error_code ?? ""));
      return json({ ok: false, error: failure.code }, failure.status);
    }
    return json({
      ok: true,
      transacao_id: deletion.value.transacaoId,
      recibo_id: result.receipt_id,
      status: "excluida",
      replay: result.replayed === true,
    }, 200);
  }

  if (acao === "criar_fatura_item") {
    const item = validateMuseInvoiceItem(body);
    if (!item.ok) return json({ ok: false, error: item.code }, item.status);
    const { data, error } = await adminClient().rpc("muse_create_invoice_item", {
      p_user_id: userId,
      p_card_id: item.value.cartaoId,
      p_category_id: item.value.categoriaId,
      p_description: item.value.descricao,
      p_value_cents: item.value.valorCentavos,
      p_purchase_date: item.value.dataCompra,
      p_idempotency_key: await idempotencyUuid(userId, item.value.idempotencyKey),
    });
    if (error) {
      const failure = mapDatabaseError(error.message);
      if (failure.status >= 500) console.error("[muse-ingest] falha inesperada", { code: error.code ?? "unknown" });
      return json({ ok: false, error: failure.code }, failure.status);
    }
    const result = (data ?? {}) as Record<string, unknown>;
    if (result.ok !== true) {
      const failure = mapDatabaseError(String(result.error_code ?? ""));
      return json({ ok: false, error: failure.code }, failure.status);
    }
    const replay = result.replayed === true;
    return json({
      ok: true,
      fatura_item_id: result.fatura_item_id,
      recibo_id: result.receipt_id,
      mes_fatura: result.mes_fatura,
      valor_centavos: result.valor_centavos,
      replay,
    }, replay ? 200 : 201);
  }

  if (acao === "criar_fatura_fixa") {
    const fixa = validateMuseRecurringItem(body);
    if (!fixa.ok) return json({ ok: false, error: fixa.code }, fixa.status);
    const { data, error } = await adminClient().rpc("muse_create_recurring_invoice_item", {
      p_user_id: userId,
      p_card_id: fixa.value.cartaoId,
      p_category_id: fixa.value.categoriaId,
      p_description: fixa.value.descricao,
      p_value_cents: fixa.value.valorCentavos,
      p_start_date: fixa.value.dataInicio,
      p_idempotency_key: await idempotencyUuid(userId, fixa.value.idempotencyKey),
    });
    if (error) {
      const failure = mapDatabaseError(error.message);
      if (failure.status >= 500) console.error("[muse-ingest] falha inesperada", { code: error.code ?? "unknown" });
      return json({ ok: false, error: failure.code }, failure.status);
    }
    const result = (data ?? {}) as Record<string, unknown>;
    if (result.ok !== true) {
      const failure = mapDatabaseError(String(result.error_code ?? ""));
      return json({ ok: false, error: failure.code }, failure.status);
    }
    const replay = result.replayed === true;
    return json({
      ok: true,
      grupo_parcela_id: result.grupo_parcela_id,
      recibo_id: result.receipt_id,
      quantidade_itens: result.quantidade_itens,
      primeiro_mes_fatura: result.primeiro_mes_fatura,
      valor_centavos: result.valor_centavos,
      replay,
    }, replay ? 200 : 201);
  }

  if (acao === "encerrar_fatura_fixa") {
    const fim = validateMuseEndRecurring(body);
    if (!fim.ok) return json({ ok: false, error: fim.code }, fim.status);
    const { data, error } = await adminClient().rpc("muse_end_recurring_invoice_item", {
      p_user_id: userId,
      p_group_id: fim.value.grupoParcelaId,
      p_idempotency_key: await idempotencyUuid(userId, fim.value.idempotencyKey),
    });
    if (error) {
      const failure = mapDatabaseError(error.message);
      if (failure.status >= 500) console.error("[muse-ingest] falha inesperada", { code: error.code ?? "unknown" });
      return json({ ok: false, error: failure.code }, failure.status);
    }
    const result = (data ?? {}) as Record<string, unknown>;
    if (result.ok !== true) {
      const failure = mapDatabaseError(String(result.error_code ?? ""));
      return json({ ok: false, error: failure.code }, failure.status);
    }
    return json({
      ok: true,
      grupo_parcela_id: result.grupo_parcela_id,
      recibo_id: result.receipt_id,
      status: "encerrada",
      itens_removidos: result.itens_removidos,
      replay: result.replayed === true,
    }, 200);
  }

  const validation = validateMusePayload(body);
  if (!validation.ok) return json({ ok: false, error: validation.code }, validation.status);
  const transaction = validation.value;

  const { data, error } = await adminClient().rpc("muse_ingest_transaction", {
    p_user_id: userId,
    p_payload: rpcPayload(transaction),
    p_idempotency_key: await idempotencyUuid(userId, transaction.idempotencyKey),
    p_incerta: transaction.incerta,
  });
  if (error) {
    const failure = mapDatabaseError(error.message);
    if (failure.status >= 500) console.error("[muse-ingest] falha inesperada", { code: error.code ?? "unknown" });
    return json({ ok: false, error: failure.code }, failure.status);
  }
  const result = (data ?? {}) as Record<string, unknown>;
  if (result.ok !== true) {
    const failure = mapDatabaseError(String(result.error_code ?? ""));
    return json({ ok: false, error: failure.code }, failure.status);
  }

  const replay = result.replayed === true;
  return json({
    ok: true,
    transacao_id: result.transaction_id,
    recibo_id: result.receipt_id,
    status: result.status,
    valor_centavos: Math.round(Number(result.valor) * 100),
    incerta: result.incerta === true,
    replay,
  }, replay ? 200 : 201);
});
