-- Item de fatura pelo Muse (migration 20261214120000_muse_item_de_fatura.sql):
-- só o service_role chama; compra única no cartão do usuário do token pela RPC
-- canônica, no mês de fatura certo, com auditoria e idempotência. Rodam no CI
-- num banco vazio com todas as migrations aplicadas e desfazem tudo no fim.
begin;

create extension if not exists pgtap with schema extensions;

select plan(21);

-- A regra do mês, com as datas do caso real (cartão que fecha no dia 6).
select is(private.ai_invoice_month('2026-12-14'::date, 6), '2027-01', 'Compra depois do fechamento vai para a fatura seguinte');
select is(private.ai_invoice_month('2026-12-06'::date, 6), '2026-12', 'Compra no dia do fechamento fica na fatura do mês');

insert into auth.users (id, email, raw_user_meta_data, created_at) values
  ('f0000000-0000-4000-8000-0000000000e1', 'muse-fatura-dono@finflow.test',
   '{"termos_versao":"2026-08-08-offline-seguranca-ia","data_nascimento":"1990-01-01","termos_aceitos_em":"2026-09-01T00:00:00Z"}'::jsonb, now()),
  ('f0000000-0000-4000-8000-0000000000e2', 'muse-fatura-outro@finflow.test',
   '{"termos_versao":"2026-08-08-offline-seguranca-ia","data_nascimento":"1990-01-01","termos_aceitos_em":"2026-09-01T00:00:00Z"}'::jsonb, now());
insert into public.billing_settings (id) select true where not exists (select 1 from public.billing_settings);

-- Datas que valem em qualquer dia em que o CI rodar. O cartão "Fecha 31" ainda
-- não fechou; no "Fecha 1", a compra cai sempre depois do fechamento (no dia 1,
-- usa a véspera).
select set_config('teste.hoje', (now() at time zone 'America/Sao_Paulo')::date::text, true);
select set_config('teste.depois', (current_setting('teste.hoje')::date
  - case when extract(day from current_setting('teste.hoje')::date) = 1 then 1 else 0 end)::text, true);

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000e2","role":"authenticated"}', true);
insert into public.cartoes (nome, limite, dia_vencimento, dia_fechamento, user_id) values ('De outra pessoa', 1000, 10, 31, 'f0000000-0000-4000-8000-0000000000e2');

select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000e1","role":"authenticated"}', true);
insert into public.cartoes (nome, limite, dia_vencimento, dia_fechamento, user_id) values
  ('Fecha 31', 1000, 10, 31, 'f0000000-0000-4000-8000-0000000000e1'),
  ('Fecha 1', 1000, 10, 1, 'f0000000-0000-4000-8000-0000000000e1');
insert into public.categorias (nome, cor, icone, tipo, user_id) values
  ('Assinaturas do Muse', '#E76F51', 'label', 'despesa', 'f0000000-0000-4000-8000-0000000000e1'),
  ('Salário do Muse', '#2A9D8F', 'label', 'receita', 'f0000000-0000-4000-8000-0000000000e1');

select set_config('teste.fecha31', (select id::text from public.cartoes where nome = 'Fecha 31'), true);
select set_config('teste.fecha1', (select id::text from public.cartoes where nome = 'Fecha 1'), true);
select set_config('teste.despesa', (select id::text from public.categorias where nome = 'Assinaturas do Muse'), true);
select set_config('teste.receita', (select id::text from public.categorias where nome = 'Salário do Muse'), true);

-- Quem não é o servidor não chama a função.
select throws_ok(
  $$select public.muse_create_invoice_item('f0000000-0000-4000-8000-0000000000e1', 1, 1, 'Claude', 11000, current_date, gen_random_uuid())$$,
  '42501', null,
  'Usuário logado não pode chamar a criação de item do Muse'
);

reset role;
select set_config('teste.alheio', (select id::text from public.cartoes where nome = 'De outra pessoa'), true);
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

-- Depois do fechamento: fatura do mês seguinte.
select set_config('teste.criado', public.muse_create_invoice_item(
  'f0000000-0000-4000-8000-0000000000e1', current_setting('teste.fecha1')::bigint, current_setting('teste.despesa')::bigint,
  'Claude', 11000, current_setting('teste.depois')::date, 'c0000000-0000-4000-8000-000000000001'::uuid)::text, true);
select is(current_setting('teste.criado')::jsonb ->> 'replayed', 'false', 'Item criado');
select is(
  current_setting('teste.criado')::jsonb ->> 'mes_fatura',
  to_char(date_trunc('month', current_setting('teste.depois')::date) + interval '1 month', 'YYYY-MM'),
  'Depois do fechamento, entra na fatura do mês seguinte'
);
select results_eq(
  $$select descricao::text, valor, mes_fatura::text, parcela_atual, total_parcelas, pago, user_id from public.fatura_itens
    where id = (current_setting('teste.criado')::jsonb ->> 'fatura_item_id')::bigint$$,
  $$select 'Claude'::text, 110.00::numeric, current_setting('teste.criado')::jsonb ->> 'mes_fatura', 1, 1, false, 'f0000000-0000-4000-8000-0000000000e1'::uuid$$,
  'Compra única (1 de 1), em aberto, do dono do token'
);

-- Antes do fechamento: fatura do próprio mês.
select is(
  public.muse_create_invoice_item(
    'f0000000-0000-4000-8000-0000000000e1', current_setting('teste.fecha31')::bigint, current_setting('teste.despesa')::bigint,
    'Antes do fechamento', 1000, current_setting('teste.hoje')::date, 'c0000000-0000-4000-8000-000000000002'::uuid) ->> 'mes_fatura',
  to_char(current_setting('teste.hoje')::date, 'YYYY-MM'),
  'Antes do fechamento, entra na fatura do mês'
);

-- Auditoria com a origem e a cópia do item.
select is(
  (select payload_snapshot ->> 'origem' from public.ai_action_audit
   where action_type = 'muse_create_fatura_item' and event_type = 'succeeded' and idempotency_key = 'c0000000-0000-4000-8000-000000000001'),
  'muse', 'A auditoria registra a origem'
);
select is(
  (select payload_snapshot -> 'criado' ->> 'fatura_item_id' from public.ai_action_audit
   where action_type = 'muse_create_fatura_item' and event_type = 'succeeded' and idempotency_key = 'c0000000-0000-4000-8000-000000000001'),
  current_setting('teste.criado')::jsonb ->> 'fatura_item_id', 'A auditoria guarda o que foi criado'
);

-- Replay: mesmo recibo, sem duplicar.
select set_config('teste.replay', public.muse_create_invoice_item(
  'f0000000-0000-4000-8000-0000000000e1', current_setting('teste.fecha1')::bigint, current_setting('teste.despesa')::bigint,
  'Claude', 11000, current_setting('teste.depois')::date, 'c0000000-0000-4000-8000-000000000001'::uuid)::text, true);
select is(current_setting('teste.replay')::jsonb ->> 'replayed', 'true', 'Mesma chave e mesmo conteúdo é replay');
select is(current_setting('teste.replay')::jsonb - 'replayed', current_setting('teste.criado')::jsonb - 'replayed', 'O replay devolve o mesmo recibo');
select is((select count(*)::integer from public.fatura_itens where descricao = 'Claude'), 1, 'O replay não duplica o item');

select throws_ok(
  $$select public.muse_create_invoice_item('f0000000-0000-4000-8000-0000000000e1', current_setting('teste.fecha1')::bigint,
    current_setting('teste.despesa')::bigint, 'Claude', 12000, current_setting('teste.depois')::date, 'c0000000-0000-4000-8000-000000000001'::uuid)$$,
  'P0001', 'OFFLINE_IDEMPOTENCY_CONFLICT', 'Mesma chave com outro valor é conflito'
);

-- Recusas.
select throws_ok(
  $$select public.muse_create_invoice_item('f0000000-0000-4000-8000-0000000000e1', current_setting('teste.alheio')::bigint,
    current_setting('teste.despesa')::bigint, 'Recusado', 1000, current_setting('teste.hoje')::date, gen_random_uuid())$$,
  'P0001', 'AI_CARD_NOT_FOUND', 'Cartão de outra pessoa'
);
select throws_ok(
  $$select public.muse_create_invoice_item('f0000000-0000-4000-8000-0000000000e1', current_setting('teste.fecha31')::bigint,
    current_setting('teste.receita')::bigint, 'Recusado', 1000, current_setting('teste.hoje')::date, gen_random_uuid())$$,
  'P0001', 'AI_CATEGORY_NOT_FOUND_OR_INCOMPATIBLE', 'Categoria de receita'
);
select throws_ok(
  $$select public.muse_create_invoice_item('f0000000-0000-4000-8000-0000000000e1', current_setting('teste.fecha31')::bigint,
    current_setting('teste.despesa')::bigint, 'Recusado', 1000, current_setting('teste.hoje')::date + 1, gen_random_uuid())$$,
  'P0001', 'MUSE_FUTURE_PURCHASE_DATE', 'Compra com data futura'
);
select throws_ok(
  $$select public.muse_create_invoice_item('f0000000-0000-4000-8000-0000000000e1', current_setting('teste.fecha31')::bigint,
    current_setting('teste.despesa')::bigint, 'Recusado', 1000, current_setting('teste.hoje')::date - 70, gen_random_uuid())$$,
  'P0001', 'AI_INVOICE_CLOSED', 'Fatura já fechada'
);
select throws_ok(
  $$select public.muse_create_invoice_item('f0000000-0000-4000-8000-0000000000e1', current_setting('teste.fecha31')::bigint,
    current_setting('teste.despesa')::bigint, 'Recusado', 500000, current_setting('teste.hoje')::date, gen_random_uuid())$$,
  'P0001', 'AI_CARD_LIMIT_EXCEEDED', 'Acima do limite do cartão'
);
select throws_ok(
  $$select public.muse_create_invoice_item('f0000000-0000-4000-8000-0000000000e1', current_setting('teste.fecha31')::bigint,
    current_setting('teste.despesa')::bigint, 'Recusado', 0, current_setting('teste.hoje')::date, gen_random_uuid())$$,
  'P0001', 'MUSE_INVALID_REQUEST', 'Valor zero'
);
select is((select count(*)::integer from public.fatura_itens where descricao = 'Recusado'), 0, 'Nenhuma recusa deixa item no banco');
select is((select count(*)::integer from public.ai_action_audit where action_type = 'muse_create_fatura_item' and event_type = 'succeeded'), 2, 'Só os itens criados viram auditoria de sucesso');

select * from finish();

rollback;
