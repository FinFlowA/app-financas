"use client";

import { useEffect, useId, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { createPortal } from "react-dom";
import Image from "next/image";

/** O cabeçalho móvel e as telas com botão próprio abrem o mesmo painel. */
export const ABRIR_AJUDA_EVENTO = "finflow:abrir-ajuda";
const ROTAS_COM_BOTAO_PROPRIO = ["/assistente"];

type HelpContent = {
  title: string;
  description: string;
  items: readonly string[];
  note?: string;
  finnImage: string;
  finnMood: string;
};

const FINN = {
  welcome: { finnImage: "/finn-help-welcome.webp", finnMood: "Finn acenando para apresentar esta tela" },
  analysis: { finnImage: "/finn-help-analysis.webp", finnMood: "Finn analisando os detalhes desta tela" },
  organize: { finnImage: "/finn-help-organize.webp", finnMood: "Finn organizando as informações desta tela" },
  goals: { finnImage: "/finn-help-goals.webp", finnMood: "Finn comemorando uma meta financeira" },
  security: { finnImage: "/finn-help-security.webp", finnMood: "Finn protegendo seus dados financeiros" },
  guide: { finnImage: "/finn-help-guide.webp", finnMood: "Finn indicando como usar esta tela" },
} as const;

const HELP_BY_ROUTE: ReadonlyArray<{ route: string; exact?: boolean; content: HelpContent }> = [
  {
    route: "/cartoes/",
    content: {
      ...FINN.analysis,
      title: "Detalhes do cartão",
      description: "Acompanhe as compras, parcelas, faturas e pagamentos deste cartão.",
      items: [
        "Consulte o fechamento, o vencimento e a situação de cada fatura.",
        "Compras parceladas entram no mês correspondente a cada parcela.",
        "Registre o pagamento da fatura para refletir o valor nas suas contas.",
      ],
    },
  },
  {
    route: "/transacoes",
    content: {
      ...FINN.analysis,
      title: "Histórico",
      description: "Aqui ficam seus lançamentos realizados, pendentes e atrasados.",
      items: [
        "Use os filtros para localizar receitas, despesas e transferências.",
        "Abra um lançamento para editar, concluir, registrar pagamento parcial, reabrir ou excluir.",
        "Agendamentos continuam pendentes até que o valor seja efetivamente realizado.",
      ],
    },
  },
  {
    route: "/contas",
    content: {
      ...FINN.organize,
      title: "Contas",
      description: "Cadastre e acompanhe as contas que compõem seu saldo financeiro.",
      items: [
        "Consulte o saldo disponível e as movimentações de cada conta.",
        "Crie, edite, arquive ou compartilhe contas quando a função estiver disponível.",
        "Transferências movem dinheiro entre contas sem virar receita ou despesa.",
      ],
    },
  },
  {
    route: "/conciliacao",
    content: {
      ...FINN.analysis,
      title: "Extrato e conciliação",
      description: "Compare o extrato do banco com os lançamentos do FinFlow.",
      items: [
        "Envie um arquivo CSV ou OFX e escolha a conta correspondente.",
        "Concilie com um lançamento existente, crie um novo ou ignore o item do extrato.",
        "Pagamentos parciais mantêm a diferença pendente; valores excedentes podem ser registrados como juros.",
      ],
      note: "O arquivo original é lido localmente e não é salvo. Apenas suas decisões de conciliação são registradas.",
    },
  },
  {
    route: "/categorias",
    content: {
      ...FINN.organize,
      title: "Categorias",
      description: "Organize receitas e despesas para entender de onde o dinheiro vem e para onde vai.",
      items: [
        "Crie categorias com nome, cor e ícone para facilitar a identificação.",
        "Editar uma categoria atualiza sua apresentação nos relatórios e lançamentos vinculados.",
        "Categorias em uso podem precisar ser arquivadas em vez de excluídas.",
      ],
    },
  },
  {
    route: "/objetivos",
    content: {
      ...FINN.goals,
      title: "Objetivos",
      description: "Planeje metas financeiras e acompanhe o dinheiro guardado em cada caixinha.",
      items: [
        "Defina uma meta e uma data para acompanhar a projeção até o prazo.",
        "Use Guardar e Resgatar para movimentar valores entre a conta e o objetivo.",
        "O histórico mostra as movimentações da caixinha separadas por período.",
      ],
    },
  },
  {
    route: "/cartoes",
    exact: true,
    content: {
      ...FINN.organize,
      title: "Cartões",
      description: "Gerencie cartões de crédito, limites, compras parceladas e faturas.",
      items: [
        "Cadastre os dados básicos e as datas de fechamento e vencimento.",
        "Abra um cartão para conferir compras, parcelas e faturas por mês.",
        "O pagamento da fatura deve sair da conta escolhida apenas uma vez.",
      ],
    },
  },
  {
    route: "/relatorios",
    content: {
      ...FINN.analysis,
      title: "Fluxo de caixa",
      description: "Visualize o saldo realizado e a projeção das suas finanças ao longo do tempo.",
      items: [
        "Passe o cursor ou toque em um mês para ver receitas, despesas e saldo projetado.",
        "Alterne ano, mês e contas para analisar somente o período desejado.",
        "O saldo projetado considera o saldo atual e os valores que ainda estão a receber e a pagar.",
      ],
      note: "Transferências entre suas contas não são tratadas como receita ou despesa.",
    },
  },
  {
    route: "/exportar",
    content: {
      ...FINN.organize,
      title: "Relatórios",
      description: "Gere um relatório completo em PDF ou Excel, com análise, gráficos e o detalhamento do período.",
      items: [
        "Escolha o período, as contas e, se quiser, filtros de categoria, tipo, situação ou cartão.",
        "Marque as seções: resumo, evolução, projeção, contas, categorias, cartões, comparação e as listas de lançamentos.",
        "Os números seguem as mesmas regras do Início e do Fluxo de caixa; os filtros não mudam os saldos.",
      ],
      note: "O arquivo é gerado no seu navegador; nada é enviado para fora do FinFlow.",
    },
  },
  {
    route: "/orcamentos",
    content: {
      ...FINN.organize,
      title: "Orçamentos",
      description: "Monte um orçamento para um cliente e gere um PDF formal para imprimir ou enviar.",
      items: [
        "Informe o item, o valor e a quantidade e toque em Adicionar; cada linha tem o botão Excluir.",
        "O custo é opcional: com ele, a tela mostra o lucro e a margem de cada item e do total.",
        "Baixar PDF e Imprimir geram um documento em preto e branco, sem custo nem margem.",
      ],
      note: "Nada aqui é lançado nas suas contas, e o orçamento não fica salvo: gere o PDF antes de sair da página.",
    },
  },
  {
    route: "/contatos",
    content: {
      ...FINN.organize,
      title: "Clientes e fornecedores",
      description: "Cadastre quem paga e quem recebe da empresa aberta e veja quanto cada um movimentou.",
      items: [
        "Cliente aparece nas receitas, fornecedor nas despesas; marque Ambos para quem faz os dois papéis.",
        "No lançamento e na compra do cartão, escolha o cliente ou fornecedor no campo próprio. É opcional.",
        "Cada cadastro mostra o que já foi recebido ou pago e o que ainda está pendente.",
      ],
      note: "Só existe dentro de uma empresa. Quem tem lançamentos pode ser arquivado, mas não excluído.",
    },
  },
  {
    route: "/empresas",
    content: {
      ...FINN.organize,
      title: "Empresas",
      description: "Cada empresa tem contas, categorias, cartões e lançamentos próprios, separados do Pessoal.",
      items: [
        "Crie a empresa aqui e troque de espaço pelo seletor do menu lateral.",
        "Tudo o que você cria com uma empresa aberta fica nela.",
        "Transferências entre o Pessoal e a empresa contam como aporte ou retirada, não como receita ou despesa.",
      ],
      note: "Arquivar uma empresa a esconde do seletor, sem apagar nada.",
    },
  },
  {
    route: "/calendario",
    content: {
      ...FINN.organize,
      title: "Calendário",
      description: "Organize os agendamentos financeiros pela data prevista.",
      items: [
        "Navegue entre os meses e selecione um dia para ver seus lançamentos.",
        "Receitas e despesas aparecem identificadas por cor e situação.",
        "Use Agendar nesta data para criar um lançamento já no dia escolhido.",
      ],
    },
  },
  {
    route: "/assistente",
    content: {
      ...FINN.welcome,
      title: "Finn — assistente financeiro",
      description: "Converse com a IA financeira para analisar dados e preparar ações no FinFlow.",
      items: [
        "Peça resumos, comparações, explicações ou ajuda para organizar as finanças.",
        "Quando houver uma ação financeira, confira todos os dados antes de confirmar.",
        "Limpar a conversa apaga o histórico daquele atendimento.",
      ],
      note: "Nenhuma alteração financeira deve ser aplicada sem sua confirmação.",
    },
  },
  {
    route: "/planos",
    content: {
      ...FINN.guide,
      title: "Planos",
      description: "Compare os recursos e limites disponíveis em cada plano do FinFlow.",
      items: [
        "Confira o que cada opção inclui além dos recursos do plano anterior.",
        "Analise limites de contas, consultas e funcionalidades antes de escolher.",
        "Seu plano atual aparece identificado nesta tela.",
      ],
    },
  },
  {
    route: "/seguranca",
    content: {
      ...FINN.security,
      title: "Segurança",
      description: "Revise os recursos usados para proteger sua conta e seus dados.",
      items: [
        "Atualize sua senha e confira as opções de acesso disponíveis.",
        "Nunca compartilhe senhas, códigos de acesso ou chaves privadas.",
        "Encerre a sessão em dispositivos que não estiver usando.",
      ],
    },
  },
  {
    route: "/conectar-muse",
    content: {
      ...FINN.security,
      title: "Conectar o Muse",
      description: "Gere o texto que liga o assistente Muse à sua conta.",
      items: [
        "Comece com “Só consultar” se quiser apenas fazer perguntas.",
        "Copie o texto na hora: o token não aparece de novo.",
        "Desconecte aqui quando não quiser mais usar.",
      ],
    },
  },
  {
    route: "/configuracoes",
    content: {
      ...FINN.guide,
      title: "Configurações",
      description: "Personalize sua conta, aparência e preferências do FinFlow.",
      items: [
        "Atualize os dados do perfil e as preferências de exibição.",
        "Acesse as opções de segurança e os documentos legais.",
        "A exclusão da conta é permanente e deve ser confirmada com atenção.",
      ],
    },
  },
  {
    route: "/",
    exact: true,
    content: {
      ...FINN.welcome,
      title: "Início",
      description: "Veja um resumo da sua vida financeira e acesse rapidamente as ações mais usadas.",
      items: [
        "O saldo geral reúne as contas selecionadas e as movimentações realizadas.",
        "Os próximos agendamentos destacam compromissos dos próximos sete dias.",
        "Os gráficos ajudam a comparar receitas e despesas por categoria e período.",
      ],
    },
  },
];

function findHelp(pathname: string) {
  return HELP_BY_ROUTE.find(({ route, exact }) => exact ? pathname === route : pathname.startsWith(route))?.content;
}

function useRouteHelp() {
  const pathname = usePathname();
  const content = findHelp(pathname);
  const botaoProprio = ROTAS_COM_BOTAO_PROPRIO.some((rota) => pathname.startsWith(rota));
  return { content, botaoProprio };
}

export function MobileHelpButton() {
  const { content, botaoProprio } = useRouteHelp();
  if (!content || botaoProprio) return null;

  return (
    <button
      type="button"
      className="ff-focus grid size-[44px] shrink-0 place-items-center rounded-full border border-primary/40 bg-surface-raised text-xl font-black text-primary-dark hover:border-primary hover:bg-primary-soft"
      aria-label={`Ajuda sobre a tela ${content.title}`}
      title={`Ajuda: ${content.title}`}
      onClick={(event) => {
        event.currentTarget.focus();
        window.dispatchEvent(new Event(ABRIR_AJUDA_EVENTO));
      }}
    >
      <span aria-hidden="true">?</span>
    </button>
  );
}

export default function ContextualHelp() {
  const { content, botaoProprio } = useRouteHelp();
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const descriptionId = useId();
  const panelRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!content) return;
    const abrir = () => setOpen(true);
    window.addEventListener(ABRIR_AJUDA_EVENTO, abrir);
    return () => window.removeEventListener(ABRIR_AJUDA_EVENTO, abrir);
  }, [content]);

  useEffect(() => {
    if (!open) return;
    // Ao fechar, devolve o foco ao botão que abriu a ajuda, inclusive no cabeçalho móvel.
    const trigger = triggerRef.current?.getClientRects().length
      ? triggerRef.current
      : document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = Array.from(panelRef.current?.querySelectorAll<HTMLElement>(
        "button:not([disabled]), [href], [tabindex]:not([tabindex='-1'])",
      ) ?? []);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
      trigger?.focus();
    };
  }, [open]);

  if (!content) return null;

  return (
    <>
      {/* Até 899px, o botão de ajuda fica no cabeçalho junto à navegação móvel. */}
      {!botaoProprio && <button
        ref={triggerRef}
        type="button"
        className="ff-focus fixed bottom-[calc(6rem+env(safe-area-inset-bottom))] right-4 z-40 grid h-12 w-12 place-items-center rounded-full border border-primary/40 bg-surface-raised text-xl font-black text-primary-dark shadow-[0_16px_38px_rgba(0,0,0,0.28)] transition hover:-translate-y-0.5 hover:border-primary hover:bg-primary-soft [@media(max-width:899px)]:hidden lg:bottom-6 lg:right-6"
        aria-label={`Ajuda sobre a tela ${content.title}`}
        title={`Ajuda: ${content.title}`}
        onClick={() => setOpen(true)}
      >
        <Image
          src={content.finnImage}
          alt=""
          width={48}
          height={48}
          className="h-full w-full rounded-full object-cover"
          aria-hidden="true"
        />
      </button>}

      {open && typeof document !== "undefined" && createPortal(
        <div
          className="fixed inset-0 z-[100] grid place-items-center bg-[#02090c]/80 p-4 backdrop-blur-[5px]"
          role="presentation"
          onMouseDown={() => setOpen(false)}
        >
          <section
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={descriptionId}
            className="relative max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto rounded-[28px] border border-primary/30 bg-surface p-6 shadow-[0_32px_100px_rgba(0,0,0,0.55)] sm:p-8"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <button
              ref={closeRef}
              type="button"
              className="ff-focus absolute right-5 top-5 grid h-10 w-10 place-items-center rounded-full bg-surface-muted text-xl text-foreground-muted transition hover:text-foreground"
              aria-label="Fechar ajuda"
              onClick={() => setOpen(false)}
            >
              ×
            </button>

            <div className="flex items-center gap-4 pr-12">
              <Image
                src={content.finnImage}
                alt={content.finnMood}
                width={96}
                height={96}
                className="h-24 w-24 shrink-0 rounded-[24px] border border-primary/30 object-cover shadow-[0_14px_32px_rgba(0,0,0,0.28)]"
              />
              <div className="min-w-0">
                <p className="text-[10px] font-extrabold uppercase tracking-[0.18em] text-primary-dark">Finn explica</p>
                <h2 id={titleId} className="mt-1 text-2xl font-black text-foreground">{content.title}</h2>
              </div>
            </div>
            <p id={descriptionId} className="mt-5 rounded-2xl border border-primary/20 bg-primary-soft/60 px-4 py-3 text-sm font-semibold leading-6 text-foreground">{content.description}</p>

            <ul className="mt-6 space-y-3">
              {content.items.map((item) => (
                <li key={item} className="flex gap-3 rounded-2xl border border-border bg-surface-muted/60 px-4 py-3 text-sm leading-6 text-foreground">
                  <span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-primary" aria-hidden="true" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>

            {content.note && (
              <p className="mt-4 rounded-2xl border border-primary/25 bg-primary-soft px-4 py-3 text-xs font-semibold leading-5 text-primary-dark">{content.note}</p>
            )}

            <button
              type="button"
              className="ff-focus mt-6 w-full rounded-full bg-primary px-5 py-3 text-sm font-extrabold text-white transition hover:brightness-95"
              onClick={() => setOpen(false)}
            >
              Entendi
            </button>
          </section>
        </div>,
        document.body,
      )}
    </>
  );
}
