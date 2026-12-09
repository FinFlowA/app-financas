-- Fornecedor nas compras do cartão (complemento de clientes e fornecedores).
--
-- Uma compra no cartão (`fatura_itens`) pode apontar o fornecedor, opcional,
-- como as despesas. A compra é criada pela RPC financeira; o fornecedor é
-- gravado em seguida por `definir_fornecedor_da_compra`, que só altera esse
-- campo (vale também para compra de fatura já paga, porque não mexe em valor).
--
--   * fatura_itens.contato_id: opcional; excluir o contato deixa a compra sem ele.
--   * private.finflow_validar_contato_da_compra: contato do dono da compra,
--     fornecedor (ou ambos), da mesma empresa do cartão; itens sintéticos da
--     fatura (pagamento parcial, saldo anterior) não têm fornecedor. Parcela ou
--     repetição nova de uma série herda o fornecedor da série.
--   * public.definir_fornecedor_da_compra(item, contato, serie): grava ou tira
--     o fornecedor de uma compra ou das cobranças abertas da série.
--
-- Reverter: drop function public.definir_fornecedor_da_compra(bigint, bigint, boolean);
--   drop trigger finflow_validar_contato on public.fatura_itens;
--   drop function private.finflow_validar_contato_da_compra();
--   alter table public.fatura_itens drop column contato_id;

ALTER TABLE "public"."fatura_itens" ADD COLUMN IF NOT EXISTS "contato_id" bigint REFERENCES "public"."contatos"("id") ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS "fatura_itens_contato_idx" ON "public"."fatura_itens" USING "btree" ("contato_id") WHERE ("contato_id" IS NOT NULL);

CREATE OR REPLACE FUNCTION "private"."finflow_validar_contato_da_compra"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  contato public.contatos%rowtype;
  espaco bigint;
begin
  -- Parcela ou repetição nova da série herda o fornecedor dela.
  if tg_op = 'INSERT' and new.contato_id is null and new.grupo_parcela_id is not null then
    select f.contato_id into new.contato_id from public.fatura_itens f
    where f.user_id = new.user_id
      and (f.id = new.grupo_parcela_id or f.grupo_parcela_id = new.grupo_parcela_id)
      and f.contato_id is not null
    order by f.id limit 1;
  end if;
  if new.contato_id is null then return new; end if;
  if tg_op = 'UPDATE' and new.contato_id is not distinct from old.contato_id
     and new.cartao_id is not distinct from old.cartao_id then
    return new;
  end if;
  select * into contato from public.contatos c where c.id = new.contato_id;
  if not found or contato.user_id <> new.user_id then
    raise exception using errcode = 'P0001', message = 'FINFLOW_CONTATO_INVALIDO';
  end if;
  if new.descricao = 'Pagamento parcial da fatura'
     or coalesce(new.descricao, '') ~ '^Saldo da fatura anterior \(.+\)$' then
    raise exception using errcode = 'P0001', message = 'FINFLOW_CONTATO_SO_RECEITA_DESPESA';
  end if;
  select c.empresa_id into espaco from public.cartoes c where c.id = new.cartao_id;
  if espaco is distinct from contato.empresa_id then
    raise exception using errcode = 'P0001', message = 'FINFLOW_ESPACO_DIFERENTE';
  end if;
  if contato.tipo = 'cliente' then
    raise exception using errcode = 'P0001', message = 'FINFLOW_CONTATO_TIPO';
  end if;
  return new;
end;
$$;
ALTER FUNCTION "private"."finflow_validar_contato_da_compra"() OWNER TO "postgres";
REVOKE ALL ON FUNCTION "private"."finflow_validar_contato_da_compra"() FROM PUBLIC;
CREATE OR REPLACE TRIGGER "finflow_validar_contato" BEFORE INSERT OR UPDATE OF "contato_id", "cartao_id" ON "public"."fatura_itens" FOR EACH ROW EXECUTE FUNCTION "private"."finflow_validar_contato_da_compra"();

CREATE OR REPLACE FUNCTION "public"."definir_fornecedor_da_compra"("p_item_id" bigint, "p_contato_id" bigint, "p_serie" boolean DEFAULT false) RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  caller uuid := auth.uid();
  item public.fatura_itens%rowtype;
  grupo bigint;
  alterados integer;
begin
  if caller is null then
    raise exception using errcode = 'P0001', message = 'AUTH_REQUIRED';
  end if;
  select * into item from public.fatura_itens f where f.id = p_item_id and f.user_id = caller;
  if not found then
    raise exception using errcode = 'P0001', message = 'FINFLOW_COMPRA_INVALIDA';
  end if;
  grupo := coalesce(item.grupo_parcela_id, item.id);
  update public.fatura_itens f set contato_id = p_contato_id
  where f.user_id = caller
    and (f.id = item.id or (p_serie and not f.pago and (f.id = grupo or f.grupo_parcela_id = grupo)))
    and f.contato_id is distinct from p_contato_id;
  get diagnostics alterados = row_count;
  return alterados;
end;
$$;
ALTER FUNCTION "public"."definir_fornecedor_da_compra"(bigint, bigint, boolean) OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."definir_fornecedor_da_compra"(bigint, bigint, boolean) FROM PUBLIC, "anon";
GRANT EXECUTE ON FUNCTION "public"."definir_fornecedor_da_compra"(bigint, bigint, boolean) TO "authenticated";
