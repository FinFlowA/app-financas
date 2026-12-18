-- Aporte e resgate únicos agendados em objetivo pelo Muse
-- (migration 20261218120000_muse_objetivo_agendado.sql).
--
-- Mesmo método de muse_api_completa.test.sql: `prova` executa como o dono do
-- token e confere resultado, replay (mesma chave e mesmo pedido), conflito
-- (mesma chave com outro pedido) e auditoria com origem 'muse'. Usuários de
-- teste num banco vazio; tudo é desfeito no fim.
begin;

create extension if not exists pgtap with schema extensions;

select plan(42);

-- ------------------------------------------------------------ preparação
insert into auth.users (id, email, raw_user_meta_data, created_at)
select ('f0000000-0000-4000-8000-0000000000' || u.sufixo)::uuid, 'muse-agenda-' || u.sufixo || '@finflow.test',
  '{"nome_usuario":"Teste","termos_versao":"2026-08-08-offline-seguranca-ia","data_nascimento":"1990-01-01","termos_aceitos_em":"2026-09-01T00:00:00Z"}'::jsonb, now()
from (values ('c1'), ('c2')) u(sufixo);
insert into public.billing_settings (id) select true where not exists (select 1 from public.billing_settings);
select set_config('t.hoje', (now() at time zone 'America/Sao_Paulo')::date::text, true);

create function pg_temp.hoje(dias integer default 0) returns text language sql as
$$ select (current_setting('t.hoje')::date + dias)::text $$;
create function pg_temp.usuario(sufixo text) returns uuid language sql as
$$ select ('f0000000-0000-4000-8000-0000000000' || sufixo)::uuid $$;
create function pg_temp.r(nome text, campo text default 'id') returns bigint language sql as
$$ select (current_setting('r.' || nome)::jsonb #>> string_to_array(campo, '.'))::bigint $$;

create function pg_temp.executar(quem text, acao text, dados jsonb, chave text) returns jsonb language plpgsql as $$
declare saida jsonb;
begin
  perform set_config('role', 'service_role', true);
  saida := public.muse_executar(pg_temp.usuario(quem), acao, dados, md5(chave)::uuid);
  if current_user <> 'service_role' then raise exception 'o papel original não voltou: %', current_user; end if;
  perform set_config('role', 'none', true);
  return saida;
end $$;

create function pg_temp.consultar(quem text, consulta text, filtros jsonb default '{}') returns jsonb language plpgsql as $$
declare saida jsonb;
begin
  perform set_config('role', 'service_role', true);
  saida := public.muse_consultar(pg_temp.usuario(quem), consulta, filtros);
  perform set_config('role', 'none', true);
  return saida;
end $$;

create function pg_temp.prova(nome text, quem text, acao text, dados jsonb, trecho jsonb default '{}') returns text language plpgsql as $$
declare
  feito jsonb; repetido jsonb; conflito text := 'nenhum erro';
begin
  begin
    feito := pg_temp.executar(quem, acao, dados, nome);
  exception when others then
    return ok(false, acao || ' (' || nome || '): ' || sqlerrm);
  end;
  perform set_config('r.' || nome, (feito -> 'resultado')::text, true);
  repetido := pg_temp.executar(quem, acao, dados, nome);
  begin
    perform pg_temp.executar(quem, acao, dados || '{"outro":1}', nome);
  exception when others then conflito := sqlerrm;
  end;
  return is(
    jsonb_build_object('ok', feito -> 'ok', 'novo', feito -> 'replayed', 'trecho', (feito -> 'resultado') @> trecho,
      'replay', repetido -> 'replayed', 'mesmo_recibo', repetido -> 'receipt_id' = feito -> 'receipt_id',
      'mesmo_resultado', repetido -> 'resultado' = feito -> 'resultado', 'conflito', conflito,
      'auditoria', (select count(*) from public.ai_action_audit a where a.user_id = pg_temp.usuario(quem) and a.action_type = 'muse_' || acao
        and a.idempotency_key = md5(nome)::uuid::text and a.event_type = 'succeeded' and a.payload_snapshot ->> 'origem' = 'muse')),
    '{"ok":true,"novo":false,"trecho":true,"replay":true,"mesmo_recibo":true,"mesmo_resultado":true,"conflito":"OFFLINE_IDEMPOTENCY_CONFLICT","auditoria":1}'::jsonb,
    acao || ' (' || nome || '): feito, replay, conflito e auditoria');
end $$;

create function pg_temp.recusa(quem text, acao text, dados jsonb, erro text, rotulo text) returns text language plpgsql as $$
declare veio text := 'nenhum erro';
begin
  begin
    perform pg_temp.executar(quem, acao, dados, 'recusa ' || rotulo);
  exception when others then veio := sqlerrm;
  end;
  return ok(veio ~ erro, acao || ' recusada: ' || rotulo || ' (' || veio || ')');
end $$;

-- Saldos em centavos: [conta, objetivo].
create function pg_temp.saldos() returns jsonb language sql as $$
  select jsonb_build_array(
    (select (c ->> 'saldo_centavos')::bigint from jsonb_array_elements(pg_temp.consultar('c1', 'contas') -> 'itens') c where (c ->> 'id')::bigint = pg_temp.r('corrente')),
    (select round(g.saldo_atual * 100)::bigint from public.caixinhas g where g.id = pg_temp.r('vectra')))
$$;

-- Um movimento de objetivo, no formato que a Edge Function manda.
create function pg_temp.movimento(operacao text, valor numeric, datas jsonb, quem_objetivo bigint default null) returns jsonb language sql as $$
  select jsonb_build_object('passos', jsonb_build_array(jsonb_build_object(
    'operation', operacao, 'goal_id', coalesce(quem_objetivo, pg_temp.r('vectra')), 'account_id', pg_temp.r('corrente'),
    'value', valor, 'description', 'Férias', 'frequency', 'unica') || datas))
$$;

create function pg_temp.lancamento(nome text) returns public.transacoes language sql as
$$ select * from public.transacoes where id = pg_temp.r(nome, 'transaction_id') $$;

select pg_temp.prova('corrente', 'c1', 'criar_conta', '{"passos":[{"name":"Corrente","initial_balance":1000}]}');
select pg_temp.prova('vectra', 'c1', 'criar_objetivo', '{"passos":[{"name":"Projeto Vectra","target_amount":5000,"initial_balance":100}]}');
select is(pg_temp.saldos(), '[100000, 10000]'::jsonb, 'Ponto de partida: conta 1.000, objetivo 100');

-- ------------------------------------------------- aporte único agendado
select pg_temp.prova('aporte', 'c1', 'movimentar_objetivo', pg_temp.movimento('guardar', 300, jsonb_build_object('scheduled_date', pg_temp.hoje(1))),
  '{"status":"pendente","operation":"guardar"}');
select is(
  (select jsonb_build_array(t.status, t.tipo, t.categoria_id, t.data_realizacao, t.data_vencimento::text, t.valor) from pg_temp.lancamento('aporte') t),
  jsonb_build_array('pendente', 'despesa', null, null, pg_temp.hoje(1), 300), 'Aporte agendado nasce pendente, sem categoria, na data pedida');
select ok((pg_temp.lancamento('aporte')).descricao ~ ('^\[Transf\.\] Férias · Guardar em: Projeto Vectra \[Objetivo:' || pg_temp.r('vectra') || ':guardar\]$'),
  'Mesmo formato de uma ocorrência de aporte fixo, sem série');
select is(pg_temp.saldos(), '[100000, 10000]'::jsonb, 'Agendar não mexe na conta nem no objetivo');
select is((select count(*) from public.transacoes where user_id = pg_temp.usuario('c1') and descricao like '%[Objetivo:%'), 1::bigint,
  'Replay e conflito não duplicam o agendamento');

select is(
  (select jsonb_build_array(i -> 'natureza', i -> 'status', i -> 'valor_centavos', i -> 'categoria_id', i ->> 'descricao')
   from jsonb_array_elements(pg_temp.consultar('c1', 'lancamentos', jsonb_build_object('transacao_id', pg_temp.r('aporte', 'transaction_id'))) -> 'itens') i),
  jsonb_build_array('objetivo', 'pendente', 30000, null, 'Férias · Guardar em: Projeto Vectra'), 'consultar_lancamentos mostra como objetivo pendente');
select is((pg_temp.consultar('c1', 'lancamentos', jsonb_build_object('status', 'pendente', 'natureza', 'objetivo')) ->> 'total')::int, 1,
  'Filtro por natureza objetivo encontra o agendado');
select is(
  (select jsonb_build_array(r -> 'despesas_pendentes_centavos', r -> 'despesas_centavos', r -> 'receitas_pendentes_centavos')
   from pg_temp.consultar('c1', 'resumo', jsonb_build_object('inicio', pg_temp.hoje(-31), 'fim', pg_temp.hoje(62))) r),
  '[0, 0, 0]'::jsonb, 'Fora das despesas e receitas do resumo');

-- Concluir, reabrir e excluir pelas ações de sempre.
select pg_temp.prova('concluir', 'c1', 'concluir_lancamento', jsonb_build_object('id', pg_temp.r('aporte', 'transaction_id')));
select is(
  (select jsonb_build_array(t.status, t.data_realizacao::text) from pg_temp.lancamento('aporte') t),
  jsonb_build_array('paga', pg_temp.hoje()), 'Concluído hoje');
select is(pg_temp.saldos(), '[70000, 40000]'::jsonb, 'Concluir tira 300 da conta e põe no objetivo');
select pg_temp.recusa('c1', 'concluir_lancamento', jsonb_build_object('id', pg_temp.r('aporte', 'transaction_id')),
  'TRANSACTION_ALREADY_COMPLETED', 'concluir de novo');
select is(pg_temp.saldos(), '[70000, 40000]'::jsonb, 'Concluir de novo não move o dinheiro duas vezes');

select pg_temp.prova('reabrir', 'c1', 'reabrir_lancamento', jsonb_build_object('id', pg_temp.r('aporte', 'transaction_id'),
  'passos', jsonb_build_array(jsonb_build_object('transaction_id', pg_temp.r('aporte', 'transaction_id')))));
select is((pg_temp.lancamento('aporte')).status, 'pendente', 'Reaberto volta a pendente');
select is(pg_temp.saldos(), '[100000, 10000]'::jsonb, 'Reabrir devolve o dinheiro à conta');

select pg_temp.prova('excluir', 'c1', 'excluir_lancamento', jsonb_build_object('id', pg_temp.r('aporte', 'transaction_id'), 'alcance', 'one',
  'passos', jsonb_build_array(jsonb_build_object('transaction_id', pg_temp.r('aporte', 'transaction_id'), 'series_scope', 'one'))), '{"deleted":true}');
select is((select count(*) from public.transacoes where id = pg_temp.r('aporte', 'transaction_id')), 0::bigint, 'Agendado excluído');
select is(pg_temp.saldos(), '[100000, 10000]'::jsonb, 'Excluir o pendente não mexe em saldo');

-- ------------------------------------------------ resgate único agendado
select pg_temp.prova('resgate', 'c1', 'movimentar_objetivo', pg_temp.movimento('resgatar', 50, jsonb_build_object('scheduled_date', pg_temp.hoje(30))),
  '{"status":"pendente","operation":"resgatar"}');
select is(
  (select jsonb_build_array(t.status, t.tipo, t.data_vencimento::text) from pg_temp.lancamento('resgate') t),
  jsonb_build_array('pendente', 'receita', pg_temp.hoje(30)), 'Resgate agendado é receita pendente na conta');
select ok((pg_temp.lancamento('resgate')).descricao like '%Resgate de: Projeto Vectra [Objetivo:%:resgatar]', 'Marcado como resgate');
select is(pg_temp.saldos(), '[100000, 10000]'::jsonb, 'Agendar o resgate não mexe em saldo');
select pg_temp.prova('concluir_resgate', 'c1', 'concluir_lancamento', jsonb_build_object('id', pg_temp.r('resgate', 'transaction_id')));
select is(pg_temp.saldos(), '[105000, 5000]'::jsonb, 'Concluir o resgate tira do objetivo e põe na conta');

-- Resgate acima do saldo: agenda, mas só conclui se houver saldo no dia.
select pg_temp.prova('resgate_grande', 'c1', 'movimentar_objetivo', pg_temp.movimento('resgatar', 1000, jsonb_build_object('scheduled_date', pg_temp.hoje(5))),
  '{"status":"pendente"}');
select pg_temp.recusa('c1', 'concluir_lancamento', jsonb_build_object('id', pg_temp.r('resgate_grande', 'transaction_id')),
  'AI_INSUFFICIENT_GOAL_BALANCE', 'resgate maior que o saldo do objetivo');
select is((pg_temp.lancamento('resgate_grande')).status, 'pendente', 'Recusado, continua pendente');
select is(pg_temp.saldos(), '[105000, 5000]'::jsonb, 'E nada muda nos saldos');

-- ------------------------------------------- o que já existia não muda
select pg_temp.prova('aporte_hoje', 'c1', 'movimentar_objetivo', pg_temp.movimento('guardar', 20, jsonb_build_object('realization_date', pg_temp.hoje())),
  '{"status":"paga"}');
select is((pg_temp.lancamento('aporte_hoje')).data_realizacao::text, pg_temp.hoje(), 'Aporte de hoje continua nascendo concluído');
select is(pg_temp.saldos(), '[103000, 7000]'::jsonb, 'E move o dinheiro na hora');
select pg_temp.recusa('c1', 'movimentar_objetivo', pg_temp.movimento('guardar', 20, jsonb_build_object('realization_date', pg_temp.hoje(1))),
  'AI_FUTURE_REALIZATION_DATE', 'concluído com data futura');
select pg_temp.recusa('c1', 'movimentar_objetivo', pg_temp.movimento('guardar', 20, jsonb_build_object('realization_date', pg_temp.hoje(), 'scheduled_date', pg_temp.hoje(1))),
  'AI_REALIZATION_DATE_NOT_ALLOWED', 'as duas datas juntas');
select pg_temp.recusa('c1', 'movimentar_objetivo', pg_temp.movimento('guardar', 20, '{}'),
  'AI_REALIZATION_DATE_REQUIRED', 'sem data nenhuma');
select pg_temp.prova('fixo', 'c1', 'movimentar_objetivo', jsonb_build_object('passos', jsonb_build_array(jsonb_build_object(
  'operation', 'guardar', 'goal_id', pg_temp.r('vectra'), 'account_id', pg_temp.r('corrente'), 'value', 10, 'description', 'Mensal',
  'frequency', 'mensal', 'scheduled_date', pg_temp.hoje(1)))), '{"occurrences":60}');
select is(pg_temp.saldos(), '[103000, 7000]'::jsonb, 'Aporte fixo continua só agendando');

-- ------------------------------------------------------ outras pessoas
select pg_temp.recusa('c2', 'movimentar_objetivo', pg_temp.movimento('guardar', 20, jsonb_build_object('scheduled_date', pg_temp.hoje(1))),
  'NOT_FOUND', 'objetivo e conta de outra pessoa');
select is((select count(*) from public.transacoes where user_id = pg_temp.usuario('c2')), 0::bigint, 'Nada gravado para quem não é o dono');

select * from finish();
rollback;
