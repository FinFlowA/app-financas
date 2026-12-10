# Integração com o Muse

O Muse (assistente pessoal externo) cria e exclui **receitas e despesas únicas** no FinFlow, sempre com confirmação do dono da conta. Para corrigir um lançamento errado, ele exclui o lançamento e cria os certos. Ele recebe os lançamentos normalizados (de um CSV que você mandou para ele ou digitados por você) e os envia para a Edge Function `muse-ingest`.

**O FinFlow não é conectado ao Nubank, a nenhum banco nem a agregador bancário por aqui.** Nenhuma credencial bancária passa por esta integração.

Transferências, objetivos, parcelas, fixas e faturas **não** entram por este caminho.

## Como funciona

1. O Muse chama `POST /functions/v1/muse-ingest` com `Authorization: Bearer <token-do-muse>`.
2. A função confere o token pelo hash SHA-256 guardado no secret `MUSE_INGEST_API_KEYS`. O token em si nunca fica no repositório, no app nem no banco.
3. O corpo é validado campo a campo antes de qualquer escrita. Sem `confirmado_pelo_usuario: true`, nada é criado.
4. A escrita passa pela função de banco `public.muse_ingest_transaction` (só o `service_role` pode chamá-la). Ela age como o dono do token apenas dentro da transação e chama a RPC canônica `execute_manual_financial_action('create_transaction')`, a mesma do site. Por isso valem as mesmas regras:
   - conta e categoria do usuário, ou compartilhadas por parceria válida;
   - categoria compatível com o tipo, conta e categoria ativas;
   - tetos de segurança (`tetos_antiabuso`, `criacoes_diarias`) e limites do plano;
   - lock por usuário, recibo em `private.offline_action_receipts` e idempotência.
5. Depois, a função marca `incerta` (só vale em lançamento pendente), registra a origem `muse` em `ai_transaction_origins` e a auditoria em `ai_action_audit` (`action_type = 'muse_create_transaction'`).

Migration: `supabase/migrations/20261209120000_ingestao_muse.sql`.

## Token

Gere um token aleatório longo e guarde só o hash no Supabase.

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
- **Revogar:** remova a entrada (ou o secret inteiro). Sem nenhuma entrada válida, a função responde 503 e não aceita nada.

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
| 503 | `MUSE_INGEST_DISABLED` | Nenhum token configurado no secret. |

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

## Teste com curl

```bash
curl -X POST "https://SEU-PROJETO.supabase.co/functions/v1/muse-ingest" \
  -H "Authorization: Bearer <TOKEN_MUSE>" \
  -H "Content-Type: application/json" \
  -d '{"idempotency_key":"muse-teste-0001","tipo":"despesa","valor_centavos":2490,"data_vencimento":"2026-12-06","data_realizacao":"2026-12-06","descricao":"Crunchyroll","conta_id":12,"categoria_id":34,"incerta":false,"origem":"muse","confirmado_pelo_usuario":true}'
```

Rodar o mesmo comando de novo devolve `200` com `"replay": true`, sem criar outro lançamento.

## Publicação

Nada disto vai para produção sem pedido explícito. Quando for publicar (a exclusão segue a mesma ordem, com a migration `20261213120000_muse_excluir_lancamento.sql`; o secret não muda):

1. Workflow **schema** do `finflow-backups` contra a branch.
2. Aplicar a migration em produção:
   `npx -y supabase@2.118.0 db query --linked --project-ref <ref> -f supabase/migrations/20261209120000_ingestao_muse.sql`
3. Workflow **Histórico de migrations** (`ref` = a branch, `confirmar` = `REPARAR`).
4. Configurar o secret `MUSE_INGEST_API_KEYS` (seção Token).
5. Publicar a função: `npx -y supabase@2.118.0 functions deploy muse-ingest --project-ref <ref> --no-verify-jwt`.
6. Merge do PR e workflow **schema** na `main` ("Sem divergências").
7. Testar com o curl acima usando um lançamento real de teste e excluí-lo depois.

## Testes

- `npm run test:muse-ingest` (`scripts/run-muse-ingest-tests.cjs`): validação do payload de criação e de exclusão, token por hash, chave de idempotência, payload da RPC e tradução dos erros.
- `supabase/tests/muse_excluir_lancamento.test.sql` (pgTAP, no CI): só o `service_role` chama; exclui a despesa pendente criada pelo Muse, com origem removida e auditoria; replay da mesma chave; conflito com outro lançamento; inexistente; de outra pessoa; parcela recusada.
- `supabase/tests/ingestao_muse.test.sql` (pgTAP, no CI): só o `service_role` chama; receita incerta e despesa paga; origem e auditoria; replay sem duplicar; conflito de chave (valor e incerto); conta de outra pessoa; categoria incompatível; fixa recusada.
