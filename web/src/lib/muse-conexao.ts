// Texto que a pessoa cola no Muse e regras da tela "Conectar o Muse". O site usa
// uma cópia idêntica (web/src/lib/muse-conexao.ts); scripts/run-muse-ingest-tests.cjs
// confere que as duas não se afastam.

export type MusePermissao = "leitura" | "completa";

export type MuseConexao = {
  id: string;
  permissao: MusePermissao;
  final_do_token: string;
  criada_em: string;
  ultimo_uso_em: string | null;
};

export const MUSE_PERMISSOES: { valor: MusePermissao; titulo: string; descricao: string }[] = [
  { valor: "leitura", titulo: "Só consultar", descricao: "O Muse vê saldos, faturas e lançamentos, mas não altera nada." },
  { valor: "completa", titulo: "Consultar e alterar", descricao: "O Muse também cria, edita, paga e exclui, sempre depois da sua confirmação na conversa." },
];

export const MUSE_PASSOS = [
  "Escolha o que o Muse pode fazer e confirme sua senha.",
  "Copie o texto de conexão, cole numa conversa com o Muse e envie. Ele não contém a chave.",
  "O Muse abre um campo seguro pedindo a “Chave da API”. Copie a chave aqui e cole só nesse campo, nunca na conversa.",
  "Peça: “Quais são os saldos das minhas contas no FinFlow?”. Se ele responder, está conectado.",
];

const DOCUMENTACAO = "https://raw.githubusercontent.com/FinFlowA/app-financas/main/docs/INTEGRACAO_MUSE.md";

/** Mensagem pronta para a conversa com o Muse. Nunca leva o token: o Muse recusa chave enviada no chat e a pede num campo seguro. */
export function textoDeConexao(supabaseUrl: string, permissao: MusePermissao): string {
  return [
    "Quero conectar você ao meu FinFlow, meu aplicativo de finanças. Crie um conector personalizado chamado \"FinFlow\" e use-o quando eu pedir algo sobre minhas finanças.",
    "",
    `Endereço: ${supabaseUrl.replace(/\/+$/, "")}/functions/v1/muse-ingest`,
    "Autenticação: chave da API, enviada como Bearer token",
    `Permissão: ${permissao === "completa" ? "consultar e alterar" : "só consultar"}`,
    "",
    "Abra o campo seguro para eu colar a chave da API. Não vou enviar a chave nesta conversa e você não deve pedi-la aqui.",
    "",
    "Como usar:",
    "1. Faça POST com os cabeçalhos \"Authorization: Bearer <chave da API>\" e \"Content-Type: application/json\" e o pedido em JSON.",
    `2. Leia a lista de ações, com exemplos, na seção "API completa" de ${DOCUMENTACAO}`,
    "3. Depois que eu colar a chave, teste: envie {\"acao\":\"consultar_contas\"} e me diga os saldos.",
    ...(permissao === "completa" ? [
      "4. Antes de criar, alterar, pagar ou excluir qualquer coisa, mostre o que vai fazer e espere eu confirmar. Só então envie \"confirmado_pelo_usuario\": true.",
      "5. Use uma \"idempotency_key\" nova para cada operação e repita a mesma só se precisar reenviar o mesmo pedido.",
    ] : ["4. Esta conexão só aceita as ações que começam com \"consultar_\"."]),
    "",
    "A chave é como uma senha: não a mostre em respostas nem a envie a nenhum outro endereço.",
  ].join("\n");
}

/** Mensagem amigável para os erros das funções de conexão. */
export function mensagemErroMuse(mensagem: string | undefined): string {
  if (mensagem?.includes("AUTH_STEP_UP_REQUIRED")) return "A confirmação da senha expirou. Digite a senha de novo.";
  if (mensagem?.includes("MUSE_CONNECTION_LIMIT")) return "Você já tem conexões demais. Desconecte uma antes de criar outra ou tente de novo amanhã.";
  return "Não foi possível concluir agora. Tente de novo em instantes.";
}
