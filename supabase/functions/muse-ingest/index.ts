// POST /functions/v1/muse-ingest — o Muse cria receitas e despesas únicas já
// confirmadas pelo dono da conta. Autenticação: `Authorization: Bearer <token>`,
// conferido pelo hash em MUSE_INGEST_API_KEYS (nunca o token em si). A escrita
// passa pela função muse_ingest_transaction, que chama a RPC canônica do site.
// Detalhes em docs/INTEGRACAO_MUSE.md.
import { HttpRequestError, json, readJsonRequest } from "../_shared/http.ts";
import { adminClient } from "../_shared/supabase.ts";
import { idempotencyUuid, mapDatabaseError, MUSE_FIELDS, parseMuseKeys, rpcPayload, userForToken, validateMusePayload } from "./core.ts";

const MAX_BYTES = 4_096;

Deno.serve(async (req) => {
  // Integração servidor a servidor: sem CORS nem pré-voo de navegador.
  if (req.method !== "POST") return json({ ok: false, error: "METHOD_NOT_ALLOWED" }, 405);

  const keys = parseMuseKeys(Deno.env.get("MUSE_INGEST_API_KEYS"));
  if (!keys.length) return json({ ok: false, error: "MUSE_INGEST_DISABLED" }, 503);

  const authorization = req.headers.get("Authorization") ?? "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  const userId = await userForToken(token, keys);
  if (!userId) return json({ ok: false, error: "MUSE_INVALID_TOKEN" }, 401);

  let body: Record<string, unknown>;
  try {
    body = (await readJsonRequest(req, { maxBytes: MAX_BYTES, allowedFields: MUSE_FIELDS })).body;
  } catch (error) {
    if (error instanceof HttpRequestError) {
      // Campo fora da lista também é erro de validação, não de formato.
      const status = error.message === "INVALID_REQUEST_FIELDS" ? 422 : error.status;
      return json({ ok: false, error: `MUSE_${error.message}` }, status);
    }
    return json({ ok: false, error: "MUSE_INVALID_JSON" }, 400);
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
