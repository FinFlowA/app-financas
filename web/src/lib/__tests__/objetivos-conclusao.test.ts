import { describe, expect, it } from "vitest";
import {
  celebracaoDaConclusao, contarMetasAlcancadas, estadoDoCard, faltaParaMeta,
  mostrarConfete, progressoDoCard, separarObjetivos, textoCelebracao, valorAlcancado,
} from "../objetivos-conclusao";
import { evaluateFinancialNotificationEvents, WEB_NOTIFICATION_DEFAULTS } from "../web-notifications";

const ativo = { id: 1, nome: "Viagem", saldo_atual: 100, meta_valor: 100, arquivado: false, status: "ativo" } as const;
const concluido = { ...ativo, id: 2, status: "concluido", concluido_em: "2027-01-01", valor_concluido: "75.25", saldo_atual: 75.25 } as const;
const resgatado = { ...concluido, saldo_atual: 0 };
const arquivado = { ...concluido, id: 3, arquivado: true };

describe("Objetivos concluídos", () => {
  it("mostra o selo ao atingir a meta e o retira se o saldo cair antes da conclusão", () => {
    expect(estadoDoCard(ativo)).toBe("meta_alcancada");
    expect(estadoDoCard({ ...ativo, saldo_atual: 99.99 })).toBe("ativo");
    expect(faltaParaMeta(100, 99.99)).toBe(0.01);
    expect(faltaParaMeta(100, 110)).toBe(0);
  });

  it("preserva selo, valor, progresso e contagem após resgate total", () => {
    expect(estadoDoCard(resgatado)).toBe("concluido");
    expect(valorAlcancado(resgatado)).toBe(75.25);
    expect(progressoDoCard(resgatado)).toBeCloseTo(75.25);
    expect(progressoDoCard({ ...resgatado, valor_concluido: 110 })).toBe(100);
    for (const item of [concluido, resgatado]) {
      expect(contarMetasAlcancadas([ativo, item, arquivado, { ...ativo, id: 4, saldo_atual: 0 }]))
        .toEqual({ alcancadas: 2, total: 3 });
    }
  });

  it("ordena anos e datas do mais recente ao mais antigo e separa arquivados", () => {
    const anterior = { ...concluido, id: 4, concluido_em: "2026-12-31" };
    const recente = { ...concluido, id: 5, concluido_em: "2027-02-01" };
    expect(separarObjetivos([anterior, ativo, arquivado, concluido, recente])).toEqual({
      ativos: [ativo], arquivados: [arquivado],
      concluidosPorAno: [
        { ano: 2027, titulo: "Concluídos em 2027", objetivos: [recente, concluido] },
        { ano: 2026, titulo: "Concluídos em 2026", objetivos: [anterior] },
      ],
    });
  });

  it("só celebra a conclusão bem-sucedida e respeita a redução de movimento", () => {
    expect(celebracaoDaConclusao(null, concluido)).toBeNull();
    expect(celebracaoDaConclusao({ erro: "Falha" }, ativo)).toBeNull();
    expect(celebracaoDaConclusao({ erro: null, data: { goal_id: 1, status: "ativo" } }, ativo)).toBeNull();
    const festa = celebracaoDaConclusao({ erro: null, data: { ...concluido, goal_id: 1 } }, ativo);
    expect(festa && textoCelebracao(festa, String)).toEqual({ titulo: "Viagem concluído!", detalhe: "75.25 de 100" });
    expect(mostrarConfete(null, false)).toBe(false);
    expect(mostrarConfete(festa, true)).toBe(false);
    expect(mostrarConfete(festa, false)).toBe(true);
  });

  it("ignora prazos de concluídos mesmo com saldo zerado", () => {
    const data_prazo = "2027-01-01";
    const eventos = evaluateFinancialNotificationEvents({
      today: data_prazo, preferences: WEB_NOTIFICATION_DEFAULTS, transactions: [], cards: [], invoiceItems: [],
      goals: [{ ...resgatado, data_prazo }, { ...ativo, saldo_atual: 0, data_prazo }],
    });
    expect(eventos.map((evento) => evento.key)).toEqual(["goal-1-deadline-2027-01-01-0"]);
  });
});
