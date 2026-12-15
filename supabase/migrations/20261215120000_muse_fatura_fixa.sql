-- Compra fixa no cartão pelo Muse: criar e encerrar (complemento de
-- 20261214120000_muse_item_de_fatura.sql).
--
-- A Edge Function `muse-ingest` (ações "criar_fatura_fixa" e
-- "encerrar_fatura_fixa") chama as duas funções públicas com o service_role;
-- ninguém mais pode chamá-las. As duas agem como o dono do token só dentro da
-- transação e escrevem pela RPC canônica public.execute_manual_financial_action.
--
--   * public.muse_create_recurring_invoice_item: 'create_card_purchase' com
--     frequency 'mensal' e recurrence_count 60, o mesmo pedido do site e do
--     app. Gera 60 itens mensais com "(Fixa)" na descrição, o mesmo
--     grupo_parcela_id, parcela_atual de 1 a 60 e mes_fatura pelo fechamento
--     do cartão. A primeira cobrança pode ser futura.
--   * public.muse_end_recurring_invoice_item: apaga as cobranças da fixa com
--     data depois de hoje (Brasília) e ainda não pagas. Ficam as pagas e as já
--     cobradas, mesmo que a fatura delas ainda esteja aberta.
--   * Para isso, 'delete_card_purchase' ganhou o alcance 'current_and_future'
--     (esta cobrança e as próximas), que 'delete_transaction' já tinha. O
--     'open_series' apagaria também a cobrança já feita em fatura aberta. Os
--     alcances existentes não mudam; o resultado passa a trazer group_id.
--     private.ai_prepare_action e private.ai_execute_card_action são as
--     versões atuais com essa adição.
--   * Encerrar marca a série em private.series_fixas_encerradas ('cartao_' +
--     grupo_parcela_id), e public.refresh_my_recurring_schedules a ignora. Sem
--     isso, uma cobrança de hoje ainda em aberto faria a renovação automática
--     recriar os 60 meses na próxima abertura do site ou do app.
--   * Auditoria em ai_action_audit: 'muse_create_fatura_fixa' (origem 'muse' e
--     o que foi criado) e 'muse_end_fatura_fixa' (cópia do que foi apagado).
--
-- Reverter: drop function public.muse_create_recurring_invoice_item(uuid, bigint, bigint, text, bigint, date, uuid);
-- drop function public.muse_end_recurring_invoice_item(uuid, bigint, uuid);
-- e recriar private.ai_prepare_action como em
-- 20261006120000_metas_e_limites_das_categorias.sql e
-- private.ai_execute_card_action como em
-- 20260929203600_linha_de_base_producao.sql e
-- public.refresh_my_recurring_schedules como em
-- 20261014120000_encerrar_fixa_a_partir_do_mes.sql (as fixas de cartão já
-- encerradas com cobrança em aberto voltariam a crescer). Nada disso apaga itens. ATENÇÃO:
-- não apague as linhas de ai_action_audit dessas duas ações; elas são o único
-- registro da origem das fixas e das cobranças removidas no encerramento.

CREATE OR REPLACE FUNCTION "private"."ai_prepare_action"("caller" "uuid", "action_name" "text", "raw_payload" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
declare
  allowed text[];
  required text[];
  normalized jsonb := raw_payload;
  key_name text;
  field_name text;
  text_value text;
  numeric_value numeric;
  primary_name text;
  secondary_name text;
  frequency_value text;
  recurrence_count integer;
  installments integer;
  invoice_total numeric;
  completion_total numeric;
  legacy_descriptor jsonb;
  title text;
  summary text;
  consequences jsonb := '[]'::jsonb;
begin
  if caller is null or caller is distinct from (select auth.uid()) then perform private.ai_fail('AI_AUTH_REQUIRED'); end if;

  case action_name
    when 'create_account' then
      allowed:=array['name','initial_balance','color']; required:=array['name'];
    when 'update_account' then allowed:=array['account_id','field','new_value']; required:=allowed;
    when 'archive_account','delete_account','reactivate_account' then allowed:=array['account_id']; required:=allowed;
    when 'create_category' then
      allowed:=array['name','type','color','icon','monthly_goal','monthly_limit']; required:=array['name','type'];
    when 'update_category' then allowed:=array['category_id','field','new_value']; required:=allowed;
    when 'archive_category','delete_category','reactivate_category' then allowed:=array['category_id']; required:=allowed;
    when 'create_goal' then
      allowed:=array['name','target_amount','initial_balance','color','icon','target_date'];
      required:=array['name','target_amount'];
    when 'update_goal' then allowed:=array['goal_id','field','new_value']; required:=allowed;
    when 'archive_goal','delete_goal','reactivate_goal' then allowed:=array['goal_id']; required:=allowed;
    when 'move_goal' then
      allowed:=array['operation','goal_id','account_id','value','description','realization_date',
        'scheduled_date','frequency','recurrence_count'];
      required:=array['operation','goal_id','account_id','value','description'];
    when 'create_transaction' then
      allowed:=array['type','value','description','status','scheduled_date','realization_date','account_id','category_id','frequency','installments','installment_value','installment_frequency','recurrence_count'];
      required:=array['type','value','description','status','scheduled_date','account_id','category_id','frequency'];
    when 'transfer_between_accounts' then
      allowed:=array['account_id','destination_account_id','value','description','status','scheduled_date','realization_date','frequency','installments','installment_value','installment_frequency','recurrence_count'];
      required:=array['account_id','destination_account_id','value','description','status','scheduled_date','frequency'];
    when 'update_transaction' then
      allowed:=array['transaction_id','series_scope','field','new_value']; required:=allowed;
    when 'delete_transaction' then
      allowed:=array['transaction_id','series_scope']; required:=allowed;
    when 'complete_transaction' then
      allowed:=array['transaction_id','realization_date','expected_value','realized_value','interest_value','interest_percent'];
      required:=array['transaction_id','realization_date','expected_value','realized_value'];
    when 'reopen_transaction' then allowed:=array['transaction_id']; required:=allowed;
    when 'create_card' then
      allowed:=array['name','value','color','due_day','closing_day'];
      required:=array['name','value','due_day','closing_day'];
    when 'update_card' then allowed:=array['card_id','field','new_value']; required:=allowed;
    when 'archive_card','delete_card','reactivate_card' then allowed:=array['card_id']; required:=allowed;
    when 'create_card_purchase' then
      allowed:=array['card_id','category_id','description','value','purchase_date','frequency','installments','installment_value','recurrence_count'];
      required:=array['card_id','category_id','description','value','purchase_date','frequency'];
    when 'update_card_purchase' then
      allowed:=array['purchase_id','field','new_value','series_scope'];
      required:=array['purchase_id','field','new_value'];
    when 'delete_card_purchase' then allowed:=array['purchase_id','series_scope']; required:=allowed;
    when 'pay_invoice' then
      allowed:=array['card_id','invoice_month','account_id','payment_amount','remainder_mode','interest_value','interest_percent'];
      required:=array['card_id','invoice_month','account_id','payment_amount','remainder_mode'];
    when 'reverse_invoice_payment' then allowed:=array['transaction_id']; required:=allowed;
    else perform private.ai_fail('AI_UNSUPPORTED_ACTION');
  end case;
  perform private.ai_assert_allowed_keys(raw_payload,allowed);
  perform private.ai_require_keys(raw_payload,required);

  -- Defaults visuais/zerados são responsabilidade do servidor, não do modelo.
  if action_name='create_account' then
    if not normalized?'initial_balance' then normalized:=normalized||jsonb_build_object('initial_balance',0); end if;
    if not normalized?'color' then normalized:=normalized||jsonb_build_object('color','#2A9D8F'); end if;
  elsif action_name='create_category' then
    if not normalized?'color' then normalized:=normalized||jsonb_build_object('color','#6B7280'); end if;
    if not normalized?'icon' then normalized:=normalized||jsonb_build_object('icon','more-horiz'); end if;
  elsif action_name='create_goal' then
    if not normalized?'initial_balance' then normalized:=normalized||jsonb_build_object('initial_balance',0); end if;
    if not normalized?'color' then normalized:=normalized||jsonb_build_object('color','#2A9D8F'); end if;
    if not normalized?'icon' then normalized:=normalized||jsonb_build_object('icon','flag'); end if;
  elsif action_name='create_card' and not normalized?'color' then
    normalized:=normalized||jsonb_build_object('color','#457B9D');
  end if;

  foreach key_name in array array['account_id','destination_account_id','category_id','goal_id','card_id','transaction_id','purchase_id'] loop
    if raw_payload?key_name then
      normalized:=jsonb_set(normalized,array[key_name],to_jsonb(private.ai_id(raw_payload,key_name)),true);
    end if;
  end loop;
  foreach key_name in array array['initial_balance','target_amount','value','expected_value','realized_value','payment_amount','installment_value','monthly_goal','monthly_limit'] loop
    if raw_payload?key_name then
      numeric_value:=round(private.ai_number(raw_payload,key_name),2);
      if numeric_value<0 or (key_name not in ('initial_balance') and numeric_value<=0) then perform private.ai_fail('AI_INVALID_'||upper(key_name)); end if;
      if abs(numeric_value)>999999999999.99 then perform private.ai_fail('AI_INVALID_'||upper(key_name)); end if;
      normalized:=jsonb_set(normalized,array[key_name],to_jsonb(numeric_value),true);
    end if;
  end loop;
  foreach key_name in array array['scheduled_date','realization_date','target_date','purchase_date'] loop
    if raw_payload?key_name then normalized:=jsonb_set(normalized,array[key_name],to_jsonb(to_char(private.ai_date(raw_payload,key_name),'YYYY-MM-DD')),true); end if;
  end loop;
  if raw_payload?'name' then normalized:=jsonb_set(normalized,'{name}',to_jsonb(private.ai_text(raw_payload,'name',100)),true); end if;
  if raw_payload?'description' then normalized:=jsonb_set(normalized,'{description}',to_jsonb(private.ai_description(raw_payload,'description',100)),true); end if;
  if raw_payload?'color' then normalized:=jsonb_set(normalized,'{color}',to_jsonb(private.ai_color(raw_payload,'color')),true); end if;
  if raw_payload?'icon' then normalized:=jsonb_set(normalized,'{icon}',to_jsonb(private.ai_text(raw_payload,'icon',50)),true); end if;

  if raw_payload?'type' then
    text_value:=private.ai_choice(raw_payload,'type',array['receita','despesa']);
    normalized:=jsonb_set(normalized,'{type}',to_jsonb(text_value),true);
  end if;
  -- Meta mensal só em categoria de receita; limite mensal só em despesa.
  if action_name='create_category' and (
    (normalized?'monthly_goal' and normalized->>'type'<>'receita')
    or (normalized?'monthly_limit' and normalized->>'type'<>'despesa')
  ) then perform private.ai_fail('AI_CATEGORY_TARGET_NOT_ALLOWED'); end if;
  if raw_payload?'status' then
    text_value:=private.ai_choice(raw_payload,'status',array['pendente','paga']);
    normalized:=jsonb_set(normalized,'{status}',to_jsonb(text_value),true);
    if text_value='paga' and not raw_payload?'realization_date' then perform private.ai_fail('AI_REALIZATION_DATE_REQUIRED'); end if;
    if text_value='pendente' and raw_payload?'realization_date' then perform private.ai_fail('AI_REALIZATION_DATE_NOT_ALLOWED'); end if;
  end if;
  if raw_payload?'operation' then
    normalized:=jsonb_set(normalized,'{operation}',to_jsonb(private.ai_choice(raw_payload,'operation',array['guardar','resgatar'])),true);
  end if;
  if raw_payload?'frequency' then
    frequency_value:=private.ai_choice(raw_payload,'frequency',
      case when action_name='create_card_purchase' then array['unica','parcelada','mensal']
      when action_name='move_goal' then array['unica','semanal','mensal','anual']
      else array['unica','parcelada','semanal','mensal','anual'] end);
    normalized:=jsonb_set(normalized,'{frequency}',to_jsonb(frequency_value),true);
    if frequency_value='parcelada' then
      if not raw_payload?'installments' then perform private.ai_fail('AI_MISSING_INSTALLMENTS'); end if;
      -- Teto defensivo: 120 parcelas financeiras e 48 no cartão. O aplicativo
      -- atual não impõe teto às primeiras, mas o servidor não aceita escrita em
      -- massa sem limite.
      installments:=private.ai_integer(raw_payload,'installments',2,case when action_name='create_card_purchase' then 48 else 120 end);
      normalized:=jsonb_set(normalized,'{installments}',to_jsonb(installments),true);
      normalized:=normalized||jsonb_build_object('recurrence_count',installments);
      -- Intervalo entre as parcelas; sem o campo, continuam mensais.
      if raw_payload?'installment_frequency' then
        normalized:=jsonb_set(normalized,'{installment_frequency}',
          to_jsonb(private.ai_choice(raw_payload,'installment_frequency',array['semanal','mensal','anual'])),true);
      end if;
    elsif frequency_value='unica' then
      if raw_payload?'installments'
         or (raw_payload?'recurrence_count' and private.ai_integer(raw_payload,'recurrence_count',1,1)<>1) then
        perform private.ai_fail('AI_SERIES_FIELDS_NOT_ALLOWED');
      end if;
      normalized:=normalized||jsonb_build_object('recurrence_count',1);
    else
      recurrence_count:=case when raw_payload?'recurrence_count'
        then private.ai_integer(raw_payload,'recurrence_count',2,
          case when action_name='create_card_purchase' then 60
            when frequency_value='semanal' then 260
            when frequency_value='mensal' then 60
            when frequency_value='anual' then 5
            else 120 end)
        -- Horizontes equivalentes ao app: 5 anos em qualquer frequência.
        else case frequency_value when 'weekly' then 260 when 'semanal' then 260
               when 'annual' then 5 when 'anual' then 5 else 60 end end;
      normalized:=jsonb_set(normalized,'{recurrence_count}',to_jsonb(recurrence_count),true);
      if raw_payload?'installments' then perform private.ai_fail('AI_INSTALLMENTS_NOT_ALLOWED'); end if;
    end if;
    if raw_payload?'installment_value' then
      if frequency_value<>'parcelada' then perform private.ai_fail('AI_INSTALLMENT_VALUE_NOT_ALLOWED'); end if;
      if abs((normalized->>'installment_value')::numeric*installments-(normalized->>'value')::numeric)>0.02 then
        perform private.ai_fail('AI_INSTALLMENT_TOTAL_MISMATCH');
      end if;
    end if;
  end if;
  if raw_payload?'recurrence_count' and not raw_payload?'frequency' then perform private.ai_fail('AI_RECURRENCE_WITHOUT_FREQUENCY'); end if;
  if raw_payload?'installment_frequency' and coalesce(normalized->>'frequency','')<>'parcelada' then
    perform private.ai_fail('AI_INSTALLMENT_FREQUENCY_NOT_ALLOWED');
  end if;
  if action_name='move_goal' and not normalized?'frequency' then
    normalized:=normalized||jsonb_build_object('frequency','unica','recurrence_count',1);
  end if;
  if action_name='move_goal' then
    if (normalized->>'recurrence_count')::integer=1 and not normalized?'realization_date' then
      perform private.ai_fail('AI_REALIZATION_DATE_REQUIRED');
    elsif (normalized->>'recurrence_count')::integer>1 and (
      not normalized?'scheduled_date' or normalized?'realization_date'
    ) then perform private.ai_fail('AI_INVALID_GOAL_SERIES_DATES'); end if;
  end if;

  if raw_payload?'series_scope' then
    text_value:=private.ai_choice(raw_payload,'series_scope',
      case when action_name='delete_transaction' then array['one','current_and_future','open_series']
           when action_name='delete_card_purchase' then array['one','current_and_future','open_series']
           else array['one','open_series'] end);
    normalized:=jsonb_set(normalized,'{series_scope}',to_jsonb(text_value),true);
  end if;
  if action_name='update_card_purchase' and not normalized?'series_scope' then
    normalized:=normalized||jsonb_build_object('series_scope','one');
  end if;
  if raw_payload?'field' then
    field_name:=private.ai_text(raw_payload,'field',40);
    if (action_name='update_account' and field_name not in ('name','initial_balance','color'))
      or (action_name='update_category' and field_name not in ('name','color','icon','monthly_goal','monthly_limit'))
      or (action_name='update_goal' and field_name not in ('name','target_amount','color','icon','target_date'))
      or (action_name='update_transaction' and field_name not in ('description','value','scheduled_date','account_id','category_id'))
      or (action_name='update_card' and field_name not in ('name','value','color','due_day','closing_day'))
      or (action_name='update_card_purchase' and field_name not in ('description','category_id')) then
      perform private.ai_fail('AI_INVALID_FIELD');
    end if;
    normalized:=jsonb_set(normalized,'{field}',to_jsonb(field_name),true);
    if field_name in ('monthly_goal','monthly_limit') then
      -- Valor positivo, ou 'clear' para tirar a meta/o limite da categoria.
      if jsonb_typeof(raw_payload->'new_value')='string'
         and lower(raw_payload->>'new_value') in ('clear','null') then
        normalized:=jsonb_set(normalized,'{new_value}',to_jsonb('clear'::text),true);
      else
        numeric_value:=round(private.ai_number(raw_payload,'new_value'),2);
        if numeric_value<=0 or numeric_value>999999999999.99 then perform private.ai_fail('AI_INVALID_NEW_VALUE'); end if;
        normalized:=jsonb_set(normalized,'{new_value}',to_jsonb(numeric_value),true);
      end if;
    elsif field_name in ('initial_balance','target_amount','value') then
      numeric_value:=round(private.ai_number(raw_payload,'new_value'),2);
      if numeric_value<0 or (field_name<>'initial_balance' and numeric_value<=0) then perform private.ai_fail('AI_INVALID_NEW_VALUE'); end if;
      normalized:=jsonb_set(normalized,'{new_value}',to_jsonb(numeric_value),true);
    elsif field_name in ('account_id','category_id') then
      normalized:=jsonb_set(normalized,'{new_value}',to_jsonb(private.ai_id(raw_payload,'new_value')),true);
    elsif field_name in ('due_day','closing_day') then
      normalized:=jsonb_set(normalized,'{new_value}',to_jsonb(private.ai_integer(raw_payload,'new_value',1,31)),true);
    elsif field_name in ('scheduled_date','target_date') then
      if field_name='target_date' and lower(private.ai_text(raw_payload,'new_value',20)) in ('clear','null') then
        normalized:=jsonb_set(normalized,'{new_value}',to_jsonb('clear'::text),true);
      else
        normalized:=jsonb_set(normalized,'{new_value}',to_jsonb(to_char(private.ai_date(raw_payload,'new_value'),'YYYY-MM-DD')),true);
      end if;
    elsif field_name='color' then
      normalized:=jsonb_set(normalized,'{new_value}',to_jsonb(private.ai_color(raw_payload,'new_value')),true);
    elsif field_name='description' then
      normalized:=jsonb_set(normalized,'{new_value}',to_jsonb(private.ai_description(raw_payload,'new_value',100)),true);
    elsif field_name='name' then
      normalized:=jsonb_set(normalized,'{new_value}',to_jsonb(private.ai_text(raw_payload,'new_value',100)),true);
    else
      normalized:=jsonb_set(normalized,'{new_value}',to_jsonb(private.ai_text(raw_payload,'new_value',50)),true);
    end if;
  end if;

  if raw_payload?'interest_value' then
    numeric_value:=round(private.ai_number(raw_payload,'interest_value'),2);
    if action_name='pay_invoice' and numeric_value<0 then perform private.ai_fail('AI_INVALID_INTEREST'); end if;
    normalized:=jsonb_set(normalized,'{interest_value}',to_jsonb(numeric_value),true);
  end if;
  if raw_payload?'interest_percent' then
    numeric_value:=round(private.ai_number(raw_payload,'interest_percent'),4);
    if numeric_value<0 or numeric_value>1000 then perform private.ai_fail('AI_INVALID_INTEREST_PERCENT'); end if;
    normalized:=jsonb_set(normalized,'{interest_percent}',to_jsonb(numeric_value),true);
  end if;
  if raw_payload?'interest_value' and raw_payload?'interest_percent' then perform private.ai_fail('AI_MULTIPLE_INTEREST_MODES'); end if;
  if action_name='complete_transaction' then
    completion_total:=(normalized->>'expected_value')::numeric;
    if normalized?'interest_value' then
      if (normalized->>'interest_value')::numeric>completion_total
         or (normalized->>'interest_value')::numeric<=-completion_total then
        perform private.ai_fail('AI_INVALID_TRANSACTION_ADJUSTMENT');
      end if;
      completion_total:=round(completion_total+(normalized->>'interest_value')::numeric,2);
    elsif normalized?'interest_percent' then
      if (normalized->>'interest_percent')::numeric>100 then
        perform private.ai_fail('AI_INVALID_TRANSACTION_ADJUSTMENT');
      end if;
      completion_total:=round(completion_total*(1+(normalized->>'interest_percent')::numeric/100),2);
    end if;
    if completion_total<=0 or (normalized->>'realized_value')::numeric>completion_total then
      perform private.ai_fail('AI_INVALID_REALIZED_VALUE');
    end if;
  end if;
  if raw_payload?'invoice_month' then
    text_value:=private.ai_text(raw_payload,'invoice_month',7);
    if text_value!~'^[0-9]{4}-(0[1-9]|1[0-2])$' then perform private.ai_fail('AI_INVALID_INVOICE_MONTH'); end if;
    normalized:=jsonb_set(normalized,'{invoice_month}',to_jsonb(text_value),true);
  end if;
  if raw_payload?'remainder_mode' then
    text_value:=private.ai_choice(raw_payload,'remainder_mode',array['full','keep_open','carry']);
    normalized:=jsonb_set(normalized,'{remainder_mode}',to_jsonb(text_value),true);
    if text_value<>'carry' and (raw_payload?'interest_value' or raw_payload?'interest_percent') then perform private.ai_fail('AI_INTEREST_NOT_APPLICABLE'); end if;
  end if;
  if raw_payload?'due_day' then normalized:=jsonb_set(normalized,'{due_day}',to_jsonb(private.ai_integer(raw_payload,'due_day',1,31)),true); end if;
  if raw_payload?'closing_day' then normalized:=jsonb_set(normalized,'{closing_day}',to_jsonb(private.ai_integer(raw_payload,'closing_day',1,31)),true); end if;

  if normalized?'realization_date'
     and (normalized->>'realization_date')::date > (clock_timestamp() at time zone 'America/Sao_Paulo')::date then
    perform private.ai_fail('AI_FUTURE_REALIZATION_DATE');
  end if;
  if action_name='create_goal' and (
    (normalized->>'target_amount')::numeric < 1
    or (normalized->>'initial_balance')::numeric > (normalized->>'target_amount')::numeric
  ) then perform private.ai_fail('AI_INVALID_GOAL_VALUES'); end if;

  -- Resolução de IDs e compatibilidade de domínio.
  if normalized?'account_id' then
    perform private.ai_assert_account(caller,(normalized->>'account_id')::bigint,
      action_name in ('update_account','archive_account','delete_account','reactivate_account'),
      action_name<>'reactivate_account');
    select nome into primary_name from public.contas where id=(normalized->>'account_id')::bigint;
  end if;
  if normalized?'destination_account_id' then
    perform private.ai_assert_account(caller,(normalized->>'destination_account_id')::bigint,false,true);
    if normalized->>'account_id'=normalized->>'destination_account_id' then perform private.ai_fail('AI_SAME_ACCOUNT'); end if;
    select nome into secondary_name from public.contas where id=(normalized->>'destination_account_id')::bigint;
  end if;
  if normalized?'goal_id' then
    perform private.ai_assert_goal(caller,(normalized->>'goal_id')::bigint,
      action_name in ('update_goal','archive_goal','delete_goal','reactivate_goal'),action_name<>'reactivate_goal');
    select nome into secondary_name from public.caixinhas where id=(normalized->>'goal_id')::bigint;
  end if;
  if normalized?'category_id' then
    perform private.ai_assert_category(caller,(normalized->>'category_id')::bigint,
      case when action_name='create_transaction' then normalized->>'type'
           when action_name in ('create_card_purchase','update_card_purchase') then 'despesa' else null end,
      action_name<>'reactivate_category');
    select nome into secondary_name from public.categorias where id=(normalized->>'category_id')::bigint;
  end if;
  if action_name='update_category' and field_name in ('monthly_goal','monthly_limit')
     and not exists(select 1 from public.categorias c
       where c.id=(normalized->>'category_id')::bigint
         and c.tipo in (case when field_name='monthly_goal' then 'receita' else 'despesa' end,'ambos')) then
    perform private.ai_fail('AI_CATEGORY_TARGET_NOT_ALLOWED');
  end if;
  if normalized?'transaction_id' then
    perform private.ai_assert_transaction(caller,(normalized->>'transaction_id')::bigint);
    select descricao into primary_name from public.transacoes where id=(normalized->>'transaction_id')::bigint;
  end if;
  if action_name in ('update_transaction','delete_transaction')
     and normalized->>'series_scope'<>'one'
     and primary_name !~ '\[Serie:[A-Za-z0-9_-]+\]' then
    legacy_descriptor:=private.ai_legacy_series_descriptor(primary_name);
    if legacy_descriptor->>'kind'='recorrente' then
      perform private.ai_fail('AI_LEGACY_RECURRING_SERIES_REQUIRES_INDIVIDUAL');
    end if;
  end if;
  if normalized?'card_id' then
    perform private.ai_assert_card(caller,(normalized->>'card_id')::bigint,action_name<>'reactivate_card');
    select nome into primary_name from public.cartoes where id=(normalized->>'card_id')::bigint;
  end if;
  if normalized?'purchase_id' then
    perform private.ai_assert_card_item(caller,(normalized->>'purchase_id')::bigint);
    select descricao into primary_name from public.fatura_itens where id=(normalized->>'purchase_id')::bigint;
  end if;
  if action_name='update_transaction' and field_name='account_id' then perform private.ai_assert_account(caller,(normalized->>'new_value')::bigint,false,true); end if;
  if action_name='update_transaction' and field_name='category_id' then
    select tipo into text_value from public.transacoes where id=(normalized->>'transaction_id')::bigint;
    perform private.ai_assert_category(caller,(normalized->>'new_value')::bigint,text_value,true);
  end if;
  if action_name='update_card_purchase' and field_name='category_id' then perform private.ai_assert_category(caller,(normalized->>'new_value')::bigint,'despesa',true); end if;

  if action_name='pay_invoice' then
    select nome into secondary_name from public.contas where id=(normalized->>'account_id')::bigint;
    select coalesce(sum(valor),0) into invoice_total from public.fatura_itens
    where cartao_id=(normalized->>'card_id')::bigint and user_id=caller
      and mes_fatura=normalized->>'invoice_month' and not pago;
    if invoice_total<=0 then perform private.ai_fail('AI_INVOICE_ALREADY_SETTLED'); end if;
    if (normalized->>'payment_amount')::numeric>invoice_total then perform private.ai_fail('AI_PAYMENT_ABOVE_INVOICE'); end if;
    if normalized->>'remainder_mode'='full' and (normalized->>'payment_amount')::numeric<>invoice_total then perform private.ai_fail('AI_TOTAL_PAYMENT_MISMATCH'); end if;
    if normalized->>'remainder_mode'<>'full' and (normalized->>'payment_amount')::numeric>=invoice_total then perform private.ai_fail('AI_PARTIAL_PAYMENT_MISMATCH'); end if;
    if normalized->>'remainder_mode'='carry' and not (normalized?'interest_value' or normalized?'interest_percent') then normalized:=normalized||jsonb_build_object('interest_value',0); end if;
  end if;

  title:=case
    when action_name like 'create_%' then 'Confirmar criação'
    when action_name like 'update_%' then 'Confirmar alteração'
    when action_name like 'delete_%' then 'Confirmar exclusão'
    when action_name like 'archive_%' then 'Confirmar arquivamento'
    when action_name like 'reactivate_%' then 'Confirmar reativação'
    when action_name='pay_invoice' then 'Confirmar pagamento da fatura'
    when action_name='reverse_invoice_payment' then 'Confirmar estorno da fatura'
    when action_name='complete_transaction' then 'Confirmar realização'
    when action_name='reopen_transaction' then 'Voltar para pendente'
    else 'Confirmar movimentação financeira' end;
  summary:=case
    when action_name='create_account' then format('Criar a conta %s com saldo inicial de R$ %s.',normalized->>'name',normalized->>'initial_balance')
    when action_name='create_category' then format('Criar a categoria %s.',normalized->>'name')
    when action_name='create_goal' then format('Criar o objetivo %s com R$ %s.',normalized->>'name',normalized->>'initial_balance')
    when action_name='create_card' then format('Criar o cartão %s com limite de R$ %s.',normalized->>'name',normalized->>'value')
    when action_name='create_transaction' then format('Lançar %s de R$ %s em %s%s.',normalized->>'type',normalized->>'value',primary_name,case when (normalized->>'recurrence_count')::integer>1 then format(' (%s ocorrências)',normalized->>'recurrence_count') else '' end)
    when action_name='transfer_between_accounts' then format('Transferir R$ %s de %s para %s%s.',normalized->>'value',primary_name,secondary_name,case when (normalized->>'recurrence_count')::integer>1 then format(' (%s ocorrências)',normalized->>'recurrence_count') else '' end)
    when action_name='move_goal' then format('%s R$ %s no objetivo %s usando %s%s.',initcap(normalized->>'operation'),normalized->>'value',secondary_name,primary_name,
      case when (normalized->>'recurrence_count')::integer>1 then format(' em %s ocorrências a partir de %s',normalized->>'recurrence_count',normalized->>'scheduled_date')
      else format(' em %s',normalized->>'realization_date') end)
    when action_name='create_card_purchase' then format('Adicionar %s cobrança(s) de R$ %s ao cartão %s.',normalized->>'recurrence_count',normalized->>'value',primary_name)
    when action_name='pay_invoice' then format('Pagar R$ %s da fatura %s do cartão %s usando %s.',normalized->>'payment_amount',normalized->>'invoice_month',primary_name,secondary_name)
    when action_name in ('update_account','update_category','update_goal','update_card') then
      format('Alterar %s de %s para %s.',normalized->>'field',coalesce(primary_name,secondary_name),
        case when normalized->>'new_value'='clear' then 'sem data' else normalized->>'new_value' end)
    when action_name='update_transaction' then
      format('Alterar %s para %s em %s (%s).',normalized->>'field',normalized->>'new_value',primary_name,
        case normalized->>'series_scope' when 'open_series' then 'todos os itens pendentes da série' else 'somente este lançamento' end)
    when action_name='delete_transaction' then
      format('Excluir %s (%s).',primary_name,case normalized->>'series_scope'
        when 'open_series' then 'todos os itens pendentes da série'
        when 'current_and_future' then 'este e os próximos itens pendentes'
        else 'somente este lançamento' end)
    when action_name='complete_transaction' then
      format('Concluir %s, previsto em R$ %s, com R$ %s efetivamente realizado na data %s%s.',primary_name,normalized->>'expected_value',normalized->>'realized_value',normalized->>'realization_date',
        case when normalized?'interest_value' then format(' com ajuste de R$ %s',normalized->>'interest_value')
          when normalized?'interest_percent' then format(' com ajuste de %s%%',normalized->>'interest_percent') else '' end)
    when action_name='reopen_transaction' then format('Reabrir %s como pendente e remover sua data de realização.',primary_name)
    when action_name='update_card_purchase' then
      format('Alterar %s para %s em %s (%s).',normalized->>'field',normalized->>'new_value',primary_name,
        case normalized->>'series_scope' when 'open_series' then 'todas as cobranças abertas da série' else 'somente esta cobrança' end)
    when action_name='delete_card_purchase' then
      format('Excluir %s (%s).',primary_name,case normalized->>'series_scope'
        when 'open_series' then 'todas as cobranças abertas da série'
        when 'current_and_future' then 'esta e as próximas cobranças abertas'
        else 'somente esta cobrança' end)
    when action_name='reverse_invoice_payment' then format('Estornar o pagamento %s e restaurar somente os itens ligados a ele.',primary_name)
    when action_name like 'delete_%' then format('Excluir %s conforme as regras de preservação de histórico.',coalesce(primary_name,secondary_name))
    when action_name like 'archive_%' then format('Arquivar %s sem apagar seu histórico.',coalesce(primary_name,secondary_name))
    when action_name like 'reactivate_%' then format('Reativar %s respeitando o limite do plano.',coalesce(primary_name,secondary_name))
    else format('%s: %s.',replace(action_name,'_',' '),coalesce(primary_name,secondary_name,'dados informados')) end;
  if action_name like 'delete_%' or action_name='reverse_invoice_payment' then consequences:=consequences||jsonb_build_array('A operação pode remover dados financeiros e será auditada.'); end if;
  if coalesce((normalized->>'recurrence_count')::integer,1)>1 or normalized->>'series_scope'<>'one' then consequences:=consequences||jsonb_build_array('A ação afeta múltiplos lançamentos da mesma série.'); end if;
  if action_name in ('complete_transaction','reopen_transaction','move_goal','pay_invoice','reverse_invoice_payment') then consequences:=consequences||jsonb_build_array('Saldos e indicadores serão atualizados conforme a data realizada.'); end if;
  if action_name='delete_account' then consequences:=consequences||jsonb_build_array('A conta só será excluída se não tiver lançamentos; caso contrário, será arquivada.'); end if;
  if action_name='delete_category' then consequences:=consequences||jsonb_build_array('Se houver lançamentos ou compras vinculados, a categoria será arquivada e os vínculos serão preservados.'); end if;
  if action_name='delete_goal' then consequences:=consequences||jsonb_build_array('O objetivo só será excluído com saldo zero e sem agendamentos pendentes; caso contrário, será arquivado. Movimentos concluídos permanecem descritos no histórico.'); end if;
  if action_name='delete_card' then consequences:=consequences||jsonb_build_array('O cartão só será excluído sem compras; caso contrário, será arquivado.'); end if;
  if normalized->>'remainder_mode'='carry' then consequences:=consequences||jsonb_build_array('O saldo restante e os juros irão para a próxima fatura.'); end if;
  if consequences='[]'::jsonb then consequences:=jsonb_build_array('A alteração será aplicada imediatamente após a confirmação.'); end if;
  return jsonb_build_object('payload',normalized,'preview',jsonb_build_object('title',title,'summary',summary,'consequences',consequences));
end;
$_$;


CREATE OR REPLACE FUNCTION "private"."ai_execute_card_action"("caller" "uuid", "action_name" "text", "payload" "jsonb", "pending_action_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
declare
  card_row record;
  item_row record;
  transaction_row record;
  ledger_row record;
  purchase_id bigint;
  first_purchase_id bigint;
  payment_tx_id bigint;
  linked_item_id bigint;
  group_id bigint;
  occurrence_count integer;
  occurrence_index integer;
  frequency_value text;
  purchase_date date;
  occurrence_date date;
  first_invoice text;
  invoice_month text;
  current_month text := to_char(clock_timestamp() at time zone 'America/Sao_Paulo','YYYY-MM');
  today date := (clock_timestamp() at time zone 'America/Sao_Paulo')::date;
  amount numeric;
  item_amount numeric;
  total_amount numeric;
  payment_amount numeric;
  remaining_amount numeric;
  interest_amount numeric := 0;
  amount_cents bigint;
  per_cents bigint;
  remainder_cents integer;
  used_limit numeric;
  limit_charge numeric;
  description_value text;
  final_description text;
  field_name text;
  scope_value text;
  remainder_mode text;
  paid_ids bigint[] := '{}';
  target_ids bigint[] := '{}';
  deleted_count integer;
  marker text[];
  item_row_fixa boolean := false;
begin
  if action_name='create_card_purchase' then
    perform private.ai_lock_card(caller,(payload->>'card_id')::bigint,true);
    select * into card_row from public.cartoes
    where id=(payload->>'card_id')::bigint and user_id=caller and coalesce(ativo,true) for update;
    if not found then perform private.ai_fail('AI_CARD_NOT_FOUND'); end if;
    perform private.ai_lock_category(caller,(payload->>'category_id')::bigint,'despesa',true);
    frequency_value:=payload->>'frequency'; occurrence_count:=(payload->>'recurrence_count')::integer;
    purchase_date:=(payload->>'purchase_date')::date; amount:=(payload->>'value')::numeric;
    first_invoice:=private.ai_invoice_month(purchase_date,card_row.dia_fechamento);
    if private.ai_invoice_is_closed(first_invoice,card_row.dia_fechamento) then perform private.ai_fail('AI_INVOICE_CLOSED'); end if;
    if frequency_value='parcelada' then
      amount_cents:=round(amount*100)::bigint; per_cents:=amount_cents/occurrence_count;
      remainder_cents:=(amount_cents%occurrence_count)::integer;
      if per_cents<=0 then perform private.ai_fail('AI_INSTALLMENT_TOO_SMALL'); end if;
      limit_charge:=amount;
    elsif frequency_value='mensal' then
      limit_charge:=case when first_invoice=current_month then amount else 0 end;
    else limit_charge:=amount;
    end if;
    used_limit:=private.ai_card_used_limit(caller,card_row.id);
    if used_limit+limit_charge>card_row.limite then perform private.ai_fail('AI_CARD_LIMIT_EXCEEDED'); end if;

    for occurrence_index in 0..occurrence_count-1 loop
      invoice_month:=private.ai_add_month(first_invoice,occurrence_index);
      occurrence_date:=case when frequency_value='mensal'
        then private.ai_add_occurrence(purchase_date,occurrence_index,'monthly') else purchase_date end;
      item_amount:=case when frequency_value='parcelada'
        then (per_cents+case when occurrence_index<remainder_cents then 1 else 0 end)::numeric/100
        else amount end;
      final_description:=(payload->>'description')||case frequency_value
        when 'parcelada' then format(' (%s/%s)',occurrence_index+1,occurrence_count)
        when 'mensal' then ' (Fixa)' else '' end;
      insert into public.fatura_itens(
        cartao_id,user_id,descricao,valor,data_compra,mes_fatura,
        parcela_atual,total_parcelas,grupo_parcela_id,categoria_id,pago
      ) values(
        card_row.id,caller,final_description,item_amount,occurrence_date,invoice_month,
        occurrence_index+1,case when frequency_value='parcelada' then occurrence_count else 1 end,
        case when occurrence_index=0 then null else first_purchase_id end,
        (payload->>'category_id')::bigint,false
      ) returning id into purchase_id;
      if occurrence_index=0 then
        first_purchase_id:=purchase_id;
        update public.fatura_itens set grupo_parcela_id=first_purchase_id where id=first_purchase_id;
      end if;
      target_ids:=array_append(target_ids,purchase_id);
    end loop;
    return jsonb_build_object('purchase_ids',to_jsonb(target_ids),'group_id',first_purchase_id,
      'frequency',frequency_value,'occurrences',occurrence_count,'first_invoice',first_invoice);
  end if;

  if action_name in ('update_card_purchase','delete_card_purchase') then
    purchase_id:=(payload->>'purchase_id')::bigint;
    perform private.ai_assert_card_item(caller,purchase_id);
    select * into item_row from public.fatura_itens where id=purchase_id and user_id=caller for update;
    if not found then perform private.ai_fail('AI_CARD_PURCHASE_NOT_FOUND'); end if;
    perform private.ai_lock_card(caller,item_row.cartao_id,true);
    select * into card_row from public.cartoes
    where id=item_row.cartao_id and user_id=caller and coalesce(ativo,true) for update;
    if not found then perform private.ai_fail('AI_CARD_NOT_FOUND'); end if;
    if item_row.descricao='Pagamento parcial da fatura'
       or item_row.descricao~'^Saldo da fatura anterior \(.+\)$' then
      perform private.ai_fail('AI_INVOICE_SYNTHETIC_ITEM_IMMUTABLE');
    end if;
    if item_row.pago then perform private.ai_fail('AI_CARD_PURCHASE_ALREADY_PAID'); end if;
    if exists(
      select 1
      from private.ai_invoice_payment_ledger l
      where l.user_id=caller and l.linked_item_id=purchase_id and l.reversed_at is null
    ) then
      perform private.ai_fail('AI_INVOICE_PAYMENT_ITEM_REQUIRES_REVERSAL');
    end if;
  end if;

  if action_name='update_card_purchase' then
    field_name:=payload->>'field'; scope_value:=coalesce(payload->>'series_scope','one');
    if field_name='category_id' then
      perform private.ai_lock_category(caller,(payload->>'new_value')::bigint,'despesa',true);
    end if;
    if scope_value='one' then
      if private.ai_invoice_is_closed(item_row.mes_fatura,card_row.dia_fechamento) then perform private.ai_fail('AI_INVOICE_CLOSED'); end if;
      if field_name='description' then
        description_value:=payload->>'new_value';
        if item_row.total_parcelas>1 then
          description_value:=description_value||format(' (%s/%s)',item_row.parcela_atual,item_row.total_parcelas);
        elsif item_row.descricao like '%(Fixa)' then description_value:=description_value||' (Fixa)'; end if;
        update public.fatura_itens set descricao=description_value where id=purchase_id;
      else
        update public.fatura_itens set categoria_id=(payload->>'new_value')::bigint where id=purchase_id;
      end if;
      return jsonb_build_object('purchase_id',purchase_id,'updated',true,'field',field_name,'scope','one','updated_count',1);
    end if;
    group_id:=coalesce(item_row.grupo_parcela_id,item_row.id);
    deleted_count:=0;
    for item_row in
      select i.* from public.fatura_itens i
      where i.user_id=caller and coalesce(i.grupo_parcela_id,i.id)=group_id and not i.pago
      order by i.mes_fatura,i.id for update
    loop
      if not private.ai_invoice_is_closed(item_row.mes_fatura,card_row.dia_fechamento) then
        if field_name='description' then
          description_value:=payload->>'new_value';
          if item_row.total_parcelas>1 then
            description_value:=description_value||format(' (%s/%s)',item_row.parcela_atual,item_row.total_parcelas);
          elsif item_row.descricao like '%(Fixa)' then description_value:=description_value||' (Fixa)'; end if;
          update public.fatura_itens set descricao=description_value where id=item_row.id;
        else
          update public.fatura_itens set categoria_id=(payload->>'new_value')::bigint where id=item_row.id;
        end if;
        deleted_count:=deleted_count+1;
      end if;
    end loop;
    if deleted_count=0 then perform private.ai_fail('AI_NO_OPEN_CARD_PURCHASES'); end if;
    return jsonb_build_object('purchase_id',purchase_id,'updated',true,'field',field_name,
      'scope','open_series','updated_count',deleted_count);
  end if;

  if action_name='delete_card_purchase' then
    scope_value:=payload->>'series_scope'; group_id:=coalesce(item_row.grupo_parcela_id,item_row.id);
    if scope_value='one' then
      if private.ai_invoice_is_closed(item_row.mes_fatura,card_row.dia_fechamento) then perform private.ai_fail('AI_INVOICE_CLOSED'); end if;
      delete from public.fatura_itens where id=purchase_id and user_id=caller and not pago;
      return jsonb_build_object('purchase_id',purchase_id,'deleted',true,'scope','one','deleted_count',1);
    end if;
    -- Somente cobranças ainda abertas: parcelas já pagas ou pertencentes a
    -- faturas fechadas permanecem intactas. Em 'current_and_future', só da
    -- data da cobrança escolhida em diante.
    purchase_date:=case when scope_value='current_and_future' then item_row.data_compra end;
    -- As parcelas têm todas a mesma data de compra: o mês da fatura separa.
    invoice_month:=item_row.mes_fatura;
    item_row_fixa:=item_row.descricao like '%(Fixa)%';
    for item_row in
      select i.* from public.fatura_itens i
      where i.user_id=caller and coalesce(i.grupo_parcela_id,i.id)=group_id and not i.pago
        and (purchase_date is null or (i.data_compra>=purchase_date and i.mes_fatura>=invoice_month))
      order by i.mes_fatura,i.id for update
    loop
      if not private.ai_invoice_is_closed(item_row.mes_fatura,card_row.dia_fechamento) then
        target_ids:=array_append(target_ids,item_row.id);
      end if;
    end loop;
    if cardinality(target_ids)=0 then perform private.ai_fail('AI_NO_OPEN_CARD_PURCHASES'); end if;
    delete from public.fatura_itens where user_id=caller and id=any(target_ids);
    get diagnostics deleted_count=row_count;
    -- Fixa encerrada: a renovação automática não recria os meses apagados
    -- (ver refresh_my_recurring_schedules).
    if scope_value='current_and_future' and item_row_fixa then
      insert into private.series_fixas_encerradas(user_id,series_id)
      values(caller,'cartao_'||group_id)
      on conflict do nothing;
    end if;
    return jsonb_build_object('purchase_id',purchase_id,'group_id',group_id,'deleted',true,'scope',scope_value,'deleted_count',deleted_count);
  end if;

  if action_name='pay_invoice' then
    perform private.ai_lock_card(caller,(payload->>'card_id')::bigint,true);
    perform private.ai_lock_account(caller,(payload->>'account_id')::bigint,false,true);
    select * into card_row from public.cartoes where id=(payload->>'card_id')::bigint and user_id=caller for update;
    if not found or not coalesce(card_row.ativo,true) then perform private.ai_fail('AI_CARD_NOT_FOUND'); end if;
    invoice_month:=payload->>'invoice_month';
    perform pg_advisory_xact_lock(hashtext('invoice:'||caller::text||':'||card_row.id::text),hashtext(invoice_month));
    perform 1 from public.fatura_itens i
      where i.user_id=caller and i.cartao_id=card_row.id and i.mes_fatura=invoice_month and not i.pago
      order by i.id for update;
    select coalesce(sum(i.valor),0),coalesce(array_agg(i.id order by i.id),'{}')
      into total_amount,paid_ids
    from public.fatura_itens i
    where i.user_id=caller and i.cartao_id=card_row.id and i.mes_fatura=invoice_month and not i.pago;
    if total_amount<=0 then perform private.ai_fail('AI_INVOICE_ALREADY_SETTLED'); end if;
    payment_amount:=(payload->>'payment_amount')::numeric;
    remainder_mode:=payload->>'remainder_mode';
    if payment_amount>total_amount then perform private.ai_fail('AI_PAYMENT_ABOVE_INVOICE'); end if;
    if remainder_mode='full' and payment_amount<>total_amount then perform private.ai_fail('AI_TOTAL_PAYMENT_MISMATCH'); end if;
    if remainder_mode<>'full' and payment_amount>=total_amount then perform private.ai_fail('AI_PARTIAL_PAYMENT_MISMATCH'); end if;
    remaining_amount:=round(total_amount-payment_amount,2);
    if remainder_mode='carry' then
      if payload?'interest_value' then interest_amount:=(payload->>'interest_value')::numeric;
      elsif payload?'interest_percent' then interest_amount:=round(remaining_amount*(payload->>'interest_percent')::numeric/100,2);
      end if;
    end if;
    if remainder_mode in ('full','carry') then
      update public.fatura_itens set pago=true where user_id=caller and id=any(paid_ids);
    end if;
    if remainder_mode='keep_open' then
      insert into public.fatura_itens(cartao_id,user_id,descricao,valor,data_compra,mes_fatura,
        parcela_atual,total_parcelas,grupo_parcela_id,categoria_id,pago)
      values(card_row.id,caller,'Pagamento parcial da fatura',-payment_amount,today,invoice_month,
        1,1,null,null,false) returning id into linked_item_id;
    elsif remainder_mode='carry' then
      insert into public.fatura_itens(cartao_id,user_id,descricao,valor,data_compra,mes_fatura,
        parcela_atual,total_parcelas,grupo_parcela_id,categoria_id,pago)
      values(card_row.id,caller,'Saldo da fatura anterior ('||invoice_month||')',remaining_amount+interest_amount,
        today,private.ai_add_month(invoice_month,1),1,1,null,null,false) returning id into linked_item_id;
    end if;
    final_description:=format('Fatura %s - %s [PagFatura:%s:%s:%s%s]',card_row.nome,invoice_month,
      card_row.id,invoice_month,
      case remainder_mode when 'full' then 'total' when 'keep_open' then 'parcial' else 'saldo_transferido' end,
      case when linked_item_id is null then '' else ':'||linked_item_id::text end);
    insert into public.transacoes(user_id,tipo,valor,descricao,data_vencimento,data_realizacao,conta_id,categoria_id,status)
    values(caller,'despesa',payment_amount,final_description,today,today,
      (payload->>'account_id')::bigint,null,'paga') returning id into payment_tx_id;
    insert into private.ai_invoice_payment_ledger(payment_transaction_id,action_id,user_id,card_id,
      invoice_month,mode,paid_item_ids,linked_item_id)
    values(payment_tx_id,pending_action_id,caller,card_row.id,invoice_month,
      case remainder_mode when 'full' then 'total' when 'keep_open' then 'partial' else 'carry_forward' end,
      case when remainder_mode='keep_open' then '{}'::bigint[] else paid_ids end,linked_item_id);
    return jsonb_build_object('payment_transaction_id',payment_tx_id,'card_id',card_row.id,
      'invoice_month',invoice_month,'mode',remainder_mode,'paid',payment_amount,
      'remaining',remaining_amount,'interest',interest_amount,'linked_item_id',linked_item_id);
  end if;

  if action_name='reverse_invoice_payment' then
    payment_tx_id:=(payload->>'transaction_id')::bigint;
    select * into transaction_row from public.transacoes
    where id=payment_tx_id and user_id=caller for update;
    if not found then perform private.ai_fail('AI_PAYMENT_TRANSACTION_NOT_FOUND'); end if;
    select * into ledger_row from private.ai_invoice_payment_ledger l
      where l.payment_transaction_id=payment_tx_id and l.user_id=caller for update;
    if found then
      if ledger_row.reversed_at is not null then perform private.ai_fail('AI_INVOICE_PAYMENT_ALREADY_REVERSED'); end if;
      if ledger_row.mode<>'partial' and exists(
        select 1
        from public.transacoes t
        where t.user_id=caller and t.id<>payment_tx_id
          and t.descricao like '%[PagFatura:'||ledger_row.card_id::text||':'||ledger_row.invoice_month||':%'
          and not exists(
            select 1 from private.ai_invoice_payment_ledger tracked
            where tracked.payment_transaction_id=t.id and tracked.user_id=caller
          )
      ) then perform private.ai_fail('AI_INVOICE_HAS_UNTRACKED_PAYMENT'); end if;
      if ledger_row.linked_item_id is not null and exists(
        select 1 from public.fatura_itens linked
        where linked.id=ledger_row.linked_item_id and linked.user_id=caller and linked.pago
      ) then perform private.ai_fail('AI_INVOICE_HAS_LATER_PAYMENT'); end if;
      if exists(
        select 1 from private.ai_invoice_payment_ledger later
        where later.user_id=caller and later.card_id=ledger_row.card_id
          and later.reversed_at is null
          and later.created_at>ledger_row.created_at
          and (
            later.paid_item_ids&&ledger_row.paid_item_ids
            or ledger_row.linked_item_id=any(later.paid_item_ids)
          )
      ) then perform private.ai_fail('AI_INVOICE_HAS_LATER_PAYMENT'); end if;
      if cardinality(ledger_row.paid_item_ids)>0 then
        update public.fatura_itens set pago=false
        where user_id=caller and id=any(ledger_row.paid_item_ids);
      end if;
      if ledger_row.linked_item_id is not null then
        delete from public.fatura_itens where id=ledger_row.linked_item_id and user_id=caller;
      end if;
      update private.ai_invoice_payment_ledger l set reversed_at=clock_timestamp()
      where l.payment_transaction_id=payment_tx_id;
      delete from public.transacoes where id=payment_tx_id;
      return jsonb_build_object('payment_transaction_id',payment_tx_id,'reversed',true,
        'card_id',ledger_row.card_id,'invoice_month',ledger_row.invoice_month);
    end if;

    -- Sem ledger não há snapshot confiável: o estorno legado falha fechado para
    -- não reabrir itens quitados por pagamentos anteriores ou posteriores.
    marker:=regexp_match(transaction_row.descricao,
      '\[PagFatura:([0-9]+):([0-9]{4}-[0-9]{2}):(total|parcial|saldo_transferido)(?::([0-9]+))?\]\s*$');
    if marker is null then perform private.ai_fail('AI_NOT_AN_INVOICE_PAYMENT'); end if;
    perform private.ai_assert_card(caller,marker[1]::bigint,false);
    perform private.ai_fail('AI_LEGACY_INVOICE_REVERSAL_UNSUPPORTED');
  end if;

  perform private.ai_fail('AI_UNSUPPORTED_CARD_ACTION');
  return null;
end;
$_$;


CREATE OR REPLACE FUNCTION "public"."refresh_my_recurring_schedules"() RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  caller uuid := auth.uid();
  horizon date := (current_date + interval '5 years')::date;
  recurring record;
  transaction_template public.transacoes%rowtype;
  card_template public.fatura_itens%rowtype;
  next_date date;
  next_invoice text;
  created_transactions integer := 0;
  created_card_items integer := 0;
  series_created integer := 0;
  scheduled_count integer := 0;
  target_count integer := 0;
begin
  if caller is null then raise exception 'AUTH_REQUIRED'; end if;
  perform pg_advisory_xact_lock(hashtextextended('finflow-recurring:' || caller::text, 0));

  -- Séries fixas com pelo menos uma ocorrência pendente a partir de hoje.
  -- Antes, um EXISTS com LIKE era repetido para CADA lançamento fixo contra
  -- todos os lançamentos da pessoa (custo quadrático: ~220 ms por abertura
  -- do Início com 5 séries de 60 meses, ~900 ms sob carga). Agora as séries
  -- pendentes são calculadas uma vez e cruzadas pelo identificador.
  for recurring in
    with fixas as (
      select (regexp_match(t.descricao, '\[Serie:([^]]+)\]'))[1] as series_id,
        case when t.descricao like '%(Fixa semanal)%' then 'semanal'
             when t.descricao like '%(Fixa anual)%' then 'anual' else 'mensal' end as frequency
      from public.transacoes t
      where t.user_id = caller and t.descricao ~ '\[Serie:[^]]+\]' and t.descricao like '%(Fixa%'
    ),
    series_pendentes as (
      select distinct (regexp_match(pending.descricao, '\[Serie:([^]]+)\]'))[1] as series_id
      from public.transacoes pending
      where pending.user_id = caller
        and pending.status = 'pendente' and pending.data_vencimento >= current_date
        and pending.descricao ~ '\[Serie:[^]]+\]'
    )
    select distinct fixas.series_id, fixas.frequency
    from fixas
    join series_pendentes using (series_id)
    -- Fixas encerradas com "esta e as próximas" não voltam a crescer.
    where not exists (
      select 1 from private.series_fixas_encerradas encerrada
      where encerrada.user_id = caller and encerrada.series_id = fixas.series_id
    )
  loop
    transaction_template := null;
    select t.* into transaction_template from public.transacoes t
    where t.user_id = caller and t.descricao like '%[Serie:' || recurring.series_id || ']%'
    order by t.data_vencimento desc, t.id desc limit 1;
    if transaction_template.id is null then continue; end if;

    series_created := 0;
    target_count := case recurring.frequency when 'semanal' then 260 when 'anual' then 5 else 60 end;
    select count(*) into scheduled_count from public.transacoes t
    where t.user_id = caller
      and t.descricao like '%[Serie:' || recurring.series_id || ']%'
      and t.status = 'pendente'
      and t.data_vencimento >= current_date;
    next_date := case recurring.frequency when 'semanal' then transaction_template.data_vencimento + 7
      when 'anual' then private.finflow_add_months_clamped(transaction_template.data_vencimento, 12)
      else private.finflow_add_months_clamped(transaction_template.data_vencimento, 1) end;
    while scheduled_count < target_count and series_created < target_count loop
      insert into public.transacoes(user_id,tipo,valor,descricao,data_vencimento,data_realizacao,conta_id,categoria_id,status)
      values(caller,transaction_template.tipo,transaction_template.valor,transaction_template.descricao,next_date,null,
        transaction_template.conta_id,transaction_template.categoria_id,'pendente') returning * into transaction_template;
      created_transactions := created_transactions + 1;
      series_created := series_created + 1;
      scheduled_count := scheduled_count + 1;
      next_date := case recurring.frequency when 'semanal' then next_date + 7
        when 'anual' then private.finflow_add_months_clamped(next_date, 12)
        else private.finflow_add_months_clamped(next_date, 1) end;
    end loop;
  end loop;

  for recurring in
    select distinct fi.grupo_parcela_id as group_id from public.fatura_itens fi
    where fi.user_id = caller and fi.grupo_parcela_id is not null and fi.descricao like '%(Fixa)%'
      and exists (
        select 1 from public.fatura_itens pending
        where pending.user_id = caller and pending.grupo_parcela_id = fi.grupo_parcela_id
          and pending.descricao like '%(Fixa)%' and not pending.pago and pending.data_compra >= current_date
      )
      -- Fixas de cartão encerradas com "esta e as próximas" não voltam a crescer.
      and not exists (
        select 1 from private.series_fixas_encerradas encerrada
        where encerrada.user_id = caller and encerrada.series_id = 'cartao_' || fi.grupo_parcela_id
      )
  loop
    card_template := null;
    select fi.* into card_template from public.fatura_itens fi
    where fi.user_id = caller and fi.grupo_parcela_id = recurring.group_id and fi.descricao like '%(Fixa)%'
    order by fi.data_compra desc, fi.id desc limit 1;
    if card_template.id is null then continue; end if;

    series_created := 0;
    select count(*) into scheduled_count from public.fatura_itens fi
    where fi.user_id = caller and fi.grupo_parcela_id = recurring.group_id
      and fi.descricao like '%(Fixa)%' and not fi.pago and fi.data_compra >= current_date;
    next_date := private.finflow_add_months_clamped(card_template.data_compra, 1);
    next_invoice := to_char(to_date(card_template.mes_fatura || '-01', 'YYYY-MM-DD') + interval '1 month', 'YYYY-MM');
    while scheduled_count < 60 and series_created < 60 loop
      insert into public.fatura_itens(cartao_id,user_id,descricao,valor,data_compra,mes_fatura,parcela_atual,total_parcelas,grupo_parcela_id,categoria_id,pago)
      values(card_template.cartao_id,caller,card_template.descricao,card_template.valor,next_date,next_invoice,
        card_template.parcela_atual + 1,1,recurring.group_id,card_template.categoria_id,false) returning * into card_template;
      created_card_items := created_card_items + 1;
      series_created := series_created + 1;
      scheduled_count := scheduled_count + 1;
      next_date := private.finflow_add_months_clamped(next_date, 1);
      next_invoice := to_char(to_date(next_invoice || '-01', 'YYYY-MM-DD') + interval '1 month', 'YYYY-MM');
    end loop;
  end loop;

  return jsonb_build_object('transactions_created',created_transactions,'card_items_created',created_card_items,'horizon',horizon);
end;
$$;


CREATE OR REPLACE FUNCTION "public"."muse_create_recurring_invoice_item"("p_user_id" "uuid", "p_card_id" bigint, "p_category_id" bigint, "p_description" "text", "p_value_cents" bigint, "p_start_date" "date", "p_idempotency_key" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  pedido jsonb;
  resposta jsonb;
  resultado jsonb;
  reaplicado boolean;
begin
  if p_user_id is null or not exists (select 1 from auth.users u where u.id = p_user_id) then
    raise exception using errcode = 'P0001', message = 'MUSE_USER_NOT_FOUND';
  end if;
  if p_card_id is null or p_category_id is null or p_description is null
     or p_start_date is null or p_idempotency_key is null
     or p_value_cents is null or p_value_cents <= 0 then
    raise exception using errcode = 'P0001', message = 'MUSE_INVALID_REQUEST';
  end if;

  pedido := pg_catalog.jsonb_build_object(
    'card_id', p_card_id,
    'category_id', p_category_id,
    'description', p_description,
    'value', pg_catalog.round(p_value_cents / 100.0, 2),
    'purchase_date', pg_catalog.to_char(p_start_date, 'YYYY-MM-DD'),
    'frequency', 'mensal',
    'recurrence_count', 60
  );

  -- Age como o dono do token apenas nesta transação (mesmo padrão da criação).
  perform pg_catalog.set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform pg_catalog.set_config('request.jwt.claim.role', 'authenticated', true);
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', p_user_id, 'role', 'authenticated')::text,
    true
  );

  resposta := public.execute_manual_financial_action(
    'create_card_purchase', pedido, p_idempotency_key, p_user_id, pg_catalog.clock_timestamp()
  );
  if coalesce((resposta ->> 'ok')::boolean, false) is not true then
    return resposta;
  end if;
  reaplicado := coalesce((resposta ->> 'replayed')::boolean, false);
  -- Do recibo: o replay responde igual mesmo que a fixa já tenha mudado.
  resultado := resposta -> 'result';
  if resultado ->> 'group_id' is null or resultado ->> 'first_invoice' is null then
    raise exception using errcode = 'P0001', message = 'MUSE_INVOICE_ITEM_NOT_CREATED';
  end if;

  insert into public.ai_action_audit (user_id, action_type, event_type, payload_snapshot, result, idempotency_key)
  values (
    p_user_id,
    'muse_create_fatura_fixa',
    case when reaplicado then 'replayed' else 'succeeded' end,
    pedido || pg_catalog.jsonb_build_object('origem', 'muse'),
    resposta,
    p_idempotency_key::text
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'replayed', reaplicado,
    'receipt_id', resposta ->> 'receipt_id',
    'grupo_parcela_id', (resultado ->> 'group_id')::bigint,
    'quantidade_itens', (resultado ->> 'occurrences')::integer,
    'primeiro_mes_fatura', resultado ->> 'first_invoice',
    'valor_centavos', p_value_cents
  );
end;
$$;

ALTER FUNCTION "public"."muse_create_recurring_invoice_item"("p_user_id" "uuid", "p_card_id" bigint, "p_category_id" bigint, "p_description" "text", "p_value_cents" bigint, "p_start_date" "date", "p_idempotency_key" "uuid") OWNER TO "postgres";

COMMENT ON FUNCTION "public"."muse_create_recurring_invoice_item"("p_user_id" "uuid", "p_card_id" bigint, "p_category_id" bigint, "p_description" "text", "p_value_cents" bigint, "p_start_date" "date", "p_idempotency_key" "uuid") IS 'Compra fixa no cartão pelo Muse: gera os itens mensais do usuário do token pela RPC canônica, com auditoria. Só o service_role (Edge Function muse-ingest) pode chamar.';

REVOKE ALL ON FUNCTION "public"."muse_create_recurring_invoice_item"("p_user_id" "uuid", "p_card_id" bigint, "p_category_id" bigint, "p_description" "text", "p_value_cents" bigint, "p_start_date" "date", "p_idempotency_key" "uuid") FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."muse_create_recurring_invoice_item"("p_user_id" "uuid", "p_card_id" bigint, "p_category_id" bigint, "p_description" "text", "p_value_cents" bigint, "p_start_date" "date", "p_idempotency_key" "uuid") FROM "anon", "authenticated";
GRANT EXECUTE ON FUNCTION "public"."muse_create_recurring_invoice_item"("p_user_id" "uuid", "p_card_id" bigint, "p_category_id" bigint, "p_description" "text", "p_value_cents" bigint, "p_start_date" "date", "p_idempotency_key" "uuid") TO "service_role";


CREATE OR REPLACE FUNCTION "public"."muse_end_recurring_invoice_item"("p_user_id" "uuid", "p_group_id" bigint, "p_idempotency_key" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  hoje date := (pg_catalog.clock_timestamp() at time zone 'America/Sao_Paulo')::date;
  recibo private.offline_action_receipts%rowtype;
  alvo bigint;
  eh_fixa boolean;
  copia jsonb;
  pedido jsonb;
  resposta jsonb;
  reaplicado boolean;
begin
  if p_user_id is null or not exists (select 1 from auth.users u where u.id = p_user_id) then
    raise exception using errcode = 'P0001', message = 'MUSE_USER_NOT_FOUND';
  end if;
  if p_group_id is null or p_group_id <= 0 or p_idempotency_key is null then
    raise exception using errcode = 'P0001', message = 'MUSE_INVALID_REQUEST';
  end if;

  -- O mesmo lock por usuário da RPC canônica (reentrante na transação).
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 81277));

  select * into recibo from private.offline_action_receipts r
  where r.user_id = p_user_id and r.idempotency_key = p_idempotency_key;
  if found then
    -- A cobrança escolhida na primeira vez já foi apagada: sai do recibo.
    if recibo.action_type <> 'delete_card_purchase'
       or recibo.result ->> 'scope' is distinct from 'current_and_future'
       or recibo.result ->> 'group_id' is distinct from p_group_id::text then
      raise exception using errcode = 'P0001', message = 'OFFLINE_IDEMPOTENCY_CONFLICT';
    end if;
    alvo := (recibo.result ->> 'purchase_id')::bigint;
  else
    select pg_catalog.bool_and(i.total_parcelas = 1 and i.descricao like '%(Fixa)') into eh_fixa
    from public.fatura_itens i
    where i.user_id = p_user_id and coalesce(i.grupo_parcela_id, i.id) = p_group_id;
    if eh_fixa is null then
      raise exception using errcode = 'P0001', message = 'MUSE_RECURRENCE_NOT_FOUND';
    end if;
    if not eh_fixa then
      raise exception using errcode = 'P0001', message = 'MUSE_RECURRENCE_NOT_SUPPORTED';
    end if;
    select
      (pg_catalog.array_agg(i.id order by i.data_compra, i.id))[1],
      pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'fatura_item_id', i.id, 'cartao_id', i.cartao_id, 'categoria_id', i.categoria_id,
        'descricao', i.descricao, 'valor', i.valor, 'data_compra', i.data_compra,
        'mes_fatura', i.mes_fatura, 'parcela_atual', i.parcela_atual
      ) order by i.data_compra, i.id)
      into alvo, copia
    from public.fatura_itens i
    where i.user_id = p_user_id and coalesce(i.grupo_parcela_id, i.id) = p_group_id
      and not i.pago and i.data_compra > hoje;
    if alvo is null then
      raise exception using errcode = 'P0001', message = 'MUSE_RECURRENCE_ALREADY_ENDED';
    end if;
  end if;
  pedido := pg_catalog.jsonb_build_object('purchase_id', alvo, 'series_scope', 'current_and_future');

  -- Age como o dono do token apenas nesta transação (mesmo padrão da criação).
  perform pg_catalog.set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform pg_catalog.set_config('request.jwt.claim.role', 'authenticated', true);
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', p_user_id, 'role', 'authenticated')::text,
    true
  );

  resposta := public.execute_manual_financial_action(
    'delete_card_purchase', pedido, p_idempotency_key, p_user_id, pg_catalog.clock_timestamp()
  );
  if coalesce((resposta ->> 'ok')::boolean, false) is not true then
    return resposta;
  end if;
  reaplicado := coalesce((resposta ->> 'replayed')::boolean, false);

  insert into public.ai_action_audit (user_id, action_type, event_type, payload_snapshot, result, idempotency_key)
  values (
    p_user_id,
    'muse_end_fatura_fixa',
    case when reaplicado then 'replayed' else 'succeeded' end,
    pedido || pg_catalog.jsonb_build_object('origem', 'muse', 'grupo_parcela_id', p_group_id, 'excluidos', copia),
    resposta,
    p_idempotency_key::text
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'replayed', reaplicado,
    'receipt_id', resposta ->> 'receipt_id',
    'grupo_parcela_id', p_group_id,
    'itens_removidos', (resposta -> 'result' ->> 'deleted_count')::integer
  );
end;
$$;

ALTER FUNCTION "public"."muse_end_recurring_invoice_item"("p_user_id" "uuid", "p_group_id" bigint, "p_idempotency_key" "uuid") OWNER TO "postgres";

COMMENT ON FUNCTION "public"."muse_end_recurring_invoice_item"("p_user_id" "uuid", "p_group_id" bigint, "p_idempotency_key" "uuid") IS 'Encerra uma compra fixa no cartão pelo Muse: apaga só as cobranças futuras e não pagas, pela RPC canônica, com auditoria. Só o service_role (Edge Function muse-ingest) pode chamar.';

REVOKE ALL ON FUNCTION "public"."muse_end_recurring_invoice_item"("p_user_id" "uuid", "p_group_id" bigint, "p_idempotency_key" "uuid") FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."muse_end_recurring_invoice_item"("p_user_id" "uuid", "p_group_id" bigint, "p_idempotency_key" "uuid") FROM "anon", "authenticated";
GRANT EXECUTE ON FUNCTION "public"."muse_end_recurring_invoice_item"("p_user_id" "uuid", "p_group_id" bigint, "p_idempotency_key" "uuid") TO "service_role";
