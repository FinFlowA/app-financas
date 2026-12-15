-- Conectar o Muse pelo próprio site ou app (complemento de
-- 20261216120000_muse_api_completa.sql).
--
-- Até aqui, o token do Muse só existia no secret MUSE_INGEST_API_KEYS, que
-- depende de alguém mexer no servidor. Agora cada pessoa gera e desconecta o
-- próprio token:
--
--   * private.muse_conexoes guarda só o hash SHA-256 e o final do token. O
--     token aparece uma única vez, na criação.
--   * criar_conexao_muse exige login com senha nos últimos 10 minutos, como a
--     exclusão de conta: o token dá acesso à conta sem a verificação em duas
--     etapas. Até 3 conexões ativas e 10 criações por dia por pessoa.
--   * A permissão é 'leitura' (só consultar) ou 'completa'.
--   * muse_autenticar é o que a Edge Function usa para achar o dono do token;
--     só o service_role chama.
--
-- Os tokens do secret continuam valendo, com acesso completo.
--
-- Reverter: drop function public.muse_autenticar(text);
-- drop function public.desconectar_muse(uuid);
-- drop function public.listar_conexoes_muse();
-- drop function public.criar_conexao_muse(text);
-- drop table private.muse_conexoes.
-- ATENÇÃO: isso desconecta todo mundo que conectou pela tela. Publique antes a
-- versão anterior da função muse-ingest. Os tokens não podem ser recuperados:
-- cada pessoa precisa conectar de novo.

CREATE TABLE IF NOT EXISTS "private"."muse_conexoes" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL PRIMARY KEY,
    "user_id" "uuid" NOT NULL REFERENCES "auth"."users"("id") ON DELETE CASCADE,
    "permissao" "text" NOT NULL,
    "token_hash" "text" NOT NULL UNIQUE,
    "final_do_token" "text" NOT NULL,
    "criada_em" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    "ultimo_uso_em" timestamp with time zone,
    "revogada_em" timestamp with time zone,
    CONSTRAINT "muse_conexoes_permissao_check" CHECK (("permissao" = ANY (ARRAY['leitura'::"text", 'completa'::"text"]))),
    CONSTRAINT "muse_conexoes_token_hash_check" CHECK (("token_hash" ~ '^[0-9a-f]{64}$'::"text"))
);
ALTER TABLE "private"."muse_conexoes" OWNER TO "postgres";
CREATE INDEX IF NOT EXISTS "muse_conexoes_user_id_idx" ON "private"."muse_conexoes" USING "btree" ("user_id");
ALTER TABLE "private"."muse_conexoes" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "private"."muse_conexoes" FROM PUBLIC, "anon", "authenticated";


CREATE OR REPLACE FUNCTION "public"."criar_conexao_muse"("p_permissao" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  caller uuid := auth.uid();
  ultimo_login bigint;
  token text;
  conexao private.muse_conexoes%rowtype;
begin
  if caller is null then raise exception using errcode = 'P0001', message = 'AUTH_REQUIRED'; end if;
  if p_permissao is null or p_permissao not in ('leitura', 'completa') then
    raise exception using errcode = 'P0001', message = 'MUSE_INVALID_PERMISSION';
  end if;

  -- Login recente, a mesma regra de delete_user.
  select pg_catalog.max((e.value ->> 'timestamp')::bigint) into ultimo_login
  from pg_catalog.jsonb_array_elements(coalesce(auth.jwt() -> 'amr', '[]'::jsonb)) e;
  if ultimo_login is null or pg_catalog.to_timestamp(ultimo_login) < pg_catalog.clock_timestamp() - interval '10 minutes' then
    raise exception using errcode = 'P0001', message = 'AUTH_STEP_UP_REQUIRED';
  end if;

  -- Duas criações ao mesmo tempo não passam do limite.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(caller::text, 81277));
  if (select pg_catalog.count(*) from private.muse_conexoes c where c.user_id = caller and c.revogada_em is null) >= 3
     or (select pg_catalog.count(*) from private.muse_conexoes c where c.user_id = caller and c.criada_em > pg_catalog.clock_timestamp() - interval '1 day') >= 10 then
    raise exception using errcode = 'P0001', message = 'MUSE_CONNECTION_LIMIT';
  end if;

  -- 256 bits aleatórios em base64url; o prefixo ajuda a reconhecer o token.
  token := 'ffm_' || pg_catalog.rtrim(pg_catalog.translate(pg_catalog.encode(extensions.gen_random_bytes(32), 'base64'), '+/', '-_'), '=');
  insert into private.muse_conexoes (user_id, permissao, token_hash, final_do_token)
  values (caller, p_permissao, pg_catalog.encode(extensions.digest(pg_catalog.convert_to(token, 'UTF8'), 'sha256'), 'hex'), pg_catalog.right(token, 4))
  returning * into conexao;
  insert into public.ai_action_audit (user_id, action_type, event_type, payload_snapshot)
  values (caller, 'muse_conexao', 'created', pg_catalog.jsonb_build_object('conexao_id', conexao.id, 'permissao', p_permissao));

  return pg_catalog.jsonb_build_object('id', conexao.id, 'permissao', conexao.permissao, 'final_do_token', conexao.final_do_token,
    'criada_em', conexao.criada_em, 'ultimo_uso_em', null, 'token', token);
end;
$$;
ALTER FUNCTION "public"."criar_conexao_muse"("text") OWNER TO "postgres";
COMMENT ON FUNCTION "public"."criar_conexao_muse"("text") IS 'Gera o token do Muse para quem está logado e o devolve uma única vez. Exige login recente.';
REVOKE ALL ON FUNCTION "public"."criar_conexao_muse"("text") FROM PUBLIC, "anon", "service_role";
GRANT EXECUTE ON FUNCTION "public"."criar_conexao_muse"("text") TO "authenticated";


CREATE OR REPLACE FUNCTION "public"."listar_conexoes_muse"() RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'id', c.id, 'permissao', c.permissao, 'final_do_token', c.final_do_token, 'criada_em', c.criada_em, 'ultimo_uso_em', c.ultimo_uso_em
  ) order by c.criada_em desc), '[]'::jsonb)
  from private.muse_conexoes c
  where c.user_id = (select auth.uid()) and c.revogada_em is null;
$$;
ALTER FUNCTION "public"."listar_conexoes_muse"() OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."listar_conexoes_muse"() FROM PUBLIC, "anon", "service_role";
GRANT EXECUTE ON FUNCTION "public"."listar_conexoes_muse"() TO "authenticated";


CREATE OR REPLACE FUNCTION "public"."desconectar_muse"("p_id" "uuid") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  caller uuid := auth.uid();
begin
  if caller is null then raise exception using errcode = 'P0001', message = 'AUTH_REQUIRED'; end if;
  -- Sem senha de propósito: desconectar precisa ser rápido.
  update private.muse_conexoes c set revogada_em = pg_catalog.clock_timestamp()
  where c.id = p_id and c.user_id = caller and c.revogada_em is null;
  if not found then return false; end if;
  insert into public.ai_action_audit (user_id, action_type, event_type, payload_snapshot)
  values (caller, 'muse_conexao', 'cancelled', pg_catalog.jsonb_build_object('conexao_id', p_id));
  return true;
end;
$$;
ALTER FUNCTION "public"."desconectar_muse"("uuid") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."desconectar_muse"("uuid") FROM PUBLIC, "anon", "service_role";
GRANT EXECUTE ON FUNCTION "public"."desconectar_muse"("uuid") TO "authenticated";


CREATE OR REPLACE FUNCTION "public"."muse_autenticar"("p_token_hash" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  conexao private.muse_conexoes%rowtype;
begin
  select * into conexao from private.muse_conexoes c where c.token_hash = p_token_hash and c.revogada_em is null;
  if not found then return null; end if;
  -- "Último uso" com folga de um minuto, para não escrever a cada consulta.
  if conexao.ultimo_uso_em is null or conexao.ultimo_uso_em < pg_catalog.clock_timestamp() - interval '1 minute' then
    update private.muse_conexoes c set ultimo_uso_em = pg_catalog.clock_timestamp() where c.id = conexao.id;
  end if;
  return pg_catalog.jsonb_build_object('usuario_id', conexao.user_id, 'permissao', conexao.permissao);
end;
$$;
ALTER FUNCTION "public"."muse_autenticar"("text") OWNER TO "postgres";
COMMENT ON FUNCTION "public"."muse_autenticar"("text") IS 'Dono e permissão de um token do Muse, pelo hash. Só o service_role (Edge Function muse-ingest) pode chamar.';
REVOKE ALL ON FUNCTION "public"."muse_autenticar"("text") FROM PUBLIC, "anon", "authenticated";
GRANT EXECUTE ON FUNCTION "public"."muse_autenticar"("text") TO "service_role";
