-- Compra fixa no cartão pelo Muse (migration 20261215120000_muse_fatura_fixa.sql):
-- cria os 60 itens mensais como o site e encerra removendo só as cobranças
-- futuras e não pagas. Rodam no CI num banco vazio com todas as migrations
-- aplicadas e desfazem tudo no fim.
begin;

create extension if not exists pgtap with schema extensions;

select plan(32);

insert into auth.users (id, email, raw_user_meta_data, created_at) values
  ('f0000000-0000-4000-8000-0000000000f1', 'muse-fixa-dono@finflow.test',
   '{"termos_versao":"2026-08-08-offline-seguranca-ia","data_nascimento":"1990-01-01","termos_aceitos_em":"2026-09-01T00:00:00Z"}'::jsonb, now()),
  ('f0000000-0000-4000-8000-0000000000f2', 'muse-fixa-outro@finflow.test',
   '{"termos_versao":"2026-08-08-offline-seguranca-ia","data_nascimento":"1990-01-01","termos_aceitos_em":"2026-09-01T00:00:00Z"}'::jsonb, now());
insert into public.billing_settings (id) select true where not exists (select 1 from public.billing_settings);

-- Datas que valem em qualquer dia: a fixa do caso real começa no dia 14 do mês
-- que vem (futura); a outra começa hoje, num cartão que ainda não fechou.
select set_config('teste.hoje', (now() at time zone 'America/Sao_Paulo')::date::text, true);
select set_config('teste.dia14', (date_trunc('month', current_setting('teste.hoje')::date) + interval '1 month 13 days')::date::text, true);

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000f2","role":"authenticated"}', true);
insert into public.cartoes (nome, limite, dia_vencimento, dia_fechamento, user_id) values ('De outra pessoa', 1000, 10, 31, 'f0000000-0000-4000-8000-0000000000f2');

select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000f1","role":"authenticated"}', true);
insert into public.cartoes (nome, limite, dia_vencimento, dia_fechamento, user_id) values
  ('Fecha 6', 1000, 10, 6, 'f0000000-0000-4000-8000-0000000000f1'),
  ('Fecha 31', 1000, 10, 31, 'f0000000-0000-4000-8000-0000000000f1');
insert into public.categorias (nome, cor, icone, tipo, user_id) values
  ('Educação do Muse', '#E76F51', 'label', 'despesa', 'f0000000-0000-4000-8000-0000000000f1'),
  ('Salário do Muse', '#2A9D8F', 'label', 'receita', 'f0000000-0000-4000-8000-0000000000f1');
select set_config('teste.fecha6', (select id::text from public.cartoes where nome = 'Fecha 6'), true);
select set_config('teste.fecha31', (select id::text from public.cartoes where nome = 'Fecha 31'), true);
select set_config('teste.despesa', (select id::text from public.categorias where nome = 'Educação do Muse'), true);
select set_config('teste.receita', (select id::text from public.categorias where nome = 'Salário do Muse'), true);

-- A mesma fixa criada pelo site, para comparar, e uma compra parcelada.
select public.execute_manual_financial_action('create_card_purchase', jsonb_build_object(
  'card_id', current_setting('teste.fecha6')::bigint, 'category_id', current_setting('teste.despesa')::bigint,
  'description', 'Do site', 'value', 110, 'purchase_date', current_setting('teste.dia14'),
  'frequency', 'mensal', 'recurrence_count', 60), gen_random_uuid(), 'f0000000-0000-4000-8000-0000000000f1', clock_timestamp());
select public.execute_manual_financial_action('create_card_purchase', jsonb_build_object(
  'card_id', current_setting('teste.fecha31')::bigint, 'category_id', current_setting('teste.despesa')::bigint,
  'description', 'Parcelada', 'value', 30, 'purchase_date', current_setting('teste.hoje'),
  'frequency', 'parcelada', 'installments', 3), gen_random_uuid(), 'f0000000-0000-4000-8000-0000000000f1', clock_timestamp());
select set_config('teste.parcelada', (select min(id)::text from public.fatura_itens where descricao like 'Parcelada%'), true);

-- Quem não é o servidor não chama as funções.
select throws_ok(
  $$select public.muse_create_recurring_invoice_item('f0000000-0000-4000-8000-0000000000f1', 1, 1, 'Claude', 11000, current_date, gen_random_uuid())$$,
  '42501', null, 'Usuário logado não cria fixa pela função do Muse'
);
select throws_ok(
  $$select public.muse_end_recurring_invoice_item('f0000000-0000-4000-8000-0000000000f1', 1, gen_random_uuid())$$,
  '42501', null, 'Usuário logado não encerra fixa pela função do Muse'
);

reset role;
select set_config('teste.alheio', (select id::text from public.cartoes where nome = 'De outra pessoa'), true);
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

-- Criar, com início futuro: cartão que fecha no dia 6, cobrança no dia 14.
select set_config('teste.criada', public.muse_create_recurring_invoice_item(
  'f0000000-0000-4000-8000-0000000000f1', current_setting('teste.fecha6')::bigint, current_setting('teste.despesa')::bigint,
  'Claude', 11000, current_setting('teste.dia14')::date, 'd0000000-0000-4000-8000-000000000001'::uuid)::text, true);
select is(current_setting('teste.criada')::jsonb ->> 'replayed', 'false', 'Fixa criada');
select is(current_setting('teste.criada')::jsonb ->> 'quantidade_itens', '60', 'São 60 meses, como no site');
select is(
  current_setting('teste.criada')::jsonb ->> 'primeiro_mes_fatura',
  to_char(current_setting('teste.dia14')::date + interval '1 month', 'YYYY-MM'),
  'Fechamento no dia 6: a cobrança do dia 14 cai na fatura do mês seguinte'
);
select results_eq(
  $$select parcela_atual, total_parcelas, data_compra, mes_fatura::text, valor, pago, categoria_id from public.fatura_itens
    where grupo_parcela_id = (current_setting('teste.criada')::jsonb ->> 'grupo_parcela_id')::bigint order by parcela_atual$$,
  $$select parcela_atual, total_parcelas, data_compra, mes_fatura::text, valor, pago, categoria_id from public.fatura_itens
    where descricao = 'Do site (Fixa)' order by parcela_atual$$,
  'Os itens são iguais aos de uma fixa criada pelo site'
);
select is((select count(*)::integer from public.fatura_itens where descricao = 'Claude (Fixa)'), 60, 'Todos com "(Fixa)" na descrição');
select is((select max(parcela_atual) from public.fatura_itens where descricao = 'Claude (Fixa)'), 60, 'parcela_atual vai até 60');
select is(
  (select payload_snapshot ->> 'origem' from public.ai_action_audit where action_type = 'muse_create_fatura_fixa' and event_type = 'succeeded'),
  'muse', 'A auditoria registra a origem da fixa'
);

select set_config('teste.replay', public.muse_create_recurring_invoice_item(
  'f0000000-0000-4000-8000-0000000000f1', current_setting('teste.fecha6')::bigint, current_setting('teste.despesa')::bigint,
  'Claude', 11000, current_setting('teste.dia14')::date, 'd0000000-0000-4000-8000-000000000001'::uuid)::text, true);
select is(current_setting('teste.replay')::jsonb ->> 'replayed', 'true', 'Mesma chave e mesmo conteúdo é replay');
select is(current_setting('teste.replay')::jsonb - 'replayed', current_setting('teste.criada')::jsonb - 'replayed', 'O replay devolve o mesmo recibo');
select is((select count(*)::integer from public.fatura_itens where descricao = 'Claude (Fixa)'), 60, 'O replay não duplica a fixa');
select throws_ok(
  $$select public.muse_create_recurring_invoice_item('f0000000-0000-4000-8000-0000000000f1', current_setting('teste.fecha6')::bigint,
    current_setting('teste.despesa')::bigint, 'Claude', 12000, current_setting('teste.dia14')::date, 'd0000000-0000-4000-8000-000000000001'::uuid)$$,
  'P0001', 'OFFLINE_IDEMPOTENCY_CONFLICT', 'Mesma chave com outro valor é conflito'
);

-- Recusas na criação.
select throws_ok(
  $$select public.muse_create_recurring_invoice_item('f0000000-0000-4000-8000-0000000000f1', current_setting('teste.alheio')::bigint,
    current_setting('teste.despesa')::bigint, 'Recusada', 1000, current_setting('teste.hoje')::date, gen_random_uuid())$$,
  'P0001', 'AI_CARD_NOT_FOUND', 'Cartão de outra pessoa'
);
select throws_ok(
  $$select public.muse_create_recurring_invoice_item('f0000000-0000-4000-8000-0000000000f1', current_setting('teste.fecha6')::bigint,
    current_setting('teste.receita')::bigint, 'Recusada', 1000, current_setting('teste.dia14')::date, gen_random_uuid())$$,
  'P0001', 'AI_CATEGORY_NOT_FOUND_OR_INCOMPATIBLE', 'Categoria de receita'
);
select throws_ok(
  $$select public.muse_create_recurring_invoice_item('f0000000-0000-4000-8000-0000000000f1', current_setting('teste.fecha6')::bigint,
    current_setting('teste.despesa')::bigint, 'Recusada', 1000, current_setting('teste.hoje')::date - 70, gen_random_uuid())$$,
  'P0001', 'AI_INVOICE_CLOSED', 'Início em fatura já fechada'
);
select is((select count(*)::integer from public.fatura_itens where descricao like 'Recusada%'), 0, 'Nenhuma recusa deixa item no banco');

-- Encerrar: a fixa começou hoje (já cobrada, fatura ainda aberta) e um mês
-- futuro foi pago adiantado.
select set_config('teste.hojefixa', public.muse_create_recurring_invoice_item(
  'f0000000-0000-4000-8000-0000000000f1', current_setting('teste.fecha31')::bigint, current_setting('teste.despesa')::bigint,
  'Academia', 5000, current_setting('teste.hoje')::date, 'd0000000-0000-4000-8000-000000000002'::uuid) ->> 'grupo_parcela_id', true);
reset role;
update public.fatura_itens set pago = true where grupo_parcela_id = current_setting('teste.hojefixa')::bigint and parcela_atual = 4;
set local role service_role;

select set_config('teste.fim', public.muse_end_recurring_invoice_item(
  'f0000000-0000-4000-8000-0000000000f1', current_setting('teste.hojefixa')::bigint, 'd0000000-0000-4000-8000-000000000003'::uuid)::text, true);
select is(current_setting('teste.fim')::jsonb ->> 'itens_removidos', '58', 'Remove as futuras não pagas');
select results_eq(
  $$select parcela_atual, pago from public.fatura_itens where grupo_parcela_id = current_setting('teste.hojefixa')::bigint order by parcela_atual$$,
  $$values (1, false), (4, true)$$,
  'Ficam a cobrança já feita, mesmo com a fatura aberta, e a que já foi paga'
);
select is(
  (select jsonb_array_length(payload_snapshot -> 'excluidos') from public.ai_action_audit where action_type = 'muse_end_fatura_fixa' and event_type = 'succeeded'),
  58, 'A auditoria guarda cópia de tudo que foi removido'
);
select is((select count(*)::integer from public.fatura_itens where descricao = 'Claude (Fixa)'), 60, 'Outra fixa não é afetada');

select is(
  public.muse_end_recurring_invoice_item('f0000000-0000-4000-8000-0000000000f1', current_setting('teste.hojefixa')::bigint, 'd0000000-0000-4000-8000-000000000003'::uuid),
  jsonb_set(current_setting('teste.fim')::jsonb, '{replayed}', 'true'),
  'Repetir o encerramento devolve o mesmo recibo'
);
select throws_ok(
  $$select public.muse_end_recurring_invoice_item('f0000000-0000-4000-8000-0000000000f1',
    (current_setting('teste.criada')::jsonb ->> 'grupo_parcela_id')::bigint, 'd0000000-0000-4000-8000-000000000003'::uuid)$$,
  'P0001', 'OFFLINE_IDEMPOTENCY_CONFLICT', 'Mesma chave para outra fixa é conflito'
);
select throws_ok(
  $$select public.muse_end_recurring_invoice_item('f0000000-0000-4000-8000-0000000000f1',
    (current_setting('teste.criada')::jsonb ->> 'grupo_parcela_id')::bigint, 'd0000000-0000-4000-8000-000000000001'::uuid)$$,
  'P0001', 'OFFLINE_IDEMPOTENCY_CONFLICT', 'A chave da criação não serve para encerrar'
);
select throws_ok(
  $$select public.muse_end_recurring_invoice_item('f0000000-0000-4000-8000-0000000000f1', current_setting('teste.hojefixa')::bigint, gen_random_uuid())$$,
  'P0001', 'MUSE_RECURRENCE_ALREADY_ENDED', 'Fixa já encerrada'
);
select throws_ok(
  $$select public.muse_end_recurring_invoice_item('f0000000-0000-4000-8000-0000000000f1', 999999999, gen_random_uuid())$$,
  'P0001', 'MUSE_RECURRENCE_NOT_FOUND', 'Fixa inexistente'
);
select throws_ok(
  $$select public.muse_end_recurring_invoice_item('f0000000-0000-4000-8000-0000000000f2',
    (current_setting('teste.criada')::jsonb ->> 'grupo_parcela_id')::bigint, gen_random_uuid())$$,
  'P0001', 'MUSE_RECURRENCE_NOT_FOUND', 'Fixa de outra pessoa responde como inexistente'
);
select throws_ok(
  $$select public.muse_end_recurring_invoice_item('f0000000-0000-4000-8000-0000000000f1', current_setting('teste.parcelada')::bigint, gen_random_uuid())$$,
  'P0001', 'MUSE_RECURRENCE_NOT_SUPPORTED', 'Compra parcelada não é encerrada por aqui'
);
select is((select count(*)::integer from public.fatura_itens where descricao like 'Parcelada%'), 3, 'As parcelas continuam');

-- O que já existia no site continua igual: 'open_series' apaga todas as abertas.
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000f1","role":"authenticated"}', true);
select is(
  public.execute_manual_financial_action('delete_card_purchase', jsonb_build_object(
    'purchase_id', current_setting('teste.parcelada')::bigint, 'series_scope', 'open_series'),
    gen_random_uuid(), 'f0000000-0000-4000-8000-0000000000f1', clock_timestamp()) -> 'result' ->> 'deleted_count',
  '3', 'Excluir a série pelo site continua apagando todas as abertas'
);
select is(
  public.execute_manual_financial_action('delete_card_purchase', jsonb_build_object(
    'purchase_id', (select id from public.fatura_itens where descricao = 'Do site (Fixa)' and parcela_atual = 2), 'series_scope', 'one'),
    gen_random_uuid(), 'f0000000-0000-4000-8000-0000000000f1', clock_timestamp()) -> 'result' ->> 'deleted_count',
  '1', 'Excluir uma cobrança pelo site continua apagando só ela'
);

-- A renovação automática (abertura do site e do app) não recria a fixa encerrada.
select public.refresh_my_recurring_schedules();
select is(
  (select count(*)::integer from public.fatura_itens where grupo_parcela_id = current_setting('teste.hojefixa')::bigint),
  2, 'A fixa encerrada no dia da cobrança não volta a crescer'
);

select * from finish();

rollback;
