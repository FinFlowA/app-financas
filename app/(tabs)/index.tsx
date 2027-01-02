import { MaterialIcons } from "@expo/vector-icons";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useFocusEffect, useRouter } from "expo-router";
import { Image } from "expo-image";
import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  DeviceEventEmitter,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import Modal, { useFinFlowNavigation } from "../../components/FinFlowScreen";
import FinFlowPopup from "../../components/FinFlowPopup";
import { SafeAreaView } from "react-native-safe-area-context";

import { IS_LOCAL_DEMO, supabase } from "../../lib/supabase";
import { fetchAllRows } from "../../lib/supabase-pagination";
import { isInvoicePaymentAdjustment } from "../../lib/invoice-operations";
import { useAppTheme } from "../_layout";
import { agendarNotificacoesDoApp } from "../../lib/notifications";
import { usuarioPodeAcessarIA } from "../../constants/features";
import { fmtReais, formatarEntradaMoeda, valorDaEntradaMoeda } from "../../lib/utils";
import { progressoDasCategorias, valorDoAlvo } from "../../web/src/lib/metas-categorias";
import ProgressoMetaCategoria from "../../components/ProgressoMetaCategoria";
import { limiteUsadoDoCartao } from "../../lib/lembretes-vencimento";
import { FinFlowRadius, FinFlowShadow, visualAccent, finFlowTheme } from "../../constants/finflow-design";
import Button from "../../components/FinFlowButton";
import { randomUuidCompat } from "../../lib/optional-native-modules";
import {
  dispositivoSemConexao,
  mensagemFalhaEdicaoOffline,
  OFFLINE_EDIT_SAVED_MESSAGE,
  OFFLINE_SAVED_MESSAGE,
  OFFLINE_SYNC_COMPLETED_EVENT,
  salvarCriacaoFinanceira,
  salvarEdicaoFinanceira,
} from "../../lib/offline-sync";
import { mensagemErroLimitePlano } from "../../lib/planos";
import { mensagemTetoSeguranca, TITULO_TETO_SEGURANCA } from "../../lib/teto-seguranca";
import SeletorLista from "../../components/SeletorLista";
import OpcaoIncerto from "../../components/OpcaoIncerto";
import CampoContato from "../../components/CampoContato";
import { saudacaoPorHora } from "../../lib/saudacao";
import SeletorEspaco from "../../components/SeletorEspaco";
import OndasCabecalho from "../../components/OndasCabecalho";
import { useCampoFocadoVisivel, useSobreposicaoTeclado } from "../../hooks/use-teclado";
import {
  adicionarRecorrencia,
  adicionarIdSerie,
  dataEfetivaTransacao,
  descricaoTransferencia,
  descricaoTransferenciaObjetivo,
  getContaDestinoTransferencia,
  descricaoVisivel,
  idDoLancamentoCriado,
  idsDosLancamentosCriados,
  isMovimentoObjetivo,
  isTransferencia,
  type FrequenciaRecorrencia,
  sufixoRecorrencia,
} from "../../lib/transacoes";
import { campoDoEspaco, filtroTransacoesDoEspacoApp, levarCriacaoParaEspaco, noEspacoApp, useEspaco } from "../../lib/espaco-app";
import { itensDosCartoes } from "../../web/src/lib/espacos";

const hojeIsoLocal = () => {
  const hoje = new Date();
  return `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, "0")}-${String(hoje.getDate()).padStart(2, "0")}`;
};

const NOMES_MESES_CATEGORIAS = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];

interface Categoria {
  id: number;
  nome: string;
  cor: string;
  icone: string;
  tipo: string;
  ativa: number;
  version?: number;
  /** Meta mensal (receitas) e limite mensal (despesas), opcionais. */
  meta_mensal?: number | null;
  limite_mensal?: number | null;
}
interface Conta {
  id: number;
  user_id?: string;
  nome: string;
  saldo_inicial: number;
  compartilhado: boolean;
  cor?: string;
  arquivado?: boolean;
  bloqueado_plano?: boolean;
  version?: number;
}
interface Caixinha {
  status?: string;
  arquivado?: boolean;
  id: number;
  nome: string;
  saldo_atual: number;
  meta_valor: number;
  cor: string;
  icone: string;
}
interface Transacao {
  id: number;
  tipo: string;
  valor: number;
  data_vencimento: string;
  data_realizacao?: string | null;
  descricao: string;
  categoria_id: number | null;
  conta_id: number;
  status: string;
  transacao_pai_id?: number | null;
}

interface CompraCartao {
  id: number;
  cartao_id: number;
  descricao: string;
  valor: number;
  data_compra: string;
  mes_fatura: string;
  pago: boolean;
  categoria_id: number | null;
}

interface ItemDistribuicaoCategoria {
  chave: string;
  descricao: string;
  valor: number;
  /** Data efetiva do lançamento ou data da compra no cartão (AAAA-MM-DD). */
  data: string;
  pendente: boolean;
  /** Compra ou parcela do cartão, que conta no mês da fatura. */
  cartao: boolean;
}

interface DadoDistribuicaoCategoria {
  chave: string;
  cor: string;
  valor: number;
  nome: string;
  icone?: string;
  /** O que forma o valor: lançamentos do mês e compras do cartão no mês da fatura. */
  itens: ItemDistribuicaoCategoria[];
}

type TipoFinanceiro = "receita" | "despesa";

const PALETA_CORES = [
  "#2A9D8F",
  "#E9C46A",
  "#F4A261",
  "#E76F51",
  "#264653",
  "#8AB17D",
  "#457B9D",
  "#8A05BE",
  "#E63946",
  "#1D3557",
  "#EC7000",
  "#CC092F",
  "#005CA9",
  "#6D597A",
  "#B56576",
  "#3A86FF",
];

type CacheHomeEmMemoria = {
  categorias: Categoria[];
  contas: Conta[];
  transacoes: Transacao[];
  caixinhas: Caixinha[];
  temParceiro: boolean;
};

// O cache financeiro vive somente no processo. AsyncStorage não é cifrado no
// dispositivo e não deve conter saldos, contas ou lançamentos.
const cacheHomePorUsuario = new Map<string, CacheHomeEmMemoria>();
const CHAVES_CACHE_HOME_LEGADO = [
  "@cache_categorias",
  "@cache_contas",
  "@cache_transacoes",
  "@cache_caixinhas",
  "@cache_parceiro",
  "@finflow_demo:cache_categorias",
  "@finflow_demo:cache_contas",
  "@finflow_demo:cache_transacoes",
  "@finflow_demo:cache_caixinhas",
  "@finflow_demo:cache_parceiro",
];

const LISTA_ICONES = [
  "label", "restaurant", "directions-car", "home", "favorite",
  "shopping-cart", "school", "fitness-center", "local-hospital",
  "flight", "beach-access", "pets", "work", "sports-esports",
  "music-note", "local-movies", "attach-money", "savings",
  "card-giftcard", "build", "coffee", "local-gas-station", "child-care",
  "spa", "book", "camera-alt", "palette", "two-wheeler", "commute",
  "electrical-services", "water-drop", "wifi", "phone-android", "laptop",
  "checkroom", "local-grocery-store", "bakery-dining", "medical-services",
  "payments", "trending-up", "volunteer-activism", "business-center",
];

const isPagamentoFatura = (descricao?: string | null) =>
  (descricao ?? "").includes("[PagFatura:");

const mesesEmPortugues = [
  "Janeiro","Fevereiro","Março","Abril","Maio","Junho",
  "Julho","Agosto","Setembro","Outubro","Novembro","Dezembro",
];

// Gráfico de barras horizontais por categoria; tocar numa linha abre o detalhe dela.
const BarChartCategorias = React.memo(function BarChartCategorias({ dados, total, isDark, valoresVisiveis, onSelecionar }: { dados: DadoDistribuicaoCategoria[]; total: number; isDark: boolean; valoresVisiveis: boolean; onSelecionar?: (chave: string) => void }) {
  if (total === 0 || dados.length === 0) return (
    <View style={{ alignItems: "center", justifyContent: "center", paddingVertical: 20 }}>
      <MaterialIcons name="bar-chart" size={32} color={isDark ? "#333" : finFlowTheme(false).textMuted} />
      <Text style={{ color: isDark ? "#555" : finFlowTheme(false).textMuted, fontSize: 12, marginTop: 6 }}>Nenhuma transação neste mês</Text>
    </View>
  );
  return (
    <View style={{ width: "100%" }}>
      {dados.map((item) => {
        const pct = total > 0 ? (item.valor / total) * 100 : 0;
        return (
          <TouchableOpacity
            key={item.chave}
            style={{ marginBottom: 10 }}
            onPress={onSelecionar ? () => onSelecionar(item.chave) : undefined}
            disabled={!onSelecionar}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel={`${item.nome}, ${pct.toFixed(0)}%. Ver o que entrou no mês`}
          >
            <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 3 }}>
              <View style={{ flexDirection: "row", alignItems: "center", flex: 1, marginRight: 8 }}>
                <View style={{ width: 25, height: 25, borderRadius: 8, backgroundColor: `${item.cor}26`, marginRight: 7, alignItems: "center", justifyContent: "center" }}>
                  <MaterialIcons name={(item.icone || "label") as any} size={15} color={visualAccent(item.cor, isDark)} />
                </View>
                <Text style={{ flex: 1, fontSize: 12, color: isDark ? "#AAA" : "#555" }} numberOfLines={1}>{item.nome}</Text>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center" }}>
                <View style={{ alignItems: "flex-end" }}>
                  <Text style={{ fontSize: 12, fontWeight: "bold", color: isDark ? "#FFF" : "#222" }}>
                    {pct.toFixed(0)}%
                  </Text>
                  <Text style={{ fontSize: 10, color: isDark ? "#AAA" : "#666" }}>
                    {valoresVisiveis ? fmtReais(item.valor) : "R$ ••••••"}
                  </Text>
                </View>
                {onSelecionar && <MaterialIcons name="chevron-right" size={18} color={isDark ? "#6F7C80" : finFlowTheme(false).textMuted} style={{ marginLeft: 2, marginRight: -4 }} />}
              </View>
            </View>
            <View style={{ height: 7, backgroundColor: isDark ? "#2C2C2C" : "#E5E7EB", borderRadius: 4, overflow: "hidden" }}>
              <View style={{ height: 7, width: `${pct}%`, backgroundColor: visualAccent(item.cor, isDark), borderRadius: 4 }} />
            </View>
          </TouchableOpacity>
        );
      })}
    </View>
  );
});

export default function Dashboard() {
  const { espaco } = useEspaco();
  const { isDark, session, showToast, notificacoesAtivas, verificarLimite, mostrarModalLimite, plano, temPopupPrioritario, limites, limitsEnabled } = useAppTheme();
  const iaDisponivel = usuarioPodeAcessarIA(
    limitsEnabled && limites.iaOperacional,
    limitsEnabled,
  );
  const alertaVencidoMostrado = useRef(false);
  const ultimaRequisicaoDadosRef = useRef(0);
  const router = useRouter();
  const navigateFromFlow = useFinFlowNavigation();
  const novoTema = finFlowTheme(isDark);

  const Cores = {
    fundo: novoTema.background,
    textoPrincipal: novoTema.text,
    textoSecundario: novoTema.textMuted,
    cardFundo: novoTema.surface,
    borda: novoTema.border,
    inputFundo: novoTema.surfaceMuted,
    pillFundo: novoTema.surfaceMuted,
    pillAtivo: novoTema.primarySoft,
  };
  const coresSeletor = {
    card: Cores.cardFundo,
    campo: Cores.inputFundo,
    borda: novoTema.fieldBorder,
    pill: Cores.pillFundo,
    texto: Cores.textoPrincipal,
    textoSecundario: Cores.textoSecundario,
  };

  const [categorias, setCategorias] = useState<Categoria[]>([]);
  const [transacoes, setTransacoes] = useState<Transacao[]>([]);
  const [contas, setContas] = useState<Conta[]>([]);
  const [caixinhas, setCaixinhas] = useState<Caixinha[]>([]);
  const [temParceiro, setTemParceiro] = useState(false);
  const [modalIaEmBreve, setModalIaEmBreve] = useState(false);
  const [atualizandoTela, setAtualizandoTela] = useState(false);

  const [mesAtual, setMesAtual] = useState(new Date());
  const [mostrarPickerMesAno, setMostrarPickerMesAno] = useState(false);
  const [anoTemp, setAnoTemp] = useState(new Date().getFullYear());
  const [mesTemp, setMesTemp] = useState(new Date().getMonth());

  const alterarMes = (direcao: number) => {
    const novoMes = new Date(mesAtual);
    novoMes.setMonth(novoMes.getMonth() + direcao);
    setMesAtual(novoMes);
  };

  const nomeDoMes = `${mesesEmPortugues[mesAtual.getMonth()]} ${mesAtual.getFullYear()}`;

  // --- Modais ---
  const [modalCatVisivel, setModalCatVisivel] = useState(false);
  const [nomeCategoria, setNomeCategoria] = useState("");
  const [corSelecionada, setCorSelecionada] = useState(PALETA_CORES[0]);
  const [tipoNovaCategoria, setTipoNovaCategoria] = useState<"receita" | "despesa">("despesa");
  const [iconeSelecionado, setIconeSelecionado] = useState("label");
  const [alvoNovaCategoria, setAlvoNovaCategoria] = useState("");

  const [modalGerenciarCatVisivel, setModalGerenciarCatVisivel] = useState(false);
  const [catEditando, setCatEditando] = useState<Categoria | null>(null);
  const [nomeEditCat, setNomeEditCat] = useState("");
  const [corEditCat, setCorEditCat] = useState(PALETA_CORES[0]);
  const [iconeEditCat, setIconeEditCat] = useState("label");
  const [alvoEditCat, setAlvoEditCat] = useState("");
  // Mês das metas e limites em Gerenciar Categorias (passado, atual ou futuro).
  const mesAtualCategorias = (() => { const hoje = new Date(); return `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, "0")}`; })();
  const [mesCategorias, setMesCategorias] = useState(mesAtualCategorias);
  const [seletorMesCategoriasAberto, setSeletorMesCategoriasAberto] = useState(false);
  // Categorias arquivadas ficam num bloco à parte, aberto ao tocar (como as contas).
  const [mostrarCategoriasArquivadas, setMostrarCategoriasArquivadas] = useState(false);
  const [anoSeletorCategorias, setAnoSeletorCategorias] = useState(() => new Date().getFullYear());
  const moverMesCategorias = (delta: number) => {
    const [ano, mes] = mesCategorias.split("-").map(Number);
    const data = new Date(ano, mes - 1 + delta, 1);
    setMesCategorias(`${data.getFullYear()}-${String(data.getMonth() + 1).padStart(2, "0")}`);
  };
  const [loadingEdicaoCat, setLoadingEdicaoCat] = useState(false);
  const [categoriaOperandoId, setCategoriaOperandoId] = useState<number | null>(null);
  const edicaoCategoriaEmAndamento = useRef(false);
  const categoriaEmOperacao = useRef<number | null>(null);

  const [modalContaVisivel, setModalContaVisivel] = useState(false);
  const [nomeConta, setNomeConta] = useState("");
  const [saldoInicialConta, setSaldoInicialConta] = useState("");
  const [contaCompartilhada, setContaCompartilhada] = useState(false);
  const [corNovaConta, setCorNovaConta] = useState(PALETA_CORES[6]);

  const [modalEditarContaVisivel, setModalEditarContaVisivel] = useState(false);
  const [contaEditando, setContaEditando] = useState<Conta | null>(null);
  const [nomeEditConta, setNomeEditConta] = useState("");
  const [saldoEditConta, setSaldoEditConta] = useState("");
  const [compartilhadoEditConta, setCompartilhadoEditConta] = useState(false);
  const [corEditConta, setCorEditConta] = useState(PALETA_CORES[0]);
  const [editandoSaldoConta, setEditandoSaldoConta] = useState(false);
  const [loadingConta, setLoadingConta] = useState(false);
  const [loadingCat, setLoadingCat] = useState(false);
  const [contaConfirmarArquivo, setContaConfirmarArquivo] = useState<{
    conta: Conta;
    saldoAtual: number;
    temLancamentos: boolean;
  } | null>(null);

  const [modalTransVisivel, setModalTransVisivel] = useState(false);
  const [loadingTrans, setLoadingTrans] = useState(false);
  const [transactionKeyboardVisivel, setTransactionKeyboardVisivel] = useState(false);
  const transactionFormRef = useRef<ScrollView>(null);
  const transactionOverlayRef = useRef<View>(null);
  // Android edge-to-edge: a folha sobe o quanto o teclado cobre e qualquer
  // campo focado (Valor, Número de parcelas...) é rolado para cima do teclado.
  const transactionTecladoAndroid = useSobreposicaoTeclado(
    transactionOverlayRef,
    modalTransVisivel && Platform.OS === "android",
  );
  const { onScroll: onScrollTransacao, garantirVisivel: mostrarCampoTransacaoAcimaDoTeclado } =
    useCampoFocadoVisivel(transactionFormRef, { ativo: modalTransVisivel });

  React.useEffect(() => {
    if (!modalTransVisivel) return;
    // No Android, fechar o teclado pela seta/gesto da barra de navegação não
    // dispara onBlur do campo (ele mantém o foco lógico, só o teclado some
    // visualmente). Escutar o evento do próprio teclado garante que a
    // rolagem volte ao topo independente de como ele foi fechado.
    const subShow = Keyboard.addListener("keyboardDidShow", () => {
      setTransactionKeyboardVisivel(true);
    });
    const subHide = Keyboard.addListener("keyboardDidHide", () => {
      setTransactionKeyboardVisivel(false);
      transactionFormRef.current?.scrollTo({ y: 0, animated: true });
    });
    return () => {
      subShow.remove();
      subHide.remove();
    };
  }, [modalTransVisivel]);
  const [descTransacao, setDescTransacao] = useState("");
  const [valorTransacao, setValorTransacao] = useState("");
  const [tipoTransacao, setTipoTransacao] = useState<"receita" | "despesa" | "transferencia">("despesa");
  const [catSelecionadaId, setCatSelecionadaId] = useState<number | null>(null);
  const [contaSelecionadaId, setContaSelecionadaId] = useState<number | null>(null);
  const [contaDestinoId, setContaDestinoId] = useState<number | null>(null);
  const [caixinhaDestinoId, setCaixinhaDestinoId] = useState<number | null>(null);
  const [frequencia, setFrequencia] = useState<"unica" | "parcelada" | "fixa">("unica");
  const [frequenciaFixa, setFrequenciaFixa] = useState<FrequenciaRecorrencia>("mensal");
  // Intervalo entre as parcelas (mensal é o padrão de sempre).
  const [frequenciaParcelada, setFrequenciaParcelada] = useState<FrequenciaRecorrencia>("mensal");
  const [numParcelas, setNumParcelas] = useState("");
  const [modoValorParcelado, setModoValorParcelado] = useState<"total" | "parcela">("parcela");
  const [dataSelecionada, setDataSelecionada] = useState(new Date());
  const [mostrarCalendario, setMostrarCalendario] = useState(false);
  const [mesExibidoTransacao, setMesExibidoTransacao] = useState(() => new Date());
  const [seletorPeriodoTransacaoVisivel, setSeletorPeriodoTransacaoVisivel] = useState(false);
  const [foiPago, setFoiPago] = useState(true);
  // "Não tenho certeza deste lançamento" (só em receita ou despesa única a receber ou a pagar).
  const [incertoNovo, setIncertoNovo] = useState(false);
  const [contatoNovo, setContatoNovo] = useState<number | null>(null);
  const conclusaoMovimentoObjetivoRequestIdsRef = useRef(new Map<string, string>());
  const corTipoTransacao = tipoTransacao === "despesa"
    ? novoTema.danger
    : tipoTransacao === "receita"
      ? novoTema.success
      : novoTema.info;

  const [modalResumoVisivel, setModalResumoVisivel] = useState(false);
  const [modalBalancoAtualVisivel, setModalBalancoAtualVisivel] = useState(false);
  const [modalAgendaVisivel, setModalAgendaVisivel] = useState(false);
  const [dataAgenda, setDataAgenda] = useState(() => new Date());
  const [filtroAgenda, setFiltroAgenda] = useState<"todos" | "concluidos" | "pendentes">("todos");
  const [seletorPeriodoAgendaVisivel, setSeletorPeriodoAgendaVisivel] = useState(false);
  // Começa oculto para uma preferência salva como privada nunca piscar na tela.
  const [valoresVisiveis, setValoresVisiveis] = useState(false);
  const [modalContasHomeVisivel, setModalContasHomeVisivel] = useState(false);
  const [contasSelecionadasHomeIds, setContasSelecionadasHomeIds] = useState<number[] | null>(null);
  const [contasHomeRascunhoIds, setContasHomeRascunhoIds] = useState<number[]>([]);
  const [mostrarArquivadas, setMostrarArquivadas] = useState(false);
  const [modoDistribuicao, setModoDistribuicao] = useState<"previstos" | "concluidos">("concluidos");
  // Categoria aberta no detalhe da Distribuição do Mês (tipo e grupo).
  const [categoriaDetalhe, setCategoriaDetalhe] = useState<{ tipo: TipoFinanceiro; chave: string } | null>(null);
  const abrirDetalheDespesa = useCallback((chave: string) => setCategoriaDetalhe({ tipo: "despesa", chave }), []);
  const abrirDetalheReceita = useCallback((chave: string) => setCategoriaDetalhe({ tipo: "receita", chave }), []);
  const [comprasCartao, setComprasCartao] = useState<CompraCartao[]>([]);
  const [temFaturaVencida, setTemFaturaVencida] = useState(false);
  const [modalVencidosVisivel, setModalVencidosVisivel] = useState(false);
  const [confirmarEdicaoSaldo, setConfirmarEdicaoSaldo] = useState(false);
  const [qtdVencidas, setQtdVencidas] = useState(0);

  // --- Cálculos ---
  const contasAtivas = useMemo(() => contas.filter((conta) => !conta.arquivado), [contas]);
  const contasArquivadas = useMemo(() => contas.filter((conta) => conta.arquivado), [contas]);
  const idsAtivosHome = useMemo(() => new Set(contasAtivas.map((conta) => conta.id)), [contasAtivas]);
  const idsSelecionadosHomeValidos = useMemo(
    () => contasSelecionadasHomeIds?.filter((id) => idsAtivosHome.has(id)) ?? null,
    [contasSelecionadasHomeIds, idsAtivosHome],
  );
  const escopoHomeEhTodas = idsSelecionadosHomeValidos === null
    || idsSelecionadosHomeValidos.length === contasAtivas.length
    || (contasAtivas.length > 0 && idsSelecionadosHomeValidos.length === 0);
  const contasEscopoHome = useMemo(() => {
    if (escopoHomeEhTodas) return contasAtivas;
    const idsSelecionados = new Set(idsSelecionadosHomeValidos);
    return contasAtivas.filter((conta) => idsSelecionados.has(conta.id));
  }, [contasAtivas, escopoHomeEhTodas, idsSelecionadosHomeValidos]);
  const contasEscopoHomeIds = useMemo(
    () => new Set(contasEscopoHome.map((conta) => conta.id)),
    [contasEscopoHome],
  );
  const contasHomeRascunhoIdsValidos = useMemo(
    () => contasHomeRascunhoIds.filter((id) => idsAtivosHome.has(id)),
    [contasHomeRascunhoIds, idsAtivosHome],
  );
  const todasContasHomeRascunhoSelecionadas = contasAtivas.length > 0
    && contasHomeRascunhoIdsValidos.length === contasAtivas.length;
  const podeAplicarContasHome = contasHomeRascunhoIdsValidos.length > 0;
  const chaveContasAtivasHome = useMemo(
    () => contasAtivas.map((conta) => conta.id).sort((a, b) => a - b).join(","),
    [contasAtivas],
  );

  React.useEffect(() => {
    if (!modalContasHomeVisivel) return;
    setContasHomeRascunhoIds((idsAtuais) => {
      if (contasSelecionadasHomeIds === null) return contasAtivas.map(conta => conta.id);
      return idsAtuais.filter(id => idsAtivosHome.has(id));
    });
    // A chave muda somente quando uma conta é criada, arquivada ou reativada.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chaveContasAtivasHome, modalContasHomeVisivel, contasSelecionadasHomeIds]);

  // Uma transferência interna ao conjunto selecionado se anula. Quando apenas
  // uma das pontas está no conjunto, ela representa uma saída ou entrada real
  // para a visão dessas contas.
  const transacoesEscopoHome = useMemo(() => transacoes.flatMap((transacao) => {
    const destinoId = getContaDestinoTransferencia(transacao.descricao);
    if (destinoId !== null) {
      const origemSelecionada = contasEscopoHomeIds.has(transacao.conta_id);
      const destinoSelecionado = contasEscopoHomeIds.has(destinoId);
      if (origemSelecionada === destinoSelecionado) return [];
      if (origemSelecionada) return [transacao];
      return [{ ...transacao, tipo: "receita", conta_id: destinoId }];
    }

    // Guardar ou resgatar de um objetivo afeta somente a conta de origem.
    // É uma movimentação interna, mas precisa continuar compondo o saldo dela.
    if (isMovimentoObjetivo(transacao.descricao)) {
      return contasEscopoHomeIds.has(transacao.conta_id) ? [transacao] : [];
    }

    // Transferências legadas não informam o destino. A linha da conta é
    // segura em uma seleção individual; em um consolidado, seria duplicada.
    if (isTransferencia(transacao.descricao)) {
      return contasEscopoHome.length === 1 && contasEscopoHomeIds.has(transacao.conta_id)
        ? [transacao]
        : [];
    }

    return contasEscopoHomeIds.has(transacao.conta_id) ? [transacao] : [];
  }), [contasEscopoHome.length, contasEscopoHomeIds, transacoes]);

  const {
    saldoAtualGlobal,
    transacoesFinanceirasDoMes,
    comprasCartaoDoMes,
    cartaoDoMes,
    receitasDoMes,
    despesasDoMes,
    balancoMensal,
    entradasRealizadasDoMes,
    saidasRealizadasDoMes,
    saldoPrevistoFimDoMes,
  } = useMemo(() => {
    const mesSelecionado = mesAtual.getMonth();
    const anoSelecionado = mesAtual.getFullYear();
    const ultimoDiaMesSelecionado = new Date(anoSelecionado, mesSelecionado + 1, 0).getDate();
    const dataFimMesSelecionado = `${anoSelecionado}-${String(mesSelecionado + 1).padStart(2, "0")}-${String(ultimoDiaMesSelecionado).padStart(2, "0")}`;
    const saldoInicialTotal = contasEscopoHome.reduce((total, conta) => total + Number(conta.saldo_inicial), 0);
    const financeirasDoMes: Transacao[] = [];
    let receitasRealizadas = 0;
    let despesasRealizadas = 0;
    let entradasMes = 0;
    let saidasMes = 0;
    let entradasRealizadasMes = 0;
    let saidasRealizadasMes = 0;
    let saldoPrevisto = saldoInicialTotal;

    transacoesEscopoHome.forEach((transacao) => {
      const valor = Number(transacao.valor);
      if (transacao.status === "paga" && Number.isFinite(valor)) {
        if (transacao.tipo === "receita") receitasRealizadas += valor;
        if (transacao.tipo === "despesa") despesasRealizadas += valor;
      }

      if (transacao.status === "paga" || transacao.status === "pendente") {
        const dataConsiderada = dataEfetivaTransacao(transacao).slice(0, 10);
        if (dataConsiderada && dataConsiderada <= dataFimMesSelecionado && Number.isFinite(valor)) {
          saldoPrevisto += transacao.tipo === "receita" ? valor : -valor;
        }
      }

      const dataTransacao = new Date(dataEfetivaTransacao(transacao));
      const dataAjustada = new Date(dataTransacao.getTime() + dataTransacao.getTimezoneOffset() * 60000);
      if (dataAjustada.getMonth() !== mesSelecionado || dataAjustada.getFullYear() !== anoSelecionado) return;
      if ((escopoHomeEhTodas && isPagamentoFatura(transacao.descricao)) || isMovimentoObjetivo(transacao.descricao)) return;

      financeirasDoMes.push(transacao);
      if (!Number.isFinite(valor)) return;
      if (transacao.tipo === "receita") {
        entradasMes += valor;
        if (transacao.status === "paga") entradasRealizadasMes += valor;
      } else if (transacao.tipo === "despesa") {
        saidasMes += valor;
        if (transacao.status === "paga") saidasRealizadasMes += valor;
      }
    });

    // As compras do cartão ainda não possuem conta vinculada no banco e só
    // entram na visão consolidada, evitando atribuição incorreta a uma conta.
    const prefixoMes = `${anoSelecionado}-${String(mesSelecionado + 1).padStart(2, "0")}`;
    const comprasDoMes = escopoHomeEhTodas
      ? comprasCartao.filter((item) => item.mes_fatura === prefixoMes && !isInvoicePaymentAdjustment(item.descricao))
      : [];
    // Cada compra (ou parcela) do cartão conta no mês da fatura em que cai,
    // em Saídas e no Balanço. O pagamento da fatura já ficou de fora acima,
    // então o mesmo gasto não é contado duas vezes.
    const cartaoMes = comprasDoMes.reduce((total, item) => {
      const valor = Number(item.valor);
      return Number.isFinite(valor) ? total + valor : total;
    }, 0);

    return {
      saldoAtualGlobal: saldoInicialTotal + receitasRealizadas - despesasRealizadas,
      transacoesFinanceirasDoMes: financeirasDoMes,
      comprasCartaoDoMes: comprasDoMes,
      cartaoDoMes: cartaoMes,
      receitasDoMes: entradasMes,
      despesasDoMes: saidasMes + cartaoMes,
      balancoMensal: entradasRealizadasMes - saidasRealizadasMes - cartaoMes,
      entradasRealizadasDoMes: entradasRealizadasMes,
      saidasRealizadasDoMes: saidasRealizadasMes,
      saldoPrevistoFimDoMes: saldoPrevisto,
    };
  }, [comprasCartao, contasEscopoHome, escopoHomeEhTodas, mesAtual, transacoesEscopoHome]);

  const temFaturaVencidaHome = escopoHomeEhTodas && temFaturaVencida;

  // Meta e limite mensais de cada categoria no mês atual, com as mesmas regras
  // da Visão do mês (web/src/lib/metas-categorias.ts, também usado pelo site).
  // Uma categoria em Gerenciar Categorias (ativas e arquivadas usam a mesma linha).
  const linhaCategoria = (cat: Categoria): React.ReactElement => {
    const progresso = cat.tipo === "receita" ? progressoCategorias.get(cat.id)?.meta : progressoCategorias.get(cat.id)?.limite;
    return (
    <View key={cat.id} style={[styles.catGerenciarItem, { backgroundColor: Cores.pillFundo }]}>
      <View style={styles.catGerenciarRow}>
        <View style={{ flexDirection: "row", alignItems: "center", flex: 1 }}>
          <View style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: visualAccent(cat.cor, isDark), alignItems: "center", justifyContent: "center", marginRight: 10 }}>
            <MaterialIcons name={cat.icone as any} size={16} color="#FFF" />
          </View>
          <Text style={{ color: cat.ativa !== 0 ? Cores.textoPrincipal : Cores.textoSecundario, fontWeight: "600", flex: 1 }} numberOfLines={1}>
            {cat.nome}
          </Text>
          {cat.ativa === 0 && (
            // Arquivada: diz também se é de receita ou de despesa, na cor do tipo.
            <View style={{ backgroundColor: cat.tipo === "receita" ? "#2A9D8F22" : cat.tipo === "despesa" ? "#E76F5122" : "#5552", paddingHorizontal: 7, paddingVertical: 2, borderRadius: 8, marginRight: 8 }}>
              <Text style={{ color: cat.tipo === "receita" ? novoTema.success : cat.tipo === "despesa" ? novoTema.danger : Cores.textoSecundario, fontSize: 10, fontWeight: "800" }}>{cat.tipo === "receita" ? "Receita" : cat.tipo === "despesa" ? "Despesa" : "Receita e despesa"} · arquivada</Text>
            </View>
          )}
        </View>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <TouchableOpacity
            onPress={() => abrirEditarCategoria(cat)}
            style={[styles.iconeBotao, (cat.ativa === 0 || categoriaOperandoId === cat.id) && { opacity: 0.35 }]}
            disabled={cat.ativa === 0 || categoriaOperandoId !== null}
            accessibilityLabel={cat.ativa === 0 ? `${cat.nome} está arquivada` : `Editar ${cat.nome}`}
          >
            <MaterialIcons name="edit" size={18} color={novoTema.info} />
          </TouchableOpacity>
          <TouchableOpacity onPress={() => arquivarCategoria(cat)} style={[styles.iconeBotao, categoriaOperandoId === cat.id && { opacity: 0.35 }]} disabled={categoriaOperandoId !== null}>
            <MaterialIcons name={cat.ativa !== 0 ? "archive" : "unarchive"} size={18} color={novoTema.warning} />
          </TouchableOpacity>
          <TouchableOpacity onPress={() => deletarCategoria(cat)} style={[styles.iconeBotao, categoriaOperandoId === cat.id && { opacity: 0.35 }]} disabled={categoriaOperandoId !== null} accessibilityLabel={`Excluir ${cat.nome}`}>
            <MaterialIcons name="delete-outline" size={18} color={novoTema.danger} />
          </TouchableOpacity>
        </View>
      </View>
      {progresso && (
        <ProgressoMetaCategoria progresso={progresso} isDark={isDark} formatar={formatarValorPrivado} corTexto={Cores.textoPrincipal} corTextoSecundario={Cores.textoSecundario} corTrilho={Cores.borda} />
      )}
    </View>
    );
  };

  const progressoCategorias = useMemo(
    () => progressoDasCategorias(categorias, transacoes, comprasCartao, mesCategorias),
    [categorias, comprasCartao, mesCategorias, transacoes],
  );

  const chaveDataAgenda = `${dataAgenda.getFullYear()}-${String(dataAgenda.getMonth() + 1).padStart(2, "0")}-${String(dataAgenda.getDate()).padStart(2, "0")}`;
  const itensAgendaPorData = useMemo(() => {
    const itensTransacoes = transacoesEscopoHome
      .filter((transacao) => dataEfetivaTransacao(transacao).slice(0, 10) === chaveDataAgenda)
      .map((transacao) => ({
        id: `transacao-${transacao.id}`,
        descricao: transacao.descricao,
        valor: Number(transacao.valor),
        tipo: transacao.tipo === "receita" ? "receita" as const : "despesa" as const,
        status: transacao.status === "paga" ? "Concluído" : "Pendente",
        concluido: transacao.status === "paga",
        origem: contas.find((conta) => conta.id === transacao.conta_id)?.nome ?? "Conta",
      }));
    const itensCartao = escopoHomeEhTodas
      ? comprasCartao
        .filter((compra) => compra.data_compra.slice(0, 10) === chaveDataAgenda && !isInvoicePaymentAdjustment(compra.descricao))
        .map((compra) => ({
          id: `cartao-${compra.id}`,
          descricao: compra.descricao,
          valor: Number(compra.valor),
          tipo: "despesa" as const,
          status: compra.pago ? "Concluído" : "Na fatura",
          concluido: compra.pago,
          origem: "Cartão de crédito",
        }))
      : [];
    return [...itensTransacoes, ...itensCartao].filter((item) =>
      filtroAgenda === "todos"
      || (filtroAgenda === "concluidos" && item.concluido)
      || (filtroAgenda === "pendentes" && !item.concluido));
  }, [chaveDataAgenda, comprasCartao, contas, escopoHomeEhTodas, filtroAgenda, transacoesEscopoHome]);

  const datasComAgenda = useMemo(() => {
    const datas = new Set<string>();
    transacoesEscopoHome.forEach((transacao) => {
      const concluido = transacao.status === "paga";
      if (filtroAgenda === "todos" || (filtroAgenda === "concluidos" && concluido) || (filtroAgenda === "pendentes" && !concluido)) {
        datas.add(dataEfetivaTransacao(transacao).slice(0, 10));
      }
    });
    if (escopoHomeEhTodas) comprasCartao.forEach((compra) => {
      if (!isInvoicePaymentAdjustment(compra.descricao)
        && (filtroAgenda === "todos" || (filtroAgenda === "concluidos" && compra.pago) || (filtroAgenda === "pendentes" && !compra.pago))) {
        datas.add(compra.data_compra.slice(0, 10));
      }
    });
    return datas;
  }, [comprasCartao, escopoHomeEhTodas, filtroAgenda, transacoesEscopoHome]);

  const diasCalendarioAgenda = useMemo(() => {
    const ano = dataAgenda.getFullYear();
    const mes = dataAgenda.getMonth();
    const primeiroDia = new Date(ano, mes, 1).getDay();
    const totalDias = new Date(ano, mes + 1, 0).getDate();
    return [
      ...Array.from({ length: primeiroDia }, () => null),
      ...Array.from({ length: totalDias }, (_, indice) => indice + 1),
    ];
  }, [dataAgenda]);

  const diasCalendarioTransacao = useMemo(() => {
    const ano = mesExibidoTransacao.getFullYear();
    const mes = mesExibidoTransacao.getMonth();
    const primeiroDia = new Date(ano, mes, 1).getDay();
    const totalDias = new Date(ano, mes + 1, 0).getDate();
    return [
      ...Array.from({ length: primeiroDia }, () => null),
      ...Array.from({ length: totalDias }, (_, indice) => indice + 1),
    ];
  }, [mesExibidoTransacao]);


  React.useEffect(() => {
    let ativo = true;
    const userId = session?.user?.id;
    // Falha fechado enquanto a preferencia da nova sessao e carregada, evitando
    // um flash com valores da conta anterior durante a troca de usuario.
    setValoresVisiveis(false);
    if (!userId) {
      return () => { ativo = false; };
    }

    void AsyncStorage.getItem(`@finflow_valores_visiveis:${userId}`)
      .then((valor) => {
        if (ativo) setValoresVisiveis(valor !== "false");
      })
      .catch(() => {
        if (ativo) setValoresVisiveis(false);
      });

    return () => { ativo = false; };
  }, [session?.user?.id]);

  // Cada movimentação entra em exatamente um bucket. Assim, categorias
  // arquivadas preservam o histórico e registros legados nunca somem do gráfico.
  const {
    dadosDespesasPorCat,
    dadosReceitasPorCat,
    dadosDespesasPorCatRealizadas,
    dadosReceitasPorCatRealizadas,
    totalDespesasPorCat,
    totalReceitasPorCat,
    totalDespesasPorCatRealizadas,
    totalReceitasPorCatRealizadas,
  } = useMemo(() => {
  const categoriasPorId = new Map(categorias.map((categoria) => [String(categoria.id), categoria]));
  const categoriaCompativel = (categoria: Categoria, tipo: TipoFinanceiro) => {
    const tipoCategoria = (categoria.tipo ?? "").trim().toLocaleLowerCase("pt-BR");
    return tipoCategoria === tipo || tipoCategoria === "ambos";
  };
  type ItemSemValor = Omit<ItemDistribuicaoCategoria, "valor">;
  const itemDaTransacao = (transacao: Transacao): ItemSemValor => ({
    chave: `transacao:${transacao.id}`,
    descricao: descricaoVisivel(transacao.descricao ?? "") || "Sem descrição",
    data: dataEfetivaTransacao(transacao).slice(0, 10),
    pendente: transacao.status !== "paga",
    cartao: false,
  });
  const itemDaCompra = (compra: CompraCartao): ItemSemValor => ({
    chave: `cartao:${compra.id}`,
    descricao: descricaoVisivel(compra.descricao ?? "") || "Compra no cartão",
    data: (compra.data_compra ?? "").slice(0, 10),
    pendente: false,
    cartao: true,
  });
  const montarDistribuicao = (tipo: TipoFinanceiro, somenteRealizadas: boolean) => {
    const buckets = new Map<string, DadoDistribuicaoCategoria>();

    const somarBucket = (chave: string, dados: Omit<DadoDistribuicaoCategoria, "valor" | "chave" | "itens">, valorBruto: number, item: ItemSemValor) => {
      const valor = Number(valorBruto);
      if (!Number.isFinite(valor) || valor === 0) return;
      const existente = buckets.get(chave);
      if (existente) {
        existente.valor += valor;
        existente.itens.push({ ...item, valor });
      } else {
        buckets.set(chave, { ...dados, chave, valor, itens: [{ ...item, valor }] });
      }
    };

    const somarSemCategoria = (valor: number, item: ItemSemValor) => somarBucket("especial:sem-categoria", {
      nome: "Sem categoria",
      cor: "#6D7280",
      icone: "help-outline",
    }, valor, item);

    const somarCategoriaOuSemCategoria = (categoriaId: number | null, valor: number, item: ItemSemValor) => {
      const categoria = categoriaId == null ? undefined : categoriasPorId.get(String(categoriaId));
      if (!categoria || !categoriaCompativel(categoria, tipo)) {
        somarSemCategoria(valor, item);
        return;
      }
      somarBucket(`categoria:${categoria.id}`, {
        nome: categoria.nome,
        cor: categoria.cor,
        icone: categoria.icone,
      }, valor, item);
    };

    transacoesFinanceirasDoMes.forEach((transacao) => {
      if (transacao.tipo !== tipo || (somenteRealizadas && transacao.status !== "paga")) return;
      const item = itemDaTransacao(transacao);

      if (isTransferencia(transacao.descricao)) {
        somarBucket("especial:transferencias", { nome: "Transferências", cor: "#F4A261", icone: "swap-horiz" }, transacao.valor, item);
        return;
      }
      if (tipo === "despesa" && isPagamentoFatura(transacao.descricao)) {
        somarBucket("especial:fatura", { nome: "Fatura do cartão", cor: "#805AD5", icone: "credit-card" }, transacao.valor, item);
        return;
      }

      somarCategoriaOuSemCategoria(transacao.categoria_id, transacao.valor, item);
    });

    // Cada compra/parcela entra na categoria do respectivo mês da fatura. O
    // pagamento bancário da fatura é excluído para não duplicar a despesa.
    if (tipo === "despesa") {
      comprasCartaoDoMes.forEach((compra) => somarCategoriaOuSemCategoria(compra.categoria_id, Number(compra.valor), itemDaCompra(compra)));
    }

    // No detalhe, os mais recentes primeiro.
    buckets.forEach((grupo) => grupo.itens.sort((a, b) => b.data.localeCompare(a.data) || b.valor - a.valor));
    return [...buckets.values()]
      .filter((item) => item.valor > 0)
      .sort((a, b) => b.valor - a.valor || a.nome.localeCompare(b.nome, "pt-BR"));
  };

  const dadosDespesasPorCat = montarDistribuicao("despesa", false);
  const dadosReceitasPorCat = montarDistribuicao("receita", false);
  const dadosDespesasPorCatRealizadas = montarDistribuicao("despesa", true);
  const dadosReceitasPorCatRealizadas = montarDistribuicao("receita", true);
  const totalDistribuicao = (dados: DadoDistribuicaoCategoria[]) => dados.reduce((total, item) => total + item.valor, 0);
  const totalDespesasPorCat = totalDistribuicao(dadosDespesasPorCat);
  const totalReceitasPorCat = totalDistribuicao(dadosReceitasPorCat);
  const totalDespesasPorCatRealizadas = totalDistribuicao(dadosDespesasPorCatRealizadas);
  const totalReceitasPorCatRealizadas = totalDistribuicao(dadosReceitasPorCatRealizadas);

  return {
    dadosDespesasPorCat,
    dadosReceitasPorCat,
    dadosDespesasPorCatRealizadas,
    dadosReceitasPorCatRealizadas,
    totalDespesasPorCat,
    totalReceitasPorCat,
    totalDespesasPorCatRealizadas,
    totalReceitasPorCatRealizadas,
  };
  }, [categorias, comprasCartaoDoMes, transacoesFinanceirasDoMes]);

  const detalheConcluidos = modoDistribuicao === "concluidos";
  const dadosDoDetalhe = categoriaDetalhe?.tipo === "receita"
    ? (detalheConcluidos ? dadosReceitasPorCatRealizadas : dadosReceitasPorCat)
    : (detalheConcluidos ? dadosDespesasPorCatRealizadas : dadosDespesasPorCat);
  const totalDoDetalhe = categoriaDetalhe?.tipo === "receita"
    ? (detalheConcluidos ? totalReceitasPorCatRealizadas : totalReceitasPorCat)
    : (detalheConcluidos ? totalDespesasPorCatRealizadas : totalDespesasPorCat);
  const grupoDetalhe = categoriaDetalhe ? dadosDoDetalhe.find((grupo) => grupo.chave === categoriaDetalhe.chave) : undefined;

  // --- Dados ---
  const carregarDados = useCallback(async () => {
    if (!session?.user?.id) return;
    const requisicaoAtual = ++ultimaRequisicaoDadosRef.current;

    try {
      if (!IS_LOCAL_DEMO) await supabase.rpc("refresh_my_recurring_schedules");
      // RLS retorna as contas próprias + as compartilhadas do parceiro. Uma
      // promessa só, usada duas vezes, para a consulta não rodar em dobro.
      const promessaContas = Promise.resolve(noEspacoApp(supabase.from("contas").select("*"), espaco));
      const [resCategorias, resContas, resTransacoes, resParceria, resCaixinhas, resCartoes, resFaturas] = await Promise.all([
        noEspacoApp(supabase.from("categorias").select("*"), espaco).eq("user_id", session.user.id),
        promessaContas,
        // Filtro explícito pelas contas visíveis: o banco usa os índices em vez
        // de ler a tabela inteira (ver web/src/lib/transacoes-visiveis.ts).
        promessaContas.then((contasVisiveis) => fetchAllRows<Transacao>((from, to) => supabase
          .from("transacoes")
          .select("id, tipo, valor, data_vencimento, data_realizacao, descricao, categoria_id, conta_id, status, transacao_pai_id")
          .or(filtroTransacoesDoEspacoApp(session.user.id, (contasVisiveis.data ?? []).map((conta: { id: number }) => conta.id)))
          .order("id", { ascending: true })
          .range(from, to))),
        supabase.from("parcerias").select("id, solicitante_id, convidado_id").eq("status", "aceito").or(
          `solicitante_id.eq.${session.user.id},convidado_id.eq.${session.user.id}`
        ),
        noEspacoApp(supabase.from("caixinhas").select("id, nome, saldo_atual, meta_valor, data_prazo, status, arquivado, cor, icone"), espaco),
        noEspacoApp(supabase.from("cartoes").select("id, nome, dia_vencimento, dia_fechamento, limite"), espaco).eq("user_id", session.user.id).eq("ativo", true),
        Promise.all([supabase.from("fatura_itens").select("id, cartao_id, descricao, valor, data_compra, mes_fatura, categoria_id, pago").eq("user_id", session.user.id), noEspacoApp(supabase.from("cartoes").select("id"), espaco)]).then(([itens, cartoesDoEspaco]) => ({ ...itens, data: itens.data ? itensDosCartoes(itens.data, cartoesDoEspaco.data) : itens.data })),
      ]);

      if (requisicaoAtual !== ultimaRequisicaoDadosRef.current) return;
      if (resCategorias.error || resContas.error || resTransacoes.error) {
        const erro = resTransacoes.error ?? resContas.error ?? resCategorias.error;
        throw new Error(erro?.message || "Falha ao atualizar os dados financeiros.");
      }

      const categoriasCarregadas = (resCategorias.data ?? []).map((c: Categoria) => ({ ...c, cor: PALETA_CORES.includes(c.cor) ? c.cor : PALETA_CORES[0] })).sort((a, b) =>
          a.nome.localeCompare(b.nome, "pt-BR", { sensitivity: "base" })
        );
      const contasCarregadas = (resContas.data ?? []).map((c: Conta) => ({ ...c, cor: c.cor && PALETA_CORES.includes(c.cor) ? c.cor : PALETA_CORES[6] }));
      const transacoesCarregadas = (resTransacoes.data ?? []) as Transacao[];
      const caixinhasCarregadas = (resCaixinhas.data ?? []).filter((c: Caixinha) => !c.arquivado).map((c: Caixinha) => ({ ...c, cor: PALETA_CORES.includes(c.cor) ? c.cor : PALETA_CORES[0] }));

      setCategorias(categoriasCarregadas);
      setContas(contasCarregadas);
      setTransacoes(transacoesCarregadas);
      setCaixinhas(caixinhasCarregadas);
      if (resFaturas.data) setComprasCartao(resFaturas.data as CompraCartao[]);

      const hoje = new Date();
      hoje.setHours(0, 0, 0, 0);
      const cartoesPorId = new Map((resCartoes.data ?? []).map((c: any) => [c.id, c]));
      const possuiFaturaVencida = (resFaturas.data ?? []).some((item: any) => {
        if (item.pago) return false;
        const cartao = cartoesPorId.get(item.cartao_id) as any;
        if (!cartao) return false;
        const [ano, mes] = item.mes_fatura.split("-").map(Number);
        const ultimoDia = new Date(ano, mes, 0).getDate();
        const vencimento = new Date(ano, mes - 1, Math.min(Number(cartao.dia_vencimento), ultimoDia));
        return vencimento < hoje;
      });
      setTemFaturaVencida(possuiFaturaVencida);

      const temParc = resParceria.data ? resParceria.data.length > 0 : false;
      setTemParceiro(temParc);

      cacheHomePorUsuario.set(session.user.id, {
        categorias: categoriasCarregadas,
        contas: contasCarregadas,
        transacoes: transacoesCarregadas,
        caixinhas: caixinhasCarregadas,
        temParceiro: temParc,
      });
      void AsyncStorage.multiRemove(CHAVES_CACHE_HOME_LEGADO).catch(() => {});

      // Conta os vencidos para o aviso da Home, que aparece apenas uma vez.
      if (resTransacoes.data) {
        const hoje = new Date();
        hoje.setHours(0, 0, 0, 0);
        const vencidas = resTransacoes.data.filter((t: any) => {
          if (t.status !== "pendente") return false;
          const partes = (t.data_vencimento || "").split("-");
          const dataT = new Date(parseInt(partes[0]), parseInt(partes[1]) - 1, parseInt(partes[2]));
          return dataT < hoje;
        });
        setQtdVencidas(vencidas.length);
        if (!alertaVencidoMostrado.current && vencidas.length > 0) {
          alertaVencidoMostrado.current = true;
          setModalVencidosVisivel(true);
        }
      }

      // Agenda notificações locais com base nos dados do dia
      if (notificacoesAtivas && resTransacoes.data) {
        agendarNotificacoesDoApp(
          resTransacoes.data,
          session.user.id,
          resCaixinhas.data?.map((c: any) => ({
            nome: c.nome,
            meta_valor: Number(c.meta_valor),
            saldo_atual: Number(c.saldo_atual),
            data_prazo: c.data_prazo,
            status: c.status,
            arquivado: c.arquivado,
          })) ?? [],
          resCartoes.data?.map((c: any) => ({
            id: c.id,
            nome: c.nome,
            dia_vencimento: c.dia_vencimento,
            dia_fechamento: c.dia_fechamento,
            // Para o aviso de limite (agendado para a manhã, nunca na abertura).
            limite: Number(c.limite) || 0,
            limite_usado: limiteUsadoDoCartao(resFaturas.data ?? [], c.id, (() => {
              const hoje = new Date();
              return `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, "0")}`;
            })()),
            faturas_pendentes: [...new Set((resFaturas.data ?? [])
              .filter((item: any) => item.cartao_id === c.id && !item.pago)
              .map((item: any) => item.mes_fatura))] as string[],
          })) ?? [],
          true
        );
      }
    } catch (error) {
      if (requisicaoAtual !== ultimaRequisicaoDadosRef.current) return;
      if (__DEV__) console.error("Falha ao atualizar a Home:", error);
      setCategorias([]);
      setContas([]);
      setTransacoes([]);
      setCaixinhas([]);
      setComprasCartao([]);
      setTemParceiro(false);
      void AsyncStorage.multiRemove(CHAVES_CACHE_HOME_LEGADO).catch(() => {});
      // Uma falha de consulta também pode vir do servidor, de permissão ou de
      // um recurso temporariamente indisponível. Só apresente o estado offline
      // quando o monitor do dispositivo confirmar ausência de conexão.
    }
  }, [notificacoesAtivas, session?.user?.id, espaco]);

  useFocusEffect(useCallback(() => { carregarDados(); }, [carregarDados]));

  React.useEffect(() => {
    const subscription = DeviceEventEmitter.addListener("finflow:categorias-padrao-prontas", () => {
      void carregarDados();
    });
    const objetivosSubscription = DeviceEventEmitter.addListener("finflow:objetivo-alterado", () => { void carregarDados(); });
    const offlineSubscription = DeviceEventEmitter.addListener(OFFLINE_SYNC_COMPLETED_EVENT, () => {
      void carregarDados();
    });
    return () => {
      subscription.remove();
      objetivosSubscription.remove();
      offlineSubscription.remove();
    };
  }, [carregarDados]);

  React.useEffect(() => {
    if (!session?.user?.id || IS_LOCAL_DEMO) return;

    const atualizarAoVoltar = AppState.addEventListener("change", (estado) => {
      if (estado === "active") void carregarDados();
    });
    const canal = supabase
      .channel(`finflow-home-${session.user.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "transacoes" }, () => {
        void carregarDados();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "caixinhas" }, () => {
        void carregarDados();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "contas" }, () => {
        void carregarDados();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "fatura_itens" }, () => {
        void carregarDados();
      })
      .subscribe();

    return () => {
      atualizarAoVoltar.remove();
      void supabase.removeChannel(canal);
    };
  }, [carregarDados, session?.user?.id]);

  const { saldoPorConta, contasComLancamentos } = useMemo(() => {
    const saldos = new Map<number, number>();
    const contasComMovimento = new Set<number>();

    contas.forEach((conta) => saldos.set(conta.id, Number(conta.saldo_inicial)));
    transacoes.forEach((transacao) => {
      const destinoId = getContaDestinoTransferencia(transacao.descricao);
      contasComMovimento.add(transacao.conta_id);
      if (destinoId !== null) contasComMovimento.add(destinoId);
      if (transacao.status !== "paga") return;

      const valor = Number(transacao.valor);
      if (!Number.isFinite(valor)) return;
      const saldoOrigem = saldos.get(transacao.conta_id) ?? 0;
      if (transacao.tipo === "receita") saldos.set(transacao.conta_id, saldoOrigem + valor);
      else if (transacao.tipo === "despesa") saldos.set(transacao.conta_id, saldoOrigem - valor);

      if (destinoId !== null) {
        saldos.set(destinoId, (saldos.get(destinoId) ?? 0) + valor);
      }
    });

    return { saldoPorConta: saldos, contasComLancamentos: contasComMovimento };
  }, [contas, transacoes]);

  const calcularSaldoConta = useCallback(
    (conta: Conta) => saldoPorConta.get(conta.id) ?? Number(conta.saldo_inicial),
    [saldoPorConta],
  );

  const contaPossuiLancamentos = useCallback(
    (contaId: number) => contasComLancamentos.has(contaId),
    [contasComLancamentos],
  );

  // --- Ações de Categoria ---
  const versaoCategoriaValida = (version: unknown): version is number =>
    typeof version === "number" && Number.isSafeInteger(version) && version > 0;

  const aplicarCategoriaAtualizadaNoEditor = (categoria: Categoria) => {
    setCategorias((atuais) => atuais
      .map((item) => item.id === categoria.id ? categoria : item)
      .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR", { sensitivity: "base" })));
    setCatEditando(categoria);
    setNomeEditCat(categoria.nome);
    setCorEditCat(PALETA_CORES.includes(categoria.cor) ? categoria.cor : PALETA_CORES[0]);
    setIconeEditCat(categoria.icone);
  };

  const recarregarCategoriaParaEdicao = async (categoryId: number): Promise<Categoria | null> => {
    const { data, error } = await supabase
      .from("categorias")
      .select("id, nome, cor, icone, tipo, ativa, version")
      .eq("id", categoryId)
      .eq("user_id", session.user.id)
      .maybeSingle();

    if (error || !data) {
      await carregarDados();
      return null;
    }
    const categoria = data as Categoria;
    if (categoria.ativa === 0) {
      setCatEditando(null);
      await carregarDados();
      return categoria;
    }
    aplicarCategoriaAtualizadaNoEditor(categoria);
    return categoria;
  };

  const mensagemErroOperacaoCategoria = (erro: unknown): string => {
    const texto = erro instanceof Error ? erro.message : String(erro ?? "");
    if (/AI_CATEGORY_NOT_ACTIVE|AI_CATEGORY_NOT_ARCHIVED/u.test(texto)) {
      return "O estado desta categoria mudou em outro dispositivo. Atualize os dados e tente novamente.";
    }
    if (/AI_CATEGORY_NOT_FOUND/u.test(texto)) {
      return "Esta categoria não existe mais. A lista será atualizada.";
    }
    if (/AI_CATEGORY_LIMIT|AI_PLAN_LIMIT/u.test(texto)) {
      return "O limite de categorias do seu plano foi atingido.";
    }
    if (/network|fetch|timeout|connection|offline/i.test(texto)) {
      return "Sem conexão para confirmar esta operação. Nada foi alterado; tente novamente quando a internet voltar.";
    }
    return "O servidor não confirmou a operação. Nada foi alterado; atualize os dados e tente novamente.";
  };

  const executarOperacaoCategoriaSegura = async (
    actionType: "archive_category" | "delete_category" | "reactivate_category",
    categoria: Categoria,
  ) => {
    if (IS_LOCAL_DEMO) {
      const consulta = actionType === "delete_category"
        ? supabase.from("categorias").delete().eq("id", categoria.id).eq("user_id", session.user.id)
        : supabase.from("categorias").update({ ativa: actionType === "reactivate_category" ? 1 : 0 })
          .eq("id", categoria.id).eq("user_id", session.user.id);
      const { error } = await consulta;
      if (error) throw error;
      return;
    }

    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError || userData.user?.id !== session.user.id) throw new Error("OFFLINE_AUTH_MISMATCH");
    const { data, error } = await supabase.rpc("execute_manual_financial_action", {
      p_action_type: actionType,
      p_payload: { category_id: categoria.id },
      p_idempotency_key: randomUuidCompat(),
      p_expected_user_id: session.user.id,
      p_client_created_at: new Date().toISOString(),
    });
    if (error) throw error;
    if (!data || typeof data !== "object" || (data as { ok?: boolean }).ok !== true) {
      const errorCode = data && typeof data === "object" && "error_code" in data
        ? String((data as { error_code?: unknown }).error_code ?? "")
        : "";
      throw new Error(errorCode || "CATEGORY_OPERATION_NOT_CONFIRMED");
    }
  };

  const salvarCategoria = async () => {
    if (nomeCategoria.trim() === "") return Alert.alert("Aviso", "Escreve um nome.");
    // Meta (receita) ou limite (despesa) mensal; vazio ou zero = sem valor.
    const alvoNovo = valorDoAlvo(valorDaEntradaMoeda(alvoNovaCategoria));
    // Verificar limite do plano para categorias
    const catDoTipo = categorias.filter(c => c.tipo === tipoNovaCategoria && c.ativa !== 0).length;
    const tipoLimite = tipoNovaCategoria === "receita" ? "categoriasReceita" : "categoriasDespesa";
    if (!verificarLimite(tipoLimite, catDoTipo)) return;
    setLoadingCat(true);
    if (!IS_LOCAL_DEMO) {
      try {
        const resultado = await salvarCriacaoFinanceira("create_category", {
          name: nomeCategoria.trim(),
          type: tipoNovaCategoria,
          color: corSelecionada,
          icon: iconeSelecionado,
          ...(alvoNovo !== null ? { [tipoNovaCategoria === "receita" ? "monthly_goal" : "monthly_limit"]: alvoNovo } : {}),
        });
        setLoadingCat(false);
        if (resultado.state === "rejected") {
          const avisoTeto = mensagemTetoSeguranca(resultado.errorCode);
          if (avisoTeto) return Alert.alert(TITULO_TETO_SEGURANCA, avisoTeto);
          const mensagem = /AI_CATEGORY_LIMIT|AI_PLAN_LIMIT/u.test(resultado.errorCode)
            ? "O limite de categorias do seu plano foi atingido."
            : /AUTH|SESSION/u.test(resultado.errorCode)
              ? "Sua sessão expirou. Entre novamente e tente criar a categoria."
              : `A categoria foi recusada pelo servidor (${resultado.errorCode}). Revise os dados e tente novamente.`;
          return Alert.alert("Não foi possível salvar", mensagem);
        }
        if (resultado.state === "uncertain") {
          return Alert.alert("Sessão alterada", "Não foi possível confirmar a categoria. Entre novamente e confira seus dados antes de reenviar.");
        }
        setNomeCategoria("");
        setTipoNovaCategoria("despesa");
        setIconeSelecionado("label");
        setAlvoNovaCategoria("");
        setModalCatVisivel(false);
        // Com uma empresa aberta, a categoria nova vai para ela.
        const avisoEspacoCat = await levarCriacaoParaEspaco("categoria", resultado, espaco);
        if (avisoEspacoCat) showToast(avisoEspacoCat, "info");
        else if (resultado.state === "queued") showToast(OFFLINE_SAVED_MESSAGE, "info");
        else void carregarDados();
        return;
      } catch {
        setLoadingCat(false);
        return Alert.alert("Não foi possível salvar", "A categoria não pôde ser salva no dispositivo. Tente novamente.");
      }
    }
    const { error } = await supabase.from("categorias").insert([{
      nome: nomeCategoria, cor: corSelecionada, icone: iconeSelecionado,
      tipo: tipoNovaCategoria, ativa: 1, user_id: session.user.id, ...campoDoEspaco(espaco),
      meta_mensal: tipoNovaCategoria === "receita" ? alvoNovo : null,
      limite_mensal: tipoNovaCategoria === "despesa" ? alvoNovo : null,
    }]);
    setLoadingCat(false);
    if (error) return Alert.alert("Erro", "Falha ao salvar categoria.");
    setNomeCategoria("");
    setTipoNovaCategoria("despesa");
    setIconeSelecionado("label");
    setAlvoNovaCategoria("");
    setModalCatVisivel(false);
    carregarDados();
  };

  const abrirEditarCategoria = (cat: Categoria) => {
    if (cat.ativa === 0) {
      Alert.alert(
        "Categoria arquivada",
        "Reative esta categoria antes de editá-la. Assim o servidor consegue validar a alteração com segurança.",
      );
      return;
    }
    setCatEditando(cat);
    setNomeEditCat(cat.nome);
    setCorEditCat(PALETA_CORES.includes(cat.cor) ? cat.cor : PALETA_CORES[0]);
    setIconeEditCat(cat.icone);
    const alvoAtual = valorDoAlvo(cat.tipo === "receita" ? cat.meta_mensal : cat.limite_mensal);
    setAlvoEditCat(alvoAtual === null ? "" : formatarEntradaMoeda(String(Math.round(alvoAtual * 100))));
  };

  const salvarEdicaoCategoria = async () => {
    if (!catEditando || nomeEditCat.trim() === "" || edicaoCategoriaEmAndamento.current) return;
    if (!IS_LOCAL_DEMO) {
      const changes: Record<string, unknown> = {};
      if (nomeEditCat.trim() !== catEditando.nome) changes.name = nomeEditCat.trim();
      if (corEditCat !== catEditando.cor) changes.color = corEditCat;
      if (iconeEditCat !== catEditando.icone) changes.icon = iconeEditCat;
      // Meta (receita) ou limite (despesa): vazio ou zero tira o valor.
      const alvoDesejado = valorDoAlvo(valorDaEntradaMoeda(alvoEditCat));
      const alvoAtual = valorDoAlvo(catEditando.tipo === "receita" ? catEditando.meta_mensal : catEditando.limite_mensal);
      if (alvoDesejado !== alvoAtual) changes[catEditando.tipo === "receita" ? "monthly_goal" : "monthly_limit"] = alvoDesejado;
      if (Object.keys(changes).length === 0) {
        setCatEditando(null);
        return;
      }
      if (!versaoCategoriaValida(catEditando.version)) {
        setLoadingEdicaoCat(true);
        const categoriaAtualizada = await recarregarCategoriaParaEdicao(catEditando.id);
        setLoadingEdicaoCat(false);
        if (!categoriaAtualizada || !versaoCategoriaValida(categoriaAtualizada.version)) {
          setCatEditando(null);
          return Alert.alert(
            "Atualização necessária",
            "Não foi possível obter a versão segura desta categoria. Fechamos a edição sem alterar nada; atualize a lista e tente novamente.",
          );
        }
        if (categoriaAtualizada.ativa === 0) {
          return Alert.alert("Categoria arquivada", "Esta categoria foi arquivada. Reative-a antes de editar.");
        }
        return Alert.alert(
          "Dados atualizados",
          "A categoria vinha de dados antigos. Recarregamos a versão atual; revise os campos e toque em Salvar novamente.",
        );
      }
      edicaoCategoriaEmAndamento.current = true;
      setLoadingEdicaoCat(true);
      try {
        const resultado = await salvarEdicaoFinanceira(
          "update_category",
          catEditando.id,
          catEditando.version,
          changes,
        );
        if (resultado.state === "rejected") {
          if (resultado.errorCode === "OFFLINE_VERSION_CONFLICT") {
            const categoriaAtualizada = await recarregarCategoriaParaEdicao(catEditando.id);
            if (!categoriaAtualizada || categoriaAtualizada.ativa === 0) {
              setCatEditando(null);
              return Alert.alert("Categoria atualizada", "O estado desta categoria mudou. A lista foi recarregada sem sobrescrever dados.");
            }
            return Alert.alert(
              "Categoria atualizada em outro dispositivo",
              "Recarregamos os dados mais recentes. Revise a edição e toque em Salvar novamente.",
            );
          }
          if (/AI_CATEGORY_NOT_ACTIVE|AI_CATEGORY_NOT_FOUND/u.test(resultado.errorCode)) {
            setCatEditando(null);
            await carregarDados();
            return Alert.alert("Categoria indisponível", "Esta categoria foi arquivada ou excluída. Nada foi sobrescrito.");
          }
          return Alert.alert("Não foi possível salvar", mensagemFalhaEdicaoOffline(resultado.errorCode));
        }
        if (resultado.state === "uncertain") {
          return Alert.alert("Sessão alterada", "Não foi possível confirmar a edição. Entre novamente e confira os dados antes de reenviar.");
        }
        setCatEditando(null);
        if (resultado.state === "queued") showToast(OFFLINE_EDIT_SAVED_MESSAGE, "info");
        else void carregarDados();
        return;
      } catch {
        return Alert.alert("Não foi possível salvar", "A edição não pôde ser protegida neste dispositivo. Tente novamente.");
      } finally {
        edicaoCategoriaEmAndamento.current = false;
        setLoadingEdicaoCat(false);
      }
    }
    edicaoCategoriaEmAndamento.current = true;
    setLoadingEdicaoCat(true);
    try {
      const { error } = await supabase.from("categorias").update({
        nome: nomeEditCat, cor: corEditCat, icone: iconeEditCat,
        [catEditando.tipo === "receita" ? "meta_mensal" : "limite_mensal"]: valorDoAlvo(valorDaEntradaMoeda(alvoEditCat)),
      }).eq("id", catEditando.id);
      if (error) return Alert.alert("Erro", "Falha ao atualizar categoria.");
      setCatEditando(null);
      await carregarDados();
    } finally {
      edicaoCategoriaEmAndamento.current = false;
      setLoadingEdicaoCat(false);
    }
  };

  const arquivarCategoria = async (cat: Categoria) => {
    if (categoriaEmOperacao.current !== null) return;
    const novaAtiva = cat.ativa !== 0 ? 0 : 1;
    const acao = novaAtiva === 0 ? "arquivar" : "reativar";
    Alert.alert("Confirmar", `Deseja ${acao} a categoria "${cat.nome}"?`, [
      { text: "Cancelar", style: "cancel" },
      {
        text: acao.charAt(0).toUpperCase() + acao.slice(1),
        onPress: async () => {
          if (categoriaEmOperacao.current !== null) return;
          categoriaEmOperacao.current = cat.id;
          setCategoriaOperandoId(cat.id);
          try {
            await executarOperacaoCategoriaSegura(
              novaAtiva === 0 ? "archive_category" : "reactivate_category",
              cat,
            );
            if (catEditando?.id === cat.id) setCatEditando(null);
            await carregarDados();
          } catch (error) {
            await carregarDados();
            Alert.alert("Não foi possível concluir", mensagemErroOperacaoCategoria(error));
          } finally {
            categoriaEmOperacao.current = null;
            setCategoriaOperandoId(null);
          }
        },
      },
    ]);
  };

  const deletarCategoria = async (cat: Categoria) => {
    if (categoriaEmOperacao.current !== null) return;
    const [referenciasTransacoes, referenciasCartao] = await Promise.all([
      supabase.from("transacoes").select("id", { count: "exact", head: true }).eq("categoria_id", cat.id),
      supabase.from("fatura_itens").select("id", { count: "exact", head: true }).eq("categoria_id", cat.id),
    ]);

    if (referenciasTransacoes.error || referenciasCartao.error) {
      return Alert.alert("Não foi possível verificar", "Confira sua conexão e tente excluir a categoria novamente.");
    }

    const totalReferencias = (referenciasTransacoes.count ?? 0) + (referenciasCartao.count ?? 0);

    if (totalReferencias > 0 && cat.ativa === 0) {
      // Já arquivada: com lançamentos ela não pode ser apagada, e arquivar de
      // novo não muda nada. Só explica.
      Alert.alert(
        "Categoria já arquivada",
        `A categoria "${cat.nome}" tem lançamentos vinculados, por isso não pode ser excluída: assim o histórico continua certo. Ela já está arquivada e não aparece para novos lançamentos.`,
        [{ text: "Entendi" }],
      );
      return;
    }

    if (totalReferencias > 0) {
      Alert.alert(
        "Categoria com lançamentos",
        `A categoria "${cat.nome}" possui lançamentos vinculados. Por segurança, ela será apenas arquivada.\n\nOs lançamentos atuais continuarão nesta categoria e não serão movidos para "Outros".`,
        [
          { text: "Cancelar", style: "cancel" },
          {
            text: "Arquivar",
            onPress: async () => {
              if (categoriaEmOperacao.current !== null) return;
              categoriaEmOperacao.current = cat.id;
              setCategoriaOperandoId(cat.id);
              try {
                await executarOperacaoCategoriaSegura("delete_category", cat);
                if (catEditando?.id === cat.id) setCatEditando(null);
                await carregarDados();
              } catch (error) {
                await carregarDados();
                Alert.alert("Não foi possível concluir", mensagemErroOperacaoCategoria(error));
              } finally {
                categoriaEmOperacao.current = null;
                setCategoriaOperandoId(null);
              }
            },
          },
        ]
      );
    } else {
      Alert.alert("Apagar Categoria", `Tem certeza que deseja apagar "${cat.nome}"?`, [
        { text: "Cancelar", style: "cancel" },
        {
          text: "Apagar",
          style: "destructive",
          onPress: async () => {
            if (categoriaEmOperacao.current !== null) return;
            categoriaEmOperacao.current = cat.id;
            setCategoriaOperandoId(cat.id);
            try {
              await executarOperacaoCategoriaSegura("delete_category", cat);
              if (catEditando?.id === cat.id) setCatEditando(null);
              await carregarDados();
            } catch (error) {
              await carregarDados();
              Alert.alert("Não foi possível concluir", mensagemErroOperacaoCategoria(error));
            } finally {
              categoriaEmOperacao.current = null;
              setCategoriaOperandoId(null);
            }
          },
        },
      ]);
    }
  };

  // --- Ações de Conta ---
  const salvarConta = async () => {
    if (nomeConta.trim() === "") return Alert.alert("Aviso", "Dá um nome à conta.");
    // Verificar limite de contas do plano
    if (!verificarLimite("contas", contasAtivas.length)) return;
    setLoadingConta(true);
    const saldoNum = valorDaEntradaMoeda(saldoInicialConta);
    if (!Number.isFinite(saldoNum) || saldoNum < 0) {
      setLoadingConta(false);
      return Alert.alert("Aviso", "Saldo inicial inválido.");
    }
    if (!IS_LOCAL_DEMO && !contaCompartilhada) {
      try {
        const resultado = await salvarCriacaoFinanceira("create_account", {
          name: nomeConta.trim(),
          initial_balance: saldoNum,
          color: corNovaConta,
        });
        setLoadingConta(false);
        if (resultado.state === "rejected") {
          const avisoTeto = mensagemTetoSeguranca(resultado.errorCode);
          if (avisoTeto) return Alert.alert(TITULO_TETO_SEGURANCA, avisoTeto);
          const mensagemLimite = mensagemErroLimitePlano(resultado.errorCode, "contas", plano);
          if (mensagemLimite) return mostrarModalLimite(mensagemLimite, plano === "free" ? "smart" : "premium");
          return Alert.alert("Não foi possível salvar", "A conta foi recusada pelo servidor. Revise os dados e tente novamente.");
        }
        if (resultado.state === "uncertain") {
          return Alert.alert("Sessão alterada", "Não foi possível confirmar a conta. Entre novamente e confira seus dados antes de reenviar.");
        }
        setNomeConta("");
        setSaldoInicialConta("");
        setContaCompartilhada(false);
        setCorNovaConta(PALETA_CORES[6]);
        setModalContaVisivel(false);
        const avisoEspacoConta = await levarCriacaoParaEspaco("conta", resultado, espaco);
        if (avisoEspacoConta) showToast(avisoEspacoConta, "info");
        else if (resultado.state === "queued") showToast(OFFLINE_SAVED_MESSAGE, "info");
        else void carregarDados();
        return;
      } catch {
        setLoadingConta(false);
        return Alert.alert("Não foi possível salvar", "A conta não pôde ser salva no dispositivo. Tente novamente.");
      }
    }
    if (!IS_LOCAL_DEMO && contaCompartilhada && await dispositivoSemConexao()) {
      setLoadingConta(false);
      return Alert.alert(
        "Conexão necessária",
        "Contas compartilhadas ainda não podem ser salvas offline. Reconecte e tente novamente.",
      );
    }
    // Conta de empresa não é compartilhada com o parceiro (regra do banco).
    const base = { nome: nomeConta, saldo_inicial: saldoNum, user_id: session.user.id, compartilhado: contaCompartilhada && espaco.empresaId === null, ...campoDoEspaco(espaco) };
    let res = await supabase.from("contas").insert([{ ...base, cor: corNovaConta }]);
    if (res.error && !mensagemErroLimitePlano(res.error, "contas", plano) && !mensagemTetoSeguranca(res.error)) {
      res = await supabase.from("contas").insert([base]);
    }
    setLoadingConta(false);
    if (res.error) {
      const avisoTeto = mensagemTetoSeguranca(res.error);
      if (avisoTeto) return Alert.alert(TITULO_TETO_SEGURANCA, avisoTeto);
      const mensagemLimite = mensagemErroLimitePlano(res.error, "contas", plano);
      if (mensagemLimite) return mostrarModalLimite(mensagemLimite, plano === "free" ? "smart" : "premium");
      return Alert.alert("Não foi possível salvar", "A conta não pôde ser salva. Verifique sua conexão e tente novamente.");
    }
    setNomeConta("");
    setSaldoInicialConta("");
    setContaCompartilhada(false);
    setCorNovaConta(PALETA_CORES[6]);
    setModalContaVisivel(false);
    carregarDados();
  };

  const abrirEditarConta = (conta: Conta) => {
    setModalContasHomeVisivel(false);
    setContaEditando(conta);
    setNomeEditConta(conta.nome);
    setSaldoEditConta(formatarEntradaMoeda(String(Math.round(Number(conta.saldo_inicial) * 100))));
    setCompartilhadoEditConta(conta.compartilhado);
    setCorEditConta(conta.cor && PALETA_CORES.includes(conta.cor) ? conta.cor : PALETA_CORES[6]);
    setEditandoSaldoConta(false);
    setModalEditarContaVisivel(true);
  };

  const salvarEdicaoConta = async () => {
    if (!contaEditando || nomeEditConta.trim() === "") return Alert.alert("Aviso", "Nome inválido.");
    const base: any = { nome: nomeEditConta, compartilhado: compartilhadoEditConta };
    let saldoNumEditado: number | null = null;
    if (editandoSaldoConta) {
      const saldoNum = valorDaEntradaMoeda(saldoEditConta);
      if (isNaN(saldoNum)) return Alert.alert("Aviso", "Saldo inválido.");
      base.saldo_inicial = saldoNum;
      saldoNumEditado = saldoNum;
    }

    if (!IS_LOCAL_DEMO) {
      const contaDoUsuarioAtual = contaEditando.user_id === session.user.id;
      const compartilhamentoAlterado = compartilhadoEditConta !== contaEditando.compartilhado;
      if (contaDoUsuarioAtual && !compartilhamentoAlterado) {
        const changes: Record<string, unknown> = {};
        if (nomeEditConta.trim() !== contaEditando.nome) changes.name = nomeEditConta.trim();
        if (corEditConta !== contaEditando.cor) changes.color = corEditConta;
        if (saldoNumEditado !== null && saldoNumEditado !== Number(contaEditando.saldo_inicial)) {
          changes.initial_balance = saldoNumEditado;
        }
        if (Object.keys(changes).length === 0) {
          setModalEditarContaVisivel(false);
          setContaEditando(null);
          setEditandoSaldoConta(false);
          return;
        }
        try {
          const resultado = await salvarEdicaoFinanceira(
            "update_account",
            contaEditando.id,
            Number(contaEditando.version),
            changes,
          );
          if (resultado.state === "rejected") {
            return Alert.alert("Não foi possível salvar", mensagemFalhaEdicaoOffline(resultado.errorCode));
          }
          if (resultado.state === "uncertain") {
            return Alert.alert("Sessão alterada", "Não foi possível confirmar a edição. Entre novamente e confira os dados antes de reenviar.");
          }
          setContaConfirmarArquivo(null);
          setModalEditarContaVisivel(false);
          setContaEditando(null);
          setEditandoSaldoConta(false);
          if (resultado.state === "queued") showToast(OFFLINE_EDIT_SAVED_MESSAGE, "info");
          else void carregarDados();
          return;
        } catch {
          return Alert.alert("Não foi possível salvar", "A edição não pôde ser protegida neste dispositivo. Tente novamente.");
        }
      }

      if (await dispositivoSemConexao()) {
        return Alert.alert(
          "Conexão necessária",
          compartilhamentoAlterado
            ? "Alterar o compartilhamento da conta exige conexão para revalidar as permissões."
            : "Esta conta compartilhada pertence a outro usuário e só pode ser editada com conexão.",
        );
      }
    }
    let res = await supabase.from("contas").update({ ...base, cor: corEditConta }).eq("id", contaEditando.id);
    if (res.error) {
      // coluna "cor" pode não existir — tentar sem ela
      res = await supabase.from("contas").update(base).eq("id", contaEditando.id);
    }
    if (res.error) return Alert.alert("Erro", `Falha ao atualizar conta: ${res.error.message}`);
    setContaConfirmarArquivo(null);
    setModalEditarContaVisivel(false);
    setContaEditando(null);
    setEditandoSaldoConta(false);
    carregarDados();
  };

  const desarquivarConta = async (conta: Conta) => {
    const { error } = await supabase.from("contas").update({ arquivado: false }).eq("id", conta.id);
    if (error) return Alert.alert("Erro", `Falha ao desarquivar: ${error.message}`);
    setModalEditarContaVisivel(false);
    carregarDados();
  };

  const executarArquivar = async (conta: Conta) => {
    const { error } = await supabase.from("contas").update({ arquivado: true }).eq("id", conta.id);
    if (error) {
      return Alert.alert(
        "Coluna ausente",
        "Para arquivar contas, adicione a coluna 'arquivado' (boolean, default false) na tabela 'contas' no Supabase."
      );
    }
    setContaConfirmarArquivo(null);
    setModalEditarContaVisivel(false);
    carregarDados();
  };

  const arquivarConta = (conta: Conta) => {
    const saldoAtual = calcularSaldoConta(conta);
    const temLancamentos = contaPossuiLancamentos(conta.id);
    setModalEditarContaVisivel(false);
    setContaConfirmarArquivo({ conta, saldoAtual, temLancamentos });
  };

  const excluirContaSemLancamentos = async (conta: Conta) => {
    if (contaPossuiLancamentos(conta.id)) {
      setContaConfirmarArquivo(null);
      return Alert.alert(
        "Conta com lançamentos",
        "Esta conta recebeu um lançamento enquanto a confirmação estava aberta. Para preservar o histórico, ela não pode mais ser excluída.",
      );
    }
    const { error } = await supabase.from("contas").delete().eq("id", conta.id);
    if (error) return Alert.alert("Erro", `Falha ao excluir: ${error.message}`);
    setContaConfirmarArquivo(null);
    setModalEditarContaVisivel(false);
    carregarDados();
  };

  // --- Transação ---

  const formatarDataBR = (data: Date) => {
    const d = String(data.getDate()).padStart(2, "0");
    const m = String(data.getMonth() + 1).padStart(2, "0");
    return `${d}/${m}/${data.getFullYear()}`;
  };

  const salvarTransacao = async () => {
    if (loadingTrans) return;
    if (descTransacao.trim() === "" || valorTransacao.trim() === "")
      return Alert.alert("Aviso", "Preenche a descrição e o valor.");
    // Verificar limite de lançamentos do mês
    const mesStr = `${dataSelecionada.getFullYear()}-${String(dataSelecionada.getMonth() + 1).padStart(2, "0")}`;
    const lancsMes = transacoes.filter((t) =>
      t.transacao_pai_id == null
      && (t.data_vencimento || "").startsWith(mesStr)
    ).length;
    if (!verificarLimite("lancamentosMes", lancsMes)) return;
    const valorNum = valorDaEntradaMoeda(valorTransacao);
    if (isNaN(valorNum) || valorNum <= 0) return Alert.alert("Aviso", "O valor deve ser maior que zero.");

    let totalRepeticoes = 1;
    let valorFinal = valorNum;

    if (frequencia === "parcelada") {
      totalRepeticoes = parseInt(numParcelas);
      if (isNaN(totalRepeticoes) || totalRepeticoes < 2) return Alert.alert("Aviso", "Número de parcelas inválido.");
      valorFinal = modoValorParcelado === "total"
        ? Number((valorNum / totalRepeticoes).toFixed(2))
        : valorNum;
    } else if (frequencia === "fixa") {
      totalRepeticoes = frequenciaFixa === "semanal" ? 260 : frequenciaFixa === "anual" ? 5 : 60;
    }

    const statusBd = foiPago ? "paga" : "pendente";
    const dataBaseSql = `${dataSelecionada.getFullYear()}-${String(dataSelecionada.getMonth() + 1).padStart(2, "0")}-${String(dataSelecionada.getDate()).padStart(2, "0")}`;

    if (!IS_LOCAL_DEMO && tipoTransacao !== "transferencia") {
      if (!catSelecionadaId || !contaSelecionadaId) return Alert.alert("Aviso", "Seleciona a conta e categoria.");
      const frequency = frequencia === "fixa" ? frequenciaFixa : frequencia;
      const totalValue = frequencia === "parcelada" && modoValorParcelado === "parcela"
        ? Number((valorNum * totalRepeticoes).toFixed(2))
        : valorNum;
      const payload: Record<string, unknown> = {
        type: tipoTransacao,
        value: totalValue,
        description: descTransacao.trim(),
        status: statusBd,
        scheduled_date: dataBaseSql,
        account_id: contaSelecionadaId,
        category_id: catSelecionadaId,
        frequency,
      };
      if (foiPago) payload.realization_date = dataBaseSql;
      if (frequencia === "parcelada") {
        payload.installments = totalRepeticoes;
        if (frequenciaParcelada !== "mensal") payload.installment_frequency = frequenciaParcelada;
      } else if (frequencia === "fixa") {
        payload.recurrence_count = totalRepeticoes;
      }

      const marcarIncerto = incertoNovo && !foiPago && frequencia === "unica";
      setLoadingTrans(true);
      try {
        const resultado = await salvarCriacaoFinanceira("create_transaction", payload);
        setLoadingTrans(false);
        if (resultado.state === "rejected") {
          const avisoTeto = mensagemTetoSeguranca(resultado.errorCode);
          if (avisoTeto) return Alert.alert(TITULO_TETO_SEGURANCA, avisoTeto);
          return Alert.alert("Não foi possível salvar", "O lançamento foi recusado pelo servidor. Revise os dados e tente novamente.");
        }
        if (resultado.state === "uncertain") {
          return Alert.alert("Sessão alterada", "Não foi possível confirmar o lançamento. Entre novamente e confira seus dados antes de reenviar.");
        }
        setDescTransacao(""); setValorTransacao(""); setCatSelecionadaId(null);
        setContaSelecionadaId(null); setContaDestinoId(null); setCaixinhaDestinoId(null); setFrequencia("unica");
        setNumParcelas("2"); setModoValorParcelado("parcela"); setFrequenciaFixa("mensal"); setFrequenciaParcelada("mensal"); setDataSelecionada(new Date()); setFoiPago(true);
        setIncertoNovo(false);
        const contatoEscolhido = contatoNovo;
        setContatoNovo(null);
        setModalTransVisivel(false);
        // A marcação de incerto vai depois da criação, no lançamento criado.
        if (marcarIncerto) {
          const idCriado = resultado.state === "synced" ? idDoLancamentoCriado(resultado.result) : null;
          const { error: erroIncerto } = idCriado
            ? await supabase.from("transacoes").update({ incerta: true }).eq("id", idCriado)
            : { error: true };
          if (erroIncerto) showToast("Lançamento salvo, mas não foi possível marcá-lo como incerto. Edite o lançamento para marcar.", "info");
        }
        // Cliente ou fornecedor (empresa): em todos os lançamentos criados.
        if (contatoEscolhido !== null) {
          const ids = resultado.state === "synced" ? idsDosLancamentosCriados(resultado.result) : [];
          const { error: erroContato } = ids.length
            ? await supabase.from("transacoes").update({ contato_id: contatoEscolhido }).in("id", ids)
            : { error: true };
          if (erroContato) showToast("Lançamento salvo, mas sem o cliente ou fornecedor. Edite o lançamento para escolher.", "info");
        }
        if (resultado.state === "queued") showToast(OFFLINE_SAVED_MESSAGE, "info");
        else void carregarDados();
        return;
      } catch {
        setLoadingTrans(false);
        return Alert.alert("Não foi possível salvar", "O lançamento não pôde ser salvo no dispositivo. Tente novamente.");
      }
    }

    if (!IS_LOCAL_DEMO && tipoTransacao === "transferencia" && !caixinhaDestinoId) {
      if (!contaSelecionadaId || !contaDestinoId) return Alert.alert("Aviso", "Seleciona a origem e destino.");
      if (contaSelecionadaId === contaDestinoId) return Alert.alert("Aviso", "As contas não podem ser iguais.");
      const frequency = frequencia === "fixa" ? frequenciaFixa : frequencia;
      const totalValue = frequencia === "parcelada" && modoValorParcelado === "parcela"
        ? Number((valorNum * totalRepeticoes).toFixed(2))
        : valorNum;
      const payload: Record<string, unknown> = {
        account_id: contaSelecionadaId,
        destination_account_id: contaDestinoId,
        value: totalValue,
        description: descTransacao.trim(),
        status: statusBd,
        scheduled_date: dataBaseSql,
        frequency,
      };
      if (foiPago) payload.realization_date = dataBaseSql;
      if (frequencia === "parcelada") {
        payload.installments = totalRepeticoes;
        if (frequenciaParcelada !== "mensal") payload.installment_frequency = frequenciaParcelada;
      } else if (frequencia === "fixa") {
        payload.recurrence_count = totalRepeticoes;
      }

      setLoadingTrans(true);
      try {
        const resultado = await salvarCriacaoFinanceira("transfer_between_accounts", payload);
        setLoadingTrans(false);
        if (resultado.state === "rejected") {
          return Alert.alert("Não foi possível salvar", "A transferência foi recusada pelo servidor. Revise os dados e tente novamente.");
        }
        if (resultado.state === "uncertain") {
          return Alert.alert("Sessão alterada", "Não foi possível confirmar a transferência. Entre novamente e confira seus dados antes de reenviar.");
        }
        setDescTransacao(""); setValorTransacao(""); setCatSelecionadaId(null);
        setContaSelecionadaId(null); setContaDestinoId(null); setCaixinhaDestinoId(null); setFrequencia("unica");
        setNumParcelas("2"); setModoValorParcelado("parcela"); setFrequenciaFixa("mensal"); setFrequenciaParcelada("mensal"); setDataSelecionada(new Date()); setFoiPago(true);
        setModalTransVisivel(false);
        if (resultado.state === "queued") showToast(OFFLINE_SAVED_MESSAGE, "info");
        else void carregarDados();
        return;
      } catch {
        setLoadingTrans(false);
        return Alert.alert("Não foi possível salvar", "A transferência não pôde ser salva no dispositivo. Tente novamente.");
      }
    }

    if (!IS_LOCAL_DEMO && tipoTransacao === "transferencia" && caixinhaDestinoId) {
      if (!contaSelecionadaId) return Alert.alert("Aviso", "Seleciona a conta de origem.");
      const caixa = caixinhas.find((item) => item.id === caixinhaDestinoId);
      if (!caixa) return Alert.alert("Aviso", "Objetivo não encontrado.");

      // A RPC de `move_goal` preserva de forma atômica a transação e o saldo do
      // objetivo para movimentos realizados. Séries fixas inteiramente pendentes
      // também têm equivalência exata; os demais formatos continuam online-only.
      const movimentoUnicoRealizado = frequencia === "unica" && foiPago;
      const serieFixaPendente = frequencia === "fixa" && !foiPago;
      if (movimentoUnicoRealizado || serieFixaPendente) {
        const payload: Record<string, unknown> = {
          operation: "guardar",
          goal_id: caixinhaDestinoId,
          account_id: contaSelecionadaId,
          value: valorFinal,
          description: descTransacao.trim(),
          frequency: movimentoUnicoRealizado ? "unica" : frequenciaFixa,
        };
        if (movimentoUnicoRealizado) {
          payload.realization_date = dataBaseSql;
        } else {
          payload.scheduled_date = dataBaseSql;
          payload.recurrence_count = totalRepeticoes;
        }

        setLoadingTrans(true);
        try {
          const resultado = await salvarCriacaoFinanceira("move_goal", payload);
          setLoadingTrans(false);
          if (resultado.state === "rejected") {
            return Alert.alert("Não foi possível salvar", "A movimentação do objetivo foi recusada pelo servidor. Revise os dados e tente novamente.");
          }
          if (resultado.state === "uncertain") {
            return Alert.alert("Sessão alterada", "Não foi possível confirmar a movimentação. Entre novamente e confira seus dados antes de reenviar.");
          }
          setDescTransacao(""); setValorTransacao(""); setCatSelecionadaId(null);
          setContaSelecionadaId(null); setContaDestinoId(null); setCaixinhaDestinoId(null); setFrequencia("unica");
          setNumParcelas("2"); setModoValorParcelado("parcela"); setFrequenciaFixa("mensal"); setFrequenciaParcelada("mensal"); setDataSelecionada(new Date()); setFoiPago(true);
          setModalTransVisivel(false);
          if (resultado.state === "queued") showToast(OFFLINE_SAVED_MESSAGE, "info");
          else void carregarDados();
          return;
        } catch {
          setLoadingTrans(false);
          return Alert.alert("Não foi possível salvar", "A movimentação não pôde ser salva no dispositivo. Tente novamente.");
        }
      }

      if (await dispositivoSemConexao()) {
        return Alert.alert(
          "Conexão necessária",
          frequencia === "parcelada"
            ? "Movimentações parceladas de objetivos ainda precisam de conexão. Reconecte e tente novamente."
            : frequencia === "unica"
              ? "Movimentações únicas de objetivo agendadas como pendentes ainda precisam de conexão."
              : "Este agendamento mistura uma realização imediata com ocorrências futuras e ainda precisa de conexão.",
        );
      }
    }
    const novasTransacoes: any[] = [];
    const serieId = frequencia === "unica"
      ? null
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const comIdentificadorDaSerie = (descricao: string) =>
      serieId ? adicionarIdSerie(descricao, serieId) : descricao;

    for (let i = 0; i < totalRepeticoes; i++) {
      const dataIteracao = frequencia === "fixa"
        ? adicionarRecorrencia(dataSelecionada, i, frequenciaFixa)
        : adicionarRecorrencia(dataSelecionada, i, frequencia === "parcelada" ? frequenciaParcelada : "mensal");
      const dataFormatadaSql = `${dataIteracao.getFullYear()}-${String(dataIteracao.getMonth() + 1).padStart(2, "0")}-${String(dataIteracao.getDate()).padStart(2, "0")}`;
      let descFinal = descTransacao;
      if (frequencia === "parcelada") descFinal = `${descTransacao} (${i + 1}/${totalRepeticoes})`;
      if (frequencia === "fixa") descFinal = `${descTransacao} ${sufixoRecorrencia(frequenciaFixa)}`;
      // Parcelas/recorrências futuras (i > 0) sempre ficam pendentes
      const statusFinal = (frequencia !== "unica" && i > 0) ? "pendente" : statusBd;

      if (tipoTransacao === "transferencia") {
        if (!contaSelecionadaId || (!contaDestinoId && !caixinhaDestinoId)) return Alert.alert("Aviso", "Seleciona a origem e destino.");
        if (caixinhaDestinoId) {
          const caixa = caixinhas.find(c => c.id === caixinhaDestinoId);
          if (!caixa) return Alert.alert("Aviso", "Objetivo não encontrado.");
          // A primeira ocorrência que o usuário informou como realizada nasce
          // pendente e é concluída logo após pela RPC atômica. Assim jamais há
          // uma transação paga sem o ajuste correspondente do objetivo.
          const statusPersistido = statusFinal === "paga" ? "pendente" : statusFinal;
          novasTransacoes.push({
            tipo: "despesa",
            valor: valorFinal,
            data_vencimento: dataFormatadaSql,
            data_realizacao: null,
            status: statusPersistido,
            descricao: comIdentificadorDaSerie(
              descricaoTransferenciaObjetivo(descFinal, caixa.nome, caixa.id, "guardar"),
            ),
            categoria_id: null,
            conta_id: contaSelecionadaId,
            user_id: session.user.id,
          });
        } else {
          if (contaSelecionadaId === contaDestinoId) return Alert.alert("Aviso", "As contas não podem ser iguais.");
          novasTransacoes.push({ tipo: "despesa", valor: valorFinal, data_vencimento: dataFormatadaSql, data_realizacao: statusFinal === "paga" ? dataFormatadaSql : null, status: statusFinal, descricao: comIdentificadorDaSerie(descricaoTransferencia(descFinal, contaDestinoId!)), categoria_id: null, conta_id: contaSelecionadaId, user_id: session.user.id });
        }
      } else {
        if (!catSelecionadaId || !contaSelecionadaId) return Alert.alert("Aviso", "Seleciona a conta e categoria.");
        novasTransacoes.push({ tipo: tipoTransacao, valor: valorFinal, data_vencimento: dataFormatadaSql, data_realizacao: statusFinal === "paga" ? dataFormatadaSql : null, status: statusFinal, descricao: comIdentificadorDaSerie(descFinal), categoria_id: catSelecionadaId, conta_id: contaSelecionadaId, user_id: session.user.id });
      }
    }

    setLoadingTrans(true);
    const respostaInsercao = await supabase
      .from("transacoes")
      .insert(novasTransacoes)
      .select("id, status, valor, data_vencimento, descricao");
    const { data: transacoesCriadas, error } = respostaInsercao;
    // Nunca repita automaticamente este INSERT em lote: uma falha de rede pode
    // acontecer depois do commit e antes da resposta chegar ao aparelho. Nesse
    // caso, reenviar o mesmo lote criaria uma segunda série. A tela recarrega os
    // dados e orienta a conferência do Histórico antes de uma nova tentativa.
    const resultadoDaInsercaoEhInconclusivo = Boolean(
      error &&
      (
        respostaInsercao.status === 0 ||
        respostaInsercao.status === 408 ||
        respostaInsercao.status === 429 ||
        respostaInsercao.status >= 500 ||
        error.code === "PGRST000"
      )
    );
    const sessaoFoiRejeitada = Boolean(
      error &&
      (respostaInsercao.status === 401 || error.code === "PGRST301")
    );
    let avisoConclusaoObjetivo: string | null = null;
    if (!error && caixinhaDestinoId && statusBd === "paga") {
      const primeiraCriada = Array.isArray(transacoesCriadas)
        ? [...transacoesCriadas].sort((a, b) =>
            String(a.data_vencimento).localeCompare(String(b.data_vencimento)) || Number(a.id) - Number(b.id)
          )[0]
        : null;
      if (!primeiraCriada?.id || !session?.user?.id) {
        avisoConclusaoObjetivo = "Os agendamentos foram criados como pendentes, mas a primeira movimentação não pôde ser confirmada agora.";
      } else {
        const assinatura = [
          primeiraCriada.id,
          Number(primeiraCriada.valor).toFixed(2),
          primeiraCriada.data_vencimento,
          primeiraCriada.descricao,
        ].join(":");
        let requestId = conclusaoMovimentoObjetivoRequestIdsRef.current.get(assinatura);
        if (!requestId) {
          requestId = randomUuidCompat();
          conclusaoMovimentoObjetivoRequestIdsRef.current.set(assinatura, requestId);
        }
        const { data: resultadoConclusao, error: erroConclusao } = await supabase.rpc(
          "execute_manual_financial_action",
          {
            p_action_type: "complete_transaction",
            p_payload: {
              transaction_id: primeiraCriada.id,
              expected_value: Number(primeiraCriada.valor),
              realized_value: Number(primeiraCriada.valor),
              realization_date: primeiraCriada.data_vencimento,
            },
            p_idempotency_key: requestId,
            p_expected_user_id: session.user.id,
            p_client_created_at: new Date().toISOString(),
          },
        );
        if (erroConclusao || !resultadoConclusao || typeof resultadoConclusao !== "object" || resultadoConclusao.ok !== true) {
          avisoConclusaoObjetivo = "Os agendamentos foram criados como pendentes, mas a primeira movimentação não pôde ser confirmada agora.";
        } else {
          conclusaoMovimentoObjetivoRequestIdsRef.current.delete(assinatura);
        }
      }
    }
    setLoadingTrans(false);
    if (error) {
      if (__DEV__) {
        console.error("Falha ao salvar transação", {
          code: error.code,
          status: respostaInsercao.status,
          details: error.details,
        });
      }
      void carregarDados();
      if (resultadoDaInsercaoEhInconclusivo) {
        return Alert.alert(
          "Não foi possível confirmar",
          "A conexão foi interrompida durante o salvamento. Confira o Histórico antes de tentar novamente para não duplicar os agendamentos.",
        );
      }
      if (sessaoFoiRejeitada) {
        return Alert.alert(
          "Sessão expirada",
          "Entre novamente antes de criar os agendamentos. Nenhum reenvio automático foi feito.",
        );
      }
      const avisoTeto = mensagemTetoSeguranca(error);
      if (avisoTeto) return Alert.alert(TITULO_TETO_SEGURANCA, avisoTeto);
      return Alert.alert(
        "Não foi possível salvar",
        "Nenhum lançamento foi criado. Confira sua conexão e tente novamente.",
      );
    }

    setDescTransacao(""); setValorTransacao(""); setCatSelecionadaId(null);
    setContaSelecionadaId(null); setContaDestinoId(null); setCaixinhaDestinoId(null); setFrequencia("unica");
    setNumParcelas("2"); setModoValorParcelado("parcela"); setFrequenciaFixa("mensal"); setFrequenciaParcelada("mensal"); setDataSelecionada(new Date()); setFoiPago(true);
    setModalTransVisivel(false);
    carregarDados();
    if (avisoConclusaoObjetivo) {
      Alert.alert("Agendamentos criados", avisoConclusaoObjetivo);
    }
  };

  const nomeUsuario = session?.user?.user_metadata?.nome_usuario || session?.user?.email?.split("@")[0] || "Usuário";
  const resumoContasHome = contasAtivas.length === 0
    ? "Nenhuma conta ativa"
    : escopoHomeEhTodas
      ? "Todas as contas"
      : contasEscopoHome.length === 1
        ? contasEscopoHome[0].nome
        : `${contasEscopoHome.length} contas selecionadas`;

  const abrirSeletorContasHome = () => {
    setContasHomeRascunhoIds(contasEscopoHome.map(conta => conta.id));
    setModalContasHomeVisivel(true);
  };

  const alternarContaHomeRascunho = (contaId: number) => {
    setContasHomeRascunhoIds((idsAtuais) => {
      if (!idsAtuais.includes(contaId)) return [...idsAtuais, contaId];
      return idsAtuais.filter(id => id !== contaId);
    });
  };

  const aplicarContasHome = () => {
    const idsValidos = contasHomeRascunhoIdsValidos;
    if (contasAtivas.length > 0 && idsValidos.length === 0) return;
    setContasSelecionadasHomeIds(idsValidos.length === contasAtivas.length ? null : idsValidos);
    setModalContasHomeVisivel(false);
  };

  const formatarValorPrivado = (valor: number) =>
    valoresVisiveis ? fmtReais(valor) : "R$ ••••••";

  const alternarVisibilidadeValores = () => {
    setValoresVisiveis((visiveisAgora) => {
      const proximoValor = !visiveisAgora;
      const userId = session?.user?.id;
      if (userId) {
        void AsyncStorage.setItem(
          `@finflow_valores_visiveis:${userId}`,
          String(proximoValor),
        ).catch((error) => console.warn("Não foi possível salvar a preferência de privacidade:", error));
      }
      return proximoValor;
    });
  };


  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: Cores.fundo }]}>
      <ScrollView
        style={styles.container}
        contentContainerStyle={{ paddingBottom: 110 }}
        showsVerticalScrollIndicator={false}
        refreshControl={(
          <RefreshControl
            refreshing={atualizandoTela}
            onRefresh={() => {
              setAtualizandoTela(true);
              void carregarDados().finally(() => setAtualizandoTela(false));
            }}
            tintColor={novoTema.action}
            colors={[novoTema.action]}
          />
        )}
      >
        <View style={[styles.homeHero, { backgroundColor: novoTema.header }]}>
          <OndasCabecalho />
          <View style={styles.homeHeroContent}>
          <View style={styles.homeHeroTop}>
            <View style={{ flex: 1 }}>
              <Text style={styles.homeHeroGreeting}>{saudacaoPorHora()}, {nomeUsuario}</Text>
              {session?.user?.id && <SeletorEspaco userId={session.user.id} isDark={isDark} />}
              <TouchableOpacity onPress={() => { setAnoTemp(mesAtual.getFullYear()); setMesTemp(mesAtual.getMonth()); setMostrarPickerMesAno(true); }} style={styles.homeMonthButton}>
                <Text style={styles.homeMonthText}>{nomeDoMes}</Text>
                <MaterialIcons name="keyboard-arrow-down" size={16} color="rgba(255,255,255,0.8)" />
              </TouchableOpacity>
            </View>
          </View>
          <Text style={styles.homeBalanceLabel}>Saldo geral</Text>
          <View style={styles.homeBalanceRow}>
            <Text style={styles.homeBalanceValue}>{formatarValorPrivado(saldoAtualGlobal)}</Text>
            <TouchableOpacity
              style={styles.homeBalanceVisibility}
              onPress={alternarVisibilidadeValores}
              accessibilityRole="button"
              accessibilityLabel={valoresVisiveis ? "Ocultar valores financeiros" : "Mostrar valores financeiros"}
            >
              <MaterialIcons name={valoresVisiveis ? "visibility" : "visibility-off"} size={20} color="#D6F8E8" />
            </TouchableOpacity>
          </View>
          <TouchableOpacity
            style={styles.homeHeroTrend}
            onPress={abrirSeletorContasHome}
            activeOpacity={0.78}
            accessibilityRole="button"
            accessibilityLabel={`Selecionar contas. ${resumoContasHome}`}
          >
            <MaterialIcons name="account-balance-wallet" size={14} color="#8FF0C2" />
            <Text style={styles.homeHeroTrendText}>{resumoContasHome}</Text>
            <MaterialIcons name="keyboard-arrow-down" size={15} color="#B8F4D7" />
          </TouchableOpacity>
          </View>
        </View>

        <View style={[styles.homeActions, { backgroundColor: novoTema.surface, borderColor: novoTema.border }]}>
          {[
            { label: "Transação", icon: "swap-horiz", color: novoTema.primary, action: () => { setIncertoNovo(false); setModalTransVisivel(true); } },
            { label: "Categorias", icon: "category", color: novoTema.link, action: () => setModalGerenciarCatVisivel(true) },
            { label: "Cartões", icon: "credit-card", color: novoTema.error, action: () => router.push("/(tabs)/cartoes" as any) },
            { label: "IA", icon: "auto-awesome", color: novoTema.accent, finn: true, action: () => router.push("/chat-ia") },
          ].map((item) => (
            <TouchableOpacity key={item.label} style={styles.homeActionItem} onPress={item.action}>
              <View style={[styles.homeActionIcon, { backgroundColor: `${item.color}1F` }]}>
                {item.finn ? (
                  <View style={styles.homeActionFinnPortrait}>
                    <Image
                      source={require("../../assets/images/finn-home-avatar.png")}
                      style={styles.homeActionFinnPortraitImage}
                      contentFit="contain"
                      accessibilityLabel="Finn, assistente do FinFlow"
                    />
                  </View>
                ) : (
                  <MaterialIcons name={item.icon as any} size={23} color={item.color} />
                )}
                {item.label === "Cartões" && temFaturaVencidaHome && <View style={styles.homeActionAlert} />}
              </View>
              <Text style={[styles.homeActionLabel, { color: novoTema.text }]}>{item.label}</Text>
            </TouchableOpacity>
          ))}
        </View>

        <View style={[styles.homeMonthCard, !isDark && FinFlowShadow, { backgroundColor: novoTema.surface, borderColor: novoTema.border }]}>
          <View style={styles.homeSectionTop}>
            <Text style={[styles.homeSectionTitle, { color: novoTema.text }]}>Visão do mês</Text>
            <TouchableOpacity
              style={[styles.homeCalendarIcon, { backgroundColor: `${novoTema.primary}1F`, borderColor: `${novoTema.primary}55` }]}
              onPress={() => {
                const hoje = new Date();
                const ultimoDia = new Date(mesAtual.getFullYear(), mesAtual.getMonth() + 1, 0).getDate();
                setDataAgenda(new Date(mesAtual.getFullYear(), mesAtual.getMonth(), Math.min(hoje.getDate(), ultimoDia)));
                setFiltroAgenda("todos");
                setSeletorPeriodoAgendaVisivel(false);
                setModalAgendaVisivel(true);
              }}
              accessibilityRole="button"
              accessibilityLabel="Abrir agenda por data"
            >
              <MaterialIcons name="calendar-month" size={19} color={novoTema.primary} />
            </TouchableOpacity>
          </View>
          {/* Entradas e Saídas mostram só o que já aconteceu no mês (como o
              Balanço, que é a diferença entre elas). O que ainda vai vencer
              aparece na explicação do Balanço e no saldo previsto. */}
          <View style={styles.homeMonthMetrics}>
            <View style={[styles.homeMetricColumn, { alignItems: "flex-start" }]}><Text style={[styles.homeMetricLabel, { color: novoTema.textMuted }]}>Entradas</Text><Text style={[styles.homeMetricValue, { color: (isDark ? "#24A873" : novoTema.success) }]} numberOfLines={1} adjustsFontSizeToFit>{formatarValorPrivado(entradasRealizadasDoMes)}</Text></View>
            <TouchableOpacity
              style={[styles.homeMetricColumn, styles.homeMetricInfoButton, { alignItems: "center" }]}
              onPress={() => setModalBalancoAtualVisivel(true)}
              accessibilityRole="button"
              accessibilityLabel="Entender o Balanço atual"
            >
              <View style={styles.homeMetricLabelRow}>
                <Text style={[styles.homeMetricLabel, { color: novoTema.textMuted }]}>Balanço atual</Text>
                <MaterialIcons name="info-outline" size={12} color={novoTema.textMuted} />
              </View>
              <Text style={[styles.homeMetricValue, { color: balancoMensal < 0 ? novoTema.error : novoTema.text }]} numberOfLines={1} adjustsFontSizeToFit>{formatarValorPrivado(balancoMensal)}</Text>
            </TouchableOpacity>
            <View style={[styles.homeMetricColumn, { alignItems: "flex-end" }]}><Text style={[styles.homeMetricLabel, { color: novoTema.textMuted }]}>Saídas</Text><Text style={[styles.homeMetricValue, { color: novoTema.error }]} numberOfLines={1} adjustsFontSizeToFit>{formatarValorPrivado(saidasRealizadasDoMes + cartaoDoMes)}</Text></View>
          </View>
          <View style={[styles.homeMonthTrack, { backgroundColor: novoTema.surfaceMuted }]}>
            <View style={{ flex: Math.max(entradasRealizadasDoMes, 1), backgroundColor: (isDark ? "#42C78B" : novoTema.success) }} />
            <View style={{ flex: Math.max(saidasRealizadasDoMes + cartaoDoMes, 1), backgroundColor: novoTema.error }} />
          </View>
          <Text style={{ color: saldoPrevistoFimDoMes < 0 ? (isDark ? "#F28B82" : novoTema.danger) : novoTema.textMuted, fontSize: 11, marginTop: 9 }}>
            Saldo previsto no fim do mês: {formatarValorPrivado(saldoPrevistoFimDoMes)}
          </Text>
        </View>

        {false && <>
        {/* HEADER com botão IA fixo */}
        <View style={styles.header}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.greeting, { color: "#FFF" }]}>
              {saudacaoPorHora()}, {nomeUsuario}!
            </Text>
            <Text style={[styles.subtitle, { color: "rgba(255,255,255,0.78)" }]}>
              Seu painel financeiro FinFlow
            </Text>
          </View>
          <TouchableOpacity
            style={[styles.iaBotaoFixo, !iaDisponivel && { opacity: 0.55 }]}
            onPress={() => {
              if (iaDisponivel) {
                router.push("/chat-ia");
              } else {
                setModalIaEmBreve(true);
              }
            }}
          >
            <MaterialIcons name="auto-awesome" size={18} color="#FFF" />
            <Text style={styles.iaBotaoTexto}>IA</Text>
          </TouchableOpacity>
        </View>

        {false && (
          <View style={{ flexDirection: "row", alignItems: "center", backgroundColor: "#F59E0B22", borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10, marginBottom: 12, borderWidth: 1, borderColor: "#F59E0B55" }}>
            <MaterialIcons name="wifi-off" size={16} color={novoTema.pending} style={{ marginRight: 8 }} />
            <Text style={{ color: (isDark ? "#B45309" : novoTema.warning), fontSize: 13, fontWeight: "600", flex: 1 }}>Sem conexão — exibindo os dados salvos neste dispositivo</Text>
          </View>
        )}

        <View style={styles.actionGrid}>
          <View style={styles.actionRow}>
            <TouchableOpacity style={[styles.actionButton, { backgroundColor: novoTema.surface, borderColor: novoTema.border }]} onPress={() => { setIncertoNovo(false); setModalTransVisivel(true); }}>
              <MaterialIcons name="swap-horiz" size={20} color={novoTema.primary} style={{ marginRight: 7 }} />
              <Text style={[styles.actionButtonText, { color: novoTema.text }]}>+ Transação</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.actionButton, { backgroundColor: novoTema.surface, borderColor: novoTema.border }]} onPress={() => setModalGerenciarCatVisivel(true)}>
              <MaterialIcons name="category" size={19} color={novoTema.link} style={{ marginRight: 7 }} />
              <Text style={[styles.actionButtonText, { color: novoTema.text }]}>Gerenciar Categorias</Text>
            </TouchableOpacity>
          </View>
          <TouchableOpacity style={[styles.actionButtonFull, { backgroundColor: novoTema.surface, borderColor: novoTema.border, position: "relative" }]} onPress={() => router.push("/(tabs)/cartoes" as any)}>
            <MaterialIcons name="credit-card" size={19} color={novoTema.error} style={{ marginRight: 7 }} />
            <Text style={[styles.actionButtonText, { color: novoTema.text }]}>Cartão de Crédito</Text>
            {temFaturaVencida && (
              <View style={styles.faturaVencidaBadge}>
                <Text style={styles.faturaVencidaBadgeText}>!</Text>
              </View>
            )}
          </TouchableOpacity>
        </View>

        {/* CARTÃO DE FLUXO DE CAIXA */}
        <View style={[styles.balanceCard, { backgroundColor: isDark ? "#1A1A1A" : Cores.cardFundo, borderWidth: isDark ? 0 : 1, borderColor: isDark ? "transparent" : Cores.borda, shadowColor: isDark ? "transparent" : "#6B6258", shadowOffset: { width: 0, height: 2 }, shadowOpacity: isDark ? 0 : 0.04, shadowRadius: 8, elevation: isDark ? 0 : 1 }]}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 20 }}>
            <TouchableOpacity onPress={() => alterarMes(-1)} style={styles.mesBotao}>
              <MaterialIcons name="chevron-left" size={24} color={isDark ? "#FFF" : "#111827"} />
            </TouchableOpacity>

            {/* DATA CLICÁVEL */}
            <TouchableOpacity onPress={() => {
              setAnoTemp(mesAtual.getFullYear());
              setMesTemp(mesAtual.getMonth());
              setMostrarPickerMesAno(true);
            }}>
              <View style={{ flexDirection: "row", alignItems: "center" }}>
                <Text style={{ fontSize: 18, fontWeight: "bold", color: isDark ? "#FFF" : "#111827", textTransform: "capitalize" }}>
                  {nomeDoMes}
                </Text>
                <MaterialIcons name="arrow-drop-down" size={20} color={isDark ? "rgba(255,255,255,0.7)" : "#6B7280"} style={{ marginLeft: 4 }} />
              </View>
            </TouchableOpacity>

            <TouchableOpacity onPress={() => alterarMes(1)} style={styles.mesBotao}>
              <MaterialIcons name="chevron-right" size={24} color={isDark ? "#FFF" : "#111827"} />
            </TouchableOpacity>
          </View>

          <Text style={[styles.balanceTitle, { color: isDark ? "#999" : "#6B7280" }]}>Saldo Global (Na Conta)</Text>
          <Text style={[styles.balanceAmount, { color: isDark ? "#FFF" : "#111827" }]}>{fmtReais(saldoAtualGlobal)}</Text>

          <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 20, paddingTop: 15, borderTopWidth: 1, borderTopColor: isDark ? "#333" : "#E5E7EB" }}>
            <TouchableOpacity onPress={() => setModalResumoVisivel(true)}>
              <Text style={{ color: isDark ? "#999" : "#6B7280", fontSize: 12 }}>Entradas do Mês</Text>
              <Text style={{ color: "#10B981", fontWeight: "bold", fontSize: 16 }}>
                + {fmtReais(receitasDoMes)}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setModalResumoVisivel(true)}>
              <Text style={{ color: isDark ? "#999" : "#6B7280", fontSize: 12, textAlign: "right" }}>Saídas do Mês</Text>
              <Text style={{ color: (isDark ? "#EF4444" : novoTema.danger), fontWeight: "bold", fontSize: 16, textAlign: "right" }}>
                - {fmtReais(despesasDoMes)}
              </Text>
            </TouchableOpacity>
          </View>

          <View style={{ marginTop: 15, alignItems: "center", backgroundColor: isDark ? "rgba(255,255,255,0.05)" : "#F3F4F6", padding: 10, borderRadius: 8 }}>
            <Text style={{ color: isDark ? "#999" : "#6B7280", fontSize: 12 }}>Balanço do Mês</Text>
            <Text style={{ color: balancoMensal >= 0 ? "#10B981" : (isDark ? "#EF4444" : novoTema.danger), fontWeight: "bold", fontSize: 20 }}>
              {fmtReais(balancoMensal)}
            </Text>
            <Text style={{ color: saldoPrevistoFimDoMes < 0 ? (isDark ? "#F28B82" : "#C96A6A") : (isDark ? "#888" : "#7B8490"), fontSize: 11, marginTop: 3 }}>
              Saldo previsto no fim do mês: {fmtReais(saldoPrevistoFimDoMes)}
            </Text>
          </View>
        </View>

        </>}

        {/* GRÁFICOS DE PIZZA */}
        <View style={[styles.section, styles.distribuicaoSecao]}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 15 }}>
            <Text style={[styles.sectionTitle, { color: Cores.textoPrincipal }]}>
              Distribuição do Mês
            </Text>
            <View style={{ flexDirection: "row", backgroundColor: Cores.pillFundo, borderRadius: 8, padding: 3 }}>
              <TouchableOpacity
                onPress={() => setModoDistribuicao("concluidos")}
                style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, backgroundColor: modoDistribuicao === "concluidos" ? novoTema.success : "transparent" }}
              >
                <Text style={{ fontSize: 12, fontWeight: "600", color: modoDistribuicao === "concluidos" ? "#FFF" : Cores.textoSecundario }}>Concluídos</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => setModoDistribuicao("previstos")}
                style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, backgroundColor: modoDistribuicao === "previstos" ? (isDark ? "#444" : "#FFF") : "transparent" }}
              >
                <Text style={{ fontSize: 12, fontWeight: "600", color: modoDistribuicao === "previstos" ? Cores.textoPrincipal : Cores.textoSecundario }}>Previstos</Text>
              </TouchableOpacity>
            </View>
          </View>

          {/* Despesas por categoria */}
          <View style={[styles.graficoCard, !isDark && FinFlowShadow, { backgroundColor: Cores.cardFundo, borderColor: Cores.borda }]}>
            <View style={{ flexDirection: "row", alignItems: "center", marginBottom: 12 }}>
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: novoTema.danger, marginRight: 8 }} />
              <Text style={[styles.graficoTitulo, { color: Cores.textoPrincipal }]}>Despesas por Categoria</Text>
            </View>
            <BarChartCategorias
              dados={modoDistribuicao === "concluidos" ? dadosDespesasPorCatRealizadas : dadosDespesasPorCat}
              total={modoDistribuicao === "concluidos" ? totalDespesasPorCatRealizadas : totalDespesasPorCat}
              isDark={isDark}
              valoresVisiveis={valoresVisiveis}
              onSelecionar={abrirDetalheDespesa}
            />
            {(modoDistribuicao === "concluidos" ? totalDespesasPorCatRealizadas : totalDespesasPorCat) > 0 && (
              <Text style={{ color: novoTema.danger, fontWeight: "bold", textAlign: "center", marginTop: 8, fontSize: 13 }}>
                Total: {formatarValorPrivado(modoDistribuicao === "concluidos" ? totalDespesasPorCatRealizadas : totalDespesasPorCat)}
              </Text>
            )}
          </View>

          {/* Receitas por categoria */}
          <View style={[styles.graficoCard, !isDark && FinFlowShadow, { backgroundColor: Cores.cardFundo, borderColor: Cores.borda }]}>
            <View style={{ flexDirection: "row", alignItems: "center", marginBottom: 12 }}>
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: (isDark ? "#8AB17D" : novoTema.success), marginRight: 8 }} />
              <Text style={[styles.graficoTitulo, { color: Cores.textoPrincipal }]}>Receitas por Categoria</Text>
            </View>
            <BarChartCategorias
              dados={modoDistribuicao === "concluidos" ? dadosReceitasPorCatRealizadas : dadosReceitasPorCat}
              total={modoDistribuicao === "concluidos" ? totalReceitasPorCatRealizadas : totalReceitasPorCat}
              isDark={isDark}
              valoresVisiveis={valoresVisiveis}
              onSelecionar={abrirDetalheReceita}
            />
            {(modoDistribuicao === "concluidos" ? totalReceitasPorCatRealizadas : totalReceitasPorCat) > 0 && (
              <Text style={{ color: (isDark ? "#8AB17D" : novoTema.success), fontWeight: "bold", textAlign: "center", marginTop: 8, fontSize: 13 }}>
                Total: {formatarValorPrivado(modoDistribuicao === "concluidos" ? totalReceitasPorCatRealizadas : totalReceitasPorCat)}
              </Text>
            )}
          </View>
        </View>

      </ScrollView>

      {categoriaDetalhe && (
      <Modal animationType="fade" transparent visible onRequestClose={() => setCategoriaDetalhe(null)}>
        <View style={styles.modalOverlay}>
          <View style={styles.accountScopePageShell}>
          <View style={styles.accountScopeCenterStage}>
          <View style={[styles.accountScopePanel, { backgroundColor: Cores.cardFundo, borderColor: Cores.borda }]}>
            <View style={styles.accountScopeHeader}>
              <View style={[styles.accountScopeHeaderIcon, { backgroundColor: `${grupoDetalhe?.cor ?? novoTema.primary}26` }]}>
                <MaterialIcons name={(grupoDetalhe?.icone || "label") as any} size={22} color={grupoDetalhe?.cor ?? novoTema.primary} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={[styles.accountScopeTitle, { color: Cores.textoPrincipal }]} numberOfLines={1}>{grupoDetalhe?.nome ?? "Categoria"}</Text>
                <Text style={[styles.accountScopeSubtitle, { color: Cores.textoSecundario }]}>
                  {categoriaDetalhe.tipo === "despesa" ? "Despesas" : "Receitas"} de {NOMES_MESES_CATEGORIAS[mesAtual.getMonth()]} de {mesAtual.getFullYear()} · {detalheConcluidos ? "concluídos" : "previstos"}
                </Text>
              </View>
              <TouchableOpacity style={styles.notificationClose} onPress={() => setCategoriaDetalhe(null)} accessibilityLabel="Fechar">
                <MaterialIcons name="close" size={22} color={Cores.textoSecundario} />
              </TouchableOpacity>
            </View>

            {grupoDetalhe ? (
              <>
                <View style={[styles.categoriaDetalheResumo, { backgroundColor: Cores.pillFundo }]}>
                  <View>
                    <Text style={[styles.accountScopeSectionLabel, { color: Cores.textoSecundario, marginBottom: 2 }]}>TOTAL NO MÊS</Text>
                    <Text style={[styles.categoriaDetalheTotal, { color: categoriaDetalhe.tipo === "despesa" ? novoTema.danger : (isDark ? "#8AB17D" : novoTema.success) }]}>{formatarValorPrivado(grupoDetalhe.valor)}</Text>
                  </View>
                  <View style={{ alignItems: "flex-end" }}>
                    <Text style={[styles.categoriaDetalhePercentual, { color: Cores.textoPrincipal }]}>
                      {totalDoDetalhe > 0 ? ((grupoDetalhe.valor / totalDoDetalhe) * 100).toFixed(0) : "0"}%
                    </Text>
                    <Text style={[styles.categoriaDetalheMeta, { color: Cores.textoSecundario }]}>
                      {grupoDetalhe.itens.length} {grupoDetalhe.itens.length === 1 ? "lançamento" : "lançamentos"}
                    </Text>
                  </View>
                </View>
                <ScrollView style={styles.categoriaDetalheLista} showsVerticalScrollIndicator={false}>
                  {grupoDetalhe.itens.map((item) => {
                    const mesItem = Number(item.data.slice(5, 7)) - 1;
                    const atrasado = item.pendente && item.data !== "" && item.data < hojeIsoLocal();
                    const situacao = item.cartao
                      ? "Cartão de crédito · conta na fatura do mês"
                      : !item.pendente ? "Concluído" : atrasado ? "Atrasado" : "A vencer";
                    return (
                      <View key={item.chave} style={[styles.categoriaDetalheItem, { borderBottomColor: Cores.borda }]}>
                        <View style={[styles.categoriaDetalheData, { backgroundColor: Cores.pillFundo }]}>
                          <Text style={[styles.categoriaDetalheDia, { color: Cores.textoPrincipal }]}>{item.data.slice(8, 10) || "--"}</Text>
                          <Text style={[styles.categoriaDetalheMes, { color: Cores.textoSecundario }]}>{(NOMES_MESES_CATEGORIAS.at(mesItem) ?? "").slice(0, 3).toUpperCase()}</Text>
                        </View>
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text style={[styles.categoriaDetalheDescricao, { color: Cores.textoPrincipal }]} numberOfLines={2}>{item.descricao}</Text>
                          <Text style={[styles.categoriaDetalheMeta, { color: atrasado ? novoTema.danger : Cores.textoSecundario }]}>{situacao}</Text>
                        </View>
                        <Text style={[styles.categoriaDetalheValor, { color: categoriaDetalhe.tipo === "despesa" ? novoTema.danger : (isDark ? "#8AB17D" : novoTema.success) }]}>{formatarValorPrivado(item.valor)}</Text>
                      </View>
                    );
                  })}
                </ScrollView>
              </>
            ) : (
              <Text style={[styles.categoriaDetalheVazio, { color: Cores.textoSecundario }]}>
                Nada {detalheConcluidos ? "concluído" : "previsto"} nesta categoria no mês.
              </Text>
            )}
          </View>
          </View>
          </View>
        </View>
      </Modal>
      )}

      {modalContasHomeVisivel && (
      <Modal animationType="fade" transparent visible onRequestClose={() => setModalContasHomeVisivel(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.accountScopePageShell}>
          <View style={styles.accountScopeCenterStage}>
          <View style={[styles.accountScopePanel, { backgroundColor: Cores.cardFundo, borderColor: Cores.borda }]}>
            <View style={styles.accountScopeHeader}>
              <View style={[styles.accountScopeHeaderIcon, { backgroundColor: novoTema.primarySoft }]}>
                <MaterialIcons name="account-balance-wallet" size={24} color={novoTema.primary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.accountScopeTitle, { color: Cores.textoPrincipal }]}>Contas e visão inicial</Text>
                <Text style={[styles.accountScopeSubtitle, { color: Cores.textoSecundario }]}>Selecione, crie e gerencie suas contas em um só lugar.</Text>
              </View>
              <TouchableOpacity style={styles.notificationClose} onPress={() => setModalContasHomeVisivel(false)}>
                <MaterialIcons name="close" size={22} color={Cores.textoSecundario} />
              </TouchableOpacity>
            </View>

            <TouchableOpacity
              style={[styles.accountScopeCreate, { backgroundColor: novoTema.primary }]}
              onPress={() => {
                setModalContaVisivel(true);
              }}
              activeOpacity={0.8}
            >
              <MaterialIcons name="add" size={19} color="#FFF" />
              <Text style={styles.accountScopeCreateText}>Criar nova conta</Text>
            </TouchableOpacity>

            <Text style={[styles.accountScopeSectionLabel, { color: Cores.textoSecundario }]}>CONTAS EXIBIDAS NA TELA INICIAL</Text>

            <TouchableOpacity
              style={[styles.accountScopeOption, { backgroundColor: Cores.pillFundo, borderColor: novoTema.fieldBorder }]}
              onPress={() => setContasHomeRascunhoIds(contasAtivas.map(conta => conta.id))}
            >
              <View style={[styles.accountScopeCheck, {
                borderColor: todasContasHomeRascunhoSelecionadas ? novoTema.primary : novoTema.fieldBorder,
                backgroundColor: todasContasHomeRascunhoSelecionadas ? novoTema.primary : "transparent",
              }]}>
                {todasContasHomeRascunhoSelecionadas && <MaterialIcons name="check" size={16} color="#FFF" />}
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.accountScopeOptionTitle, { color: Cores.textoPrincipal }]}>Todas as contas</Text>
                <Text style={[styles.accountScopeOptionText, { color: Cores.textoSecundario }]}>Visão consolidada completa</Text>
              </View>
            </TouchableOpacity>

            <ScrollView style={styles.accountScopeList} showsVerticalScrollIndicator={false}>
              {contasAtivas.map((conta) => {
                const selecionada = contasHomeRascunhoIdsValidos.includes(conta.id);
                return (
                  <View
                    key={conta.id}
                    style={[styles.accountScopeManagedOption, !isDark && FinFlowShadow, { backgroundColor: isDark ? Cores.pillFundo : selecionada ? novoTema.primarySoft : novoTema.surface, borderColor: selecionada ? novoTema.primary : novoTema.fieldBorder }]}
                  >
                    <TouchableOpacity
                      style={styles.accountScopeSelectArea}
                      onPress={() => alternarContaHomeRascunho(conta.id)}
                      activeOpacity={0.76}
                    >
                      <View style={[styles.accountScopeCheck, {
                        borderColor: selecionada ? novoTema.primary : novoTema.fieldBorder,
                        backgroundColor: selecionada ? novoTema.primary : "transparent",
                      }]}>
                        {selecionada && <MaterialIcons name="check" size={16} color="#FFF" />}
                      </View>
                      <View style={[styles.accountScopeDot, { backgroundColor: conta.cor || novoTema.primary }]} />
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <View style={styles.accountScopeNameRow}>
                          <Text style={[styles.accountScopeOptionTitle, { color: Cores.textoPrincipal }]} numberOfLines={1}>{conta.nome}</Text>
                          {conta.compartilhado && <MaterialIcons name="people" size={13} color={novoTema.primary} />}
                        </View>
                        <Text style={[styles.accountScopeOptionText, { color: Cores.textoSecundario }]}>{formatarValorPrivado(calcularSaldoConta(conta))}</Text>
                      </View>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[styles.accountScopeManageButton, { borderColor: Cores.borda }]}
                      onPress={() => abrirEditarConta(conta)}
                      accessibilityLabel={`Editar conta ${conta.nome}`}
                    >
                      <MaterialIcons name="edit" size={17} color={Cores.textoSecundario} />
                    </TouchableOpacity>
                  </View>
                );
              })}

              {contasArquivadas.length > 0 && (
                <>
                  <TouchableOpacity
                    style={[styles.accountScopeArchivedToggle, { borderColor: Cores.borda }]}
                    onPress={() => setMostrarArquivadas(atual => !atual)}
                  >
                    <View style={[styles.accountScopeArchivedIcon, { backgroundColor: Cores.inputFundo }]}>
                      <MaterialIcons name="archive" size={17} color={Cores.textoSecundario} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.accountScopeOptionTitle, { color: Cores.textoPrincipal }]}>Contas arquivadas</Text>
                      <Text style={[styles.accountScopeOptionText, { color: Cores.textoSecundario }]}>{contasArquivadas.length} conta(s)</Text>
                    </View>
                    <MaterialIcons name={mostrarArquivadas ? "expand-less" : "expand-more"} size={22} color={Cores.textoSecundario} />
                  </TouchableOpacity>

                  {mostrarArquivadas && contasArquivadas.map((conta) => (
                    <TouchableOpacity
                      key={`arquivada-${conta.id}`}
                      style={[styles.accountScopeArchivedRow, { backgroundColor: Cores.pillFundo, borderColor: novoTema.fieldBorder }]}
                      onPress={() => abrirEditarConta(conta)}
                    >
                      <View style={[styles.accountScopeDot, { backgroundColor: conta.cor || novoTema.primary, opacity: 0.55 }]} />
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.accountScopeOptionTitle, { color: Cores.textoPrincipal }]}>{conta.nome}</Text>
                        <Text style={[styles.accountScopeOptionText, { color: Cores.textoSecundario }]}>Arquivada · toque para editar ou reativar</Text>
                      </View>
                      <MaterialIcons name="chevron-right" size={20} color={Cores.textoSecundario} />
                    </TouchableOpacity>
                  ))}
                </>
              )}
            </ScrollView>

            {!todasContasHomeRascunhoSelecionadas && (
              <Text style={[styles.accountScopeHint, { color: Cores.textoSecundario }]}>Compras de cartão ainda não têm uma conta vinculada e aparecem somente em “Todas as contas”.</Text>
            )}

            {contasAtivas.length > 0 && !podeAplicarContasHome && (
              <Text style={[styles.accountScopeEmptyWarning, { color: novoTema.danger }]}>Selecione ao menos uma conta para aplicar.</Text>
            )}

            <View style={styles.accountScopeActions}>
              <TouchableOpacity style={[styles.accountScopeCancel, { borderColor: Cores.borda }]} onPress={() => setModalContasHomeVisivel(false)}>
                <Text style={[styles.accountScopeCancelText, { color: Cores.textoSecundario }]}>Cancelar</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.accountScopeApply, { backgroundColor: novoTema.primary }, !podeAplicarContasHome && styles.accountScopeApplyDisabled]}
                onPress={aplicarContasHome}
                disabled={!podeAplicarContasHome}
              >
                <Text style={styles.accountScopeApplyText}>Aplicar seleção</Text>
              </TouchableOpacity>
            </View>
          </View>
          </View>
          </View>
        </View>
      </Modal>
      )}

      {modalBalancoAtualVisivel && (
      <Modal animationType="fade" transparent visible onRequestClose={() => setModalBalancoAtualVisivel(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.balanceExplanationPanel, { backgroundColor: Cores.cardFundo, borderColor: Cores.borda }]}>
            <ScrollView style={styles.balanceExplanationScroll} showsVerticalScrollIndicator={false}>
            <View style={[styles.balanceExplanationIcon, { backgroundColor: novoTema.primarySoft }]}>
              <MaterialIcons name="insights" size={28} color={novoTema.primary} />
            </View>
            <Text style={[styles.balanceExplanationTitle, { color: Cores.textoPrincipal }]}>O que é o Balanço atual?</Text>
            <Text style={[styles.balanceExplanationText, { color: Cores.textoSecundario }]}>
              {escopoHomeEhTodas
                ? "É quanto sobrou (ou faltou) no mês até agora: tudo o que você já recebeu, menos o que já pagou e as compras do cartão que caem na fatura deste mês."
                : "É quanto sobrou (ou faltou) no mês até agora: tudo o que você já recebeu menos tudo o que você já pagou."}
            </Text>
            <Text style={[styles.balanceExplanationScope, { color: Cores.textoSecundario }]}>
              {mesesEmPortugues[mesAtual.getMonth()]} {mesAtual.getFullYear()} · {resumoContasHome}
            </Text>

            {/* A conta feita com os números do mês, para o valor não parecer mágico. */}
            <View style={[styles.balanceExplanationMath, { backgroundColor: Cores.pillFundo, borderColor: novoTema.fieldBorder }]}>
              <View style={styles.balanceExplanationMathRow}>
                <Text style={[styles.balanceExplanationMathLabel, { color: Cores.textoPrincipal }]}>Já recebido</Text>
                <Text style={[styles.balanceExplanationMathValue, { color: (isDark ? "#24A873" : novoTema.success) }]}>+ {formatarValorPrivado(entradasRealizadasDoMes)}</Text>
              </View>
              <View style={styles.balanceExplanationMathRow}>
                <Text style={[styles.balanceExplanationMathLabel, { color: Cores.textoPrincipal }]}>Já pago</Text>
                <Text style={[styles.balanceExplanationMathValue, { color: novoTema.error }]}>− {formatarValorPrivado(saidasRealizadasDoMes)}</Text>
              </View>
              {cartaoDoMes > 0.004 && (
                <View style={styles.balanceExplanationMathRow}>
                  <Text style={[styles.balanceExplanationMathLabel, { color: Cores.textoPrincipal }]}>Cartão (fatura de {mesesEmPortugues[mesAtual.getMonth()].toLowerCase()})</Text>
                  <Text style={[styles.balanceExplanationMathValue, { color: novoTema.error }]}>− {formatarValorPrivado(cartaoDoMes)}</Text>
                </View>
              )}
              <View style={[styles.balanceExplanationMathDivider, { backgroundColor: Cores.borda }]} />
              <View style={styles.balanceExplanationMathRow}>
                <Text style={[styles.balanceExplanationMathTotalLabel, { color: Cores.textoPrincipal }]}>Balanço atual</Text>
                <Text style={[styles.balanceExplanationMathTotal, { color: balancoMensal < 0 ? novoTema.error : Cores.textoPrincipal }]}>{formatarValorPrivado(balancoMensal)}</Text>
              </View>
            </View>

            <Text style={[styles.balanceExplanationSection, { color: Cores.textoPrincipal }]}>Entradas, Saídas e o que ainda vai vencer</Text>
            <Text style={[styles.balanceExplanationSectionText, { color: Cores.textoSecundario }]}>
              Entradas e Saídas mostram só o que já aconteceu no mês, e o Balanço é a diferença entre elas. O que ainda está agendado entra quando for concluído.
              {receitasDoMes - entradasRealizadasDoMes > 0.004 || despesasDoMes - saidasRealizadasDoMes - cartaoDoMes > 0.004
                ? ` Ainda falta receber ${formatarValorPrivado(Math.max(0, receitasDoMes - entradasRealizadasDoMes))} e pagar ${formatarValorPrivado(Math.max(0, despesasDoMes - saidasRealizadasDoMes - cartaoDoMes))} neste mês.`
                : ""}
            </Text>

            <Text style={[styles.balanceExplanationSection, { color: Cores.textoPrincipal }]}>O que não entra no balanço</Text>
            <View style={[styles.balanceExplanationNote, { backgroundColor: Cores.pillFundo, borderColor: novoTema.fieldBorder }]}>
              <MaterialIcons name="savings" size={21} color={novoTema.primary} />
              <Text style={[styles.balanceExplanationNoteText, { color: Cores.textoPrincipal }]}>Guardar ou resgatar dinheiro de um objetivo: o dinheiro continua seu, só muda de lugar.</Text>
            </View>
            <View style={[styles.balanceExplanationNote, { backgroundColor: Cores.pillFundo, borderColor: novoTema.fieldBorder }]}>
              <MaterialIcons name="swap-horiz" size={21} color={novoTema.primary} />
              <Text style={[styles.balanceExplanationNoteText, { color: Cores.textoPrincipal }]}>Transferências entre as contas selecionadas.</Text>
            </View>
            <View style={[styles.balanceExplanationNote, { backgroundColor: Cores.pillFundo, borderColor: novoTema.fieldBorder }]}>
              <MaterialIcons name="credit-card" size={21} color={novoTema.danger} />
              <Text style={[styles.balanceExplanationNoteText, { color: Cores.textoPrincipal }]}>
                {escopoHomeEhTodas
                  ? "Pagamento da fatura: as compras do cartão já contam no mês da fatura, cada parcela no seu mês. Por isso o pagamento não é somado de novo."
                  : "Compras no cartão de crédito: entram quando a fatura é paga por uma das contas selecionadas."}
              </Text>
            </View>

            <Text style={[styles.balanceExplanationFootnote, { color: Cores.textoSecundario }]}>
              Saldo previsto no fim do mês: {formatarValorPrivado(saldoPrevistoFimDoMes)}. É quanto as contas selecionadas devem ter no último dia do mês, se tudo o que está agendado acontecer.
            </Text>
            </ScrollView>

            <TouchableOpacity style={[styles.balanceExplanationButton, { backgroundColor: novoTema.primary }]} onPress={() => setModalBalancoAtualVisivel(false)}>
              <Text style={styles.balanceExplanationButtonText}>Entendi</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
      )}

      {contaConfirmarArquivo && (
        <FinFlowPopup animationType="fade" transparent visible onRequestClose={() => setContaConfirmarArquivo(null)}>
          <View style={styles.modalOverlay}>
            <View style={[styles.modalContent, { backgroundColor: Cores.cardFundo, width: "90%", borderTopWidth: 4, borderTopColor: contaConfirmarArquivo.temLancamentos ? novoTema.warning : novoTema.danger }]}>
              <View style={{ alignItems: "center", marginBottom: 14 }}>
                <View style={{ width: 58, height: 58, borderRadius: 29, backgroundColor: contaConfirmarArquivo.temLancamentos ? "#F4A26122" : "#E76F5122", alignItems: "center", justifyContent: "center" }}>
                  <MaterialIcons name={contaConfirmarArquivo.temLancamentos ? "archive" : "delete-outline"} size={31} color={contaConfirmarArquivo.temLancamentos ? novoTema.warning : novoTema.danger} />
                </View>
              </View>
              <Text style={[styles.modalTitle, { color: Cores.textoPrincipal }]}>
                {contaConfirmarArquivo.temLancamentos ? "Arquivar conta" : "Excluir conta"}
              </Text>
              <Text style={{ color: Cores.textoSecundario, textAlign: "center", fontSize: 14, lineHeight: 21, marginBottom: 10 }}>
                {contaConfirmarArquivo.temLancamentos
                  ? `A conta “${contaConfirmarArquivo.conta.nome}” deixará de aparecer nas operações, mas todo o histórico será preservado.`
                  : `A conta “${contaConfirmarArquivo.conta.nome}” não possui lançamentos e será excluída definitivamente.`}
              </Text>
              {Math.abs(contaConfirmarArquivo.saldoAtual) > 0.005 && (
                <View style={{ backgroundColor: Cores.pillFundo, borderRadius: 12, padding: 14, alignItems: "center", marginBottom: 16 }}>
                  <Text style={{ color: Cores.textoSecundario, fontSize: 12 }}>
                    {contaConfirmarArquivo.temLancamentos ? "Saldo que ficará arquivado" : "Saldo que será removido"}
                  </Text>
                  <Text style={{ color: Cores.textoPrincipal, fontSize: 22, fontWeight: "bold", marginTop: 3 }}>{formatarValorPrivado(contaConfirmarArquivo.saldoAtual)}</Text>
                </View>
              )}
              {contaConfirmarArquivo.temLancamentos ? (
                <TouchableOpacity style={{ minHeight: 50, borderRadius: 11, backgroundColor: novoTema.warning, alignItems: "center", justifyContent: "center", marginBottom: 9 }} onPress={() => executarArquivar(contaConfirmarArquivo.conta)}>
                  <Text style={{ color: "#FFF", fontWeight: "bold", fontSize: 15 }}>Arquivar conta</Text>
                </TouchableOpacity>
              ) : (
                <TouchableOpacity style={{ minHeight: 50, borderRadius: 11, backgroundColor: novoTema.danger, alignItems: "center", justifyContent: "center", marginBottom: 9 }} onPress={() => excluirContaSemLancamentos(contaConfirmarArquivo.conta)}>
                  <Text style={{ color: "#FFF", fontWeight: "bold", fontSize: 15 }}>Excluir definitivamente</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity style={{ minHeight: 48, borderRadius: 11, backgroundColor: Cores.pillFundo, alignItems: "center", justifyContent: "center" }} onPress={() => setContaConfirmarArquivo(null)}>
                <Text style={{ color: Cores.textoSecundario, fontWeight: "bold" }}>Cancelar</Text>
              </TouchableOpacity>
            </View>
          </View>
        </FinFlowPopup>
      )}

      {/* MODAL PICKER MÊS/ANO */}
      {mostrarPickerMesAno && (
      <Modal animationType="fade" transparent visible onRequestClose={() => setMostrarPickerMesAno(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.pickerPageShell}>
          <View style={styles.pickerCenterStage}>
          <View style={[styles.modalContent, { backgroundColor: Cores.cardFundo, width: "85%" }]}>
            <Text style={[styles.modalTitle, { color: Cores.textoPrincipal }]}>Selecionar Mês e Ano</Text>

            {/* Seletor de Ano */}
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 20 }}>
              <TouchableOpacity onPress={() => setAnoTemp((a) => a - 1)} style={styles.mesBotaoModal}>
                <MaterialIcons name="chevron-left" size={24} color={Cores.textoPrincipal} />
              </TouchableOpacity>
              <Text style={{ fontSize: 20, fontWeight: "bold", color: Cores.textoPrincipal }}>{anoTemp}</Text>
              <TouchableOpacity onPress={() => setAnoTemp((a) => a + 1)} style={styles.mesBotaoModal}>
                <MaterialIcons name="chevron-right" size={24} color={Cores.textoPrincipal} />
              </TouchableOpacity>
            </View>

            {/* Grade de Meses */}
            <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", marginBottom: 20 }}>
              {mesesEmPortugues.map((mes, idx) => {
                const ativo = idx === mesTemp;
                return (
                  <TouchableOpacity
                    key={idx}
                    style={[styles.mesItem, { backgroundColor: ativo ? novoTema.success : Cores.pillFundo }]}
                    onPress={() => setMesTemp(idx)}
                  >
                    <Text style={{ color: ativo ? "#FFF" : Cores.textoSecundario, fontSize: 12, fontWeight: "600" }}>
                      {mes.substring(0, 3)}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <View style={styles.modalButtons}>
              <Button title="Cancelar" color={isDark ? "#999" : novoTema.textMuted} onPress={() => setMostrarPickerMesAno(false)} />
              <Button title="Confirmar" color={novoTema.success} onPress={() => {
                const novaData = new Date(anoTemp, mesTemp, 1);
                setMesAtual(novaData);
                setMostrarPickerMesAno(false);
              }} />
            </View>
          </View>
          </View>
          </View>
        </View>
      </Modal>
      )}

      {/* MODAL EDITAR CONTA */}
      {modalEditarContaVisivel && (
      <Modal animationType="slide" transparent visible onRequestClose={() => { setModalEditarContaVisivel(false); setEditandoSaldoConta(false); }}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { backgroundColor: Cores.cardFundo, width: "95%", maxHeight: "90%" }]}>
            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              <Text style={[styles.modalTitle, { color: Cores.textoPrincipal }]}>Editar Conta</Text>

              {/* Info estática da conta */}
              {contaEditando && (
                <View style={{ alignItems: "center", marginBottom: 20, padding: 15, backgroundColor: Cores.pillFundo, borderRadius: 12 }}>
                  <Text style={{ color: Cores.textoSecundario, fontSize: 12, marginBottom: 4 }}>Saldo Atual</Text>
                  <Text style={{ color: novoTema.success, fontSize: 26, fontWeight: "bold" }}>
                    {formatarValorPrivado(calcularSaldoConta(contaEditando))}
                  </Text>
                </View>
              )}

              {temParceiro && (
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 15, padding: 10, backgroundColor: Cores.pillFundo, borderRadius: 8 }}>
                  <View style={{ flexDirection: "row", alignItems: "center" }}>
                    <MaterialIcons name="people" size={20} color={novoTema.danger} style={{ marginRight: 8 }} />
                    <Text style={{ color: Cores.textoPrincipal, fontWeight: "500" }}>Conta Conjunta?</Text>
                  </View>
                  <Switch value={compartilhadoEditConta} onValueChange={setCompartilhadoEditConta} trackColor={{ false: "#767577", true: novoTema.danger }} />
                </View>
              )}

              <Text style={[styles.colorLabel, { color: Cores.textoSecundario }]}>Nome da Conta:</Text>
              <TextInput
                style={[styles.input, { backgroundColor: Cores.inputFundo, borderColor: novoTema.fieldBorder, color: Cores.textoPrincipal }]}
                placeholder="Nome da conta"
                placeholderTextColor={Cores.textoSecundario}
                value={nomeEditConta}
                onChangeText={setNomeEditConta}
              />

              <Text style={[styles.colorLabel, { color: Cores.textoSecundario }]}>Cor da Conta:</Text>
              <ScrollView horizontal nestedScrollEnabled showsHorizontalScrollIndicator={false} style={{ maxWidth: "100%" }} contentContainerStyle={styles.colorPalette}>
                {PALETA_CORES.map((cor) => (
                  <TouchableOpacity
                    key={cor}
                    style={[styles.colorOption, { backgroundColor: cor }, corEditConta === cor && { borderWidth: 3, borderColor: Cores.textoPrincipal }]}
                    onPress={() => setCorEditConta(cor)}
                  />
                ))}
              </ScrollView>

              {/* Editar saldo inicial com confirmação */}
              <TouchableOpacity
                style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: 12, backgroundColor: Cores.pillFundo, borderRadius: 8, marginBottom: 15 }}
                onPress={() => {
                  if (!editandoSaldoConta) {
                    setConfirmarEdicaoSaldo(true);
                  } else {
                    setEditandoSaldoConta(false);
                  }
                }}
              >
                <Text style={{ color: Cores.textoPrincipal, fontWeight: "600" }}>
                  {editandoSaldoConta ? "Cancelar edição de saldo" : "Editar Saldo Inicial"}
                </Text>
                <MaterialIcons name={editandoSaldoConta ? "close" : "edit"} size={18} color={novoTema.info} />
              </TouchableOpacity>

              {editandoSaldoConta && (
                <TextInput
                  style={[styles.input, { backgroundColor: Cores.inputFundo, borderColor: novoTema.info, color: Cores.textoPrincipal, borderWidth: 2 }]}
                  placeholder="Novo Saldo Inicial"
                  placeholderTextColor={Cores.textoSecundario}
                  value={saldoEditConta}
                  onChangeText={(texto) => setSaldoEditConta(formatarEntradaMoeda(texto))}
                  keyboardType="numeric"
                />
              )}

              {/* Arquivar, excluir ou desarquivar */}
              {contaEditando?.arquivado ? (
                <TouchableOpacity
                  style={[styles.botaoApagar, { marginBottom: 15, backgroundColor: novoTema.success }]}
                  onPress={() => contaEditando && desarquivarConta(contaEditando)}
                >
                  <MaterialIcons name="unarchive" size={18} color="#FFF" />
                  <Text style={styles.botaoApagarTexto}>Desarquivar Conta</Text>
                </TouchableOpacity>
              ) : (
                <TouchableOpacity
                  style={[styles.botaoApagar, { marginBottom: 15, backgroundColor: contaEditando && contaPossuiLancamentos(contaEditando.id) ? novoTema.warning : novoTema.danger }]}
                  onPress={() => contaEditando && arquivarConta(contaEditando)}
                >
                  <MaterialIcons name={contaEditando && contaPossuiLancamentos(contaEditando.id) ? "archive" : "delete-outline"} size={18} color="#FFF" />
                  <Text style={styles.botaoApagarTexto}>
                    {contaEditando && contaPossuiLancamentos(contaEditando.id) ? "Arquivar Conta" : "Excluir Conta"}
                  </Text>
                </TouchableOpacity>
              )}

              <View style={styles.modalButtons}>
                <Button title="Cancelar" color={isDark ? "#999" : novoTema.textMuted} onPress={() => { setModalEditarContaVisivel(false); setEditandoSaldoConta(false); }} />
                <Button title="Salvar" color={novoTema.info} onPress={salvarEdicaoConta} />
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>
      )}

      {/* MODAL NOVA CONTA: prévia no topo reflete nome, saldo, cor e se é
          conjunta. Recusas de limite do servidor abrem o modal de plano
          (ver salvarConta / mensagemErroLimitePlano). */}
      {modalContaVisivel && (
      <Modal animationType="slide" transparent visible onRequestClose={() => setModalContaVisivel(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { backgroundColor: Cores.cardFundo, maxHeight: "92%" }]}>
            <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" showsVerticalScrollIndicator={false}>
              <View style={styles.novaContaHeader}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={[styles.novaContaTitulo, { color: Cores.textoPrincipal }]}>Nova conta</Text>
                  <Text style={[styles.novaContaSubtitulo, { color: Cores.textoSecundario }]}>Banco, carteira ou qualquer lugar onde você guarda dinheiro.</Text>
                </View>
                <TouchableOpacity
                  onPress={() => setModalContaVisivel(false)}
                  style={[styles.novaContaFechar, { backgroundColor: Cores.pillFundo }]}
                  accessibilityRole="button"
                  accessibilityLabel="Fechar"
                >
                  <MaterialIcons name="close" size={20} color={Cores.textoSecundario} />
                </TouchableOpacity>
              </View>

              {/* Preview da conta */}
              <View style={[styles.novaContaPreview, { backgroundColor: visualAccent(corNovaConta, isDark) }]}>
                <View style={styles.novaContaPreviewTopo}>
                  <View style={styles.novaContaPreviewIcone}>
                    <MaterialIcons name={contaCompartilhada ? "people" : "account-balance-wallet"} size={20} color="#FFF" />
                  </View>
                  {contaCompartilhada && (
                    <View style={[styles.novaContaPreviewChip, !isDark && { backgroundColor: "rgba(0,0,0,0.18)" }]}>
                      <Text style={styles.novaContaPreviewChipTexto}>Conjunta</Text>
                    </View>
                  )}
                </View>
                <Text style={styles.novaContaPreviewNome} numberOfLines={1}>{nomeConta.trim() || "Nome da conta"}</Text>
                <Text style={[styles.novaContaPreviewRotulo, !isDark && { color: "#FFF" }]}>Saldo inicial</Text>
                <Text style={styles.novaContaPreviewSaldo}>{fmtReais(valorDaEntradaMoeda(saldoInicialConta))}</Text>
              </View>

              <Text style={[styles.novaContaRotulo, { color: Cores.textoSecundario }]}>Nome da conta</Text>
              <View style={[styles.novaContaCampo, { backgroundColor: Cores.inputFundo, borderColor: nomeConta ? corNovaConta : Cores.borda }]}>
                <MaterialIcons name="edit" size={18} color={Cores.textoSecundario} />
                <TextInput
                  style={[styles.novaContaInput, { color: Cores.textoPrincipal }]}
                  placeholder="Ex: Itaú, Carteira, Nubank"
                  placeholderTextColor={Cores.textoSecundario}
                  value={nomeConta}
                  onChangeText={setNomeConta}
                  maxLength={40}
                />
              </View>

              <Text style={[styles.novaContaRotulo, { color: Cores.textoSecundario }]}>Saldo inicial</Text>
              <View style={[styles.novaContaCampo, { backgroundColor: Cores.inputFundo, borderColor: saldoInicialConta ? corNovaConta : Cores.borda }]}>
                <Text style={[styles.novaContaPrefixo, { color: Cores.textoSecundario }]}>R$</Text>
                <TextInput
                  style={[styles.novaContaInput, { color: Cores.textoPrincipal }]}
                  placeholder="0,00"
                  placeholderTextColor={Cores.textoSecundario}
                  value={saldoInicialConta}
                  onChangeText={(texto) => setSaldoInicialConta(formatarEntradaMoeda(texto))}
                  keyboardType="numeric"
                />
              </View>

              <Text style={[styles.novaContaRotulo, { color: Cores.textoSecundario }]}>Cor</Text>
              <View style={styles.novaContaPaleta}>
                {PALETA_CORES.map((cor) => {
                  const selecionada = corNovaConta === cor;
                  return (
                    <TouchableOpacity
                      key={cor}
                      style={[styles.novaContaCor, { backgroundColor: cor }, selecionada && { borderColor: Cores.textoPrincipal }]}
                      onPress={() => setCorNovaConta(cor)}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: selecionada }}
                      accessibilityLabel={`Cor ${cor}`}
                    >
                      {selecionada && <MaterialIcons name="check" size={18} color="#FFF" />}
                    </TouchableOpacity>
                  );
                })}
              </View>

              {temParceiro && (
                <TouchableOpacity
                  activeOpacity={0.8}
                  onPress={() => setContaCompartilhada((valor) => !valor)}
                  style={[styles.novaContaConjunta, { backgroundColor: Cores.inputFundo, borderColor: contaCompartilhada ? novoTema.danger : Cores.borda }]}
                >
                  <View style={[styles.novaContaConjuntaIcone, { backgroundColor: "rgba(231,111,81,0.16)" }]}>
                    <MaterialIcons name="people" size={20} color={novoTema.danger} />
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={[styles.novaContaConjuntaTitulo, { color: Cores.textoPrincipal }]}>Conta conjunta</Text>
                    <Text style={[styles.novaContaConjuntaTexto, { color: Cores.textoSecundario }]}>Visível para você e seu parceiro(a)</Text>
                  </View>
                  <Switch value={contaCompartilhada} onValueChange={setContaCompartilhada} trackColor={{ false: "#767577", true: novoTema.danger }} />
                </TouchableOpacity>
              )}

              <View style={styles.novaContaBotoes}>
                <TouchableOpacity
                  style={[styles.novaContaBotao, { borderWidth: 1, borderColor: Cores.borda }]}
                  onPress={() => setModalContaVisivel(false)}
                >
                  <Text style={[styles.novaContaBotaoTexto, { color: Cores.textoPrincipal }]}>Cancelar</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.novaContaBotao, { backgroundColor: novoTema.primary, opacity: loadingConta ? 0.6 : 1 }]}
                  onPress={salvarConta}
                  disabled={loadingConta}
                >
                  {loadingConta
                    ? <ActivityIndicator size="small" color="#FFF" />
                    : <>
                      <MaterialIcons name="check" size={18} color="#FFF" />
                      <Text style={[styles.novaContaBotaoTexto, { color: "#FFF" }]}>Criar conta</Text>
                    </>}
                </TouchableOpacity>
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>
      )}

      {/* MODAL GERENCIAR CATEGORIAS */}
      {modalGerenciarCatVisivel && (
      <Modal animationType="slide" transparent visible onRequestClose={() => { setModalGerenciarCatVisivel(false); setCatEditando(null); }}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { backgroundColor: Cores.cardFundo, width: "95%", maxHeight: "85%" }]}>
            <View style={styles.catGerenciarCabecalho}>
              {/* Espaço do mesmo tamanho do X, para o título ficar centralizado. */}
              <View style={styles.catGerenciarCabecalhoLado} />
              <Text style={[styles.modalTitle, styles.catGerenciarTitulo, { color: Cores.textoPrincipal }]}>Gerenciar Categorias</Text>
              <TouchableOpacity
                style={[styles.transactionClose, { backgroundColor: Cores.pillFundo }]}
                onPress={() => { setModalGerenciarCatVisivel(false); setCatEditando(null); setSeletorMesCategoriasAberto(false); }}
                accessibilityRole="button"
                accessibilityLabel="Fechar Gerenciar Categorias"
              >
                <MaterialIcons name="close" size={20} color={Cores.textoSecundario} />
              </TouchableOpacity>
            </View>

            {!catEditando && (
              <TouchableOpacity
                style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", backgroundColor: novoTema.success, padding: 10, borderRadius: 8, marginBottom: 15, gap: 6 }}
                onPress={() => { setModalGerenciarCatVisivel(false); setModalCatVisivel(true); }}
              >
                <MaterialIcons name="add" size={18} color="#FFF" />
                <Text style={{ color: "#FFF", fontWeight: "bold" }}>Nova Categoria</Text>
              </TouchableOpacity>
            )}

            {catEditando ? (
              // Tela de edição de categoria específica
              <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
                <Text style={[styles.colorLabel, { color: Cores.textoSecundario, marginBottom: 5 }]}>Editando: {catEditando.nome}</Text>
                <TextInput
                  style={[styles.input, { backgroundColor: Cores.inputFundo, borderColor: novoTema.fieldBorder, color: Cores.textoPrincipal }]}
                  placeholder="Nome da categoria"
                  placeholderTextColor={Cores.textoSecundario}
                  value={nomeEditCat}
                  onChangeText={setNomeEditCat}
                />
                <Text style={[styles.colorLabel, { color: Cores.textoSecundario }]}>{catEditando.tipo === "receita" ? "Meta mensal (opcional):" : "Limite mensal (opcional):"}</Text>
                <View style={[styles.transactionInputWrap, { backgroundColor: Cores.inputFundo, borderColor: novoTema.fieldBorder }]}>
                  <Text style={{ color: Cores.textoSecundario, fontWeight: "700" }}>R$</Text>
                  <TextInput
                    style={[styles.transactionTextInput, { color: Cores.textoPrincipal }]}
                    placeholder="0,00"
                    placeholderTextColor={Cores.textoSecundario}
                    value={alvoEditCat}
                    onChangeText={(texto) => setAlvoEditCat(formatarEntradaMoeda(texto))}
                    keyboardType="numeric"
                    accessibilityLabel={catEditando.tipo === "receita" ? "Meta mensal da categoria" : "Limite mensal da categoria"}
                  />
                </View>
                <Text style={{ color: Cores.textoSecundario, fontSize: 12, lineHeight: 16, marginTop: 6, marginBottom: 4 }}>Deixe em branco ou zero para não usar.</Text>
                <Text style={[styles.colorLabel, { color: Cores.textoSecundario }]}>Cor:</Text>
                <ScrollView horizontal nestedScrollEnabled showsHorizontalScrollIndicator={false} style={{ maxWidth: "100%" }} contentContainerStyle={styles.colorPalette}>
                  {PALETA_CORES.map((cor) => (
                    <TouchableOpacity
                      key={cor}
                      style={[styles.colorOption, { backgroundColor: cor }, corEditCat === cor && { borderWidth: 3, borderColor: Cores.textoPrincipal }]}
                      onPress={() => setCorEditCat(cor)}
                    />
                  ))}
                </ScrollView>
                <Text style={[styles.colorLabel, { color: Cores.textoSecundario }]}>Ícone:</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 20 }}>
                  {LISTA_ICONES.map((icone) => (
                    <TouchableOpacity
                      key={icone}
                      style={[styles.iconeOpcao, { backgroundColor: iconeEditCat === icone ? catEditando.cor : Cores.pillFundo }]}
                      onPress={() => setIconeEditCat(icone)}
                    >
                      <MaterialIcons name={icone as any} size={20} color={iconeEditCat === icone ? "#FFF" : Cores.textoSecundario} />
                    </TouchableOpacity>
                  ))}
                </View>
                <View style={styles.modalButtons}>
                  <Button title="Voltar" color={isDark ? "#999" : novoTema.textMuted} onPress={() => setCatEditando(null)} disabled={loadingEdicaoCat} />
                  <Button title={loadingEdicaoCat ? "Salvando..." : "Salvar"} color={novoTema.success} onPress={salvarEdicaoCategoria} disabled={loadingEdicaoCat} />
                </View>
              </ScrollView>
            ) : (
              // Lista de categorias
              <ScrollView>
                {categorias.some((c) => c.ativa !== 0 && (c.meta_mensal != null || c.limite_mensal != null)) && (<>
                <View style={[styles.catMesBarra, { backgroundColor: Cores.pillFundo, borderColor: novoTema.fieldBorder }]}>
                  <TouchableOpacity onPress={() => moverMesCategorias(-1)} style={styles.catMesSeta} accessibilityLabel="Mês anterior">
                    <MaterialIcons name="chevron-left" size={24} color={novoTema.success} />
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.catMesCentro}
                    onPress={() => { setAnoSeletorCategorias(Number(mesCategorias.slice(0, 4))); setSeletorMesCategoriasAberto((aberto) => !aberto); }}
                    accessibilityLabel={`Metas e limites de ${NOMES_MESES_CATEGORIAS[Number(mesCategorias.slice(5, 7)) - 1]} de ${mesCategorias.slice(0, 4)}. Toque para escolher o mês e o ano.`}
                  >
                    <Text style={{ color: Cores.textoSecundario, fontSize: 10, fontWeight: "800", letterSpacing: 0.6 }}>
                      {mesCategorias < mesAtualCategorias ? "MÊS ENCERRADO" : mesCategorias > mesAtualCategorias ? "PREVISÃO" : "MÊS ATUAL"}
                    </Text>
                    <Text style={{ color: Cores.textoPrincipal, fontSize: 16, fontWeight: "900" }}>
                      {NOMES_MESES_CATEGORIAS[Number(mesCategorias.slice(5, 7)) - 1]} {mesCategorias.slice(0, 4)}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => moverMesCategorias(1)} style={styles.catMesSeta} accessibilityLabel="Próximo mês">
                    <MaterialIcons name="chevron-right" size={24} color={novoTema.success} />
                  </TouchableOpacity>
                </View>
                {seletorMesCategoriasAberto && (
                  <View style={[styles.catMesSeletor, { backgroundColor: Cores.pillFundo, borderColor: novoTema.fieldBorder }]}>
                    <View style={styles.catMesAno}>
                      <TouchableOpacity onPress={() => setAnoSeletorCategorias((ano) => ano - 1)} accessibilityLabel="Ano anterior"><MaterialIcons name="chevron-left" size={24} color={novoTema.success} /></TouchableOpacity>
                      <Text style={{ color: Cores.textoPrincipal, fontSize: 16, fontWeight: "900" }}>{anoSeletorCategorias}</Text>
                      <TouchableOpacity onPress={() => setAnoSeletorCategorias((ano) => ano + 1)} accessibilityLabel="Próximo ano"><MaterialIcons name="chevron-right" size={24} color={novoTema.success} /></TouchableOpacity>
                    </View>
                    <View style={styles.catMesGrade}>
                      {NOMES_MESES_CATEGORIAS.map((nome, indice) => {
                        const chave = `${anoSeletorCategorias}-${String(indice + 1).padStart(2, "0")}`;
                        const selecionado = chave === mesCategorias;
                        return (
                          <TouchableOpacity
                            key={nome}
                            style={[styles.catMesCelula, { borderColor: selecionado || chave === mesAtualCategorias ? novoTema.success : Cores.borda, backgroundColor: selecionado ? novoTema.success : "transparent" }]}
                            onPress={() => { setMesCategorias(chave); setSeletorMesCategoriasAberto(false); }}
                            accessibilityLabel={`${nome} de ${anoSeletorCategorias}`}
                          >
                            <Text style={{ color: selecionado ? "#FFF" : Cores.textoPrincipal, fontWeight: "800" }}>{nome.slice(0, 3)}</Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                    {mesCategorias !== mesAtualCategorias && (
                      <TouchableOpacity onPress={() => { setMesCategorias(mesAtualCategorias); setSeletorMesCategoriasAberto(false); }} style={{ alignItems: "center", paddingVertical: 8 }}>
                        <Text style={{ color: novoTema.success, fontWeight: "800" }}>Voltar para o mês atual</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                )}
                </>)}
                {["despesa", "receita"].map((tipo) => (
                  <View key={tipo}>
                    <Text style={[styles.colorLabel, { color: Cores.textoSecundario, textTransform: "uppercase", letterSpacing: 1 }]}>
                      {tipo === "despesa" ? "Despesas" : "Receitas"}
                    </Text>
                    {categorias.filter((c) => c.tipo === tipo && c.ativa !== 0).map((cat) => linhaCategoria(cat))}
                    {categorias.filter((c) => c.tipo === tipo && c.ativa !== 0).length === 0 && (
                      <Text style={{ color: Cores.textoSecundario, fontStyle: "italic", marginBottom: 10, fontSize: 13 }}>Nenhuma categoria.</Text>
                    )}
                  </View>
                ))}
                {categorias.some((c) => c.ativa === 0) && (
                  <>
                    <TouchableOpacity
                      style={[styles.accountScopeArchivedToggle, { borderColor: Cores.borda }]}
                      onPress={() => setMostrarCategoriasArquivadas((atual) => !atual)}
                      accessibilityLabel={mostrarCategoriasArquivadas ? "Esconder categorias arquivadas" : "Mostrar categorias arquivadas"}
                    >
                      <View style={[styles.accountScopeArchivedIcon, { backgroundColor: Cores.inputFundo }]}>
                        <MaterialIcons name="archive" size={17} color={Cores.textoSecundario} />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.accountScopeOptionTitle, { color: Cores.textoPrincipal }]}>Categorias arquivadas</Text>
                        <Text style={[styles.accountScopeOptionText, { color: Cores.textoSecundario }]}>{categorias.filter((c) => c.ativa === 0).length} categoria(s) · toque para {mostrarCategoriasArquivadas ? "esconder" : "ver"}</Text>
                      </View>
                      <MaterialIcons name={mostrarCategoriasArquivadas ? "expand-less" : "expand-more"} size={22} color={Cores.textoSecundario} />
                    </TouchableOpacity>
                    {mostrarCategoriasArquivadas && categorias.filter((c) => c.ativa === 0).map((cat) => linhaCategoria(cat))}
                  </>
                )}
                <View style={{ marginTop: 10 }}>
                  <Button title="Fechar" color={isDark ? "#999" : novoTema.textMuted} onPress={() => setModalGerenciarCatVisivel(false)} />
                </View>
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>
      )}

      {/* MODAL NOVA CATEGORIA */}
      {modalCatVisivel && (
      <Modal animationType="slide" transparent visible onRequestClose={() => setModalCatVisivel(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, styles.categoryModalContent, FinFlowShadow, { backgroundColor: Cores.cardFundo, borderWidth: 1, borderColor: Cores.borda }]}>
            <View style={styles.categoryModalHeader}>
              <View style={[styles.transactionHeaderIcon, { backgroundColor: corSelecionada }]}>
                <MaterialIcons name={iconeSelecionado as any} size={23} color="#FFF" />
              </View>
              <View style={styles.transactionHeaderCopy}>
                <Text style={[styles.transactionTitle, { color: Cores.textoPrincipal }]}>Nova categoria</Text>
                <Text style={[styles.transactionSubtitle, { color: Cores.textoSecundario }]}>Escolha o tipo, nome, cor e ícone.</Text>
              </View>
              <TouchableOpacity style={[styles.transactionClose, { backgroundColor: Cores.pillFundo }]} onPress={() => setModalCatVisivel(false)} accessibilityLabel="Fechar">
                <MaterialIcons name="close" size={20} color={Cores.textoSecundario} />
              </TouchableOpacity>
            </View>
            <ScrollView
              style={styles.categoryModalScroll}
              contentContainerStyle={styles.categoryModalBody}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
            <Text style={[styles.transactionSectionLabel, { color: Cores.textoSecundario }]}>Tipo</Text>
            <View style={[styles.typeSelector, { borderColor: Cores.borda }]}>
              <TouchableOpacity style={[styles.typeButton, tipoNovaCategoria === "despesa" && { backgroundColor: novoTema.danger }]} onPress={() => setTipoNovaCategoria("despesa")}>
                <Text style={[styles.typeButtonText, tipoNovaCategoria === "despesa" ? { color: "#FFF" } : { color: Cores.textoSecundario }]}>Despesas</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.typeButton, tipoNovaCategoria === "receita" && { backgroundColor: novoTema.success }]} onPress={() => setTipoNovaCategoria("receita")}>
                <Text style={[styles.typeButtonText, tipoNovaCategoria === "receita" ? { color: "#FFF" } : { color: Cores.textoSecundario }]}>Receitas</Text>
              </TouchableOpacity>
            </View>
            <Text style={[styles.transactionSectionLabel, { color: Cores.textoSecundario }]}>Nome</Text>
            <View style={[styles.transactionInputWrap, { backgroundColor: Cores.inputFundo, borderColor: novoTema.fieldBorder }]}>
              <MaterialIcons name="label" size={19} color={corSelecionada} />
              <TextInput
                style={[styles.transactionTextInput, { color: Cores.textoPrincipal }]}
                placeholder="Ex: Lazer, Vendas"
                placeholderTextColor={Cores.textoSecundario}
                value={nomeCategoria}
                onChangeText={setNomeCategoria}
              />
            </View>
            <Text style={[styles.transactionSectionLabel, { color: Cores.textoSecundario }]}>{tipoNovaCategoria === "receita" ? "Meta mensal (opcional)" : "Limite mensal (opcional)"}</Text>
            <View style={[styles.transactionInputWrap, { backgroundColor: Cores.inputFundo, borderColor: novoTema.fieldBorder }]}>
              <Text style={{ color: Cores.textoSecundario, fontWeight: "700" }}>R$</Text>
              <TextInput
                style={[styles.transactionTextInput, { color: Cores.textoPrincipal }]}
                placeholder="0,00"
                placeholderTextColor={Cores.textoSecundario}
                value={alvoNovaCategoria}
                onChangeText={(texto) => setAlvoNovaCategoria(formatarEntradaMoeda(texto))}
                keyboardType="numeric"
                accessibilityLabel={tipoNovaCategoria === "receita" ? "Meta mensal da categoria" : "Limite mensal da categoria"}
              />
            </View>
            <Text style={{ color: Cores.textoSecundario, fontSize: 12, lineHeight: 16, marginTop: 6, marginBottom: 8 }}>
              {tipoNovaCategoria === "receita" ? "Quanto você quer receber nesta categoria por mês." : "Quanto você quer gastar, no máximo, nesta categoria por mês."} Deixe em branco para não usar.
            </Text>
            <Text style={[styles.transactionSectionLabel, { color: Cores.textoSecundario }]}>Cor</Text>
            <View style={styles.categoryOptionsGrid}>
              {PALETA_CORES.map((cor) => {
                const selecionada = corSelecionada === cor;
                return (
                  <TouchableOpacity
                    key={cor}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selecionada }}
                    accessibilityLabel={`Selecionar cor ${cor}`}
                    style={[styles.colorOption, styles.categoryColorOption, { backgroundColor: cor }]}
                    onPress={() => setCorSelecionada(cor)}
                  >
                    {selecionada && <MaterialIcons name="check" size={18} color="#FFF" />}
                  </TouchableOpacity>
                );
              })}
            </View>
            <Text style={[styles.transactionSectionLabel, { color: Cores.textoSecundario }]}>Ícone</Text>
            <View style={styles.categoryOptionsGrid}>
              {LISTA_ICONES.map((icone) => {
                const selecionado = iconeSelecionado === icone;
                return (
                  <TouchableOpacity
                    key={icone}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selecionado }}
                    accessibilityLabel={`Selecionar ícone ${icone}`}
                    style={[styles.iconeOpcao, styles.categoryIconOption, { backgroundColor: selecionado ? corSelecionada : Cores.pillFundo }, selecionado && FinFlowShadow]}
                    onPress={() => setIconeSelecionado(icone)}
                  >
                    <MaterialIcons name={icone as any} size={24} color={selecionado ? "#FFF" : Cores.textoSecundario} />
                  </TouchableOpacity>
                );
              })}
            </View>
            <Text style={[styles.transactionSectionLabel, { color: Cores.textoSecundario }]}>Pré-visualização</Text>
            <View style={[styles.categoryPreview, { backgroundColor: Cores.pillFundo, borderColor: novoTema.fieldBorder }]}>
              <View style={[styles.categoryPreviewIcon, { backgroundColor: corSelecionada }]}>
                <MaterialIcons name={iconeSelecionado as any} size={20} color="#FFF" />
              </View>
              <Text style={[styles.categoryPreviewName, { color: Cores.textoPrincipal }]} numberOfLines={1}>
                {nomeCategoria.trim() || "Nome da categoria"}
              </Text>
              <View style={[styles.categoryPreviewBadge, { backgroundColor: tipoNovaCategoria === "despesa" ? "#E76F5122" : "#2A9D8F22" }]}>
                <Text style={[styles.categoryPreviewBadgeText, { color: tipoNovaCategoria === "despesa" ? novoTema.danger : novoTema.success }]}>
                  {tipoNovaCategoria === "despesa" ? "Despesa" : "Receita"}
                </Text>
              </View>
            </View>
            </ScrollView>
            <View style={[styles.modalButtons, styles.categoryModalButtons]}>
              <Button title="Cancelar" color="#59636A" onPress={() => setModalCatVisivel(false)} style={styles.categoryActionButton} />
              <Button title={loadingCat ? "Salvando..." : "Salvar"} color={novoTema.success} onPress={salvarCategoria} disabled={loadingCat} style={styles.categoryActionButton} />
            </View>
          </View>
        </View>
      </Modal>
      )}

      {/* MODAL RESUMO DO MÊS */}
      {modalResumoVisivel && (
      <Modal animationType="slide" transparent visible onRequestClose={() => setModalResumoVisivel(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { backgroundColor: Cores.cardFundo, width: "95%", maxHeight: "80%" }]}>
            <Text style={[styles.modalTitle, { color: Cores.textoPrincipal }]}>
              {nomeDoMes} — Resumo
            </Text>
            <ScrollView>
              {["receita", "despesa"].map((tipo) => {
                const dadosCat = tipo === "receita" ? dadosReceitasPorCat : dadosDespesasPorCat;
                const totalTipo = tipo === "receita" ? receitasDoMes : despesasDoMes;
                const corTipo = tipo === "receita" ? (isDark ? "#8AB17D" : novoTema.success) : novoTema.danger;
                return (
                  <View key={tipo} style={{ marginBottom: 20 }}>
                    <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 10 }}>
                      <Text style={{ color: corTipo, fontWeight: "bold", fontSize: 15, textTransform: "uppercase" }}>
                        {tipo === "receita" ? "Receitas" : "Despesas"}
                      </Text>
                      <Text style={{ color: corTipo, fontWeight: "bold", fontSize: 15 }}>
                        {formatarValorPrivado(totalTipo)}
                      </Text>
                    </View>
                    {dadosCat.length === 0 ? (
                      <Text style={{ color: Cores.textoSecundario, fontStyle: "italic", fontSize: 13 }}>Sem registros.</Text>
                    ) : (
                      dadosCat.map((item, i) => (
                        <View key={i} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8, padding: 10, backgroundColor: Cores.pillFundo, borderRadius: 8 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", flex: 1 }}>
                            <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: visualAccent(item.cor, isDark), marginRight: 10 }} />
                            <Text style={{ color: Cores.textoPrincipal, fontWeight: "500", flex: 1 }} numberOfLines={1}>{item.nome}</Text>
                          </View>
                          <View style={{ alignItems: "flex-end" }}>
                            <Text style={{ color: corTipo, fontWeight: "bold", fontSize: 13 }}>{formatarValorPrivado(item.valor)}</Text>
                            <Text style={{ color: Cores.textoSecundario, fontSize: 11 }}>
                              {totalTipo > 0 ? `${((item.valor / totalTipo) * 100).toFixed(1)}%` : "0%"}
                            </Text>
                          </View>
                        </View>
                      ))
                    )}
                  </View>
                );
              })}
            </ScrollView>
            <Button title="Fechar" color={isDark ? "#999" : novoTema.textMuted} onPress={() => setModalResumoVisivel(false)} />
          </View>
        </View>
      </Modal>
      )}

      {modalAgendaVisivel && (
      <FinFlowPopup animationType="fade" transparent visible onRequestClose={() => setModalAgendaVisivel(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.agendaPanel, FinFlowShadow, { backgroundColor: novoTema.surface, borderColor: novoTema.border }]}>
            <View style={styles.agendaHeader}>
              <View style={[styles.agendaHeaderIcon, { backgroundColor: `${novoTema.primary}1F` }]}>
                <MaterialIcons name="calendar-month" size={23} color={novoTema.primary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.agendaTitle, { color: novoTema.text }]}>Agenda financeira</Text>
                <Text style={[styles.agendaSubtitle, { color: novoTema.textMuted }]}>Consulte os lançamentos de cada data.</Text>
              </View>
              <TouchableOpacity style={styles.agendaClose} onPress={() => setModalAgendaVisivel(false)} accessibilityLabel="Fechar agenda">
                <MaterialIcons name="close" size={21} color={novoTema.textMuted} />
              </TouchableOpacity>
            </View>
            <View style={[styles.agendaCalendar, { backgroundColor: novoTema.surfaceMuted, borderColor: novoTema.border }]}>
              <View style={styles.agendaMonthRow}>
                <TouchableOpacity style={styles.agendaMonthArrow} onPress={() => setDataAgenda((data) => new Date(data.getFullYear(), data.getMonth() - 1, 1))} accessibilityLabel="Mês anterior"><MaterialIcons name="chevron-left" size={22} color={novoTema.text} /></TouchableOpacity>
                <TouchableOpacity style={[styles.agendaPeriodButton, { borderColor: novoTema.border }]} onPress={() => setSeletorPeriodoAgendaVisivel((visivel) => !visivel)} accessibilityLabel="Selecionar mês e ano">
                  <Text style={[styles.agendaMonthTitle, { color: novoTema.text }]}>{mesesEmPortugues[dataAgenda.getMonth()]} {dataAgenda.getFullYear()}</Text>
                  <MaterialIcons name={seletorPeriodoAgendaVisivel ? "keyboard-arrow-up" : "keyboard-arrow-down"} size={18} color={novoTema.textMuted} />
                </TouchableOpacity>
                <TouchableOpacity style={styles.agendaMonthArrow} onPress={() => setDataAgenda((data) => new Date(data.getFullYear(), data.getMonth() + 1, 1))} accessibilityLabel="Próximo mês"><MaterialIcons name="chevron-right" size={22} color={novoTema.text} /></TouchableOpacity>
              </View>
              {seletorPeriodoAgendaVisivel ? (
                <View>
                  <View style={styles.agendaYearRow}>
                    <TouchableOpacity style={styles.agendaMonthArrow} onPress={() => setDataAgenda((data) => new Date(data.getFullYear() - 1, data.getMonth(), 1))} accessibilityLabel="Ano anterior"><MaterialIcons name="chevron-left" size={23} color={novoTema.text} /></TouchableOpacity>
                    <Text style={[styles.agendaYearText, { color: novoTema.text }]}>{dataAgenda.getFullYear()}</Text>
                    <TouchableOpacity style={styles.agendaMonthArrow} onPress={() => setDataAgenda((data) => new Date(data.getFullYear() + 1, data.getMonth(), 1))} accessibilityLabel="Próximo ano"><MaterialIcons name="chevron-right" size={23} color={novoTema.text} /></TouchableOpacity>
                  </View>
                  <View style={styles.agendaMonthGrid}>
                    {mesesEmPortugues.map((mes, indice) => {
                      const ativo = indice === dataAgenda.getMonth();
                      return <TouchableOpacity key={mes} style={[styles.agendaMonthOption, ativo && { backgroundColor: novoTema.primary }]} onPress={() => { setDataAgenda((data) => new Date(data.getFullYear(), indice, 1)); setSeletorPeriodoAgendaVisivel(false); }}><Text style={[styles.agendaMonthOptionText, { color: ativo ? "#FFF" : novoTema.text }]}>{mes.slice(0, 3)}</Text></TouchableOpacity>;
                    })}
                  </View>
                </View>
              ) : (<>
              <View style={styles.agendaWeekRow}>{["D", "S", "T", "Q", "Q", "S", "S"].map((dia, indice) => <Text key={`${dia}-${indice}`} style={[styles.agendaWeekDay, { color: novoTema.textMuted }]}>{dia}</Text>)}</View>
              <View style={styles.agendaDaysGrid}>
                {diasCalendarioAgenda.map((dia, indice) => {
                  if (dia === null) return <View key={`vazio-${indice}`} style={styles.agendaDayCell} />;
                  const chave = `${dataAgenda.getFullYear()}-${String(dataAgenda.getMonth() + 1).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
                  const selecionado = dia === dataAgenda.getDate();
                  return (
                    <TouchableOpacity key={chave} style={styles.agendaDayCell} onPress={() => setDataAgenda((data) => new Date(data.getFullYear(), data.getMonth(), dia))} accessibilityLabel={`Selecionar dia ${dia}`}>
                      <View style={[styles.agendaDayCircle, selecionado && { backgroundColor: novoTema.primary }]}><Text style={[styles.agendaDayText, { color: selecionado ? "#FFF" : novoTema.text }]}>{dia}</Text></View>
                      {datasComAgenda.has(chave) && <View style={[styles.agendaDayDot, { backgroundColor: selecionado ? "#FFF" : novoTema.primary }]} />}
                    </TouchableOpacity>
                  );
                })}
              </View>
              </>)}
            </View>
            {!seletorPeriodoAgendaVisivel && (<>
            <View style={[styles.agendaFilters, { backgroundColor: novoTema.surfaceMuted, borderColor: novoTema.border }]}>
              {([
                ["todos", "Todos"],
                ["concluidos", "Concluídos"],
                ["pendentes", "Pendentes"],
              ] as const).map(([valor, rotulo]) => {
                const ativo = filtroAgenda === valor;
                return <TouchableOpacity key={valor} style={[styles.agendaFilterOption, ativo && { backgroundColor: novoTema.primary }]} onPress={() => setFiltroAgenda(valor)}><Text style={[styles.agendaFilterText, { color: ativo ? "#FFF" : novoTema.textMuted }]}>{rotulo}</Text></TouchableOpacity>;
              })}
            </View>
            <Text style={[styles.agendaSelectedTitle, { color: novoTema.text }]}>{dataAgenda.toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long" })}</Text>
            <ScrollView style={styles.agendaItems} contentContainerStyle={itensAgendaPorData.length === 0 ? styles.agendaEmptyContent : undefined} showsVerticalScrollIndicator={false}>
              {itensAgendaPorData.length === 0 ? (
                <View style={styles.agendaEmpty}>
                  <MaterialIcons name="event-available" size={28} color={novoTema.textMuted} />
                  <Text style={[styles.agendaEmptyTitle, { color: novoTema.text }]}>Nada nesta data</Text>
                  <Text style={[styles.agendaEmptyText, { color: novoTema.textMuted }]}>Não há lançamentos ou compras registrados.</Text>
                </View>
              ) : itensAgendaPorData.map((item) => (
                <View key={item.id} style={[styles.agendaItem, { backgroundColor: novoTema.surfaceMuted, borderColor: novoTema.border }]}>
                  <View style={[styles.agendaItemIcon, { backgroundColor: item.tipo === "receita" ? "#24A87320" : "#C0392E20" }]}><MaterialIcons name={item.tipo === "receita" ? "arrow-downward" : "arrow-upward"} size={18} color={item.tipo === "receita" ? (isDark ? "#24A873" : novoTema.success) : novoTema.error} /></View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={[styles.agendaItemTitle, { color: novoTema.text }]} numberOfLines={1}>{item.descricao}</Text>
                    <Text style={[styles.agendaItemMeta, { color: novoTema.textMuted }]}>{item.origem} · {item.status}</Text>
                  </View>
                  <Text style={[styles.agendaItemValue, { color: item.tipo === "receita" ? (isDark ? "#24A873" : novoTema.success) : novoTema.error }]}>{item.tipo === "receita" ? "+" : "−"}{formatarValorPrivado(item.valor)}</Text>
                </View>
              ))}
            </ScrollView>
            </>)}
          </View>
        </View>
      </FinFlowPopup>
      )}

      {/* MODAL LANÇAMENTOS VENCIDOS */}
      {modalVencidosVisivel && !temPopupPrioritario && (
      <FinFlowPopup
        animationType="fade"
        transparent
        visible
        onRequestClose={() => setModalVencidosVisivel(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.accountScopePanel, FinFlowShadow, { backgroundColor: novoTema.surface, borderColor: novoTema.border, alignItems: "center", padding: 24, maxHeight: undefined }]}>
            <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: "#C0392E22", alignItems: "center", justifyContent: "center", marginBottom: 14 }}>
              <MaterialIcons name="warning-amber" size={28} color={novoTema.error} />
            </View>
            <Text style={{ color: novoTema.text, fontSize: 18, fontWeight: "900", marginBottom: 8, textAlign: "center" }}>
              Lançamentos vencidos
            </Text>
            <Text style={{ color: novoTema.textMuted, textAlign: "center", fontSize: 14, lineHeight: 21, marginBottom: 22 }}>
              Você tem{" "}
              <Text style={{ color: novoTema.error, fontWeight: "800" }}>{qtdVencidas}</Text>{" "}
              lançamento{qtdVencidas > 1 ? "s" : ""} vencido{qtdVencidas > 1 ? "s" : ""} sem resolver.
            </Text>
            <TouchableOpacity
              style={{ width: "100%", minHeight: 50, backgroundColor: novoTema.primary, borderRadius: FinFlowRadius.medium, alignItems: "center", justifyContent: "center", marginBottom: 10 }}
              onPress={() => {
                navigateFromFlow({ pathname: "/(tabs)/transacoes", params: { filtroPeriodo: "atrasados" } } as any);
              }}
            >
              <Text style={{ color: "#FFF", fontWeight: "800", fontSize: 15 }}>Ver no Histórico</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={{ width: "100%", minHeight: 46, alignItems: "center", justifyContent: "center" }}
              onPress={() => setModalVencidosVisivel(false)}
            >
              <Text style={{ color: novoTema.textMuted, fontWeight: "700", fontSize: 14 }}>Ver depois</Text>
            </TouchableOpacity>
          </View>
        </View>
      </FinFlowPopup>
      )}

      {confirmarEdicaoSaldo && (
      <FinFlowPopup
        animationType="fade"
        transparent
        visible
        onRequestClose={() => setConfirmarEdicaoSaldo(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { backgroundColor: Cores.cardFundo, borderTopWidth: 4, borderTopColor: novoTema.info }]}>
            <View style={{ alignItems: "center", marginBottom: 14 }}>
              <View style={{ width: 58, height: 58, borderRadius: 29, backgroundColor: "#457B9D22", alignItems: "center", justifyContent: "center", marginBottom: 10 }}>
                <MaterialIcons name="account-balance-wallet" size={30} color={novoTema.info} />
              </View>
              <Text style={{ color: Cores.textoPrincipal, fontSize: 18, fontWeight: "bold" }}>
                Editar saldo inicial
              </Text>
            </View>
            <Text style={{ color: Cores.textoSecundario, textAlign: "center", fontSize: 14, lineHeight: 21, marginBottom: 22 }}>
              Alterar o saldo inicial afeta o cálculo do saldo atual e dos relatórios desta conta. Deseja continuar?
            </Text>
            <TouchableOpacity
              style={{ backgroundColor: novoTema.info, paddingVertical: 14, borderRadius: 10, alignItems: "center", marginBottom: 9 }}
              onPress={() => {
                setConfirmarEdicaoSaldo(false);
                setEditandoSaldoConta(true);
              }}
            >
              <Text style={{ color: "#FFF", fontWeight: "bold", fontSize: 15 }}>Sim, editar saldo</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={{ backgroundColor: Cores.pillFundo, paddingVertical: 14, borderRadius: 10, alignItems: "center" }}
              onPress={() => setConfirmarEdicaoSaldo(false)}
            >
              <Text style={{ color: Cores.textoSecundario, fontWeight: "bold", fontSize: 15 }}>Cancelar</Text>
            </TouchableOpacity>
          </View>
        </View>
      </FinFlowPopup>
      )}

      {/* MODAL NOVA TRANSAÇÃO */}
      {modalTransVisivel && (
      <Modal animationType="slide" transparent visible onRequestClose={() => setModalTransVisivel(false)}>
        <View ref={transactionOverlayRef} style={[styles.transactionOverlay, { paddingBottom: transactionTecladoAndroid }]}>
          <View style={[styles.transactionSheet, { backgroundColor: Cores.cardFundo, borderColor: Cores.borda }]}>
            <View style={[styles.transactionHandle, { backgroundColor: Cores.borda }]} />
            <KeyboardAvoidingView style={styles.transactionKeyboardArea} enabled={Platform.OS === "ios"} behavior="padding">
            <View style={styles.transactionHeader}>
              <View style={[styles.transactionHeaderIcon, { backgroundColor: `${corTipoTransacao}22` }]}>
                <MaterialIcons name="swap-horiz" size={24} color={corTipoTransacao} />
              </View>
              <View style={styles.transactionHeaderCopy}>
                <Text style={[styles.transactionTitle, { color: Cores.textoPrincipal }]}>Nova transação</Text>
                <Text style={[styles.transactionSubtitle, { color: Cores.textoSecundario }]}>Registre ou agende uma movimentação.</Text>
              </View>
              <TouchableOpacity style={[styles.transactionClose, { backgroundColor: Cores.pillFundo }]} onPress={() => setModalTransVisivel(false)} accessibilityLabel="Fechar">
                <MaterialIcons name="close" size={22} color={Cores.textoSecundario} />
              </TouchableOpacity>
            </View>
            <ScrollView
              ref={transactionFormRef}
              style={styles.transactionFormScroll}
              contentContainerStyle={[
                styles.transactionForm,
                transactionKeyboardVisivel && styles.transactionFormKeyboardSpace,
              ]}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
              onScroll={onScrollTransacao}
              scrollEventThrottle={16}
            >
              <Text style={[styles.transactionSectionLabel, { color: Cores.textoSecundario }]}>Tipo de movimentação</Text>
              <View style={[styles.typeSelector, styles.transactionSelector, { borderColor: novoTema.fieldBorder, backgroundColor: Cores.pillFundo }]}>
                <TouchableOpacity style={[styles.typeButton, styles.transactionTypeButton, tipoTransacao === "despesa" && { backgroundColor: novoTema.danger }]} onPress={() => { setTipoTransacao("despesa"); setCatSelecionadaId(null); }}>
                  <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.typeButtonText, tipoTransacao === "despesa" ? { color: "#FFF" } : { color: Cores.textoSecundario }]}>Despesa</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.typeButton, styles.transactionTypeButton, tipoTransacao === "receita" && { backgroundColor: novoTema.success }]} onPress={() => { setTipoTransacao("receita"); setCatSelecionadaId(null); }}>
                  <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.typeButtonText, tipoTransacao === "receita" ? { color: "#FFF" } : { color: Cores.textoSecundario }]}>Receita</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.typeButton, styles.transactionTypeButton, tipoTransacao === "transferencia" && styles.transferSelected]} onPress={() => setTipoTransacao("transferencia")}>
                  <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.typeButtonText, tipoTransacao === "transferencia" ? { color: "#FFF" } : { color: Cores.textoSecundario }]}>Transferência</Text>
                </TouchableOpacity>
              </View>
              <Text style={[styles.transactionSectionLabel, { color: Cores.textoSecundario }]}>Repetição</Text>
              <View style={[styles.typeSelector, styles.transactionSelector, { borderColor: novoTema.fieldBorder, backgroundColor: Cores.pillFundo }]}>
                {(["unica", "parcelada", "fixa"] as const).map((freq) => (
                  <TouchableOpacity key={freq} style={[styles.freqButton, styles.transactionChoice, frequencia === freq && { backgroundColor: corTipoTransacao }]} onPress={() => {
                    setFrequencia(freq);
                    if (freq !== "unica") setFoiPago(false);
                  }}>
                    <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.freqButtonText, frequencia === freq ? { color: "#FFF" } : { color: Cores.textoSecundario }]}>
                      {freq === "unica" ? "Única" : freq === "parcelada" ? "Parcelada" : "Fixa"}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              {(frequencia === "fixa" || frequencia === "parcelada") && (
                <>
                  <Text style={[styles.transactionSectionLabel, { color: Cores.textoSecundario }]}>Periodicidade</Text>
                  <View style={[styles.typeSelector, styles.transactionSelector, { borderColor: novoTema.fieldBorder, backgroundColor: Cores.pillFundo }]}>
                    {(["semanal", "mensal", "anual"] as const).map((periodo) => {
                      const selecionado = (frequencia === "fixa" ? frequenciaFixa : frequenciaParcelada) === periodo;
                      return (
                        <TouchableOpacity
                          key={periodo}
                          style={[styles.freqButton, styles.transactionChoice, selecionado && { backgroundColor: corTipoTransacao }]}
                          onPress={() => (frequencia === "fixa" ? setFrequenciaFixa(periodo) : setFrequenciaParcelada(periodo))}
                          accessibilityRole="button"
                          accessibilityState={{ selected: selecionado }}
                        >
                          <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.freqButtonText, { color: selecionado ? "#FFF" : Cores.textoSecundario }]}>
                            {periodo === "semanal" ? "Semanal" : periodo === "mensal" ? "Mensal" : "Anual"}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </>
              )}
              {frequencia === "unica" && (
                <>
                  <Text style={[styles.transactionSectionLabel, { color: Cores.textoSecundario }]}>Status</Text>
                  <View style={[styles.typeSelector, styles.transactionSelector, { borderColor: novoTema.fieldBorder, backgroundColor: Cores.pillFundo }]}>
                    <TouchableOpacity style={[styles.freqButton, styles.transactionChoice, foiPago && { backgroundColor: corTipoTransacao }]} onPress={() => setFoiPago(true)}>
                      <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.freqButtonText, foiPago ? { color: "#FFF" } : { color: Cores.textoSecundario }]}>{tipoTransacao === "receita" ? "Já Recebido" : "Já Pago"}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={[styles.freqButton, styles.transactionChoice, !foiPago && { backgroundColor: corTipoTransacao }]} onPress={() => setFoiPago(false)}>
                      <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.freqButtonText, !foiPago ? { color: "#FFF" } : { color: Cores.textoSecundario }]}>{tipoTransacao === "receita" ? "A Receber" : "A Pagar"}</Text>
                    </TouchableOpacity>
                  </View>
                  {!foiPago && tipoTransacao !== "transferencia" && (
                    <OpcaoIncerto
                      marcado={incertoNovo}
                      onAlternar={() => setIncertoNovo((atual) => !atual)}
                      cores={{ texto: Cores.textoPrincipal, textoSecundario: Cores.textoSecundario, borda: novoTema.fieldBorder, fundo: Cores.inputFundo }}
                    />
                  )}
                </>
              )}

              {tipoTransacao !== "transferencia" && (
                <CampoContato
                  key={tipoTransacao}
                  tipo={tipoTransacao}
                  valor={contatoNovo}
                  onMudar={setContatoNovo}
                  cores={{ texto: Cores.textoPrincipal, textoSecundario: Cores.textoSecundario, borda: novoTema.fieldBorder, fundo: Cores.inputFundo, cartao: Cores.cardFundo }}
                />
              )}

              <Text style={[styles.transactionSectionLabel, { color: Cores.textoSecundario }]}>Detalhes</Text>
              <View style={[styles.transactionInputWrap, { backgroundColor: Cores.inputFundo, borderColor: novoTema.fieldBorder }]}>
                <MaterialIcons name="notes" size={19} color={Cores.textoSecundario} />
                <TextInput style={[styles.transactionTextInput, { color: Cores.textoPrincipal }]} placeholder="Descrição" placeholderTextColor={Cores.textoSecundario} value={descTransacao} onChangeText={setDescTransacao} />
              </View>

              <TouchableOpacity
                style={[styles.transactionInputWrap, { backgroundColor: Cores.inputFundo, borderColor: novoTema.fieldBorder }]}
                onPress={() => {
                  setMesExibidoTransacao(dataSelecionada);
                  setSeletorPeriodoTransacaoVisivel(false);
                  setMostrarCalendario(true);
                }}
              >
                <MaterialIcons name="calendar-today" size={19} color={corTipoTransacao} />
                <Text style={[styles.datePickerText, { color: Cores.textoPrincipal }]}>{formatarDataBR(dataSelecionada)}</Text>
                <MaterialIcons name="chevron-right" size={20} color={Cores.textoSecundario} style={{ marginLeft: "auto" }} />
              </TouchableOpacity>
              {mostrarCalendario && (
              <FinFlowPopup animationType="fade" transparent visible onRequestClose={() => setMostrarCalendario(false)}>
                <View style={styles.modalOverlay}>
                  <View style={[styles.datePickerPanel, FinFlowShadow, { backgroundColor: Cores.cardFundo, borderColor: Cores.borda }]}>
                    <View style={styles.agendaHeader}>
                      <View style={[styles.agendaHeaderIcon, { backgroundColor: `${corTipoTransacao}22` }]}>
                        <MaterialIcons name="calendar-month" size={22} color={corTipoTransacao} />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.agendaTitle, { color: Cores.textoPrincipal }]}>Selecionar data</Text>
                        <Text style={[styles.agendaSubtitle, { color: Cores.textoSecundario }]}>Escolha o dia do lançamento.</Text>
                      </View>
                      <TouchableOpacity style={[styles.agendaClose, { backgroundColor: Cores.pillFundo }]} onPress={() => setMostrarCalendario(false)} accessibilityLabel="Fechar calendário">
                        <MaterialIcons name="close" size={20} color={Cores.textoSecundario} />
                      </TouchableOpacity>
                    </View>
                    <View style={[styles.agendaCalendar, { backgroundColor: Cores.pillFundo, borderColor: novoTema.fieldBorder }]}>
                      <View style={styles.agendaMonthRow}>
                        <TouchableOpacity style={styles.agendaMonthArrow} onPress={() => setMesExibidoTransacao((data) => new Date(data.getFullYear(), data.getMonth() - 1, 1))} accessibilityLabel="Mês anterior">
                          <MaterialIcons name="chevron-left" size={22} color={Cores.textoPrincipal} />
                        </TouchableOpacity>
                        <TouchableOpacity style={[styles.agendaPeriodButton, { borderColor: novoTema.fieldBorder }]} onPress={() => setSeletorPeriodoTransacaoVisivel((visivel) => !visivel)} accessibilityLabel="Selecionar mês e ano">
                          <Text style={[styles.agendaMonthTitle, { color: Cores.textoPrincipal }]}>{mesesEmPortugues[mesExibidoTransacao.getMonth()]} {mesExibidoTransacao.getFullYear()}</Text>
                          <MaterialIcons name={seletorPeriodoTransacaoVisivel ? "keyboard-arrow-up" : "keyboard-arrow-down"} size={18} color={Cores.textoSecundario} />
                        </TouchableOpacity>
                        <TouchableOpacity style={styles.agendaMonthArrow} onPress={() => setMesExibidoTransacao((data) => new Date(data.getFullYear(), data.getMonth() + 1, 1))} accessibilityLabel="Próximo mês">
                          <MaterialIcons name="chevron-right" size={22} color={Cores.textoPrincipal} />
                        </TouchableOpacity>
                      </View>
                      {seletorPeriodoTransacaoVisivel ? (
                        <View>
                          <View style={styles.agendaYearRow}>
                            <TouchableOpacity style={styles.agendaMonthArrow} onPress={() => setMesExibidoTransacao((data) => new Date(data.getFullYear() - 1, data.getMonth(), 1))} accessibilityLabel="Ano anterior">
                              <MaterialIcons name="chevron-left" size={23} color={Cores.textoPrincipal} />
                            </TouchableOpacity>
                            <Text style={[styles.agendaYearText, { color: Cores.textoPrincipal }]}>{mesExibidoTransacao.getFullYear()}</Text>
                            <TouchableOpacity style={styles.agendaMonthArrow} onPress={() => setMesExibidoTransacao((data) => new Date(data.getFullYear() + 1, data.getMonth(), 1))} accessibilityLabel="Próximo ano">
                              <MaterialIcons name="chevron-right" size={23} color={Cores.textoPrincipal} />
                            </TouchableOpacity>
                          </View>
                          <View style={styles.agendaMonthGrid}>
                            {mesesEmPortugues.map((mes, indice) => {
                              const ativo = indice === mesExibidoTransacao.getMonth();
                              return (
                                <TouchableOpacity key={mes} style={[styles.agendaMonthOption, ativo && { backgroundColor: corTipoTransacao }]} onPress={() => { setMesExibidoTransacao((data) => new Date(data.getFullYear(), indice, 1)); setSeletorPeriodoTransacaoVisivel(false); }}>
                                  <Text style={[styles.agendaMonthOptionText, { color: ativo ? "#FFF" : Cores.textoPrincipal }]}>{mes.slice(0, 3)}</Text>
                                </TouchableOpacity>
                              );
                            })}
                          </View>
                        </View>
                      ) : (<>
                      <View style={styles.agendaWeekRow}>{["D", "S", "T", "Q", "Q", "S", "S"].map((dia, indice) => <Text key={`${dia}-${indice}`} style={[styles.agendaWeekDay, { color: Cores.textoSecundario }]}>{dia}</Text>)}</View>
                      <View style={styles.agendaDaysGrid}>
                        {diasCalendarioTransacao.map((dia, indice) => {
                          if (dia === null) return <View key={`vazio-${indice}`} style={styles.agendaDayCell} />;
                          const selecionado = dia === dataSelecionada.getDate()
                            && mesExibidoTransacao.getMonth() === dataSelecionada.getMonth()
                            && mesExibidoTransacao.getFullYear() === dataSelecionada.getFullYear();
                          return (
                            <TouchableOpacity
                              key={`dia-${dia}`}
                              style={styles.agendaDayCell}
                              onPress={() => {
                                setDataSelecionada(new Date(mesExibidoTransacao.getFullYear(), mesExibidoTransacao.getMonth(), dia));
                                setMostrarCalendario(false);
                              }}
                              accessibilityLabel={`Selecionar dia ${dia}`}
                            >
                              <View style={[styles.agendaDayCircle, selecionado && { backgroundColor: corTipoTransacao }]}>
                                <Text style={[styles.agendaDayText, { color: selecionado ? "#FFF" : Cores.textoPrincipal }]}>{dia}</Text>
                              </View>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                      </>)}
                    </View>
                  </View>
                </View>
              </FinFlowPopup>
              )}
              <View style={styles.rowInputs}>
                <View style={[styles.transactionInputWrap, { backgroundColor: Cores.inputFundo, borderColor: novoTema.fieldBorder, flex: 1 }]}>
                  <View style={[styles.transactionCurrency, { backgroundColor: `${corTipoTransacao}22` }]}><Text style={{ color: corTipoTransacao, fontSize: 12, fontWeight: "900" }}>R$</Text></View>
                  <TextInput
                    style={[styles.transactionTextInput, { color: Cores.textoPrincipal, fontSize: 17, fontWeight: "700" }]}
                    placeholder="0,00"
                    placeholderTextColor={Cores.textoSecundario}
                    value={valorTransacao}
                    onChangeText={(texto) => setValorTransacao(formatarEntradaMoeda(texto))}
                    keyboardType="number-pad"
                    onFocus={() => {
                      // Segunda tentativa para aparelhos em que o evento do
                      // teclado chega antes de o modal terminar o novo layout.
                      mostrarCampoTransacaoAcimaDoTeclado(320);
                    }}
                    onBlur={() => {
                      // Sem isso, o formulário fica preso na posição rolada
                      // pro campo de Valor depois que o usuário termina de
                      // digitar, escondendo Tipo/Repetição/Status.
                      transactionFormRef.current?.scrollTo({ y: 0, animated: true });
                    }}
                    selectTextOnFocus={false}
                  />
                </View>
              </View>
              {frequencia === "parcelada" && (
                <>
                  <Text style={[styles.transactionSectionLabel, { color: Cores.textoSecundario }]}>O valor informado representa</Text>
                  <View style={[styles.typeSelector, styles.transactionSelector, { borderColor: novoTema.fieldBorder, backgroundColor: Cores.pillFundo }]}>
                    {(["parcela", "total"] as const).map((modo) => (
                      <TouchableOpacity key={modo} style={[styles.freqButton, styles.transactionChoice, modoValorParcelado === modo && { backgroundColor: corTipoTransacao }]} onPress={() => setModoValorParcelado(modo)}>
                        <Text style={[styles.freqButtonText, { color: modoValorParcelado === modo ? "#FFF" : Cores.textoSecundario }]}>{modo === "parcela" ? "Valor da parcela" : "Valor total"}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                  <Text style={[styles.transactionSectionLabel, { color: Cores.textoSecundario }]}>Número de parcelas</Text>
                  <TextInput
                    style={[styles.transactionPlainInput, { backgroundColor: Cores.inputFundo, borderColor: novoTema.fieldBorder, color: Cores.textoPrincipal }]}
                    placeholder="Ex: 3"
                    placeholderTextColor={Cores.textoSecundario}
                    value={numParcelas}
                    onChangeText={setNumParcelas}
                    keyboardType="numeric"
                    // Ficava atrás do teclado: rola o formulário até o campo.
                    onFocus={() => mostrarCampoTransacaoAcimaDoTeclado(320)}
                  />
                </>
              )}
              {frequencia === "parcelada" && valorTransacao && numParcelas && valorDaEntradaMoeda(valorTransacao) > 0 && !isNaN(parseInt(numParcelas)) && (
                <Text style={{ color: Cores.textoSecundario, fontSize: 12, marginTop: -10, marginBottom: 10, textAlign: "right" }}>
                  {modoValorParcelado === "parcela"
                    ? `Total: ${fmtReais(valorDaEntradaMoeda(valorTransacao) * parseInt(numParcelas))}`
                    : `${parseInt(numParcelas)}x de ${fmtReais(valorDaEntradaMoeda(valorTransacao) / parseInt(numParcelas))}`}
                </Text>
              )}

              <Text style={[styles.transactionSectionLabel, { color: Cores.textoSecundario }]}>{tipoTransacao === "transferencia" ? "Conta de origem" : "Conta"}</Text>
              {contasAtivas.length === 0 ? (
                <TouchableOpacity
                  style={[styles.transactionEmptyAction, styles.transactionEmptyActionBlock, { backgroundColor: `${novoTema.primary}16`, borderColor: novoTema.primary }]}
                  onPress={() => setModalContaVisivel(true)}
                  accessibilityRole="button"
                  accessibilityLabel="Criar minha primeira conta"
                >
                  <View style={[styles.transactionEmptyActionIcon, { backgroundColor: `${novoTema.primary}22` }]}>
                    <MaterialIcons name="add" size={19} color={novoTema.primary} />
                  </View>
                  <Text style={[styles.transactionEmptyActionText, { color: novoTema.primaryDark }]}>Criar minha primeira conta</Text>
                  <MaterialIcons name="chevron-right" size={19} color={novoTema.primary} />
                </TouchableOpacity>
              ) : (
                <SeletorLista
                  rotulo={tipoTransacao === "transferencia" ? "Conta de origem" : "Conta"}
                  placeholder="Escolha a conta"
                  iconePadrao="account-balance-wallet"
                  // Cada conta aparece com a cor escolhida para ela, como nas outras telas.
                  opcoes={contasAtivas.map((conta) => ({ id: conta.id, titulo: conta.nome, cor: conta.cor ?? undefined, icone: "account-balance-wallet" }))}
                  selecionadoId={contaSelecionadaId}
                  onSelecionar={(opcao) => {
                    const novaOrigem = Number(opcao.id);
                    setContaSelecionadaId(novaOrigem);
                    // Origem e destino não podem ser a mesma conta.
                    if (contaDestinoId === novaOrigem) setContaDestinoId(null);
                  }}
                  corDestaque={corTipoTransacao}
                  cores={coresSeletor}
                />
              )}

              {tipoTransacao === "transferencia" ? (
                <>
                  <Text style={[styles.transactionSectionLabel, { color: Cores.textoSecundario }]}>Conta ou objetivo de destino</Text>
                  <SeletorLista
                    rotulo="Destino"
                    placeholder="Escolha a conta ou o objetivo"
                    iconePadrao="call-made"
                    opcoes={[
                      ...contasAtivas
                        .filter((conta) => conta.id !== contaSelecionadaId)
                        .map((conta) => ({ id: `conta-${conta.id}`, titulo: conta.nome, grupo: "Contas", cor: conta.cor ?? undefined, icone: "account-balance-wallet" })),
                      ...caixinhas.map((caixa) => ({ id: `objetivo-${caixa.id}`, titulo: caixa.nome, grupo: caixa.status === "concluido" ? "Objetivos concluídos" : "Objetivos ativos", cor: caixa.cor, icone: caixa.icone })),
                    ]}
                    selecionadoId={caixinhaDestinoId ? `objetivo-${caixinhaDestinoId}` : contaDestinoId ? `conta-${contaDestinoId}` : null}
                    onSelecionar={(opcao) => {
                      const [tipoDestino, idDestino] = String(opcao.id).split("-");
                      if (tipoDestino === "objetivo") {
                        setCaixinhaDestinoId(Number(idDestino));
                        setContaDestinoId(null);
                      } else {
                        setContaDestinoId(Number(idDestino));
                        setCaixinhaDestinoId(null);
                      }
                    }}
                    corDestaque={corTipoTransacao}
                    cores={coresSeletor}
                  />
                </>
              ) : (
                <>
                  <Text style={[styles.transactionSectionLabel, { color: Cores.textoSecundario }]}>Categoria</Text>
                  {categorias.filter((c) => c.ativa !== 0 && c.tipo === tipoTransacao).length === 0 ? (
                    <TouchableOpacity
                      style={[styles.transactionEmptyAction, styles.transactionEmptyActionBlock, { backgroundColor: `${novoTema.primary}16`, borderColor: novoTema.primary }]}
                      onPress={() => {
                        setTipoNovaCategoria(tipoTransacao);
                        setModalCatVisivel(true);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel="Criar minha primeira categoria"
                    >
                      <View style={[styles.transactionEmptyActionIcon, { backgroundColor: `${novoTema.primary}22` }]}>
                        <MaterialIcons name="add" size={19} color={novoTema.primary} />
                      </View>
                      <Text style={[styles.transactionEmptyActionText, { color: novoTema.primaryDark }]}>Criar minha primeira categoria</Text>
                      <MaterialIcons name="chevron-right" size={19} color={novoTema.primary} />
                    </TouchableOpacity>
                  ) : (
                    <SeletorLista
                      rotulo="Categoria"
                      placeholder="Escolha a categoria"
                      opcoes={categorias
                        .filter((c) => c.ativa !== 0 && c.tipo === tipoTransacao)
                        .map((cat) => ({ id: cat.id, titulo: cat.nome, cor: cat.cor, icone: cat.icone || "label" }))}
                      selecionadoId={catSelecionadaId}
                      onSelecionar={(opcao) => setCatSelecionadaId(Number(opcao.id))}
                      corDestaque={corTipoTransacao}
                      cores={coresSeletor}
                    />
                  )}
                </>
              )}

              <View style={styles.transactionActions}>
                <Button title="Cancelar" color={Cores.textoSecundario} onPress={() => setModalTransVisivel(false)} disabled={loadingTrans} style={styles.transactionActionButton} />
                <Button title={loadingTrans ? "Aguarde..." : (!foiPago || frequencia !== "unica" ? "Agendar" : "Registrar")} color={corTipoTransacao} onPress={salvarTransacao} disabled={loadingTrans} style={styles.transactionActionButton} />
              </View>
            </ScrollView>
            </KeyboardAvoidingView>
          </View>
        </View>
      </Modal>
      )}
      {modalIaEmBreve && (
      <FinFlowPopup animationType="fade" transparent visible onRequestClose={() => setModalIaEmBreve(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { backgroundColor: Cores.cardFundo, maxWidth: 390, alignItems: "center", borderTopWidth: 4, borderTopColor: "#7C6FF0" }]}>
            <View style={{ width: 68, height: 68, borderRadius: 24, backgroundColor: "#7C6FF022", alignItems: "center", justifyContent: "center", marginBottom: 14 }}>
              <MaterialIcons name="auto-awesome" size={36} color="#7C6FF0" />
            </View>
            <Text style={[styles.modalTitle, { color: Cores.textoPrincipal, marginBottom: 8 }]}>Finn</Text>
            <View style={{ backgroundColor: "#7C6FF022", borderRadius: 20, paddingHorizontal: 14, paddingVertical: 6, marginBottom: 14 }}>
              <Text style={{ color: "#7C6FF0", fontWeight: "900", letterSpacing: 1 }}>SMART E PREMIUM</Text>
            </View>
            <Text style={{ color: Cores.textoSecundario, textAlign: "center", lineHeight: 21, marginBottom: 20 }}>
              A IA financeira prepara lançamentos e consultas com confirmação segura. O recurso está disponível conforme o seu plano.
            </Text>
            <TouchableOpacity style={{ width: "100%", minHeight: 50, borderRadius: 12, backgroundColor: "#7C6FF0", alignItems: "center", justifyContent: "center" }} onPress={() => setModalIaEmBreve(false)}>
              <Text style={{ color: "#FFF", fontWeight: "800" }}>Entendi</Text>
            </TouchableOpacity>
          </View>
        </View>
      </FinFlowPopup>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  container: { flex: 1, padding: 16 },
  homeHero: { borderRadius: 24, padding: 20, paddingBottom: 24, overflow: "hidden", minHeight: 190 },
  homeHeroContent: { zIndex: 2 },
  homeHeroTop: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between" },
  homeHeroGreeting: { color: "#FFF", fontSize: 20, fontWeight: "800" },
  homeMonthButton: { flexDirection: "row", alignItems: "center", marginTop: 3, alignSelf: "flex-start" },
  homeMonthText: { color: "rgba(255,255,255,0.78)", fontSize: 12, textTransform: "capitalize" },
  homeBalanceLabel: { color: "rgba(255,255,255,0.72)", fontSize: 12, marginTop: 22 },
  homeBalanceRow: { flexDirection: "row", alignItems: "center", gap: 10, alignSelf: "flex-start" },
  homeBalanceValue: { color: "#FFF", fontSize: 36, fontWeight: "900", letterSpacing: -0.5, marginTop: 2 },
  homeBalanceVisibility: { width: 36, height: 36, borderRadius: 18, backgroundColor: "rgba(255,255,255,0.14)", alignItems: "center", justifyContent: "center", marginTop: 2 },
  homeHeroTrend: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: 9, backgroundColor: "rgba(0,0,0,0.13)", borderRadius: 14, paddingHorizontal: 9, paddingVertical: 5, alignSelf: "flex-start" },
  homeHeroTrendText: { color: "#B8F4D7", fontSize: 10, fontWeight: "600" },
  homeActions: { marginHorizontal: 10, marginTop: -12, borderRadius: 20, borderWidth: 1, paddingVertical: 14, paddingHorizontal: 8, flexDirection: "row", justifyContent: "space-around", elevation: 6 },
  homeActionItem: { flex: 1, alignItems: "center", gap: 7, overflow: "visible" },
  homeActionIcon: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  homeActionFinnPortrait: { width: 44, height: 44, borderRadius: 22, borderWidth: 1.5, borderColor: "#6EA8FF", backgroundColor: "#102A45", overflow: "visible", alignItems: "center", justifyContent: "center" },
  homeActionFinnPortraitImage: { width: 55, height: 55, marginTop: -7 },
  homeActionLabel: { fontSize: 11, fontWeight: "700" },
  homeActionAlert: { position: "absolute", right: 1, top: 1, width: 9, height: 9, borderRadius: 5, backgroundColor: "#EE4B4B", borderWidth: 1.5, borderColor: "#FFF" },
  homeMonthCard: { marginTop: 14, borderRadius: 20, borderWidth: 1, padding: 16, elevation: 2 },
  homeSectionTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 15 },
  homeSectionTitle: { fontSize: 15, fontWeight: "800" },
  homeCalendarIcon: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  homeMonthMetrics: { flexDirection: "row", justifyContent: "space-between" },
  homeMetricColumn: { flex: 1, minWidth: 0 },
  homeMetricInfoButton: { borderRadius: 10, paddingVertical: 2 },
  homeMetricLabelRow: { flexDirection: "row", alignItems: "center", gap: 3 },
  homeMetricLabel: { fontSize: 10, marginBottom: 4 },
  homeMetricValue: { fontSize: 14, fontWeight: "800" },
  homeMonthTrack: { height: 5, borderRadius: 3, overflow: "hidden", flexDirection: "row", marginTop: 14 },
  agendaPanel: { width: "92%", maxWidth: 520, maxHeight: "88%", borderRadius: 24, borderWidth: 1, padding: 18, elevation: 12 },
  datePickerPanel: { width: "90%", maxWidth: 380, borderRadius: 24, borderWidth: 1, padding: 18, elevation: 12 },
  agendaHeader: { flexDirection: "row", alignItems: "center", gap: 11, marginBottom: 15 },
  agendaHeaderIcon: { width: 42, height: 42, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  agendaTitle: { fontSize: 18, fontWeight: "900" },
  agendaSubtitle: { fontSize: 11, marginTop: 2 },
  agendaClose: { width: 38, height: 38, borderRadius: 19, alignItems: "center", justifyContent: "center" },
  agendaCalendar: { borderWidth: 1, borderRadius: 18, padding: 11 },
  agendaMonthRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8 },
  agendaMonthArrow: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  agendaPeriodButton: { minHeight: 35, minWidth: 150, borderRadius: 12, borderWidth: 1, paddingHorizontal: 11, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 3 },
  agendaMonthTitle: { fontSize: 14, fontWeight: "900", textTransform: "capitalize" },
  agendaYearRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 22, marginBottom: 8 },
  agendaYearText: { fontSize: 17, fontWeight: "900", minWidth: 56, textAlign: "center" },
  agendaMonthGrid: { flexDirection: "row", flexWrap: "wrap", rowGap: 7 },
  agendaMonthOption: { width: "25%", height: 34, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  agendaMonthOptionText: { fontSize: 11, fontWeight: "800", textTransform: "capitalize" },
  agendaWeekRow: { flexDirection: "row" },
  agendaWeekDay: { width: `${100 / 7}%`, textAlign: "center", fontSize: 9, fontWeight: "900", paddingVertical: 4 },
  agendaDaysGrid: { flexDirection: "row", flexWrap: "wrap" },
  agendaDayCell: { width: `${100 / 7}%`, height: 38, alignItems: "center", justifyContent: "center" },
  agendaDayCircle: { width: 29, height: 29, borderRadius: 15, alignItems: "center", justifyContent: "center" },
  agendaDayText: { fontSize: 12, fontWeight: "700" },
  agendaDayDot: { position: "absolute", bottom: 1, width: 4, height: 4, borderRadius: 2 },
  agendaFilters: { minHeight: 42, borderRadius: 14, borderWidth: 1, padding: 3, flexDirection: "row", marginTop: 10 },
  agendaFilterOption: { flex: 1, minWidth: 0, borderRadius: 10, alignItems: "center", justifyContent: "center", paddingHorizontal: 3 },
  agendaFilterText: { fontSize: 10, fontWeight: "800" },
  agendaSelectedTitle: { fontSize: 13, fontWeight: "900", textTransform: "capitalize", marginTop: 15, marginBottom: 8 },
  agendaItems: { maxHeight: 190 },
  agendaItem: { minHeight: 58, borderRadius: 15, borderWidth: 1, paddingHorizontal: 11, paddingVertical: 9, flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 8 },
  agendaItemIcon: { width: 36, height: 36, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  agendaItemTitle: { fontSize: 13, fontWeight: "800" },
  agendaItemMeta: { fontSize: 10, marginTop: 3 },
  agendaItemValue: { fontSize: 12, fontWeight: "900" },
  agendaEmptyContent: { flexGrow: 1 },
  agendaEmpty: { alignItems: "center", justifyContent: "center", paddingVertical: 18 },
  agendaEmptyTitle: { fontSize: 14, fontWeight: "800", marginTop: 5 },
  agendaEmptyText: { fontSize: 11, textAlign: "center", marginTop: 3 },
  header: { flexDirection: "row", alignItems: "center", marginBottom: 16, backgroundColor: "#15966E", padding: 18, borderRadius: 22, minHeight: 104 },
  greeting: { fontSize: 24, fontWeight: "bold" },
  subtitle: { fontSize: 14, marginTop: 2 },
  iaBotaoFixo: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(255,255,255,0.16)",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 20,
    gap: 5,
    marginLeft: 10,
  },
  iaBotaoTexto: { color: "#FFF", fontWeight: "bold", fontSize: 13 },
  actionGrid: { marginBottom: 18, gap: 10, padding: 4, borderRadius: 18 },
  actionRow: { flexDirection: "row", gap: 10 },
  actionButton: { flex: 1, flexDirection: "row", minHeight: 58, paddingVertical: 12, paddingHorizontal: 8, borderRadius: 16, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  actionButtonFull: { flexDirection: "row", minHeight: 56, paddingVertical: 12, borderRadius: 16, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  faturaVencidaBadge: {
    position: "absolute", right: 8, top: 6, width: 20, height: 20,
    borderRadius: 10, backgroundColor: "#DC2626", borderWidth: 2, borderColor: "#FFF",
    alignItems: "center", justifyContent: "center",
  },
  faturaVencidaBadgeText: { color: "#FFF", fontSize: 12, fontWeight: "900", lineHeight: 14 },
  actionButtonText: { color: "#FFF", fontWeight: "bold", fontSize: 14 },
  mesBotao: { padding: 8, backgroundColor: "rgba(255,255,255,0.1)", borderRadius: 20 },
  mesBotaoModal: { padding: 8, backgroundColor: "rgba(0,0,0,0.05)", borderRadius: 20 },
  mesItem: { width: "23%", alignItems: "center", paddingVertical: 10, borderRadius: 8, marginBottom: 8 },
  balanceCard: { backgroundColor: "#1A1A1A", padding: 20, borderRadius: 22, marginBottom: 20, elevation: 4 },
  balanceTitle: { color: "#999", fontSize: 14, fontWeight: "600", textTransform: "uppercase", letterSpacing: 1 },
  balanceAmount: { color: "#FFF", fontSize: 36, fontWeight: "bold", marginTop: 5 },
  section: { marginBottom: 25 },
  // Folga leve entre o card Visão do mês e o título/alternador da distribuição.
  distribuicaoSecao: { marginTop: 12 },
  sectionHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 15 },
  sectionTitle: { fontSize: 18, fontWeight: "bold" },
  hintText: { fontSize: 12, fontStyle: "italic" },
  emptyText: { fontStyle: "italic", textAlign: "center", marginTop: 10 },
  accountsGrid: { gap: 12, paddingRight: 16 },
  accountsGridSingle: { flexGrow: 1, justifyContent: "center", paddingRight: 0 },
  accountCard: { padding: 18, borderRadius: 18, width: 255, minHeight: 112, elevation: 2, justifyContent: "center" },
  accountName: { fontSize: 16, fontWeight: "600" },
  accountBalance: { fontSize: 20, fontWeight: "bold", marginTop: 4 },
  addContaBtn: { flexDirection: "row", alignItems: "center", paddingHorizontal: 12, paddingVertical: 7, borderRadius: 20, gap: 4 },
  addContaBtnText: { color: "#FFF", fontWeight: "bold", fontSize: 13 },
  graficoCard: { padding: 16, borderRadius: 16, borderWidth: 1, marginBottom: 15 },
  graficoTitulo: { fontSize: 14, fontWeight: "bold" },
  modalOverlay: { flex: 1, backgroundColor: "rgba(0, 0, 0, 0.7)", justifyContent: "center", alignItems: "center" },
  pickerPageShell: { flex: 1, width: "100%" },
  pickerCenterStage: { flex: 1, width: "100%", alignItems: "center", justifyContent: "center", paddingVertical: 72 },
  modalContent: { width: "92%", maxWidth: 520, padding: 22, borderRadius: 22, elevation: 10 },
  balanceExplanationPanel: { width: "92%", maxWidth: 460, borderRadius: 24, borderWidth: 1, padding: 22, elevation: 12 },
  balanceExplanationIcon: { width: 56, height: 56, borderRadius: 18, alignItems: "center", justifyContent: "center", alignSelf: "center", marginBottom: 14 },
  balanceExplanationTitle: { fontSize: 20, lineHeight: 25, fontWeight: "900", textAlign: "center" },
  balanceExplanationText: { fontSize: 13, lineHeight: 20, textAlign: "center", marginTop: 8 },
  // Encolhe dentro da tela e rola; o botão "Entendi" fica sempre visível embaixo.
  balanceExplanationScroll: { flexGrow: 0, flexShrink: 1, marginBottom: 12 },
  balanceExplanationScope: { fontSize: 11, fontWeight: "800", textAlign: "center", marginTop: 6, marginBottom: 14 },
  balanceExplanationMath: { borderWidth: 1, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 12, marginBottom: 18 },
  balanceExplanationMathRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 4 },
  balanceExplanationMathLabel: { fontSize: 13, fontWeight: "600" },
  balanceExplanationMathValue: { fontSize: 14, fontWeight: "800" },
  balanceExplanationMathDivider: { height: 1, marginVertical: 6 },
  balanceExplanationMathTotalLabel: { fontSize: 14, fontWeight: "900" },
  balanceExplanationMathTotal: { fontSize: 17, fontWeight: "900" },
  balanceExplanationSection: { fontSize: 14, fontWeight: "900", marginBottom: 6 },
  balanceExplanationSectionText: { fontSize: 12.5, lineHeight: 19, marginBottom: 16 },
  balanceExplanationNote: { flexDirection: "row", alignItems: "flex-start", gap: 10, borderWidth: 1, borderRadius: 15, padding: 13, marginBottom: 10 },
  balanceExplanationNoteText: { flex: 1, fontSize: 12, lineHeight: 18, fontWeight: "600" },
  balanceExplanationFootnote: { fontSize: 11.5, lineHeight: 17, marginTop: 6, marginBottom: 6 },
  balanceExplanationButton: { minHeight: 50, borderRadius: 14, alignItems: "center", justifyContent: "center", marginTop: "auto" },
  balanceExplanationButtonText: { color: "#FFF", fontSize: 15, fontWeight: "900" },
  // A tela da transação abre pelo FinFlowScreen, que transforma a raiz em
  // página e o PRIMEIRO filho (a folha) em painel de tela cheia. Por isso a
  // folha precisa ser filha direta da raiz; o ajuste do teclado do iOS fica
  // dentro dela. No Android a raiz ganha paddingBottom igual ao trecho
  // coberto pelo teclado (edge-to-edge), e o painel encolhe junto.
  transactionOverlay: { flex: 1, backgroundColor: "rgba(2,12,15,0.78)", justifyContent: "flex-end", alignItems: "center" },
  transactionKeyboardArea: { flex: 1 },
  transactionSheet: {
    width: "100%",
    maxWidth: 620,
    maxHeight: "94%",
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    borderWidth: 1,
    borderBottomWidth: 0,
    paddingTop: 12,
    ...FinFlowShadow,
  },
  transactionHandle: { width: 42, height: 4, borderRadius: 2, alignSelf: "center", marginBottom: 12 },
  transactionHeader: { flexDirection: "row", alignItems: "center", paddingHorizontal: 20, paddingBottom: 16 },
  transactionHeaderIcon: { width: 46, height: 46, borderRadius: 15, alignItems: "center", justifyContent: "center" },
  transactionHeaderCopy: { flex: 1, minWidth: 0, paddingHorizontal: 11 },
  transactionTitle: { fontSize: 20, fontWeight: "900", letterSpacing: -0.3 },
  transactionSubtitle: { fontSize: 10, lineHeight: 15, marginTop: 2 },
  transactionClose: { width: 38, height: 38, borderRadius: 13, alignItems: "center", justifyContent: "center" },
  transactionFormScroll: { flex: 1 },
  transactionForm: { flexGrow: 1, paddingHorizontal: 20, paddingBottom: 32 },
  // Espaço extra só existe enquanto o teclado está aberto: sem isso, o
  // ScrollView não tem pra onde rolar além do fim do conteúdo e o campo de
  // Valor (perto do fim do formulário) fica preso atrás do teclado sem
  // jeito de revelar. Fora dessa hora ele fica de fora, senão o formulário
  // ganha uma área vazia arrastável mesmo com o teclado fechado.
  transactionFormKeyboardSpace: { paddingBottom: 320 },
  transactionSectionLabel: { fontSize: 10, fontWeight: "900", letterSpacing: 0.45, textTransform: "uppercase", marginBottom: 8 },
  transactionSelector: { minHeight: 50, borderRadius: FinFlowRadius.medium, padding: 4, marginBottom: 18 },
  transactionTypeButton: { minHeight: 40, borderRadius: 12 },
  transactionChoice: { minHeight: 40, borderRadius: 12 },
  transactionInputWrap: {
    minHeight: 54,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
    borderRadius: FinFlowRadius.medium,
    paddingHorizontal: 13,
    marginBottom: 13,
  },
  transactionTextInput: { flex: 1, minHeight: 52, fontSize: 15 },
  transactionCurrency: { width: 34, height: 34, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  transactionPlainInput: { minHeight: 52, borderWidth: 1, borderRadius: FinFlowRadius.medium, paddingHorizontal: 14, fontSize: 15, marginBottom: 14 },
  transactionEmptyAction: { minHeight: 50, minWidth: 245, borderWidth: 1.5, borderRadius: 15, paddingHorizontal: 11, flexDirection: "row", alignItems: "center", gap: 9, marginRight: 9 },
  // Fora da antiga fileira horizontal, o atalho ocupa a largura do formulário.
  transactionEmptyActionBlock: { marginRight: 0, marginBottom: 18 },
  // Botão de fechar do modal de contas (era compartilhado com o antigo modal de avisos).
  notificationClose: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  transactionEmptyActionIcon: { width: 32, height: 32, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  transactionEmptyActionText: { flex: 1, fontSize: 13, fontWeight: "900" },
  transactionActions: { flexDirection: "row", gap: 10, marginTop: "auto", paddingTop: 18 },
  transactionActionButton: { flex: 1, minWidth: 0, borderRadius: FinFlowRadius.medium },
  modalTitle: { fontSize: 20, fontWeight: "bold", marginBottom: 15, textAlign: "center" },
  accountScopePanel: { width: "92%", maxWidth: 520, maxHeight: "90%", flexShrink: 1, borderRadius: 24, borderWidth: 1, padding: 20, elevation: 12 },
  accountScopePageShell: { flex: 1, width: "100%" },
  accountScopeCenterStage: { flex: 1, width: "100%", alignItems: "center", justifyContent: "center", paddingVertical: 68 },
  accountScopeHeader: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 16 },
  accountScopeHeaderIcon: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  accountScopeTitle: { fontSize: 18, fontWeight: "900" },
  accountScopeSubtitle: { fontSize: 11, lineHeight: 16, marginTop: 2 },
  accountScopeCreate: { minHeight: 48, borderRadius: 15, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, marginBottom: 16 },
  accountScopeCreateText: { color: "#FFF", fontSize: 13, fontWeight: "900" },
  accountScopeSectionLabel: { fontSize: 9, fontWeight: "900", letterSpacing: 0.8, marginBottom: 8 },
  accountScopeList: { maxHeight: 330, flexShrink: 1, minHeight: 0, marginTop: 8 },
  categoriaDetalheResumo: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", borderRadius: 16, paddingHorizontal: 14, paddingVertical: 12, marginBottom: 6 },
  categoriaDetalheTotal: { fontSize: 20, fontWeight: "900" },
  categoriaDetalhePercentual: { fontSize: 16, fontWeight: "900" },
  categoriaDetalheLista: { maxHeight: 420, flexShrink: 1, minHeight: 0 },
  categoriaDetalheItem: { flexDirection: "row", alignItems: "center", gap: 11, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  categoriaDetalheData: { width: 42, height: 42, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  categoriaDetalheDia: { fontSize: 14, lineHeight: 16, fontWeight: "900" },
  categoriaDetalheMes: { fontSize: 9, fontWeight: "800", letterSpacing: 0.4 },
  categoriaDetalheDescricao: { fontSize: 13, lineHeight: 17, fontWeight: "700" },
  categoriaDetalheMeta: { fontSize: 11, lineHeight: 15, marginTop: 2 },
  categoriaDetalheValor: { fontSize: 13, fontWeight: "900", marginLeft: 6 },
  categoriaDetalheVazio: { fontSize: 13, textAlign: "center", paddingVertical: 24 },
  accountScopeOption: { minHeight: 54, borderRadius: 15, borderWidth: 1, paddingHorizontal: 13, paddingVertical: 9, flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 8 },
  accountScopeManagedOption: { minHeight: 62, borderRadius: 15, borderWidth: 1, paddingLeft: 13, paddingRight: 8, flexDirection: "row", alignItems: "center", marginBottom: 8 },
  accountScopeSelectArea: { flex: 1, minWidth: 0, minHeight: 60, flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8 },
  accountScopeNameRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  accountScopeManageButton: { width: 36, height: 36, borderRadius: 11, borderWidth: 1, alignItems: "center", justifyContent: "center", marginLeft: 7 },
  accountScopeCheck: { width: 23, height: 23, borderRadius: 7, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  accountScopeDot: { width: 10, height: 10, borderRadius: 5 },
  accountScopeOptionTitle: { fontSize: 13, fontWeight: "800" },
  accountScopeOptionText: { fontSize: 10, marginTop: 2 },
  accountScopeArchivedToggle: { minHeight: 58, borderTopWidth: 1, marginTop: 7, paddingVertical: 10, paddingHorizontal: 4, flexDirection: "row", alignItems: "center", gap: 10 },
  accountScopeArchivedIcon: { width: 36, height: 36, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  accountScopeArchivedRow: { minHeight: 56, borderRadius: 14, borderWidth: 1, paddingHorizontal: 13, paddingVertical: 9, flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 7, opacity: 0.86 },
  accountScopeHint: { fontSize: 10, lineHeight: 15, marginTop: 4 },
  accountScopeEmptyWarning: { color: "#E76F51", fontSize: 10, lineHeight: 15, fontWeight: "700", marginTop: 5 },
  accountScopeActions: { flexDirection: "row", gap: 10, marginTop: 17 },
  accountScopeCancel: { flex: 1, minHeight: 47, borderRadius: 14, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  accountScopeCancelText: { fontSize: 13, fontWeight: "800" },
  accountScopeApply: { flex: 1.35, minHeight: 47, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  accountScopeApplyDisabled: { opacity: 0.38 },
  accountScopeApplyText: { color: "#FFF", fontSize: 13, fontWeight: "900" },
  input: { borderWidth: 1, borderRadius: 8, padding: 12, fontSize: 16, marginBottom: 15 },
  datePickerText: { fontSize: 16, fontWeight: "500" },
  rowInputs: { flexDirection: "row", justifyContent: "space-between" },
  colorLabel: { fontSize: 14, fontWeight: "500", marginBottom: 10 },
  colorPalette: { flexDirection: "row", gap: 8, paddingRight: 12, marginBottom: 20 },
  colorOption: { width: 35, height: 35, borderRadius: 17.5 },
  iconeOpcao: { width: 40, height: 40, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  categoryModalContent: { justifyContent: "flex-start", overflow: "hidden" },
  categoryModalHeader: { flexDirection: "row", alignItems: "center", marginBottom: 16 },
  categoryModalScroll: { flex: 1, minHeight: 0 },
  categoryModalBody: { flexGrow: 1, paddingBottom: 8 },
  categoryOptionsGrid: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10, marginBottom: 20 },
  categoryColorOption: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  categoryIconOption: { width: 46, height: 46, borderRadius: 12 },
  categoryPreview: { flexDirection: "row", alignItems: "center", gap: 11, borderWidth: 1, borderRadius: FinFlowRadius.medium, padding: 12, marginBottom: 6 },
  categoryPreviewIcon: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  categoryPreviewName: { flex: 1, minWidth: 0, fontSize: 14, fontWeight: "800" },
  categoryPreviewBadge: { borderRadius: 10, paddingHorizontal: 9, paddingVertical: 4 },
  categoryPreviewBadgeText: { fontSize: 11, fontWeight: "800" },
  categoryModalButtons: { justifyContent: "space-between", gap: 12, marginTop: 8, paddingBottom: Platform.OS === "android" ? 24 : 12 },
  categoryActionButton: { flex: 1, minWidth: 0 },
  modalButtons: { flexDirection: "row", justifyContent: "space-around", marginTop: 20 },
  novaContaHeader: { flexDirection: "row", alignItems: "flex-start", gap: 12, marginBottom: 18 },
  novaContaTitulo: { fontSize: 22, fontWeight: "800" },
  novaContaSubtitulo: { fontSize: 13, lineHeight: 18, marginTop: 3 },
  novaContaFechar: { width: 38, height: 38, borderRadius: 19, alignItems: "center", justifyContent: "center" },
  novaContaPreview: { borderRadius: 18, padding: 16, marginBottom: 20, ...FinFlowShadow },
  novaContaPreviewTopo: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 14 },
  novaContaPreviewIcone: { width: 36, height: 36, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.22)" },
  novaContaPreviewChip: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: "rgba(255,255,255,0.22)" },
  novaContaPreviewChipTexto: { color: "#FFF", fontSize: 11, fontWeight: "800" },
  novaContaPreviewNome: { color: "#FFF", fontSize: 17, fontWeight: "800" },
  novaContaPreviewRotulo: { color: "rgba(255,255,255,0.78)", fontSize: 11, fontWeight: "600", marginTop: 10 },
  novaContaPreviewSaldo: { color: "#FFF", fontSize: 24, fontWeight: "900", marginTop: 1 },
  novaContaRotulo: { fontSize: 12, fontWeight: "700", letterSpacing: 0.4, marginBottom: 7 },
  novaContaCampo: { flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, marginBottom: 16 },
  novaContaInput: { flex: 1, minWidth: 0, paddingVertical: 13, fontSize: 16 },
  novaContaPrefixo: { fontSize: 15, fontWeight: "700" },
  novaContaPaleta: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginBottom: 18 },
  novaContaCor: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", borderWidth: 2, borderColor: "transparent" },
  novaContaConjunta: { flexDirection: "row", alignItems: "center", gap: 12, borderWidth: 1, borderRadius: 16, padding: 12, marginBottom: 6 },
  novaContaConjuntaIcone: { width: 38, height: 38, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  novaContaConjuntaTitulo: { fontSize: 14, fontWeight: "800" },
  novaContaConjuntaTexto: { fontSize: 12, lineHeight: 16, marginTop: 1 },
  novaContaBotoes: { flexDirection: "row", gap: 10, marginTop: 16 },
  novaContaBotao: { flex: 1, minHeight: 48, borderRadius: 14, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 },
  novaContaBotaoTexto: { fontSize: 15, fontWeight: "800" },
  typeSelector: { flexDirection: "row", marginBottom: 15, borderWidth: 1, borderRadius: 8, overflow: "hidden" },
  typeButton: { flex: 1, paddingVertical: 12, paddingHorizontal: 8, alignItems: "center", justifyContent: "center" },
  typeButtonText: { fontWeight: "bold", fontSize: 14, textAlign: "center" },
  transferSelected: { backgroundColor: "#457B9D" },
  freqButton: { flex: 1, paddingVertical: 10, paddingHorizontal: 6, alignItems: "center", justifyContent: "center" },
  freqButtonText: { fontSize: 12, fontWeight: "600", textAlign: "center" },
  catGerenciarItem: { padding: 12, borderRadius: 10, marginBottom: 8 },
  catGerenciarCabecalho: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 15 },
  catGerenciarCabecalhoLado: { width: 38 },
  catGerenciarTitulo: { flex: 1, marginBottom: 0 },
  catMesBarra: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderWidth: 1, borderRadius: 12, marginBottom: 10 },
  catMesSeta: { width: 44, height: 50, alignItems: "center", justifyContent: "center" },
  catMesCentro: { flex: 1, alignItems: "center", paddingVertical: 6 },
  catMesSeletor: { borderWidth: 1, borderRadius: 12, padding: 10, marginBottom: 12 },
  catMesAno: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8 },
  catMesGrade: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", rowGap: 6 },
  catMesCelula: { width: "31.5%", minHeight: 40, borderRadius: 10, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  catGerenciarRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  iconeBotao: { padding: 6 },
  botaoApagar: { flexDirection: "row", alignItems: "center", justifyContent: "center", backgroundColor: "#E76F51", padding: 12, borderRadius: 8, gap: 6 },
  botaoApagarTexto: { color: "#FFF", fontWeight: "bold" },
});
