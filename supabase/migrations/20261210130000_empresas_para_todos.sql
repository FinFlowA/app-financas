-- Controle empresarial liberado para todos os usuários (por enquanto).
--
-- Até os planos definirem quem pode ter empresas, qualquer pessoa logada cria
-- empresas, com o limite de 30 por pessoa. A tabela private.empresas_liberadas
-- continua existindo, sem uso, para quando os planos voltarem a restringir.
--
-- Reverter: recriar public.empresas_disponiveis() e
-- private.finflow_validar_empresa() como em 20261210120000_empresas_e_espacos.sql
-- (com a checagem de private.empresas_liberadas).

CREATE OR REPLACE FUNCTION "public"."empresas_disponiveis"() RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select auth.uid() is not null;
$$;

CREATE OR REPLACE FUNCTION "private"."finflow_validar_empresa"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if tg_op = 'INSERT' then
    if (select count(*) from public.empresas e where e.user_id = new.user_id) >= 30 then
      raise exception using errcode = 'P0001', message = 'FINFLOW_EMPRESAS_LIMITE';
    end if;
  else
    new.user_id := old.user_id;
    new.created_at := old.created_at;
  end if;
  new.nome := btrim(new.nome);
  new.documento := nullif(btrim(coalesce(new.documento, '')), '');
  new.updated_at := pg_catalog.clock_timestamp();
  return new;
end;
$$;
