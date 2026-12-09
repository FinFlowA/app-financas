-- Ingestão de lançamentos pelo Muse (assistente pessoal externo).
--
-- O Muse envia receitas e despesas únicas que o dono da conta já confirmou,
-- pela Edge Function `muse-ingest` (token próprio, guardado como hash no
-- secret MUSE_INGEST_API_KEYS). A Edge Function chama esta função com o
-- service_role; ninguém mais pode chamá-la.
--
--   * public.muse_ingest_transaction: age como o dono do token só dentro
--     desta transação e chama a RPC canônica public.execute_manual_financial_action
--     ('create_transaction'). Assim valem as mesmas regras do site: conta e
--     categoria do usuário (ou compartilhadas), categoria compatível com o
--     tipo, conta ativa, tetos anti-abuso, limites do plano, lock por usuário,
--     recibo em private.offline_action_receipts e idempotência (mesma chave e
--     mesmo payload devolvem o recibo; payload diferente é conflito).
--     Depois marca `incerta` (a trigger finflow_normalizar_incerta só a
--     mantém em lançamento pendente), registra a origem em
--     ai_transaction_origins e a auditoria em ai_action_audit.
--   * ai_transaction_origins aceita a origem 'muse' além de 'ai'.
--
-- Reverter: drop function public.muse_ingest_transaction(uuid, jsonb, uuid, boolean);
--   ATENÇÃO: o delete abaixo apaga a marcação de origem dos lançamentos já
--   criados pelo Muse (os lançamentos continuam). Com lançamentos reais, prefira
--   só o drop da função e manter o check aceitando 'muse'.
--   delete from public.ai_transaction_origins where source = 'muse';
--   alter table public.ai_transaction_origins drop constraint ai_transaction_origins_source_check;
--   alter table public.ai_transaction_origins add constraint ai_transaction_origins_source_check check (source = 'ai').

ALTER TABLE "public"."ai_transaction_origins" DROP CONSTRAINT IF EXISTS "ai_transaction_origins_source_check";
ALTER TABLE "public"."ai_transaction_origins" ADD CONSTRAINT "ai_transaction_origins_source_check" CHECK (("source" = ANY (ARRAY['ai'::"text", 'muse'::"text"])));

CREATE OR REPLACE FUNCTION "public"."muse_ingest_transaction"("p_user_id" "uuid", "p_payload" "jsonb", "p_idempotency_key" "uuid", "p_incerta" boolean DEFAULT false) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  resposta jsonb;
  anterior jsonb;
  id_lancamento bigint;
  reaplicado boolean;
  linha record;
begin
  if p_user_id is null or not exists (select 1 from auth.users u where u.id = p_user_id) then
    raise exception using errcode = 'P0001', message = 'MUSE_USER_NOT_FOUND';
  end if;
  if p_payload is null or pg_catalog.jsonb_typeof(p_payload) <> 'object' or p_idempotency_key is null then
    raise exception using errcode = 'P0001', message = 'MUSE_INVALID_REQUEST';
  end if;
  -- Só receita ou despesa única: transferências, objetivos, parcelas, fixas e
  -- faturas não entram por aqui (a RPC também recusaria campos estranhos).
  if coalesce(p_payload ->> 'frequency', '') <> 'unica'
     or coalesce(p_payload ->> 'type', '') not in ('receita', 'despesa') then
    raise exception using errcode = 'P0001', message = 'MUSE_UNSUPPORTED_TRANSACTION';
  end if;

  -- `incerta` não faz parte do payload da RPC: a mesma chave com outra
  -- marcação também é conflito.
  select a.payload_snapshot into anterior
  from public.ai_action_audit a
  where a.user_id = p_user_id
    and a.action_type = 'muse_create_transaction'
    and a.event_type = 'succeeded'
    and a.idempotency_key = p_idempotency_key::text
  order by a.id
  limit 1;
  if anterior is not null and coalesce((anterior ->> 'incerta')::boolean, false) is distinct from coalesce(p_incerta, false) then
    raise exception using errcode = 'P0001', message = 'OFFLINE_IDEMPOTENCY_CONFLICT';
  end if;

  -- Age como o dono do token apenas nesta transação: auth.uid() e o papel
  -- "authenticated" fazem a RPC canônica e as triggers (perfil, plano, tetos)
  -- tratarem o pedido como se viesse do próprio usuário.
  perform pg_catalog.set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform pg_catalog.set_config('request.jwt.claim.role', 'authenticated', true);
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', p_user_id, 'role', 'authenticated')::text,
    true
  );

  resposta := public.execute_manual_financial_action(
    'create_transaction', p_payload, p_idempotency_key, p_user_id, pg_catalog.clock_timestamp()
  );
  if coalesce((resposta ->> 'ok')::boolean, false) is not true then
    -- Ex.: OFFLINE_RATE_LIMITED. Nada foi criado.
    return resposta;
  end if;

  id_lancamento := (resposta -> 'result' -> 'transaction_ids' ->> 0)::bigint;
  reaplicado := coalesce((resposta ->> 'replayed')::boolean, false);
  if id_lancamento is null then
    raise exception using errcode = 'P0001', message = 'MUSE_SERVER_NOT_CONFIRMED';
  end if;

  if not reaplicado then
    if coalesce(p_incerta, false) then
      update public.transacoes set incerta = true where id = id_lancamento and user_id = p_user_id;
    end if;
    insert into public.ai_transaction_origins (transaction_id, user_id, source)
    values (id_lancamento, p_user_id, 'muse');
  end if;

  insert into public.ai_action_audit (user_id, action_type, event_type, payload_snapshot, result, idempotency_key)
  values (
    p_user_id,
    'muse_create_transaction',
    case when reaplicado then 'replayed' else 'succeeded' end,
    p_payload || pg_catalog.jsonb_build_object('incerta', coalesce(p_incerta, false)),
    resposta,
    p_idempotency_key::text
  );

  select t.status, t.valor, t.incerta into linha from public.transacoes t where t.id = id_lancamento;
  return pg_catalog.jsonb_build_object(
    'ok', true,
    'replayed', reaplicado,
    'receipt_id', resposta ->> 'receipt_id',
    'transaction_id', id_lancamento,
    'status', linha.status,
    'valor', linha.valor,
    'incerta', coalesce(linha.incerta, false)
  );
end;
$$;

ALTER FUNCTION "public"."muse_ingest_transaction"("p_user_id" "uuid", "p_payload" "jsonb", "p_idempotency_key" "uuid", "p_incerta" boolean) OWNER TO "postgres";

COMMENT ON FUNCTION "public"."muse_ingest_transaction"("p_user_id" "uuid", "p_payload" "jsonb", "p_idempotency_key" "uuid", "p_incerta" boolean) IS 'Ingestão do Muse: cria receita ou despesa única do usuário do token pela RPC canônica, com origem e auditoria. Só o service_role (Edge Function muse-ingest) pode chamar.';

REVOKE ALL ON FUNCTION "public"."muse_ingest_transaction"("p_user_id" "uuid", "p_payload" "jsonb", "p_idempotency_key" "uuid", "p_incerta" boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."muse_ingest_transaction"("p_user_id" "uuid", "p_payload" "jsonb", "p_idempotency_key" "uuid", "p_incerta" boolean) FROM "anon", "authenticated";
GRANT EXECUTE ON FUNCTION "public"."muse_ingest_transaction"("p_user_id" "uuid", "p_payload" "jsonb", "p_idempotency_key" "uuid", "p_incerta" boolean) TO "service_role";
