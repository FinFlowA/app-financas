# Integração com o Muse

O Muse (assistente pessoal externo) consulta e altera o FinFlow em nome do dono da conta: lançamentos, cartões e faturas, cadastros, objetivos, parceria e conciliação. Toda escrita exige a confirmação da pessoa. Tudo passa pela Edge Function `muse-ingest`.

A lista do que existe, com exemplo de cada ação, está em [API completa](#api-completa). As seções "Pedido", "Exclusão", "Item de fatura" e "Compra fixa no cartão" descrevem as ações originais, que continuam iguais.

**O FinFlow não é conectado ao Nubank, a nenhum banco nem a agregador bancário por aqui.** Nenhuma credencial bancária passa por esta integração.

## Como funciona

1. O Muse chama `POST /functions/v1/muse-ingest` com `Authorization: Bearer <token-do-muse>`.
2. A função confere o token pelo hash SHA-256, guardado no banco (conexão feita pela tela) ou no secret `MUSE_INGEST_API_KEYS`. O token em si nunca fica no repositório, no app nem no banco.
3. O corpo é validado campo a campo antes de qualquer escrita. Sem `confirmado_pelo_usuario: true`, nada é criado.
4. A escrita passa pela função de banco `public.muse_ingest_transaction` (só o `service_role` pode chamá-la). Ela age como o dono do token apenas dentro da transação e chama a RPC canônica `execute_manual_financial_action('create_transaction')`, a mesma do site. Por isso valem as mesmas regras:
   - conta e categoria do usuário, ou compartilhadas por parceria válida;
   - categoria compatível com o tipo, conta e categoria ativas;
   - tetos de segurança (`tetos_antiabuso`, `criacoes_diarias`) e limites do plano;
   - lock por usuário, recibo em `private.offline_action_receipts` e idempotência.
5. Depois, a função marca `incerta` (só vale em lançamento pendente), registra a origem `muse` em `ai_transaction_origins` e a auditoria em `ai_action_audit` (`action_type = 'muse_create_transaction'`).

Migration: `supabase/migrations/20261209120000_ingestao_muse.sql`.

## Conectar pelo site ou app

Qualquer pessoa conecta o Muse sozinha, em **Configurações → Conectar o Muse**:

1. Escolhe a permissão, **Só consultar** ou **Consultar e alterar**, e confirma a senha (e o código, se usar a verificação em duas etapas).
2. Copia o texto de conexão, com o endereço e as instruções, e cola numa conversa com o Muse. O texto não leva a chave.
3. Copia a chave (o token `ffm_...`, mostrado uma única vez) e cola no campo seguro "Chave da API" que o Muse abre. A chave não deve passar pela conversa: o Muse recusa.
4. Pergunta os saldos, para testar.

Na mesma tela ficam as conexões ativas, com o último uso, e o botão **Desconectar**, que vale na hora. São até 3 conexões por pessoa.

Um token "Só consultar" aceita apenas `consultar_*`; o resto responde 403 `MUSE_READ_ONLY_TOKEN`. O banco guarda só o hash do token (`private.muse_conexoes`).

Migration: `supabase/migrations/20261217120000_conexoes_do_muse.sql`.

## Token pelo servidor

É a forma antiga, que continua valendo e sempre dá acesso completo. Para conexões novas, prefira a tela. Gere um token aleatório longo e guarde só o hash no Supabase.

```bash
# 1. Token (guarde com o Muse; não vai para o repositório)
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"

# 2. Hash SHA-256 do token
node -e "console.log(require('crypto').createHash('sha256').update(process.argv[1]).digest('hex'))" "<TOKEN_MUSE>"

# 3. Secret da Edge Function: id do usuário dono + hash
npx -y supabase@2.118.0 secrets set --project-ref <ref> "MUSE_INGEST_API_KEYS=<id-do-usuario>:<hash>"
```

- O id do usuário é o `id` em `auth.users` (UUID).
- Mais de um token: separe as entradas por vírgula (`id:hash,id:hash`).
- **Rotacionar:** gere outro token, troque o hash no secret e atualize o Muse.
- **Revogar:** remova a entrada (ou o secret inteiro). Isso não afeta as conexões feitas pela tela.

## Pedido

```json
{
  "idempotency_key": "muse-2026-12-06-0f1e2d3c",
  "tipo": "despesa",
  "valor_centavos": 2490,
  "data_vencimento": "2026-12-06",
  "data_realizacao": "2026-12-06",
  "descricao": "Crunchyroll",
  "conta_id": 12,
  "categoria_id": 34,
  "incerta": false,
  "origem": "muse",
  "confirmado_pelo_usuario": true
}
```

| Campo | Regra |
|---|---|
| `idempotency_key` | Texto de 8 a 120 caracteres (letras, números, `.`, `_`, `:`, `-`). A mesma chave repete o recibo. |
| `tipo` | `receita` ou `despesa`. |
| `valor_centavos` | Inteiro maior que zero (R$ 24,90 = `2490`). |
| `data_vencimento` | `AAAA-MM-DD`. |
| `data_realizacao` | `AAAA-MM-DD` ou `null`. Com data, o lançamento já nasce concluído (`paga`), e a data não pode ser futura. Sem data, fica `pendente`. |
| `descricao` | Até 200 caracteres, sem `[` e `]` (marcadores internos do FinFlow). |
| `conta_id`, `categoria_id` | **Números** (os ids do FinFlow são inteiros, não UUID). |
| `incerta` | Opcional, padrão `false`. Só em lançamento pendente. |
| `origem` | Sempre `"muse"`. |
| `confirmado_pelo_usuario` | Precisa ser `true`. |

Qualquer outro campo (por exemplo, `user_id`) recusa o pedido. Para descobrir os ids das suas contas e categorias, no SQL Editor do Supabase:

```sql
select c.id, c.nome from public.contas c join auth.users u on u.id = c.user_id
where lower(u.email) = lower('SEU_EMAIL') and not c.arquivado order by c.nome;

select c.id, c.nome, c.tipo from public.categorias c join auth.users u on u.id = c.user_id
where lower(u.email) = lower('SEU_EMAIL') and c.ativa = 1 order by c.tipo, c.nome;
```

## Resposta

Sucesso: `201` (criado) ou `200` (repetição idempotente).

```json
{ "ok": true, "transacao_id": 4321, "recibo_id": "uuid", "status": "paga", "valor_centavos": 2490, "incerta": false, "replay": false }
```

| Status | `error` | Quando |
|---|---|---|
| 401 | `MUSE_INVALID_TOKEN` | Token ausente, inválido ou revogado. |
| 403 | `MUSE_CONFIRMATION_REQUIRED` | `confirmado_pelo_usuario` diferente de `true`. |
| 403 | `MUSE_ACCOUNT_NOT_ALLOWED` | A conta não é do usuário nem compartilhada com ele. |
| 403 | `MUSE_ACCOUNT_NOT_READY` | Perfil do usuário incompleto (termos, data de nascimento). |
| 409 | `MUSE_IDEMPOTENCY_CONFLICT` | Mesma chave com outro conteúdo (inclusive outra marcação de incerto). |
| 422 | `MUSE_INVALID_*`, `MUSE_UNKNOWN_FIELD`, `MUSE_UNCERTAIN_REQUIRES_PENDING` | Campo inválido, ausente ou extra. |
| 422 | `MUSE_CATEGORY_NOT_ALLOWED` | Categoria de outra pessoa ou incompatível com o tipo. |
| 422 | `MUSE_ACCOUNT_ARCHIVED`, `MUSE_CATEGORY_ARCHIVED`, `MUSE_FUTURE_REALIZATION_DATE` | Conta ou categoria arquivada; realização no futuro. |
| 429 | `MUSE_LIMIT_REACHED` | Teto de segurança, limite do plano ou mais de 180 ações por hora. |
| 503 | `MUSE_UNAVAILABLE` | Não foi possível conferir o token agora. Tente de novo. |

As respostas nunca trazem detalhes internos do banco.

## Exclusão

Mesmo endpoint e mesmo token, com `"acao": "excluir"`. Sem `acao` (ou com `"acao": "criar"`), o pedido é de criação, no formato acima.

```json
{
  "acao": "excluir",
  "idempotency_key": "muse-2026-12-10-excluir-9120",
  "transacao_id": 9120,
  "confirmado_pelo_usuario": true
}
```

| Campo | Regra |
|---|---|
| `acao` | `"excluir"`. |
| `idempotency_key` | Mesmas regras da criação. Use uma chave **nova**, diferente da que criou o lançamento. |
| `transacao_id` | **Número** inteiro (o `transacao_id` devolvido na criação). |
| `origem` | Opcional; se vier, `"muse"`. |
| `confirmado_pelo_usuario` | Precisa ser `true`. Sem isso, nada é excluído. |

Qualquer outro campo recusa o pedido (`MUSE_UNKNOWN_FIELD`).

A exclusão passa pela função de banco `public.muse_delete_transaction` (só o `service_role`), que age como o dono do token e chama a RPC canônica `execute_manual_financial_action('delete_transaction')` com alcance `one`, a mesma do botão Excluir do site. A marcação de origem em `ai_transaction_origins` sai junto com o lançamento (`ON DELETE CASCADE`); a auditoria fica em `ai_action_audit` (`action_type = 'muse_delete_transaction'`), com uma cópia do que foi excluído (tipo, valor, status, descrição, datas, conta, categoria e origem).

Migration: `supabase/migrations/20261213120000_muse_excluir_lancamento.sql`.

**O que o Muse pode excluir:** receita ou despesa **única** do dono do token (ou de conta compartilhada com ele por parceria válida), **pendente ou concluída** (o site também permite excluir um concluído, um por vez). Não precisa ter sido criada pelo Muse.

**O que fica de fora (422 `MUSE_DELETE_NOT_SUPPORTED`):** transferências, movimentos de objetivo, pagamentos de fatura (só por estorno, na tela do cartão), parcelas e fixas (série nova ou antiga), lançamentos sem categoria. Esses continuam no app e no site.

Resposta de sucesso, `200`:

```json
{ "ok": true, "transacao_id": 9120, "recibo_id": "uuid", "status": "excluida", "replay": false }
```

Repetir o mesmo pedido (mesma chave e mesmo `transacao_id`) devolve `200` com `"replay": true`, mesmo com o lançamento já excluído. A mesma chave com outro `transacao_id` (ou a chave de uma criação) é `409 MUSE_IDEMPOTENCY_CONFLICT`.

| Status | `error` | Quando |
|---|---|---|
| 401 | `MUSE_INVALID_TOKEN` | Token ausente, inválido ou revogado. |
| 403 | `MUSE_CONFIRMATION_REQUIRED` | `confirmado_pelo_usuario` diferente de `true`. |
| 403 | `MUSE_TRANSACTION_NOT_ALLOWED` | O lançamento é de outra pessoa (e não está numa conta compartilhada com você). |
| 404 | `MUSE_TRANSACTION_NOT_FOUND` | Não existe lançamento com esse id. |
| 409 | `MUSE_IDEMPOTENCY_CONFLICT` | Mesma chave com outro pedido. |
| 422 | `MUSE_DELETE_NOT_SUPPORTED` | Tipo de lançamento que o Muse não exclui (lista acima). |
| 422 | `MUSE_INVALID_ACTION`, `MUSE_INVALID_TRANSACTION_ID`, `MUSE_INVALID_IDEMPOTENCY_KEY`, `MUSE_UNKNOWN_FIELD` | Campo inválido, ausente ou extra. |
| 429 | `MUSE_LIMIT_REACHED` | Mais de 180 ações por hora. |

Exemplo, o caso do pedido 5115 (despesa pendente de R$ 140,00 que será substituída por três lançamentos):

```bash
curl -X POST "https://SEU-PROJETO.supabase.co/functions/v1/muse-ingest" \
  -H "Authorization: Bearer <TOKEN_MUSE>" \
  -H "Content-Type: application/json" \
  -d '{"acao":"excluir","idempotency_key":"muse-2026-12-10-excluir-9120","transacao_id":9120,"confirmado_pelo_usuario":true}'
```

Só depois da resposta `"status": "excluida"` o Muse cria os lançamentos corretos, cada um com a sua chave.

## Item de fatura (compra única no cartão)

Mesmo endpoint e mesmo token, com `"acao": "criar_fatura_item"`. Entra só **compra única**. A fixa tem ação própria (seção seguinte); parcelada e pagamento de fatura continuam no app e no site.

```json
{
  "acao": "criar_fatura_item",
  "idempotency_key": "muse-2026-12-14-claude-fatura",
  "descricao": "Claude",
  "valor_centavos": 11000,
  "data_compra": "2026-12-14",
  "cartao_id": 4,
  "categoria_id": 106,
  "origem": "muse",
  "confirmado_pelo_usuario": true
}
```

| Campo | Regra |
|---|---|
| `acao` | `"criar_fatura_item"`. |
| `idempotency_key` | Mesmas regras da criação. Uma chave nova para cada compra. |
| `descricao` | Até **100** caracteres (o limite do site para compra no cartão), sem `[` e `]`. |
| `valor_centavos` | Inteiro maior que zero (R$ 110,00 = `11000`). |
| `data_compra` | `AAAA-MM-DD`, de hoje (horário de Brasília) ou antes. |
| `cartao_id` | **Número**. Cartão ativo do dono do token (cartões não são compartilhados por parceria). |
| `categoria_id` | **Número**. Categoria ativa do dono do token que aceite despesa (tipo `despesa` ou `ambos`, como no site), do mesmo espaço do cartão (Pessoal ou a mesma empresa). |
| `origem` | Sempre `"muse"`. |
| `confirmado_pelo_usuario` | Precisa ser `true`. Sem isso, nada é criado. |

Qualquer outro campo recusa o pedido, inclusive `mes_fatura`.

**Mês da fatura:** quem calcula é o banco, com a regra do site e do app. Compra até o dia do fechamento entra na fatura do mês; depois dele, na do mês seguinte. Num cartão que fecha no dia 6, a compra de 14/12/2026 entra na fatura `2027-01`. Se a fatura da compra já fechou, o pedido é recusado.

A escrita passa pela função de banco `public.muse_create_invoice_item` (só o `service_role`), que age como o dono do token e chama a RPC canônica `execute_manual_financial_action('create_card_purchase')` com frequência `unica`, a mesma da compra no site. O item nasce em aberto (`pago = false`), como parcela 1 de 1. Como em toda compra única do site, `grupo_parcela_id` aponta para o próprio item. A origem `muse` e uma cópia do item ficam em `ai_action_audit` (`action_type = 'muse_create_fatura_item'`), porque `ai_transaction_origins` só aceita ids de `transacoes`.

Migration: `supabase/migrations/20261214120000_muse_item_de_fatura.sql`.

Sucesso: `201` (criado) ou `200` (repetição idempotente, com `"replay": true` e os mesmos dados).

```json
{ "ok": true, "fatura_item_id": 987, "recibo_id": "uuid", "mes_fatura": "2027-01", "valor_centavos": 11000, "replay": false }
```

| Status | `error` | Quando |
|---|---|---|
| 401 | `MUSE_INVALID_TOKEN` | Token ausente, inválido ou revogado. |
| 403 | `MUSE_CONFIRMATION_REQUIRED` | `confirmado_pelo_usuario` diferente de `true`. |
| 403 | `MUSE_CARD_NOT_ALLOWED` | Cartão inexistente, arquivado ou de outra pessoa. |
| 409 | `MUSE_IDEMPOTENCY_CONFLICT` | Mesma chave com outro conteúdo. |
| 422 | `MUSE_FUTURE_PURCHASE_DATE` | `data_compra` no futuro. |
| 422 | `MUSE_INVOICE_CLOSED` | A fatura em que a compra cairia já fechou. |
| 422 | `MUSE_CARD_LIMIT_EXCEEDED` | A compra passa do limite do cartão. |
| 422 | `MUSE_CATEGORY_NOT_ALLOWED` | Categoria de outra pessoa, arquivada ou que não aceita despesa. |
| 422 | `MUSE_SPACE_MISMATCH` | Cartão e categoria de espaços diferentes (Pessoal e empresa). |
| 422 | `MUSE_INVALID_*`, `MUSE_UNKNOWN_FIELD` | Campo inválido, ausente ou extra. |
| 429 | `MUSE_LIMIT_REACHED` | Teto de segurança, limite do plano ou mais de 180 ações por hora. |

```bash
curl -X POST "https://SEU-PROJETO.supabase.co/functions/v1/muse-ingest" \
  -H "Authorization: Bearer <TOKEN_MUSE>" \
  -H "Content-Type: application/json" \
  -d '{"acao":"criar_fatura_item","idempotency_key":"muse-2026-12-14-claude-fatura","descricao":"Claude","valor_centavos":11000,"data_compra":"2026-12-14","cartao_id":4,"categoria_id":106,"origem":"muse","confirmado_pelo_usuario":true}'
```

Para descobrir o id do cartão, no SQL Editor do Supabase:

```sql
select c.id, c.nome, c.dia_fechamento from public.cartoes c join auth.users u on u.id = c.user_id
where lower(u.email) = lower('SEU_EMAIL') and c.ativo order by c.nome;
```

## Compra fixa no cartão

Para assinaturas e outras cobranças que se repetem todo mês no cartão. Mesmo endpoint e mesmo token, com duas ações: `criar_fatura_fixa` e `encerrar_fatura_fixa`.

### Criar

```json
{
  "acao": "criar_fatura_fixa",
  "idempotency_key": "muse-2027-01-14-claude-fixa",
  "descricao": "Claude",
  "valor_centavos": 11000,
  "data_inicio": "2027-01-14",
  "cartao_id": 4,
  "categoria_id": 106,
  "origem": "muse",
  "confirmado_pelo_usuario": true
}
```

`data_inicio` é a data da **primeira cobrança** (`AAAA-MM-DD`) e pode ser futura. Os demais campos seguem as regras do item de fatura, com uma diferença: a `descricao` vai **sem** "(Fixa)", que o banco acrescenta sozinho. Qualquer outro campo recusa o pedido, inclusive `mes_fatura` e quantidade de meses.

O FinFlow gera as cobranças do mesmo jeito que o site e o app: **60 meses**, sempre no mesmo dia (ou no último dia do mês, quando o mês é mais curto), com "(Fixa)" na descrição, o mesmo `grupo_parcela_id`, `parcela_atual` de 1 a 60 e a fatura de cada mês calculada pelo fechamento do cartão. No exemplo, o cartão fecha no dia 6, então a cobrança de 14/01/2027 entra na fatura `2027-02`.

**Cobrança que já existe:** a fixa não procura itens repetidos. Se o primeiro mês já foi lançado como compra única, comece a fixa no mês seguinte.

Sucesso: `201` (criada) ou `200` (repetição idempotente, com `"replay": true`). Guarde o `grupo_parcela_id`: ele é necessário para encerrar.

```json
{ "ok": true, "grupo_parcela_id": 400, "recibo_id": "uuid", "quantidade_itens": 60, "primeiro_mes_fatura": "2027-02", "valor_centavos": 11000, "replay": false }
```

Os erros são os do item de fatura, com `MUSE_INVALID_START_DATE` no lugar dos erros de `data_compra`.

### Encerrar

```json
{
  "acao": "encerrar_fatura_fixa",
  "idempotency_key": "muse-2027-06-20-encerrar-claude",
  "grupo_parcela_id": 400,
  "origem": "muse",
  "confirmado_pelo_usuario": true
}
```

Use uma chave **nova**. `grupo_parcela_id` é um **número**; `origem` é opcional. Serve para qualquer fixa de cartão do dono do token, inclusive as criadas no app ou no site.

**O que sai:** cobranças com data **depois de hoje** (horário de Brasília) e não pagas.

**O que fica:** cobranças já pagas, inclusive futuras pagas adiantado, e as que já aconteceram, até a de hoje, mesmo que a fatura delas ainda esteja aberta. Se a assinatura cobra no dia 14 e é encerrada no dia 20, a cobrança do dia 14 fica; encerrada no dia 10, a do dia 14 sai.

Sucesso, `200`:

```json
{ "ok": true, "grupo_parcela_id": 400, "recibo_id": "uuid", "status": "encerrada", "itens_removidos": 55, "replay": false }
```

| Status | `error` | Quando |
|---|---|---|
| 401 | `MUSE_INVALID_TOKEN` | Token ausente, inválido ou revogado. |
| 403 | `MUSE_CONFIRMATION_REQUIRED` | `confirmado_pelo_usuario` diferente de `true`. |
| 403 | `MUSE_CARD_NOT_ALLOWED` | O cartão da fixa está arquivado. |
| 404 | `MUSE_RECURRENCE_NOT_FOUND` | Não existe fixa com esse id, ou ela é de outra pessoa. |
| 409 | `MUSE_IDEMPOTENCY_CONFLICT` | Mesma chave com outro pedido. |
| 422 | `MUSE_RECURRENCE_ALREADY_ENDED` | Não há cobrança futura em aberto. |
| 422 | `MUSE_RECURRENCE_NOT_SUPPORTED` | O grupo é de compra única ou parcelada. |
| 422 | `MUSE_INVALID_GROUP_ID`, `MUSE_INVALID_IDEMPOTENCY_KEY`, `MUSE_INVALID_ORIGIN`, `MUSE_UNKNOWN_FIELD` | Campo inválido, ausente ou extra. |
| 429 | `MUSE_LIMIT_REACHED` | Mais de 180 ações por hora. |

As escritas passam por `public.muse_create_recurring_invoice_item` e `public.muse_end_recurring_invoice_item` (só o `service_role`), que chamam a RPC canônica `execute_manual_financial_action`: `create_card_purchase` com frequência `mensal`, e `delete_card_purchase` com o alcance `current_and_future`. A auditoria fica em `ai_action_audit` (`muse_create_fatura_fixa` e `muse_end_fatura_fixa`, esta com cópia de cada cobrança removida).

Migration: `supabase/migrations/20261215120000_muse_fatura_fixa.sql`.

```bash
curl -X POST "https://SEU-PROJETO.supabase.co/functions/v1/muse-ingest" \
  -H "Authorization: Bearer <TOKEN_MUSE>" \
  -H "Content-Type: application/json" \
  -d '{"acao":"criar_fatura_fixa","idempotency_key":"muse-2027-01-14-claude-fixa","descricao":"Claude","valor_centavos":11000,"data_inicio":"2027-01-14","cartao_id":4,"categoria_id":106,"origem":"muse","confirmado_pelo_usuario":true}'
```

## API completa

Mesmo endpoint, mesmo token, mesmo secret. As ações originais (`criar`, `excluir`, `criar_fatura_item`, `criar_fatura_fixa` e `encerrar_fatura_fixa`) continuam como estão nas seções acima; as demais seguem as regras desta seção.

### Regras gerais

- **Toda escrita** leva `"idempotency_key"`, `"origem": "muse"` e `"confirmado_pelo_usuario": true`. Sem a confirmação, 403 `MUSE_CONFIRMATION_REQUIRED` e nada é gravado.
- **Leitura** (`consultar_*`) leva só `acao` e os filtros. Não grava nada e não usa chave.
- Campo desconhecido recusa o pedido (422 `MUSE_UNKNOWN_FIELD`). Campo errado ou ausente: 422 `MUSE_INVALID_<CAMPO>`, por exemplo `MUSE_INVALID_CONTA_ID`.
- Valores sempre em centavos inteiros; datas em `AAAA-MM-DD`; mês de fatura em `AAAA-MM`. Os ids são números.
- Nas edições, só mudam os campos enviados, e ao menos um é obrigatório (422 `MUSE_NOTHING_TO_CHANGE`). Enviar `null` limpa o campo quando a tabela diz "aceita `null`".
- Cada pedido é uma transação: se uma parte falhar, nada é gravado.
- A mesma chave com o mesmo pedido devolve a mesma resposta, com `"replay": true`. A mesma chave com outro pedido ou outra ação dá 409 `MUSE_IDEMPOTENCY_CONFLICT`.
- Escrita responde `ok`, os ids e contagens da operação, `recibo_id` e `replay`: 201 em `criar_*` e `convidar_parceiro`, 200 nas demais e nos replays.

### Matriz de funções

Estado: **pronta** = disponível na API. As ações marcadas com ¹ são as originais.

| Função no site | Ação | Estado |
| --- | --- | --- |
| **Consultas** | | |
| Contas com saldo | `consultar_contas` | pronta |
| Categorias | `consultar_categorias` | pronta |
| Cartões, limite usado e disponível | `consultar_cartoes` | pronta |
| Fatura do mês: itens, total, pagamentos, fechamento e vencimento | `consultar_fatura` | pronta |
| Lista de faturas do cartão | `consultar_faturas` | pronta |
| Histórico, pendentes, próximos vencimentos e calendário | `consultar_lancamentos` | pronta |
| Histórico de pagamento de um lançamento | `consultar_historico_pagamento` | pronta |
| Objetivos (caixinhas) | `consultar_objetivos` | pronta |
| Rendimentos dos objetivos | `consultar_rendimentos` | pronta |
| Clientes e fornecedores | `consultar_contatos` | pronta |
| Empresas (espaços) | `consultar_empresas` | pronta |
| Parceria, compartilhamentos e decisões da separação | `consultar_parceria` | pronta |
| Resumo e relatórios do período | `consultar_resumo` | pronta |
| Notificações | `consultar_notificacoes` | pronta |
| Plano e uso | `consultar_plano` | pronta |
| Conciliação: movimentos e transferências a conciliar | `consultar_conciliacao` | pronta |
| **Lançamentos** | | |
| Criar receita ou despesa única | `criar`¹ ou `criar_lancamento` | pronta |
| Criar parcelado ou fixo, com contato, incerto | `criar_lancamento` | pronta |
| Editar (um ou a série), vincular ou tirar contato, marcar incerto | `editar_lancamento` | pronta |
| Excluir único | `excluir`¹ ou `excluir_lancamento` | pronta |
| Excluir da série | `excluir_lancamento` | pronta |
| Encerrar receita ou despesa fixa | `encerrar_lancamento_fixo` | pronta |
| Marcar como paga ou recebida, inclusive parcial, com juros ou desconto | `concluir_lancamento` | pronta |
| Reabrir | `reabrir_lancamento` | pronta |
| Estornar um pagamento escolhido | `estornar_pagamento` | pronta |
| Transferir entre contas | `transferir` | pronta |
| Concluir ou reabrir transferência | `concluir_lancamento`, `reabrir_lancamento` | pronta |
| **Cartão e fatura** | | |
| Compra única | `criar_fatura_item`¹ | pronta |
| Compra parcelada, com fornecedor | `criar_fatura_parcelada` | pronta |
| Compra fixa | `criar_fatura_fixa`¹ | pronta |
| Encerrar compra fixa | `encerrar_fatura_fixa`¹ | pronta |
| Editar compra e fornecedor | `editar_fatura_item` | pronta |
| Excluir compra | `excluir_fatura_item` | pronta |
| Pagar fatura (total, parcial ou levando o resto) | `pagar_fatura` | pronta |
| Estornar pagamento de fatura | `estornar_fatura` | pronta |
| **Cadastros** | | |
| Contas | `criar_conta`, `editar_conta`, `arquivar_conta`, `reativar_conta`, `excluir_conta` | pronta |
| Categorias, com meta e limite mensal | `criar_categoria`, `editar_categoria`, `arquivar_categoria`, `reativar_categoria`, `excluir_categoria` | pronta |
| Cartões | `criar_cartao`, `editar_cartao`, `arquivar_cartao`, `reativar_cartao`, `excluir_cartao` | pronta |
| Objetivos | `criar_objetivo`, `editar_objetivo`, `arquivar_objetivo`, `reativar_objetivo`, `excluir_objetivo` | pronta |
| Concluir objetivo (conquista permanente) e reabrir | `concluir_objetivo`, `reabrir_objetivo` | pronta |
| Aporte e resgate, únicos (feitos ou agendados) ou fixos | `movimentar_objetivo` | pronta |
| Rendimento de um objetivo ou dividido entre vários | `registrar_rendimento` | pronta |
| Clientes e fornecedores | `criar_contato`, `editar_contato`, `arquivar_contato`, `reativar_contato`, `excluir_contato` | pronta |
| Empresas | `criar_empresa`, `editar_empresa`, `arquivar_empresa`, `reativar_empresa` | pronta |
| Mudar conta, categoria, cartão ou objetivo de espaço | `mover_para_espaco` | pronta |
| **Parceria** | | |
| Compartilhar ou deixar de compartilhar conta ou objetivo | `compartilhar_recurso` | pronta |
| Convidar, aceitar, recusar ou cancelar convite | `convidar_parceiro`, `aceitar_convite`, `recusar_convite` | pronta |
| Encerrar a parceria e decidir o que fica | `dissolver_parceria`, `decidir_conta_da_parceria`, `decidir_objetivo_da_parceria`, `confirmar_resumo_da_parceria` | pronta |
| **Conciliação** | | |
| Conciliar com lançamentos existentes | `conciliar_lancamentos` | pronta |
| Conciliar criando lançamentos | `conciliar_novo` | pronta |
| Conciliar pagamento de fatura | `conciliar_fatura` | pronta |
| Ignorar movimentos | `ignorar_movimentos` | pronta |
| **Outras** | | |
| Marcar notificação como lida | `marcar_notificacao_lida` | pronta |

Fora da API, com o motivo:

| Função | Por que ficou fora |
| --- | --- |
| Entrar, criar conta, senha, e-mail, telefone, verificação em duas etapas | Autenticação: fora do escopo |
| Excluir a conta do FinFlow | Irreversível e ligada à autenticação; só pela pessoa, no site ou no app |
| Nome de exibição do perfil | Fica no cadastro de autenticação, não no banco financeiro |
| Assinatura, pagamento do plano e cupons | Cobrança: fora do escopo (a leitura do plano existe) |
| Administração | Fora do escopo |
| Conversa com o Finn | O Muse já é um assistente; cada conversa gastaria a cota de IA da pessoa |
| Enviar feedback | É mensagem pessoal para a equipe, não função financeira |
| Avisos no celular, tema, idioma e tour | Preferências de cada aparelho |
| Exportar relatório em PDF ou planilha | O arquivo é montado na tela; os mesmos números saem em `consultar_resumo` e `consultar_lancamentos` |
| Ler arquivo CSV ou OFX | O Muse lê o arquivo e manda os movimentos já separados |
| Conexão com banco ou agregador | Fora do escopo: nenhuma credencial bancária passa por aqui |

### Consultas

Filtros comuns: `empresa_id` (sem ele, vêm todos os espaços; `null` é só o Pessoal), `incluir_arquivados`, `limite` (1 a 100, padrão 50) e `pagina` (a partir de 1). Só aparece o que a pessoa vê no site: o que é dela e o que o parceiro compartilhou (`"minha": false`).

```json
{ "acao": "consultar_contas" }
```

Resposta:

```jsonc
{
  "ok": true,
  "itens": [
    { "id": 12, "nome": "Nubank", "cor": "#8A05BE", "saldo_centavos": 130000, "saldo_inicial_centavos": 100000,
      "arquivada": false, "compartilhada": false, "minha": true, "empresa_id": null }
  ],
  "saldo_total_centavos": 130000
}
```

```json
{ "acao": "consultar_categorias", "tipo": "despesa", "empresa_id": null }
```

```json
{ "acao": "consultar_cartoes", "incluir_arquivados": true }
```

```json
{ "acao": "consultar_fatura", "cartao_id": 4, "mes_fatura": "2027-01" }
```

Resposta: `cartao`, `fechamento`, `vencimento`, `fechada`, `total_centavos`, `em_aberto_centavos`, `paga`, `itens` (com `id`, `grupo_parcela_id`, `parcela_atual`, `total_parcelas`, `fixa`, `pago`) e `pagamentos` (o `transacao_id` é o que `estornar_fatura` usa).

```json
{ "acao": "consultar_faturas", "cartao_id": 4, "inicio": "2027-01-01", "fim": "2027-12-31" }
```

Pendentes de janeiro, do vencimento mais próximo ao mais distante:

```json
{ "acao": "consultar_lancamentos", "status": "pendente", "inicio": "2027-01-01", "fim": "2027-01-31", "ordem": "asc", "limite": 50, "pagina": 1 }
```

Outros filtros: `transacao_id`, `tipo`, `natureza` (`comum`, `transferencia`, `objetivo`, `pagamento_fatura`), `conta_id`, `categoria_id`, `contato_id`, `texto` e `data` (`vencimento`, o padrão, ou `realizacao`). Resposta: `total` e `itens`; em pagamento parcial, `pago_centavos` e `restante_centavos`.

```json
{ "acao": "consultar_historico_pagamento", "transacao_id": 901 }
```

```json
{ "acao": "consultar_objetivos" }
```

Cada item traz `id`, `nome`, `meta_centavos`, `saldo_centavos`, `data_prazo`, `cor`, `icone`, `arquivado`, `compartilhado`, `minha`, `empresa_id`, `rendimento_total_centavos` e a conclusão: `status` (`ativo` ou `concluido`), `concluido_em` (`AAAA-MM-DD` ou `null`) e `valor_concluido_centavos` (o saldo no momento da conclusão, ou `null`). Num concluído, `saldo_centavos` é o saldo de hoje e pode ser menor que `valor_concluido_centavos` depois de um resgate; a conquista vale pelo `valor_concluido_centavos`.

```json
{ "acao": "consultar_rendimentos", "objetivo_id": 7, "inicio": "2027-01-01", "fim": "2027-01-31" }
```

```json
{ "acao": "consultar_contatos", "empresa_id": 3, "texto": "atacado" }
```

```json
{ "acao": "consultar_empresas" }
```

```json
{ "acao": "consultar_parceria" }
```

```json
{ "acao": "consultar_resumo", "inicio": "2027-01-01", "fim": "2027-01-31" }
```

Resposta: `receitas_centavos`, `despesas_centavos` e `saldo_centavos` (o que já foi pago ou recebido), `receitas_pendentes_centavos`, `despesas_pendentes_centavos`, `compras_no_cartao_centavos`, `por_categoria` e `por_conta`. É um espaço por vez: sem `empresa_id`, o Pessoal. Transferências, movimentos de objetivo e pagamentos de fatura ficam fora; as compras do cartão entram em `por_categoria` pela data da compra.

```json
{ "acao": "consultar_notificacoes" }
```

```json
{ "acao": "consultar_plano" }
```

```json
{ "acao": "consultar_conciliacao" }
```

### Lançamentos

`frequencia`: `unica` (padrão), `parcelada` (com `parcelas`, 2 a 120), `semanal`, `mensal` ou `anual` (fixas por 5 anos, como no site). Em parcelada, `valor_centavos` é o total; com `"valor_por_parcela": true`, é o de cada parcela. `periodicidade_parcelas` aceita `semanal`, `mensal` (padrão) e `anual`. `data_realizacao` só em `unica`: enviada, o lançamento já nasce pago.

```json
{ "acao": "criar_lancamento", "idempotency_key": "muse-2027-01-05-aluguel", "tipo": "despesa", "valor_centavos": 150000, "descricao": "Aluguel", "data_vencimento": "2027-01-05", "conta_id": 12, "categoria_id": 34, "frequencia": "mensal", "origem": "muse", "confirmado_pelo_usuario": true }
```

Resposta (201): `{"ok":true,"transacao_ids":[901,902],"quantidade_itens":60,"recibo_id":"…","replay":false}` (a lista vem com todos os ids).

`alcance`: `este` ou `serie` (os pendentes da série). Na exclusão, também `este_e_proximos`. Em `editar_lancamento`, `contato_id` aceita `null`.

```json
{ "acao": "editar_lancamento", "idempotency_key": "muse-2027-01-06-editar-901", "transacao_id": 901, "alcance": "serie", "valor_centavos": 155000, "contato_id": 8, "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "excluir_lancamento", "idempotency_key": "muse-2027-01-06-excluir-902", "transacao_id": 902, "alcance": "este_e_proximos", "origem": "muse", "confirmado_pelo_usuario": true }
```

Encerrar a fixa remove só o que vence depois de hoje e não foi pago:

```json
{ "acao": "encerrar_lancamento_fixo", "idempotency_key": "muse-2027-06-20-encerrar-aluguel", "transacao_id": 901, "origem": "muse", "confirmado_pelo_usuario": true }
```

Marcar receita pendente como recebida. Só `transacao_id` é obrigatório: sem `data_realizacao`, vale hoje; sem `valor_realizado_centavos`, o total. Um valor menor registra pagamento parcial. `juros_centavos` e `desconto_centavos` não vão juntos. `valor_esperado_centavos` é uma trava opcional: se o lançamento tiver outro valor, nada muda (422 `MUSE_TRANSACTION_VALUE_CHANGED`).

```json
{ "acao": "concluir_lancamento", "idempotency_key": "muse-2027-01-10-recebi-freela", "transacao_id": 910, "data_realizacao": "2027-01-10", "valor_esperado_centavos": 30000, "origem": "muse", "confirmado_pelo_usuario": true }
```

Resposta (200): `{"ok":true,"transacao_id":910,"pagamento_id":"…","pagamento_transacao_id":910,"pago_centavos":30000,"restante_centavos":0,"recibo_id":"…","replay":false}`.

```json
{ "acao": "reabrir_lancamento", "idempotency_key": "muse-2027-01-11-reabrir-910", "transacao_id": 910, "origem": "muse", "confirmado_pelo_usuario": true }
```

O `pagamento_id` vem de `consultar_historico_pagamento`:

```json
{ "acao": "estornar_pagamento", "idempotency_key": "muse-2027-01-11-estornar-910", "transacao_id": 910, "pagamento_id": "0b8f1c9e-5a77-4c1e-9a40-2f6d1f0a7b11", "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "transferir", "idempotency_key": "muse-2027-01-12-reserva", "conta_origem_id": 12, "conta_destino_id": 15, "valor_centavos": 50000, "descricao": "Reserva", "data_vencimento": "2027-01-12", "data_realizacao": "2027-01-12", "origem": "muse", "confirmado_pelo_usuario": true }
```

### Cartão e fatura

```json
{ "acao": "criar_fatura_parcelada", "idempotency_key": "muse-2026-12-15-geladeira", "descricao": "Geladeira", "valor_centavos": 300000, "parcelas": 10, "data_compra": "2026-12-15", "cartao_id": 4, "categoria_id": 106, "origem": "muse", "confirmado_pelo_usuario": true }
```

De 2 a 48 parcelas; aceita `valor_por_parcela` e, em cartão de empresa, `contato_id`. Resposta: `fatura_item_ids`, `grupo_parcela_id`, `quantidade_itens` e `primeiro_mes_fatura`.

```json
{ "acao": "editar_fatura_item", "idempotency_key": "muse-2026-12-16-editar-338", "fatura_item_id": 338, "alcance": "este", "categoria_id": 107, "origem": "muse", "confirmado_pelo_usuario": true }
```

Mudam `descricao`, `categoria_id` e `contato_id` (aceita `null`). Valor e data não mudam, como no site: exclua e lance de novo.

```json
{ "acao": "excluir_fatura_item", "idempotency_key": "muse-2026-12-16-excluir-339", "fatura_item_id": 339, "alcance": "serie", "origem": "muse", "confirmado_pelo_usuario": true }
```

`restante`: `total` (padrão; o valor precisa ser o total em aberto), `manter_aberto` (paga uma parte e o resto fica na fatura) ou `proxima_fatura` (leva o resto, com `juros_centavos` ou `juros_percentual`):

```json
{ "acao": "pagar_fatura", "idempotency_key": "muse-2027-01-10-pagar-nubank", "cartao_id": 4, "mes_fatura": "2027-01", "conta_id": 12, "valor_centavos": 11000, "restante": "total", "origem": "muse", "confirmado_pelo_usuario": true }
```

Resposta (200): `pagamento_transacao_id`, `pago_centavos`, `restante_centavos`. Para estornar, use esse id:

```json
{ "acao": "estornar_fatura", "idempotency_key": "muse-2027-01-11-estornar-nubank", "transacao_id": 950, "origem": "muse", "confirmado_pelo_usuario": true }
```

### Cadastros

Arquivar, reativar e excluir levam só o id (`conta_id`, `categoria_id`, `cartao_id`, `objetivo_id`, `contato_id` ou `empresa_id`). Excluir algo que já tem movimento arquiva em vez de apagar, como no site: a resposta traz `"excluido": false, "arquivado": true`. Contato com lançamentos não é excluído (422 `MUSE_CONTACT_IN_USE`); empresa só é arquivada.

```json
{ "acao": "criar_conta", "idempotency_key": "muse-2027-01-02-conta-inter", "nome": "Inter", "saldo_inicial_centavos": 25000, "cor": "#FF7A00", "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "editar_conta", "idempotency_key": "muse-2027-01-02-editar-inter", "conta_id": 15, "nome": "Inter PJ", "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "arquivar_conta", "idempotency_key": "muse-2027-01-02-arquivar-inter", "conta_id": 15, "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "reativar_conta", "idempotency_key": "muse-2027-01-02-reativar-inter", "conta_id": 15, "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "excluir_conta", "idempotency_key": "muse-2027-01-02-excluir-inter", "conta_id": 15, "origem": "muse", "confirmado_pelo_usuario": true }
```

`meta_mensal_centavos` só em categoria de receita e `limite_mensal_centavos` só em despesa; na edição, aceitam `null`.

```json
{ "acao": "criar_categoria", "idempotency_key": "muse-2027-01-02-cat-pets", "nome": "Pets", "tipo": "despesa", "cor": "#E76F51", "icone": "label", "limite_mensal_centavos": 30000, "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "editar_categoria", "idempotency_key": "muse-2027-01-02-cat-pets-limite", "categoria_id": 120, "limite_mensal_centavos": null, "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "arquivar_categoria", "idempotency_key": "muse-2027-01-02-cat-arquivar", "categoria_id": 120, "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "reativar_categoria", "idempotency_key": "muse-2027-01-02-cat-reativar", "categoria_id": 120, "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "excluir_categoria", "idempotency_key": "muse-2027-01-02-cat-excluir", "categoria_id": 120, "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "criar_cartao", "idempotency_key": "muse-2027-01-02-cartao-inter", "nome": "Inter", "limite_centavos": 500000, "dia_vencimento": 10, "dia_fechamento": 3, "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "editar_cartao", "idempotency_key": "muse-2027-01-02-cartao-limite", "cartao_id": 4, "limite_centavos": 600000, "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "arquivar_cartao", "idempotency_key": "muse-2027-01-02-cartao-arquivar", "cartao_id": 4, "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "reativar_cartao", "idempotency_key": "muse-2027-01-02-cartao-reativar", "cartao_id": 4, "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "excluir_cartao", "idempotency_key": "muse-2027-01-02-cartao-excluir", "cartao_id": 4, "origem": "muse", "confirmado_pelo_usuario": true }
```

Objetivos: `data_prazo` aceita `null` na edição.

```json
{ "acao": "criar_objetivo", "idempotency_key": "muse-2027-01-02-viagem", "nome": "Viagem", "meta_centavos": 500000, "saldo_inicial_centavos": 10000, "data_prazo": "2027-12-01", "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "editar_objetivo", "idempotency_key": "muse-2027-01-02-viagem-meta", "objetivo_id": 7, "meta_centavos": 600000, "data_prazo": null, "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "arquivar_objetivo", "idempotency_key": "muse-2027-01-02-viagem-arquivar", "objetivo_id": 7, "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "reativar_objetivo", "idempotency_key": "muse-2027-01-02-viagem-reativar", "objetivo_id": 7, "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "excluir_objetivo", "idempotency_key": "muse-2027-01-02-viagem-excluir", "objetivo_id": 7, "origem": "muse", "confirmado_pelo_usuario": true }
```

`operacao`: `aporte` ou `resgate`. Em `semanal`, `mensal` ou `anual`, `data` é a primeira data agendada. Em `unica` (o padrão), depende da `data`:

- **hoje ou antes**: o movimento já foi feito e nasce concluído, tirando da conta e pondo no objetivo (ou o contrário, no resgate);
- **depois de hoje** (dia de Brasília): fica **agendado**, pendente na data, como cada aporte de um fixo. Nada muda nos saldos até ser concluído.

A resposta traz `transacao_id`, `objetivo_id` e `status` (`paga` ou `pendente`).

```json
{ "acao": "movimentar_objetivo", "idempotency_key": "muse-2027-01-03-aporte-viagem", "operacao": "aporte", "objetivo_id": 7, "conta_id": 12, "valor_centavos": 20000, "descricao": "Aporte", "data": "2027-01-03", "origem": "muse", "confirmado_pelo_usuario": true }
```

Aporte agendado para quando o dinheiro entrar (data futura):

```json
{ "acao": "movimentar_objetivo", "idempotency_key": "muse-2028-03-10-aporte-vectra", "operacao": "aporte", "objetivo_id": 9, "conta_id": 12, "valor_centavos": 111000, "descricao": "Férias", "data": "2028-03-10", "origem": "muse", "confirmado_pelo_usuario": true }
```

O agendado aparece em `consultar_lancamentos` com `natureza: "objetivo"` e `status: "pendente"`, fora de receitas e despesas no `consultar_resumo`. No dia, conclua com `concluir_lancamento` (só pelo valor inteiro: sem pagamento parcial, juros ou desconto); aí a conta e o objetivo mudam. `reabrir_lancamento` desfaz a conclusão, e `excluir_lancamento` (`alcance` `este`) apaga o agendado sem mexer em saldo. Para mudar valor ou data, exclua e agende de novo. O resgate agendado confere o saldo do objetivo só ao ser concluído.

Não use `criar_lancamento` para guardar em objetivo: uma despesa comum entraria nos gastos.

Rendimento: informe o saldo real que está no banco. Com vários objetivos, é a soma deles, e o ganho é dividido.

```json
{ "acao": "registrar_rendimento", "idempotency_key": "muse-2027-01-31-rendimento", "objetivo_ids": [7, 9], "saldo_real_centavos": 81250, "origem": "muse", "confirmado_pelo_usuario": true }
```

Concluir um objetivo grava uma conquista permanente, como o botão "Concluir objetivo" do site e do app:

- guarda um **retrato**: o saldo do objetivo naquele momento vira `valor_concluido_centavos` e a data vira `concluido_em`;
- `data` é opcional e, sem ela, vale hoje (dia de Brasília). Data futura é recusada (422 `MUSE_FUTURE_COMPLETION_DATE`);
- pode concluir **abaixo da meta**: quem decide que terminou é a pessoa;
- aporte e resgate depois (`movimentar_objetivo`) continuam funcionando e **não desfazem** a conclusão: mesmo resgatando tudo, o objetivo segue concluído, com o mesmo valor e a mesma data;
- só `reabrir_objetivo` desfaz: o objetivo volta a `ativo`, sem data nem valor de conclusão. Nada reabre sozinho;
- objetivo arquivado não é concluído (422 `MUSE_GOAL_ARCHIVED`) e fica de fora do histórico de concluídos. Concluir de novo dá 422 `MUSE_GOAL_ALREADY_COMPLETED`; reabrir o que não está concluído, 422 `MUSE_GOAL_NOT_COMPLETED`.

```json
{ "acao": "concluir_objetivo", "idempotency_key": "muse-2027-01-20-concluir-vectra", "objetivo_id": 9, "origem": "muse", "confirmado_pelo_usuario": true }
```

Também é possível informar a data de conclusão (hoje ou antes). Mesmo com data retroativa, o valor registrado é o saldo atual no momento do pedido.

```json
{ "acao": "concluir_objetivo", "idempotency_key": "muse-2027-01-20-concluir-viagem", "objetivo_id": 7, "data": "2027-01-15", "origem": "muse", "confirmado_pelo_usuario": true }
```

Resposta do exemplo sem data, se hoje for 20/01/2027 (200): `{"ok":true,"objetivo_id":9,"status":"concluido","concluido_em":"2027-01-20","valor_concluido_centavos":1072653,"recibo_id":"…","replay":false}`.

```json
{ "acao": "reabrir_objetivo", "idempotency_key": "muse-2027-01-21-reabrir-vectra", "objetivo_id": 9, "origem": "muse", "confirmado_pelo_usuario": true }
```

Resposta (200): `{"ok":true,"objetivo_id":9,"status":"ativo","recibo_id":"…","replay":false}`.

Contatos ficam sempre numa empresa. Na edição, `documento`, `email`, `telefone` e `observacao` aceitam `null`.

```json
{ "acao": "criar_contato", "idempotency_key": "muse-2027-01-02-atacado", "empresa_id": 3, "tipo": "fornecedor", "nome": "Atacado", "email": "contato@example.com", "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "editar_contato", "idempotency_key": "muse-2027-01-02-atacado-fone", "contato_id": 8, "telefone": "11 99999-0000", "email": null, "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "arquivar_contato", "idempotency_key": "muse-2027-01-02-atacado-arq", "contato_id": 8, "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "reativar_contato", "idempotency_key": "muse-2027-01-02-atacado-rea", "contato_id": 8, "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "excluir_contato", "idempotency_key": "muse-2027-01-02-atacado-exc", "contato_id": 8, "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "criar_empresa", "idempotency_key": "muse-2027-01-02-loja", "nome": "Loja", "cor": "#34A164", "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "editar_empresa", "idempotency_key": "muse-2027-01-02-loja-nome", "empresa_id": 3, "nome": "Loja da esquina", "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "arquivar_empresa", "idempotency_key": "muse-2027-01-02-loja-arq", "empresa_id": 3, "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "reativar_empresa", "idempotency_key": "muse-2027-01-02-loja-rea", "empresa_id": 3, "origem": "muse", "confirmado_pelo_usuario": true }
```

`recurso`: `conta`, `categoria`, `cartao` ou `objetivo`; `empresa_id` `null` devolve ao Pessoal. Um recurso com lançamentos não muda de espaço (422 `MUSE_SPACE_HAS_ENTRIES`).

```json
{ "acao": "mover_para_espaco", "idempotency_key": "muse-2027-01-02-mover-conta", "recurso": "conta", "recurso_id": 15, "empresa_id": 3, "origem": "muse", "confirmado_pelo_usuario": true }
```

### Parceria

O token age só como o dono dele, nunca como o parceiro. Os ids de convite, decisão e resumo vêm de `consultar_parceria`.

```json
{ "acao": "compartilhar_recurso", "idempotency_key": "muse-2027-01-02-compartilhar", "recurso": "conta", "recurso_id": 15, "compartilhado": true, "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "convidar_parceiro", "idempotency_key": "muse-2027-01-02-convite", "email": "pessoa@example.com", "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "aceitar_convite", "idempotency_key": "muse-2027-01-02-aceitar", "parceria_id": 5, "origem": "muse", "confirmado_pelo_usuario": true }
```

Recusa o convite recebido ou cancela o enviado:

```json
{ "acao": "recusar_convite", "idempotency_key": "muse-2027-01-02-recusar", "parceria_id": 5, "origem": "muse", "confirmado_pelo_usuario": true }
```

Encerrar a parceria **não tem volta**: o que era compartilhado é separado na hora.

```json
{ "acao": "dissolver_parceria", "idempotency_key": "muse-2027-01-02-dissolver", "parceria_id": 5, "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "decidir_conta_da_parceria", "idempotency_key": "muse-2027-01-02-fica-conta", "decisao_id": 21, "manter": true, "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "decidir_objetivo_da_parceria", "idempotency_key": "muse-2027-01-02-fica-meta", "decisao_id": 22, "manter": true, "saldo_centavos": 10000, "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "confirmar_resumo_da_parceria", "idempotency_key": "muse-2027-01-02-resumo-visto", "resumo_id": 23, "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "marcar_notificacao_lida", "idempotency_key": "muse-2027-01-02-aviso-lido", "notificacao_id": 40, "origem": "muse", "confirmado_pelo_usuario": true }
```

### Conciliação

O Muse manda os movimentos do extrato no pedido; o FinFlow não se conecta a banco nenhum. Cada `movimento` tem `data`, `descricao`, `tipo`, `valor_centavos` e, se houver, `id_origem` (o identificador do extrato: `FITID` no OFX ou a coluna de id no CSV). Se o mesmo extrato tiver duas linhas idênticas, mande `"ocorrencia": 2` na segunda. Com a descrição e o `id_origem` iguais aos do arquivo, o movimento conciliado aqui também aparece conciliado quando o extrato é importado no site.

Com um lançamento, concilia o pendente (inclusive em parte), o já concluído, a transferência ou o movimento de objetivo. `excesso_como_juros` aceita valor maior que o do lançamento. Com vários, a soma precisa bater.

```json
{ "acao": "conciliar_lancamentos", "idempotency_key": "muse-2027-01-10-conc-luz", "conta_id": 12, "movimento": { "data": "2027-01-10", "descricao": "Pagamento de energia", "tipo": "despesa", "valor_centavos": 18990, "id_origem": "65a1f0" }, "transacao_ids": [920], "origem": "muse", "confirmado_pelo_usuario": true }
```

Se um lançamento conciliado for reaberto, `consultar_conciliacao` mostra o que falta: mande de novo com o `conciliacao_id` e só o valor que falta.

```json
{ "acao": "conciliar_novo", "idempotency_key": "muse-2027-01-10-conc-mercado", "conta_id": 12, "movimento": { "data": "2027-01-10", "descricao": "Mercado", "tipo": "despesa", "valor_centavos": 9000 }, "lancamentos": [{ "categoria_id": 34, "descricao": "Mercado", "valor_centavos": 7000 }, { "categoria_id": 35, "descricao": "Farmácia", "valor_centavos": 2000 }], "origem": "muse", "confirmado_pelo_usuario": true }
```

```json
{ "acao": "conciliar_fatura", "idempotency_key": "muse-2027-01-10-conc-fatura", "conta_id": 12, "movimento": { "data": "2027-01-10", "descricao": "Pagamento de fatura", "tipo": "despesa", "valor_centavos": 11000 }, "cartao_id": 4, "mes_fatura": "2027-01", "origem": "muse", "confirmado_pelo_usuario": true }
```

Até 100 movimentos por pedido:

```json
{ "acao": "ignorar_movimentos", "idempotency_key": "muse-2027-01-10-ignorar", "conta_id": 12, "movimentos": [{ "data": "2027-01-10", "descricao": "Aplicação automática", "tipo": "despesa", "valor_centavos": 100 }], "origem": "muse", "confirmado_pelo_usuario": true }
```

Com os limites de plano ligados, a conciliação exige o plano Smart ou superior (403 `MUSE_PLAN_REQUIRED`), como no site.

### Erros da API completa

| Status | Códigos |
| --- | --- |
| 401 | `MUSE_INVALID_TOKEN` |
| 403 | `MUSE_READ_ONLY_TOKEN`, `MUSE_CONFIRMATION_REQUIRED`, `MUSE_ACCOUNT_NOT_ALLOWED`, `MUSE_CARD_NOT_ALLOWED`, `MUSE_GOAL_NOT_ALLOWED`, `MUSE_COMPANY_NOT_ALLOWED`, `MUSE_CONTACT_NOT_ALLOWED`, `MUSE_PLAN_REQUIRED`, `MUSE_NOT_ALLOWED` |
| 404 | `MUSE_TRANSACTION_NOT_FOUND`, `MUSE_INVOICE_ITEM_NOT_FOUND`, `MUSE_CARD_NOT_FOUND`, `MUSE_CONTACT_NOT_FOUND`, `MUSE_COMPANY_NOT_FOUND`, `MUSE_PARTNERSHIP_NOT_FOUND`, `MUSE_RESOURCE_NOT_FOUND`, `MUSE_NOTIFICATION_NOT_FOUND` |
| 409 | `MUSE_IDEMPOTENCY_CONFLICT` |
| 422 | `MUSE_INVALID_<CAMPO>`, `MUSE_UNKNOWN_FIELD`, `MUSE_NOTHING_TO_CHANGE` e as regras do FinFlow, por exemplo `MUSE_TRANSACTION_ALREADY_COMPLETED`, `MUSE_PAYMENT_VALUE_MISMATCH`, `MUSE_USE_INVOICE_REVERSAL`, `MUSE_GOAL_ARCHIVED`, `MUSE_GOAL_ALREADY_COMPLETED`, `MUSE_GOAL_NOT_COMPLETED`, `MUSE_FUTURE_COMPLETION_DATE`. `MUSE_OPERATION_REJECTED`: outra regra recusou o pedido |
| 429 | `MUSE_LIMIT_REACHED` (tetos de segurança, limites do plano ou 180 ações por hora) |
| 500 | `MUSE_INTERNAL_ERROR`, sem detalhe. Repita com a mesma chave |
| 503 | `MUSE_UNAVAILABLE` |

O que é de outra pessoa responde 403 ou 404, igual ao que não existe.

### Como a API funciona por dentro

A função valida o pedido (`supabase/functions/muse-ingest/api.ts`) e chama `public.muse_executar` ou `public.muse_consultar`, que só o `service_role` pode executar. Elas assumem a identidade do dono do token e o papel `authenticated` dentro da transação, então valem o RLS, as parcerias, os tetos e os limites do plano. As escritas usam as RPCs do site; contatos, empresas e convites, que não têm RPC no FinFlow, usam as mesmas escritas do site, sob RLS. Cada escrita deixa auditoria em `ai_action_audit` (`muse_<ação>`, origem `muse`) e recibo em `private.muse_recibos`, com a cópia do que havia antes em edições e exclusões.

**O token vale por quase tudo o que a pessoa faz no FinFlow e não passa pela verificação em duas etapas.** Trate-o como uma senha: guarde só no Muse e, ao menor sinal de vazamento, desconecte na tela e gere outro.

Migration: `supabase/migrations/20261216120000_muse_api_completa.sql`.

## Teste com curl

```bash
curl -X POST "https://SEU-PROJETO.supabase.co/functions/v1/muse-ingest" \
  -H "Authorization: Bearer <TOKEN_MUSE>" \
  -H "Content-Type: application/json" \
  -d '{"idempotency_key":"muse-teste-0001","tipo":"despesa","valor_centavos":2490,"data_vencimento":"2026-12-06","data_realizacao":"2026-12-06","descricao":"Crunchyroll","conta_id":12,"categoria_id":34,"incerta":false,"origem":"muse","confirmado_pelo_usuario":true}'
```

Rodar o mesmo comando de novo devolve `200` com `"replay": true`, sem criar outro lançamento.

## Publicação

Nada disto vai para produção sem pedido explícito. Quando for publicar (a exclusão, o item de fatura, a compra fixa e a API completa seguem a mesma ordem, com as migrations `20261213120000_muse_excluir_lancamento.sql`, `20261214120000_muse_item_de_fatura.sql`, `20261215120000_muse_fatura_fixa.sql`, `20261216120000_muse_api_completa.sql`, `20261217120000_conexoes_do_muse.sql`, `20261218120000_muse_objetivo_agendado.sql` e `20270101120000_objetivos_concluidos.sql`; o secret não muda):

1. Workflow **schema** do `finflow-backups` contra a branch. Antes da migration, ele termina em **falha** e o GitHub manda e-mail: é esperado, porque a branch tem o que produção ainda não tem. Confira no log que só aparecem linhas da migration nova. Falha depois da migration, ou contra a `main`, é divergência de verdade.
2. Aplicar a migration em produção:
   `npx -y supabase@2.118.0 db query --linked --project-ref <ref> -f supabase/migrations/20261209120000_ingestao_muse.sql`
3. Workflow **Histórico de migrations** (`ref` = a branch, `confirmar` = `REPARAR`).
4. Só para o token pelo servidor: configurar o secret `MUSE_INGEST_API_KEYS`.
5. Publicar a função: `npx -y supabase@2.118.0 functions deploy muse-ingest --project-ref <ref> --no-verify-jwt`.
6. Merge do PR e workflow **schema** na `main` ("Sem divergências").
7. Testar com o curl acima usando um lançamento real de teste e excluí-lo depois.

## Testes

- `npm run test:muse-ingest` (`scripts/run-muse-ingest-tests.cjs`): validação do payload de criação, de exclusão, de item de fatura e de compra fixa (criar e encerrar), token por hash, chave de idempotência, payload da RPC e tradução dos erros. Na API completa, todo exemplo deste documento é validado, e cada ação precisa ter exemplo aqui, linha na matriz e caso no pgTAP.
- `supabase/tests/conexoes_do_muse.test.sql` (pgTAP, no CI): login recente obrigatório; token mostrado uma vez e guardado como hash; limite de conexões; permissão; só o dono vê e desconecta; token desconectado deixa de valer.
- `supabase/tests/muse_api_completa.test.sql` (pgTAP, no CI): só o `service_role` chama; cada escrita com resultado, replay, conflito de chave e auditoria; saldos depois de receber, pagar em parte, estornar e transferir; fatura paga e estornada; fixa encerrada só no futuro não pago; consultas; pedidos de quem não é o dono; parceria do convite à separação; conciliação.
- `supabase/tests/muse_objetivo_agendado.test.sql` (pgTAP, no CI): aporte e resgate únicos agendados nascem pendentes sem mexer em conta nem objetivo, aparecem como `natureza` `objetivo` e ficam fora do resumo; concluir move conta e objetivo, reabrir desfaz, excluir apaga sem mexer em saldo; replay sem duplicar e conflito de chave; resgate agendado acima do saldo só é recusado ao concluir; aporte com data de hoje continua concluído; as duas datas juntas são recusadas.
- `supabase/tests/objetivos_concluidos.test.sql` (pgTAP, no CI): concluir grava o retrato do saldo e a data (padrão hoje), inclusive abaixo da meta; data futura, arquivado, já concluído e de outra pessoa recusados; aporte e resgate depois não mudam a conclusão; só reabrir desfaz; `concluir_objetivo` e `reabrir_objetivo` pelo `muse_executar` e os campos novos em `consultar_objetivos`.
- `supabase/tests/muse_excluir_lancamento.test.sql` (pgTAP, no CI): só o `service_role` chama; exclui a despesa pendente criada pelo Muse, com origem removida e auditoria; replay da mesma chave; conflito com outro lançamento; inexistente; de outra pessoa; parcela recusada.
- `supabase/tests/muse_fatura_fixa.test.sql` (pgTAP, no CI): só o `service_role` chama; 60 itens iguais aos de uma fixa criada pelo site; cartão que fecha no dia 6 com cobrança no dia 14; início futuro; replay e conflito; cartão, categoria e fatura recusados; encerrar remove só futuras não pagas; fixa inexistente, de outra pessoa, já encerrada; parcelada recusada; exclusões do site sem mudança.
- `supabase/tests/muse_item_de_fatura.test.sql` (pgTAP, no CI): só o `service_role` chama; fatura certa antes e depois do fechamento; compra única em aberto; origem e cópia na auditoria; replay sem duplicar; conflito de chave; cartão de outra pessoa; categoria incompatível; data futura; fatura fechada; limite do cartão.
- `supabase/tests/ingestao_muse.test.sql` (pgTAP, no CI): só o `service_role` chama; receita incerta e despesa paga; origem e auditoria; replay sem duplicar; conflito de chave (valor e incerto); conta de outra pessoa; categoria incompatível; fixa recusada.
