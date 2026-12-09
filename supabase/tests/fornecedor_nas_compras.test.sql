-- Fornecedor nas compras do cartão (migration 20261212120000_fornecedor_nas_compras.sql).
-- Rodam no CI num banco vazio com todas as migrations aplicadas e desfazem
-- tudo no fim.
begin;

create extension if not exists pgtap with schema extensions;

select plan(9);

insert into auth.users (id, email, raw_user_meta_data, created_at) values
  ('f0000000-0000-4000-8000-0000000000c1', 'compras-dono@finflow.test',
   '{"termos_versao":"2026-08-08-offline-seguranca-ia","data_nascimento":"1990-01-01","termos_aceitos_em":"2026-09-01T00:00:00Z"}'::jsonb, now()),
  ('f0000000-0000-4000-8000-0000000000c2', 'compras-outro@finflow.test',
   '{"termos_versao":"2026-08-08-offline-seguranca-ia","data_nascimento":"1990-01-01","termos_aceitos_em":"2026-09-01T00:00:00Z"}'::jsonb, now());
insert into public.billing_settings (id) select true where not exists (select 1 from public.billing_settings);

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000c1","role":"authenticated"}', true);

insert into public.empresas (nome) values ('Gráfica Teste');
insert into public.cartoes (nome, limite, dia_vencimento, dia_fechamento, user_id, empresa_id) values
  ('Cartão da gráfica', 5000, 10, 3, 'f0000000-0000-4000-8000-0000000000c1', (select id from public.empresas where nome = 'Gráfica Teste')),
  ('Cartão pessoal', 5000, 10, 3, 'f0000000-0000-4000-8000-0000000000c1', null);
insert into public.categorias (nome, cor, icone, tipo, user_id, empresa_id) values
  ('Insumos', '#E76F51', 'label', 'despesa', 'f0000000-0000-4000-8000-0000000000c1', (select id from public.empresas where nome = 'Gráfica Teste')),
  ('Mercado', '#E76F51', 'label', 'despesa', 'f0000000-0000-4000-8000-0000000000c1', null);
insert into public.contatos (empresa_id, tipo, nome) values
  ((select id from public.empresas where nome = 'Gráfica Teste'), 'fornecedor', 'Papelaria Gama'),
  ((select id from public.empresas where nome = 'Gráfica Teste'), 'cliente', 'Cliente Delta');

-- Compra parcelada em 3 vezes, sem fornecedor (ele é opcional).
select public.execute_manual_financial_action('create_card_purchase', jsonb_build_object(
  'card_id', (select id from public.cartoes where nome = 'Cartão da gráfica'),
  'category_id', (select id from public.categorias where nome = 'Insumos'),
  'description', 'Tinta', 'value', 300, 'installments', 3,
  'purchase_date', (clock_timestamp() at time zone 'America/Sao_Paulo')::date::text,
  'frequency', 'parcelada'),
  gen_random_uuid(), 'f0000000-0000-4000-8000-0000000000c1', clock_timestamp());
select is((select count(*)::integer from public.fatura_itens where descricao like 'Tinta%' and contato_id is null), 3, 'Compra sem fornecedor é aceita');

select is(
  public.definir_fornecedor_da_compra((select min(id) from public.fatura_itens where descricao like 'Tinta%'), (select id from public.contatos where nome = 'Papelaria Gama'), true),
  3, 'Fornecedor gravado na série inteira');
select is((select count(*)::integer from public.fatura_itens where descricao like 'Tinta%' and contato_id = (select id from public.contatos where nome = 'Papelaria Gama')), 3, 'As 3 parcelas ficam com o fornecedor');

-- Parcela nova da mesma série herda o fornecedor (como faz a renovação das fixas).
insert into public.fatura_itens (cartao_id, user_id, categoria_id, descricao, valor, data_compra, mes_fatura, grupo_parcela_id)
select cartao_id, user_id, categoria_id, 'Tinta (repetição)', 10, data_compra, mes_fatura, grupo_parcela_id
from public.fatura_itens where descricao like 'Tinta (1/3)%';
select is((select contato_id from public.fatura_itens where descricao = 'Tinta (repetição)'), (select id from public.contatos where nome = 'Papelaria Gama'), 'Item novo da série herda o fornecedor');

select is(
  public.definir_fornecedor_da_compra((select min(id) from public.fatura_itens where descricao like 'Tinta%'), null, false),
  1, 'Tirar o fornecedor de uma parcela só');

select throws_ok(
  $$select public.definir_fornecedor_da_compra((select min(id) from public.fatura_itens where descricao like 'Tinta%'), (select id from public.contatos where nome = 'Cliente Delta'), false)$$,
  'P0001', 'FINFLOW_CONTATO_TIPO', 'Cliente não vira fornecedor de compra');

select public.execute_manual_financial_action('create_card_purchase', jsonb_build_object(
  'card_id', (select id from public.cartoes where nome = 'Cartão pessoal'),
  'category_id', (select id from public.categorias where nome = 'Mercado'),
  'description', 'Feira', 'value', 80,
  'purchase_date', (clock_timestamp() at time zone 'America/Sao_Paulo')::date::text,
  'frequency', 'unica'),
  gen_random_uuid(), 'f0000000-0000-4000-8000-0000000000c1', clock_timestamp());
select throws_ok(
  $$select public.definir_fornecedor_da_compra((select id from public.fatura_itens where descricao = 'Feira'), (select id from public.contatos where nome = 'Papelaria Gama'), false)$$,
  'P0001', 'FINFLOW_ESPACO_DIFERENTE', 'Compra do cartão pessoal não aceita fornecedor da empresa');

-- Outra pessoa não mexe na compra.
select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000c2","role":"authenticated"}', true);
select throws_ok(
  $$select public.definir_fornecedor_da_compra((select min(id) from public.fatura_itens), null, true)$$,
  'P0001', 'FINFLOW_COMPRA_INVALIDA', 'Outra pessoa não altera a compra');

reset role;
select is(has_function_privilege('anon', 'public.definir_fornecedor_da_compra(bigint, bigint, boolean)', 'execute'), false, 'Visitante sem login não chama a função');

select * from finish();

rollback;
