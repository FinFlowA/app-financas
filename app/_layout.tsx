import {
  DarkTheme,
  DefaultTheme,
  ThemeProvider,
} from "@react-navigation/native";
import { Stack, useRouter, useSegments } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import * as Linking from "expo-linking";
import { StatusBar } from "expo-status-bar";
import * as LocalAuthentication from "expo-local-authentication";
import * as Updates from "expo-updates";
import React, {
  Component,
  ReactNode,
  useCallback,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Alert,
  Animated,
  AppState,
  DeviceEventEmitter,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useColorScheme,
  View,
} from "react-native";
import "react-native-reanimated";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { MaterialIcons } from "@expo/vector-icons";
import { IS_LOCAL_DEMO, supabase } from "../lib/supabase";
import {
  cancelarNotificacoesOpcionais,
  limparNotificacoesAoSair,
  pedirPermissaoNotificacoes,
  registrarDispositivoPush,
  registrarNavegacaoPorNotificacao,
} from "../lib/notifications";
import {
  type TipoPlano,
  type LimitesPlano,
  LIMITES_PLANOS,
  LIMITES_DESENVOLVIMENTO,
  dentroDoLimite,
  msgLimiteAtingido,
  nomePlano,
} from "../lib/planos";
import { DEVELOPMENT_ENTITLEMENT, fetchMyEntitlement } from "../lib/subscriptions";
import { RELEASE_NOTES } from "../lib/release-notes";
import {
  garantirCategoriaOutros,
} from "../lib/default-categories";
import {
  criarFluxoRecuperacaoSenha,
  erroNoLinkDeAutenticacao,
  fluxoRecuperacaoVigente,
  lerFluxoRecuperacaoSenha,
  motivoFalhaRecuperacao,
  PASSWORD_RECOVERY_FLOW_KEY,
  registrarEstadoLinkRecuperacao,
} from "../lib/auth-flow";
import { reautenticacaoAtiva, registrarReavaliacaoMfa, sessaoAguardandoMfa } from "../lib/mfa";
import {
  conexaoPermiteSincronizacao,
  OFFLINE_SYNC_COMPLETED_EVENT,
  sincronizarFilaFinanceiraOffline,
} from "../lib/offline-sync";
import { FinFlowRadius, FinFlowShadow, finFlowTheme } from "../constants/finflow-design";
import { getOptionalNetInfo, getOptionalScreenCapture } from "../lib/optional-native-modules";
import { formatarEntradaMoeda, valorDaEntradaMoeda } from "../lib/utils";
import FinFlowAlertHost from "../components/FinFlowAlertHost";
import MfaChallengeScreen from "../components/MfaChallengeScreen";
import FinFlowOnboarding from "../components/FinFlowOnboarding";
import PartnershipDissolutionModals, {
  type DecisaoContaDissolucao,
  type ResumoDissolucao,
} from "../components/PartnershipDissolutionModals";
import FinFlowScreen, { FinFlowScreenProvider } from "../components/FinFlowScreen";
import FinFlowPopup from "../components/FinFlowPopup";
import {
  dataNascimentoParaISO,
  formatarDataNascimento,
  LEGAL_DOCUMENT_VERSION,
  listarPendenciasCadastro,
  type PendenciaCadastro,
} from "../lib/legal";

type DecisaoCaixinha = {
  id: number;
  nome: string;
  meta_valor: number;
  saldo_total: number;
  saldo_disponivel: number;
  cor: string;
  icone: string;
  data_prazo: string | null;
};

type NotificacaoParceria = {
  id: number;
  tipo: "convite_parceria" | "parceria_aceita" | "parceria_recusada" | "parceria_encerrada";
  referencia_id: number;
  titulo: string;
  mensagem: string;
  dados: Record<string, unknown> | null;
  criada_em: string;
  push_enviado_em?: string | null;
};

const notificacoesParceriaIguais = (
  atuais: NotificacaoParceria[],
  proximas: NotificacaoParceria[],
) => atuais.length === proximas.length && atuais.every((atual, indice) => {
  const proxima = proximas.at(indice);
  if (!proxima) return false;
  return (
    atual.id === proxima.id &&
    atual.tipo === proxima.tipo &&
    atual.referencia_id === proxima.referencia_id &&
    atual.titulo === proxima.titulo &&
    atual.mensagem === proxima.mensagem &&
    JSON.stringify(atual.dados) === JSON.stringify(proxima.dados) &&
    atual.criada_em === proxima.criada_em
  );
});

// ERROR BOUNDARY
class ErrorBoundary extends Component<{ children: ReactNode; isDark: boolean }, { temErro: boolean }> {
  state = { temErro: false };
  static getDerivedStateFromError() { return { temErro: true }; }
  componentDidCatch(error: Error, info: React.ErrorInfo) {
    // Stack e componentStack completos só em desenvolvimento; em produção
    // eles podem revelar estrutura interna a quem tiver acesso a logs locais.
    if (__DEV__) console.error("Erro não tratado no FinFlow:", error, info.componentStack);
    else console.error("Erro não tratado no FinFlow");
  }
  render() {
    if (this.state.temErro) {
      const { isDark } = this.props;
      const theme = finFlowTheme(isDark);
      return (
        <View style={{ flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: isDark ? "#121212" : theme.background, padding: 30 }}>
          <MaterialIcons name="error-outline" size={64} color={theme.danger} />
          <Text style={{ color: isDark ? "#FFF" : theme.text, fontSize: 20, fontWeight: "bold", marginTop: 16, textAlign: "center" }}>
            Algo deu errado
          </Text>
          <Text style={{ color: isDark ? "#AAA" : theme.textMuted, fontSize: 14, marginTop: 8, textAlign: "center" }}>
            Feche e abra o aplicativo novamente. Se o problema persistir, contacte o suporte.
          </Text>
          <TouchableOpacity
            style={{ marginTop: 24, backgroundColor: theme.success, paddingHorizontal: 24, paddingVertical: 12, borderRadius: 10 }}
            onPress={() => this.setState({ temErro: false })}
          >
            <Text style={{ color: "#FFF", fontWeight: "bold" }}>Tentar novamente</Text>
          </TouchableOpacity>
        </View>
      );
    }
    return this.props.children;
  }
}

// Aguarde a preferência antes de revelar a primeira tela nativa.
if (Platform.OS !== "web") void SplashScreen.preventAutoHideAsync().catch(() => {});

function temaInicialWeb() {
  if (Platform.OS !== "web" || typeof window === "undefined") return null;
  try {
    const salvo = window.localStorage.getItem("@dark_mode");
    return salvo === null ? null : salvo === "true";
  } catch {
    return null;
  }
}

export const ThemeContext = createContext({
  isDark: false,
  toggleTheme: async () => {},
  isBiometricEnabled: false,
  toggleBiometric: async (_value: boolean) => {},
  session: null as any,
  showToast: (_msg: string, _tipo?: "success" | "error" | "info") => {},
  notificacoesAtivas: false,
  toggleNotificacoes: async (_value: boolean) => {},
  // Sistema de planos
  plano: "free" as TipoPlano,
  setPlano: (_plano: TipoPlano) => {},
  limites: LIMITES_PLANOS.free as LimitesPlano,
  /** Verifica se pode criar mais itens. Se não puder, exibe modal de upgrade e retorna false */
  verificarLimite: (_tipo: keyof LimitesPlano, _qtdAtual: number): boolean => true,
  /** Mostra modal de limite com mensagem customizada */
  mostrarModalLimite: (_mensagem: string, _planoNecessario?: TipoPlano) => {},
  billingEnabled: false,
  limitsEnabled: false,
  temCadastroPendente: false,
  temPopupPrioritario: false,
  refreshEntitlement: async () => {},
});

export const useAppTheme = () => useContext(ThemeContext);

const TEMPO_PARA_BLOQUEIO_MS = 2 * 60 * 1000;
const TEMPO_PARA_LOGOUT_SEM_BIOMETRIA_MS = 15 * 60 * 1000;
const CHAVE_PROTECAO_TELA = "finflow-sensitive-content";

const limitesDoPlano = (plano: TipoPlano): LimitesPlano => {
  if (plano === "smart") return LIMITES_PLANOS.smart;
  if (plano === "premium") return LIMITES_PLANOS.premium;
  return LIMITES_PLANOS.free;
};

const ordemDoPlano = (plano: TipoPlano): number => {
  if (plano === "smart") return 1;
  if (plano === "premium") return 2;
  return 0;
};

export default function RootLayout() {
  const systemTheme = useColorScheme();
  const router = useRouter();
  const segments = useSegments();

  // null = acompanhar o tema do aparelho; true/false = escolha manual salva.
  // Sem isso o app fica preso no tema em que abriu e ignora o aparelho trocar
  // de claro para escuro (ou o contrário) enquanto está aberto.
  const [temaManual, setTemaManual] = useState<boolean | null>(temaInicialWeb);
  const isDark = temaManual ?? (systemTheme === "dark");
  const [isBiometricEnabled, setIsBiometricEnabled] = useState(false);
  const [isUnlocked, setIsUnlocked] = useState(false);
  const [autenticandoBiometria, setAutenticandoBiometria] = useState(false);
  const [erroDesbloqueio, setErroDesbloqueio] = useState("");
  const [isReady, setIsReady] = useState(false);
  const [session, setSession] = useState<any>(null);
  // Sessão de quem ativou a verificação em duas etapas e ainda não digitou o
  // código. Fica retida aqui (session = null) para nenhuma tela carregar dados
  // que o banco recusaria; o app mostra a tela do código até a confirmação.
  const [sessaoMfaPendente, setSessaoMfaPendente] = useState<any>(null);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [notificacoesAtivas, setNotificacoesAtivas] = useState(false);
  // Só as novidades da versão aparecem; a atualização em si é silenciosa.
  const [modalAtualizacao, setModalAtualizacao] = useState<"novidades" | null>(null);

  const dispensarNovidades = useCallback(async () => {
    try {
      await AsyncStorage.setItem("@finflow_ultimas_novidades_exibidas", RELEASE_NOTES.id);
    } catch (error) {
      console.log("Não foi possível registrar a leitura das novidades:", error);
    } finally {
      setModalAtualizacao(null);
    }
  }, []);
  const [modalNotificacoes, setModalNotificacoes] = useState<"pergunta" | "ativado" | null>(null);
  const [decisoesCaixinha, setDecisoesCaixinha] = useState<DecisaoCaixinha[]>([]);
  const [definindoSaldoCaixinha, setDefinindoSaldoCaixinha] = useState(false);
  const [saldoCaixinha, setSaldoCaixinha] = useState("");
  const [resolvendoCaixinha, setResolvendoCaixinha] = useState(false);
  const [resumoDissolucao, setResumoDissolucao] = useState<ResumoDissolucao | null>(null);
  const [decisoesContaDissolucao, setDecisoesContaDissolucao] = useState<DecisaoContaDissolucao[]>([]);
  const [processandoDissolucao, setProcessandoDissolucao] = useState(false);
  const dissolucaoResumoIndisponivel = useRef(false);
  const [notificacoesParceria, setNotificacoesParceria] = useState<NotificacaoParceria[]>([]);
  const notificacoesParceriaRef = useRef<NotificacaoParceria[]>([]);
  const buscandoNotificacoesParceria = useRef(false);
  const notificacoesParceriaIndisponiveis = useRef(false);
  const [pendenciasCadastro, setPendenciasCadastro] = useState<PendenciaCadastro[]>([]);
  const [nascimentoPendente, setNascimentoPendente] = useState("");
  const [termosPendentesAceitos, setTermosPendentesAceitos] = useState(false);
  const [salvandoCadastroPendente, setSalvandoCadastroPendente] = useState(false);
  const [erroCadastroPendente, setErroCadastroPendente] = useState("");
  const [tutorialUsuario, setTutorialUsuario] = useState<{
    userId: string | null;
    status: "verificando" | "pendente" | "concluido";
  }>({ userId: null, status: "verificando" });

  // Sistema de planos
  const [plano, setPlanoState] = useState<TipoPlano>("free");
  const [entitlement, setEntitlement] = useState(DEVELOPMENT_ENTITLEMENT);
  const [modalLimite, setModalLimite] = useState<{
    visivel: boolean;
    mensagem: string;
    planoNecessario?: TipoPlano;
  }>({ visivel: false, mensagem: "" });
  const [modalDowngrade, setModalDowngrade] = useState<{
    visivel: boolean;
    bloqueados: { tipo: string; nome: string }[];
  }>({ visivel: false, bloqueados: [] });

  // Toast
  const [toastMsg, setToastMsg] = useState("");
  const [toastTipo, setToastTipo] = useState<"success" | "error" | "info">("success");
  const toastOpacity = useRef(new Animated.Value(0)).current;
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autenticacaoEmAndamento = useRef(false);
  const usuarioSessaoRef = useRef<string | null>(null);
  const inicioInatividadeRef = useRef<number | null>(null);
  const categoriasIniciaisProcessadas = useRef(new Set<string>());

  const substituirNotificacoesParceria = useCallback((proximas: NotificacaoParceria[]) => {
    if (notificacoesParceriaIguais(notificacoesParceriaRef.current, proximas)) return false;
    notificacoesParceriaRef.current = proximas;
    setNotificacoesParceria(proximas);
    return true;
  }, []);

  const showToast = useCallback((msg: string, tipo: "success" | "error" | "info" = "success") => {
    setToastMsg(msg);
    setToastTipo(tipo);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastOpacity.setValue(1);
    toastTimer.current = setTimeout(() => {
      Animated.timing(toastOpacity, {
        toValue: 0,
        duration: 600,
        useNativeDriver: true,
      }).start();
    }, 1800);
  }, [toastOpacity]);

  const sincronizarPendenciasOffline = useCallback(async () => {
    if (IS_LOCAL_DEMO || !usuarioSessaoRef.current) return;
    try {
      const resumo = await sincronizarFilaFinanceiraOffline();
      if (!resumo) return;
      if (resumo.succeeded > 0 || resumo.failed > 0) {
        DeviceEventEmitter.emit(OFFLINE_SYNC_COMPLETED_EVENT);
      }
      if (resumo.succeeded > 0) {
        showToast(
          resumo.succeeded === 1
            ? "1 item salvo no dispositivo foi sincronizado."
            : `${resumo.succeeded} itens salvos no dispositivo foram sincronizados.`,
          "success",
        );
      }
      if (resumo.failed > 0) {
        showToast("Um item salvo no dispositivo não pôde ser sincronizado.", "error");
      }
    } catch {
      console.log("Não foi possível verificar a fila offline.");
    }
  }, [showToast]);

  const autenticar = useCallback(async () => {
    if (autenticacaoEmAndamento.current) return;

    autenticacaoEmAndamento.current = true;
    setAutenticandoBiometria(true);
    setErroDesbloqueio("");

    try {
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage: "Desbloquear o FinFlow",
        fallbackLabel: "Usar senha do dispositivo",
        cancelLabel: "Cancelar",
      });

      if (result.success) {
        setIsUnlocked(true);
        return;
      }

      if (result.error !== "user_cancel" && result.error !== "system_cancel" && result.error !== "app_cancel") {
        setErroDesbloqueio("Não foi possível confirmar sua identidade. Tente novamente.");
      }
    } catch {
      setErroDesbloqueio("Não foi possível abrir a verificação do dispositivo.");
    } finally {
      autenticacaoEmAndamento.current = false;
      setAutenticandoBiometria(false);
    }
  }, []);

  const verificarBiometria = useCallback(async () => {
    const temHardware = await LocalAuthentication.hasHardwareAsync();
    const temBiometria = await LocalAuthentication.isEnrolledAsync();
    if (temHardware && temBiometria) {
      await autenticar();
    } else {
      setIsUnlocked(true);
    }
  }, [autenticar]);

  // Na abertura, a tela de carregamento espera a checagem de atualização (ver
  // o efeito das atualizações OTA abaixo). A digital só é pedida depois dela:
  // se o app recarregar para a versão nova, ninguém precisa digitar duas vezes.
  const [aberturaLiberada, setAberturaLiberada] = useState(() => __DEV__ || !Updates.isEnabled);
  const [biometriaPendente, setBiometriaPendente] = useState(false);

  const carregarConfiguracoes = useCallback(async () => {
    try {
      const temaSalvo = await AsyncStorage.getItem("@dark_mode");
      // Só existe valor salvo quando a pessoa escolheu manualmente; caso
      // contrário o app continua acompanhando o aparelho.
      setTemaManual(temaSalvo === null ? null : temaSalvo === "true");

      const biometriaSalva = await AsyncStorage.getItem("@biometric_enabled");
      const biometriaAtiva = biometriaSalva === "true";
      setIsBiometricEnabled(biometriaAtiva);

      if (biometriaAtiva) {
        setBiometriaPendente(true);
      } else {
        setIsUnlocked(true);
      }
    } catch {
      setIsUnlocked(true);
    } finally {
      setIsReady(true);
    }
  }, []);

  useEffect(() => {
    if (!aberturaLiberada || !biometriaPendente) return;
    setBiometriaPendente(false);
    void verificarBiometria();
  }, [aberturaLiberada, biometriaPendente, verificarBiometria]);

  // Intercepta deep links do email (recuperação de senha e confirmação de conta)
  const url = Linking.useURL();
  const authLinkProcessadoRef = useRef<string | null>(null);
  // Muda a cada link de recuperação aceito, para a guarda de rotas abaixo
  // reavaliar se precisa levar o usuário à tela de nova senha.
  const [fluxoRecuperacaoVersao, setFluxoRecuperacaoVersao] = useState(0);
  const iniciarFluxoRecuperacaoSenha = useCallback(async (userId?: string) => {
    if (!userId) {
      registrarEstadoLinkRecuperacao({ etapa: "falhou", motivo: "desconhecido" });
      return;
    }
    await AsyncStorage.setItem(
      PASSWORD_RECOVERY_FLOW_KEY,
      JSON.stringify(criarFluxoRecuperacaoSenha(userId)),
    );
    registrarEstadoLinkRecuperacao(null);
    // Sem router.replace aqui: o próprio link já abre /reset-password, e
    // substituir a tela por ela mesma a desmontava no meio da validação,
    // derrubando a sessão recém-criada (o link parecia "expirado"). A guarda
    // de rotas só navega quando o usuário estiver em outra tela.
    setFluxoRecuperacaoVersao((versao) => versao + 1);
  }, []);

  useEffect(() => {
    if (!url) return;
    // O login com Google tem tela própria (app/auth/callback.tsx) que já troca
    // o código e decide a navegação. Como o código de troca é de uso único,
    // deixar este handler genérico também consumi-lo cria uma corrida entre os
    // dois: um dos dois sempre recebe "código inválido" e, dependendo de quem
    // vence, a tela dedicada pode nunca ver a sessão que o outro já criou.
    if (url.includes("auth/callback")) return;
    if (authLinkProcessadoRef.current === url) return;
    authLinkProcessadoRef.current = url;
    const linkRecuperacao = url.includes("reset-password");

    // Token do e-mail já usado ou vencido: o Supabase devolve o erro no link,
    // sem código. A tela de nova senha mostra o motivo.
    const erroDoLink = erroNoLinkDeAutenticacao(url);
    if (erroDoLink) {
      if (linkRecuperacao) {
        registrarEstadoLinkRecuperacao({ etapa: "falhou", motivo: motivoFalhaRecuperacao(erroDoLink) });
      }
      return;
    }

    // Fluxo PKCE (Supabase moderno): code= nos query params
    try {
      const parsed = new URL(url);
      const code = parsed.searchParams.get("code");
      if (code) {
        if (linkRecuperacao) registrarEstadoLinkRecuperacao({ etapa: "processando", desde: Date.now() });
        supabase.auth.exchangeCodeForSession(code)
          .then(async ({ data, error }) => {
            if (error) {
              if (linkRecuperacao) {
                registrarEstadoLinkRecuperacao({ etapa: "falhou", motivo: motivoFalhaRecuperacao(error) });
              }
              if (__DEV__) console.error("Erro ao trocar código de autenticação", error);
              return;
            }
            // O link já levou o Expo Router à tela antes da troca PKCE
            // terminar. Grave o marcador vinculado ao usuário; a tela espera
            // por ele enquanto a troca está em andamento.
            if (url.includes("reset-password")) {
              await iniciarFluxoRecuperacaoSenha(data.user?.id);
            } else if (url.includes("email-confirmed") && data.user?.email_confirmed_at) {
              router.replace("/email-confirmed" as any);
            }
          })
          .catch((error) => {
            if (linkRecuperacao) {
              registrarEstadoLinkRecuperacao({ etapa: "falhou", motivo: motivoFalhaRecuperacao(error) });
            }
            if (__DEV__) console.error("Erro ao concluir autenticação por link", error);
          });
        return;
      }
    } catch {}

    // Fluxo implícito (legado): tokens no fragmento #.
    // TRANSITÓRIO — desde que o cliente passou a usar flowType: "pkce", todo
    // link novo enviado pelo Supabase carrega "code", não mais o fragmento.
    // Este ramo só existe para não invalidar e-mails de recuperação/confirmação
    // já enviados antes do deploy desta mudança. Remover após alguns dias sem
    // uso (nenhum link legado deve mais chegar depois da janela de validade
    // do Supabase, tipicamente 1h para recovery e 24h para confirmação).
    const fragment = url.split("#")[1];
    if (!fragment) return;
    const params = Object.fromEntries(new URLSearchParams(fragment));
    if (params.access_token && params.refresh_token) {
      supabase.auth.setSession({
        access_token: params.access_token,
        refresh_token: params.refresh_token,
      }).then(({ data, error }) => {
        if (error) {
          console.log("Erro ao abrir link de autenticação:", error);
          return;
        }
        if (params.type === "signup") {
          router.replace("/email-confirmed" as any);
        } else if (params.type === "recovery") {
          void iniciarFluxoRecuperacaoSenha(data.session?.user.id);
        }
      });
    }
  }, [iniciarFluxoRecuperacaoSenha, router, url]);

  // Atualizações OTA silenciosas: cada envio para a main publica uma versão
  // nova pelo EAS Update, sem pedir "reinicie o app" e sem nenhum aviso.
  // - Na abertura, a tela de carregamento espera a checagem por até 2,5 s e,
  //   havendo versão nova, o download por mais até 6 s. Se ela chegar a
  //   tempo, o app recarrega antes de mostrar qualquer tela: basta abrir uma
  //   vez para já usar a versão nova.
  // - Se a rede demorar, a abertura segue normal e a versão baixada entra na
  //   próxima abertura, ou ao voltar ao app depois de pelo menos 5 minutos
  //   fora (tempo suficiente para ninguém estar no meio de um formulário).
  useEffect(() => {
    if (__DEV__ || !Updates.isEnabled) return;
    const AUSENCIA_PARA_APLICAR_MS = 5 * 60 * 1000;
    const ESPERA_CHECAGEM_NA_ABERTURA_MS = 2500;
    const ESPERA_DOWNLOAD_NA_ABERTURA_MS = 6000;
    let atualizacaoPronta = false;
    let baixando = false;
    let busca: Promise<void> | null = null;
    let saiuEm: number | null = null;
    let ativo = true;

    const buscarAtualizacao = (): Promise<void> => {
      if (atualizacaoPronta) return Promise.resolve();
      if (busca) return busca;
      busca = (async () => {
        try {
          const update = await Updates.checkForUpdateAsync();
          if (update.isAvailable) {
            baixando = true;
            const resultado = await Updates.fetchUpdateAsync();
            atualizacaoPronta = resultado.isNew;
          }
        } catch (error) {
          console.log("Erro ao buscar atualizações:", error);
        } finally {
          baixando = false;
          busca = null;
        }
      })();
      return busca;
    };

    const esperar = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    void (async () => {
      const buscaInicial = buscarAtualizacao();
      await Promise.race([buscaInicial, esperar(ESPERA_CHECAGEM_NA_ABERTURA_MS)]);
      if (baixando) await Promise.race([buscaInicial, esperar(ESPERA_DOWNLOAD_NA_ABERTURA_MS)]);
      // Aberto por um link de e-mail (nova senha, confirmação de conta):
      // recarregar no meio da troca do código consumiria o link. Nesse caso
      // a versão nova fica para a próxima abertura.
      const urlInicial = await Linking.getInitialURL().catch(() => null);
      const abertoPorLinkDeAcesso = Boolean(urlInicial && /[?#&](code|access_token|error_code)=/.test(urlInicial));
      if (ativo && atualizacaoPronta && !abertoPorLinkDeAcesso) {
        // No máximo uma recarga na abertura a cada 10 minutos: se uma versão
        // nova não conseguir abrir, o app não fica reiniciando sem parar.
        const CHAVE_RECARGA = "@finflow_recarga_atualizacao_na_abertura";
        const ultimaRecarga = Number(await AsyncStorage.getItem(CHAVE_RECARGA).catch(() => null));
        if (!(ultimaRecarga > 0 && Date.now() - ultimaRecarga < 10 * 60 * 1000)) {
          try {
            await AsyncStorage.setItem(CHAVE_RECARGA, String(Date.now()));
            await Updates.reloadAsync();
            return;
          } catch (error) {
            console.log("Erro ao aplicar atualização:", error);
          }
        }
      }
      if (ativo) setAberturaLiberada(true);
    })();

    const eventoApp = AppState.addEventListener("change", (estado) => {
      if (estado === "background") {
        saiuEm = Date.now();
        return;
      }
      if (estado !== "active") return;
      const ficouFora = saiuEm !== null && Date.now() - saiuEm >= AUSENCIA_PARA_APLICAR_MS;
      saiuEm = null;
      if (!ficouFora) return;
      if (atualizacaoPronta) void Updates.reloadAsync();
      else void buscarAtualizacao();
    });
    return () => {
      ativo = false;
      eventoApp.remove();
    };
  }, []);

  useEffect(() => {
    if (__DEV__ || !Updates.updateId) return;
    const chave = "@finflow_ultimas_novidades_exibidas";
    AsyncStorage.getItem(chave).then((ultima) => {
      if (ultima !== RELEASE_NOTES.id) {
        setModalAtualizacao("novidades");
      }
    });
  }, []);

  // Inicializa sessão e escuta mudanças de autenticação
  useEffect(() => {
    carregarConfiguracoes();

    // Libera a sessão para o app ou a retém na tela do código (MFA). Retorna
    // true quando o app pode usar a sessão (e sincronizar dados).
    const aplicarSessao = (novaSessao: any): boolean => {
      const aguardandoCodigo = sessaoAguardandoMfa(novaSessao);
      // Telas sensíveis reautenticam com a senha e pedem o código na própria
      // tela; durante esse fluxo a sessão do mesmo usuário continua liberada.
      const reautenticandoNaTela = aguardandoCodigo
        && reautenticacaoAtiva()
        && usuarioSessaoRef.current === novaSessao?.user?.id;
      const liberada = Boolean(novaSessao) && (!aguardandoCodigo || reautenticandoNaTela);
      setSessaoMfaPendente(aguardandoCodigo && !reautenticandoNaTela ? novaSessao : null);
      setSession(liberada ? novaSessao : null);
      usuarioSessaoRef.current = liberada ? novaSessao.user.id : null;
      return liberada;
    };

    supabase.auth.getSession().then(({ data: { session } }) => {
      const liberada = aplicarSessao(session);
      if (!session) void limparNotificacoesAoSair(null);
      else if (liberada) void sincronizarPendenciasOffline();
      setIsAuthReady(true);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      const usuarioAnterior = usuarioSessaoRef.current;
      const liberada = aplicarSessao(session);
      if (event === "PASSWORD_RECOVERY") {
        void iniciarFluxoRecuperacaoSenha(session?.user.id);
      } else if (event === "SIGNED_OUT") {
        void AsyncStorage.removeItem(PASSWORD_RECOVERY_FLOW_KEY);
        void limparNotificacoesAoSair(usuarioAnterior);
      } else if (liberada && session?.user?.id) {
        void sincronizarPendenciasOffline();
      }
    });

    // Quando uma tela sensível termina ou desiste da reautenticação, a sessão
    // atual é reavaliada: se ainda faltar o código, a tela de verificação abre.
    const removerReavaliacao = registrarReavaliacaoMfa(() => {
      void supabase.auth.getSession().then(({ data: { session } }) => {
        if (aplicarSessao(session) && session?.user?.id) void sincronizarPendenciasOffline();
      });
    });

    return () => {
      subscription.unsubscribe();
      removerReavaliacao();
    };
  }, [carregarConfiguracoes, iniciarFluxoRecuperacaoSenha, sincronizarPendenciasOffline]);

  useEffect(() => {
    if (IS_LOCAL_DEMO) return;
    let conexaoAnterior: boolean | null = null;
    let removerRede: () => void = () => undefined;

    try {
      removerRede = getOptionalNetInfo()?.addEventListener((estado) => {
        const conectado = conexaoPermiteSincronizacao(estado);
        if (conectado && conexaoAnterior === false && usuarioSessaoRef.current) {
          void sincronizarPendenciasOffline();
        }
        conexaoAnterior = conectado;
      }) ?? removerRede;
    } catch {
      // O APK 2.0 original nao possui NetInfo. O retorno do app ao primeiro
      // plano e as proprias tentativas de gravacao continuam sincronizando.
    }
    const eventoApp = AppState.addEventListener("change", (estado) => {
      if (estado === "active" && usuarioSessaoRef.current) {
        void sincronizarPendenciasOffline();
      }
    });

    return () => {
      removerRede();
      eventoApp.remove();
    };
  }, [sincronizarPendenciasOffline]);

  // Leva o usuário para a tela correspondente ao tocar em uma notificação,
  // inclusive quando o app estava fechado (cold start).
  useEffect(() => registrarNavegacaoPorNotificacao((rota) => {
    if (rota === "atrasados") router.push({ pathname: "/(tabs)/transacoes", params: { filtroPeriodo: "atrasados" } } as any);
    else if (rota === "hoje") router.push({ pathname: "/(tabs)/transacoes", params: { filtroPeriodo: "hoje" } } as any);
    else if (rota === "cartoes") router.push("/(tabs)/cartoes" as any);
    else if (rota === "objetivos") router.push("/(tabs)/caixinhas" as any);
    else router.push("/(tabs)" as any);
  }), [router]);

  // Capturas e gravação de tela ficam liberadas (decisão do responsável em
  // 07/10/2026). Versões anteriores ligavam o bloqueio (FLAG_SECURE no
  // Android) com esta chave; liberar aqui desfaz isso também em quem recebeu
  // a atualização com o app aberto. No iOS, o desfoque dos saldos no seletor
  // de aplicativos continua enquanto houver sessão. No Android não há como
  // separar as duas coisas, então a lista de recentes mostra a tela do app.
  useEffect(() => {
    if (Platform.OS === "web") return;
    const screenCapture = getOptionalScreenCapture();
    if (!screenCapture) return;

    let efeitoAtual = true;
    const aplicarProtecaoNativa = async (proteger: boolean) => {
      await screenCapture.allowScreenCaptureAsync(CHAVE_PROTECAO_TELA);
      if (Platform.OS !== "ios") return;
      if (proteger) await screenCapture.enableAppSwitcherProtectionAsync(0.85);
      else await screenCapture.disableAppSwitcherProtectionAsync();
    };
    const aplicar = async (proteger: boolean) => {
      try {
        await aplicarProtecaoNativa(proteger);

        // Uma chamada antiga pode terminar depois de uma troca de sessão. Nesse
        // caso, reconcilia com a sessão corrente para que a última operação
        // nativa nunca deixe visíveis dados do usuário conectado.
        if (!efeitoAtual) {
          const deveProtegerAgora = Boolean(usuarioSessaoRef.current);
          await aplicarProtecaoNativa(deveProtegerAgora);
        }
      } catch (error) {
        console.log("Não foi possível atualizar a proteção de tela:", error);
      }
    };

    void aplicar(Boolean(session?.user?.id));
    return () => {
      // O cleanup de uma troca de sessão não desativa a proteção. A nova
      // execução aplica o estado desejado e a antiga se reconcilia acima.
      efeitoAtual = false;
    };
  }, [session?.user?.id]);

  // Ao voltar depois de dois minutos fora do app, exige novamente a
  // autenticação local quando a proteção biométrica está habilitada.
  // Sem biometria, encerra a sessão local após 15 minutos para que um
  // aparelho perdido não permaneça indefinidamente aberto.
  useEffect(() => {
    const eventoApp = AppState.addEventListener("change", (estado) => {
      if (estado === "inactive" || estado === "background") {
        if (inicioInatividadeRef.current === null) inicioInatividadeRef.current = Date.now();
        return;
      }
      if (estado !== "active") return;

      const inicio = inicioInatividadeRef.current;
      inicioInatividadeRef.current = null;
      if (inicio === null || !session?.user?.id) return;

      const tempoForaDoApp = Date.now() - inicio;
      if (isBiometricEnabled && tempoForaDoApp >= TEMPO_PARA_BLOQUEIO_MS) {
        setIsUnlocked(false);
        void verificarBiometria();
      } else if (!isBiometricEnabled && tempoForaDoApp >= TEMPO_PARA_LOGOUT_SEM_BIOMETRIA_MS) {
        const userId = session.user.id;
        void limparNotificacoesAoSair(userId)
          .finally(() => supabase.auth.signOut({ scope: "local" }));
      }
    });

    return () => eventoApp.remove();
  }, [isBiometricEnabled, session?.user?.id, verificarBiometria]);

  const verificarCadastroPendente = useCallback(() => {
    const metadata = session?.user?.user_metadata as Record<string, unknown> | undefined;
    setPendenciasCadastro(listarPendenciasCadastro(metadata));
    setErroCadastroPendente("");
  }, [session?.user?.user_metadata]);

  useEffect(() => {
    if (!session?.user?.id) {
      setPendenciasCadastro([]);
      return;
    }
    verificarCadastroPendente();
  }, [session?.user?.id, verificarCadastroPendente]);

  useEffect(() => {
    const uid = session?.user?.id;
    if (!uid) return;

    const metadata = (session.user.user_metadata ?? {}) as Record<string, unknown>;
    if (metadata.categorias_padrao_versao === 1) {
      categoriasIniciaisProcessadas.current.add(uid);
      return;
    }
    if (categoriasIniciaisProcessadas.current.has(uid)) return;

    categoriasIniciaisProcessadas.current.add(uid);
    garantirCategoriaOutros(uid, metadata)
      .then(({ alterouCategorias }) => {
        if (alterouCategorias) {
          DeviceEventEmitter.emit("finflow:categorias-padrao-prontas");
        }
      })
      .catch((error) => {
        categoriasIniciaisProcessadas.current.delete(uid);
        console.warn("Não foi possível criar as categorias iniciais:", error);
      });
  }, [session?.user?.id, session?.user?.user_metadata]);

  const tutorialMarcadoPendente = session?.user?.user_metadata?.tutorial_pendente === true;
  const tutorialStatus = tutorialUsuario.userId === session?.user?.id
    ? tutorialUsuario.status
    : "verificando";
  const tutorialBloqueando = Boolean(
    session?.user?.id && tutorialMarcadoPendente && tutorialStatus !== "concluido",
  );
  const tutorialVisivel = tutorialBloqueando && tutorialStatus === "pendente";

  useEffect(() => {
    const uid = session?.user?.id;
    if (!uid) {
      setTutorialUsuario({ userId: null, status: "verificando" });
      return;
    }

    if (!tutorialMarcadoPendente) {
      setTutorialUsuario({ userId: uid, status: "concluido" });
      return;
    }

    let ativo = true;
    setTutorialUsuario({ userId: uid, status: "verificando" });
    AsyncStorage.getItem(`@finflow_tutorial_concluido_${uid}`)
      .then((valor) => {
        if (!ativo) return;
        setTutorialUsuario({
          userId: uid,
          status: valor === "true" ? "concluido" : "pendente",
        });
      })
      .catch(() => {
        if (ativo) setTutorialUsuario({ userId: uid, status: "pendente" });
      });

    return () => {
      ativo = false;
    };
  }, [session?.user?.id, tutorialMarcadoPendente]);

  const concluirOuPularTutorial = async () => {
    const uid = session?.user?.id;
    if (!uid) return;

    // Fecha imediatamente e grava primeiro no aparelho. Assim, uma falha de rede
    // nunca obriga o usuário a rever o tutorial neste dispositivo.
    setTutorialUsuario({ userId: uid, status: "concluido" });
    try {
      await AsyncStorage.setItem(`@finflow_tutorial_concluido_${uid}`, "true");
    } catch (error) {
      console.warn("Não foi possível salvar o tutorial no dispositivo:", error);
    }

    const metadataAtual = session?.user?.user_metadata ?? {};
    try {
      const { error } = await supabase.auth.updateUser({
        data: {
          ...metadataAtual,
          tutorial_pendente: false,
          tutorial_concluido_em: new Date().toISOString(),
        },
      });
      if (error) {
        console.warn("Tutorial concluído localmente; sincronização pendente:", error.message);
      }
    } catch (error) {
      console.warn("Tutorial concluído localmente; sincronização pendente:", error);
    }
  };

  const concluirCadastroPendente = async () => {
    if (salvandoCadastroPendente) return;

    const precisaNascimento = pendenciasCadastro.includes("data_nascimento");
    const precisaTermos = pendenciasCadastro.includes("termos");
    const nascimentoISO = precisaNascimento
      ? dataNascimentoParaISO(nascimentoPendente)
      : null;

    if (precisaNascimento && !nascimentoISO) {
      setErroCadastroPendente("Informe uma data de nascimento válida.");
      return;
    }
    if (precisaTermos && !termosPendentesAceitos) {
      setErroCadastroPendente("É necessário aceitar os Termos de Uso e a Política de Privacidade.");
      return;
    }

    setSalvandoCadastroPendente(true);
    setErroCadastroPendente("");
    const metadataAtual = session?.user?.user_metadata ?? {};
    const { data, error } = await supabase.auth.updateUser({
      data: {
        ...metadataAtual,
        ...(nascimentoISO ? { data_nascimento: nascimentoISO } : {}),
        ...(precisaTermos ? {
          termos_aceitos_em: new Date().toISOString(),
          termos_versao: LEGAL_DOCUMENT_VERSION,
        } : {}),
      },
    });
    setSalvandoCadastroPendente(false);

    if (error || !data.user) {
      setErroCadastroPendente("Não foi possível salvar. Confira sua conexão e tente novamente.");
      return;
    }

    setNascimentoPendente("");
    setTermosPendentesAceitos(false);
    setPendenciasCadastro(listarPendenciasCadastro(data.user.user_metadata));
    showToast("Cadastro atualizado com segurança ✓", "success");
  };

  // Load per-user notification preference
  useEffect(() => {
    if (!session?.user?.id) return;
    AsyncStorage.getItem(`@notificacoes_enabled_${session.user.id}`).then((val) => {
      setNotificacoesAtivas(val === "true");
    });
  }, [session?.user?.id]);

  const carregarDecisoesCaixinha = useCallback(async () => {
    if (!session?.user?.id) {
      setDecisoesCaixinha([]);
      return;
    }
    const { data, error } = await supabase.rpc("get_minhas_decisoes_caixinha");
    if (!error && data) setDecisoesCaixinha(data as DecisaoCaixinha[]);
  }, [session?.user?.id]);

  useEffect(() => {
    if (!session?.user?.id) return;
    carregarDecisoesCaixinha();

    const eventoLocal = DeviceEventEmitter.addListener(
      "finflow:parceria-dissolvida",
      carregarDecisoesCaixinha,
    );
    const eventoApp = AppState.addEventListener("change", (estado) => {
      if (estado === "active") carregarDecisoesCaixinha();
    });

    return () => {
      eventoLocal.remove();
      eventoApp.remove();
    };
  }, [carregarDecisoesCaixinha, session?.user?.id]);

  const carregarResumoDissolucao = useCallback(async () => {
    if (!session?.user?.id) {
      setResumoDissolucao(null);
      setDecisoesContaDissolucao([]);
      return;
    }
    if (dissolucaoResumoIndisponivel.current) return;

    const [resumoResult, contasResult] = await Promise.all([
      supabase.rpc("get_meu_resumo_dissolucao"),
      supabase.rpc("get_minhas_decisoes_conta_dissolucao"),
    ]);
    const erros = [resumoResult.error, contasResult.error].filter(Boolean);
    const migrationAusente = erros.some((erro) =>
      erro?.code === "42883" || erro?.code === "PGRST202" || erro?.code === "PGRST205"
    );
    if (migrationAusente) {
      // O app continua compatível com o backend anterior até a migration ser
      // aplicada. As decisões antigas de caixinha permanecem funcionando.
      dissolucaoResumoIndisponivel.current = true;
      setResumoDissolucao(null);
      setDecisoesContaDissolucao([]);
      return;
    }
    if (erros.length > 0) {
      console.log("Falha ao carregar resumo da parceria:", erros[0]?.message);
      return;
    }

    const resumoBruto = Array.isArray(resumoResult.data) ? resumoResult.data[0] : null;
    setResumoDissolucao(resumoBruto ? {
      ...resumoBruto,
      itens: Array.isArray(resumoBruto.itens) ? resumoBruto.itens : [],
    } as ResumoDissolucao : null);
    setDecisoesContaDissolucao((contasResult.data ?? []) as DecisaoContaDissolucao[]);
  }, [session?.user?.id]);

  useEffect(() => {
    dissolucaoResumoIndisponivel.current = false;
    setResumoDissolucao(null);
    setDecisoesContaDissolucao([]);
    if (!session?.user?.id) return;

    void carregarResumoDissolucao();
    const eventoLocal = DeviceEventEmitter.addListener(
      "finflow:parceria-dissolvida",
      carregarResumoDissolucao,
    );
    const eventoApp = AppState.addEventListener("change", (estado) => {
      if (estado === "active") void carregarResumoDissolucao();
    });

    return () => {
      eventoLocal.remove();
      eventoApp.remove();
    };
  }, [carregarResumoDissolucao, session?.user?.id]);

  const confirmarResumoDissolucao = async () => {
    if (!resumoDissolucao || processandoDissolucao) return;
    setProcessandoDissolucao(true);
    const { data, error } = await supabase.rpc("confirmar_resumo_dissolucao", {
      p_resumo_id: resumoDissolucao.resumo_id,
    });
    setProcessandoDissolucao(false);
    if (error || data !== true) {
      Alert.alert("Não foi possível continuar", "O resumo permanece salvo. Confira sua conexão e tente novamente.");
      return;
    }
    setResumoDissolucao(null);
    await carregarResumoDissolucao();
  };

  const resolverContaDissolucao = async (manterAtiva: boolean) => {
    const decisao = decisoesContaDissolucao[0];
    if (!decisao || processandoDissolucao) return;
    setProcessandoDissolucao(true);
    const { error } = await supabase.rpc("resolver_decisao_conta_dissolucao", {
      p_item_id: decisao.id,
      p_manter_ativa: manterAtiva,
    });
    setProcessandoDissolucao(false);
    if (error) {
      await carregarResumoDissolucao();
      Alert.alert("Não foi possível atualizar a conta", "A escolha não foi aplicada. Tente novamente.");
      return;
    }
    await carregarResumoDissolucao();
  };

  const carregarNotificacoesParceria = useCallback(async () => {
    const uid = session?.user?.id;
    if (!uid) {
      substituirNotificacoesParceria([]);
      return;
    }
    if (buscandoNotificacoesParceria.current || notificacoesParceriaIndisponiveis.current) return;

    buscandoNotificacoesParceria.current = true;
    try {
      const { data, error } = await supabase
        .from("notificacoes_sistema")
        .select("id, tipo, referencia_id, titulo, mensagem, dados, criada_em, push_enviado_em")
        .in("tipo", ["convite_parceria", "parceria_aceita", "parceria_recusada", "parceria_encerrada"])
        .is("lida_em", null)
        .order("criada_em", { ascending: true })
        .order("id", { ascending: true })
        .limit(20);

      if (error) {
        // Durante o preview local a migration pode ainda nao ter sido aplicada.
        // Nesse caso o restante do app continua funcionando sem alertas ou logs
        // repetidos a cada ciclo de atualizacao.
        if (error.code === "42P01" || error.code === "PGRST205" || error.code === "PGRST204") {
          notificacoesParceriaIndisponiveis.current = true;
          substituirNotificacoesParceria([]);
          return;
        }
        console.log("Falha ao carregar avisos de parceria:", error.message);
        return;
      }

      const eventos = (data ?? []) as NotificacaoParceria[];
      // Os avisos aparecem na janela de parceria dentro do app. Não viram
      // notificação do aparelho aqui: abrir o app nunca dispara notificação
      // (o push do servidor chega na hora do evento).
      substituirNotificacoesParceria(eventos);
    } finally {
      buscandoNotificacoesParceria.current = false;
    }
  }, [session?.user?.id, substituirNotificacoesParceria]);

  // Mantém o token de push deste aparelho vinculado à conta logada.
  useEffect(() => {
    const uid = session?.user?.id;
    if (uid) void registrarDispositivoPush(uid);
  }, [session?.user?.id]);

  useEffect(() => {
    notificacoesParceriaIndisponiveis.current = false;
    substituirNotificacoesParceria([]);
    if (!session?.user?.id) return;

    void carregarNotificacoesParceria();
    const intervalo = setInterval(() => {
      if (AppState.currentState === "active") void carregarNotificacoesParceria();
    }, 15000);
    const eventoApp = AppState.addEventListener("change", (estado) => {
      if (estado === "active") void carregarNotificacoesParceria();
    });

    return () => {
      clearInterval(intervalo);
      eventoApp.remove();
    };
  }, [carregarNotificacoesParceria, session?.user?.id, substituirNotificacoesParceria]);

  const concluirNotificacaoParceria = async (abrirConvite: boolean) => {
    const notificacao = notificacoesParceria[0];
    if (!notificacao) return;

    const { error } = await supabase.rpc("marcar_notificacao_sistema_lida", {
      p_id: notificacao.id,
    });
    if (error) {
      // A fila nunca deve derrubar o app. Se a migration estiver incompleta, o
      // evento permanece persistente para uma nova tentativa.
      if (error.code !== "42883" && error.code !== "PGRST202") {
        showToast("Nao foi possivel confirmar este aviso", "error");
      }
      return;
    }

    substituirNotificacoesParceria(
      notificacoesParceriaRef.current.filter((item) => item.id !== notificacao.id),
    );
    if (abrirConvite) {
      router.push({
        pathname: "/(tabs)/configuracoes",
        params: { parceriaId: String(notificacao.referencia_id) },
      } as any);
    }
  };

  const resolverDecisaoCaixinha = async (manter: boolean) => {
    const decisao = decisoesCaixinha[0];
    if (!decisao || resolvendoCaixinha) return;

    let saldo: number | null = null;
    if (manter) {
      saldo = valorDaEntradaMoeda(saldoCaixinha);
      if (!Number.isFinite(saldo) || saldo < 0 || saldo > Number(decisao.saldo_disponivel)) {
        Alert.alert(
          "Saldo inválido",
          `Informe um valor entre R$ 0,00 e R$ ${Number(decisao.saldo_disponivel).toFixed(2).replace(".", ",")}.`,
        );
        return;
      }
    }

    setResolvendoCaixinha(true);
    const { error } = await supabase.rpc("resolver_decisao_caixinha", {
      p_decisao_id: decisao.id,
      p_manter: manter,
      p_saldo: saldo,
    });
    setResolvendoCaixinha(false);

    if (error) {
      await carregarDecisoesCaixinha();
      Alert.alert(
        "Não foi possível concluir",
        "O saldo disponível pode ter mudado. Confira o valor e tente novamente.",
      );
      return;
    }

    setDefinindoSaldoCaixinha(false);
    setSaldoCaixinha("");
    await carregarDecisoesCaixinha();
  };

  const refreshEntitlement = useCallback(async () => {
    if (!session?.user?.id) return;
    const next = await fetchMyEntitlement();
    setEntitlement(next);
    setPlanoState(next.plan);
  }, [session?.user?.id]);

  // Carrega direitos do servidor. O dispositivo nunca é a fonte oficial do plano.
  useEffect(() => {
    if (!session?.user?.id) return;
    fetchMyEntitlement().then((next) => {
      setEntitlement(next);
      setPlanoState(next.plan);
    });
  }, [session?.user?.id]);

  // Solicita permissão de notificação na primeira sessão do usuário neste dispositivo
  useEffect(() => {
    if (IS_LOCAL_DEMO) return;
    const uid = session?.user?.id;
    if (!uid) return;
    const chave = `@notificacoes_perguntado_${uid}`;
    AsyncStorage.getItem(chave).then((val) => {
      if (val !== null) return;
      setModalNotificacoes("pergunta");
    });
  }, [session?.user?.id]);

  // Guarda de rotas: redireciona conforme estado de autenticação
  useEffect(() => {
    if (!isReady || !isAuthReady) return;
    // A tela do código substitui a navegação; nada de redirecionar por baixo.
    if (sessaoMfaPendente) return;

    const seg = segments[0] as string;
    const inAuthGroup = seg === "login";
    const inSpecialFlow = seg === "reset-password" || seg === "email-confirmed";
    const needsGooglePassword = session?.user?.app_metadata?.provider === "google"
      && session?.user?.user_metadata?.senha_definida !== true;

    // Fora dos fluxos especiais: a tela de nova senha também cria a senha e,
    // com a guarda de recuperação abaixo, as duas ficariam se alternando.
    if (session && needsGooglePassword && seg !== "define-password" && !inSpecialFlow) {
      router.replace("/define-password" as any);
      return;
    }

    if (!session && !inAuthGroup && !inSpecialFlow) {
      router.replace("/login");
    } else if (session && inAuthGroup && !needsGooglePassword) {
      router.replace("/(tabs)");
    }
  }, [session, sessaoMfaPendente, isReady, isAuthReady, router, segments]);

  // A sessão aberta por um link de recuperação serve só para trocar a senha.
  // Enquanto o marcador valer, qualquer outra tela devolve o usuário para
  // /reset-password: cobre o link que abriu o app em outra rota e a navegação
  // remontada depois do código da verificação em duas etapas. A tela de nova
  // senha remove o marcador ao salvar; sair dela pelo botão encerra a sessão.
  useEffect(() => {
    if (!isReady || !isAuthReady || sessaoMfaPendente) return;
    const userId = session?.user?.id;
    if (!userId || segments[0] === "reset-password") return;
    let ativo = true;
    void AsyncStorage.getItem(PASSWORD_RECOVERY_FLOW_KEY).then((raw) => {
      if (ativo && fluxoRecuperacaoVigente(lerFluxoRecuperacaoSenha(raw), userId)) {
        router.replace("/reset-password" as any);
      }
    });
    return () => { ativo = false; };
  }, [fluxoRecuperacaoVersao, isAuthReady, isReady, router, segments, sessaoMfaPendente, session?.user?.id]);

  const setPlano = useCallback(async (novoPlano: TipoPlano) => {
    // Compatibilidade temporária com telas antigas. O plano só pode mudar por
    // confirmação do backend/provedor; nunca por uma ação local do aplicativo.
    if (novoPlano !== plano) {
      console.warn("Alteração local de plano bloqueada. Use o fluxo seguro de assinatura.");
      return;
    }
    const eDowngrade = ordemDoPlano(novoPlano) < ordemDoPlano(plano);
    const eUpgrade = ordemDoPlano(novoPlano) > ordemDoPlano(plano);
    const uid = session?.user?.id;

    if (eUpgrade && uid) {
      // Desbloquear todos os itens que foram bloqueados por downgrade anterior
      await Promise.all([
        supabase.from("contas").update({ bloqueado_plano: false }).eq("user_id", uid).eq("bloqueado_plano", true),
        supabase.from("cartoes").update({ bloqueado_plano: false }).eq("user_id", uid).eq("bloqueado_plano", true),
        supabase.from("caixinhas").update({ bloqueado_plano: false }).eq("user_id", uid).eq("bloqueado_plano", true),
        supabase.from("categorias").update({ bloqueado_plano: false }).eq("user_id", uid).eq("bloqueado_plano", true),
      ]);
    }

    if (eDowngrade && uid) {
      const limites = limitesDoPlano(novoPlano);
      const bloqueados: { tipo: string; nome: string }[] = [];

      if (limites.contas > 0) {
        const { data: contas } = await supabase.from("contas").select("id, nome").eq("user_id", uid).eq("arquivado", false).eq("bloqueado_plano", false).order("id");
        if (contas && contas.length > limites.contas) {
          for (const c of contas.slice(limites.contas)) {
            await supabase.from("contas").update({ bloqueado_plano: true }).eq("id", c.id);
            bloqueados.push({ tipo: "Conta", nome: c.nome });
          }
        }
      }

      if (limites.cartoes > 0) {
        const { data: cartoes } = await supabase.from("cartoes").select("id, nome").eq("user_id", uid).eq("ativo", true).eq("bloqueado_plano", false).order("id");
        if (cartoes && cartoes.length > limites.cartoes) {
          for (const c of cartoes.slice(limites.cartoes)) {
            await supabase.from("cartoes").update({ bloqueado_plano: true }).eq("id", c.id);
            bloqueados.push({ tipo: "Cartão", nome: c.nome });
          }
        }
      }

      if (limites.caixinhas > 0) {
        const { data: caixinhas } = await supabase.from("caixinhas").select("id, nome").eq("user_id", uid).eq("arquivado", false).eq("bloqueado_plano", false).order("id");
        if (caixinhas && caixinhas.length > limites.caixinhas) {
          for (const c of caixinhas.slice(limites.caixinhas)) {
            await supabase.from("caixinhas").update({ bloqueado_plano: true }).eq("id", c.id);
            bloqueados.push({ tipo: "Caixinha", nome: c.nome });
          }
        }
      }

      if (limites.categoriasDespesa > 0) {
        const { data: catDesp } = await supabase.from("categorias").select("id, nome").eq("user_id", uid).eq("tipo", "despesa").eq("ativa", true).eq("bloqueado_plano", false).order("id");
        if (catDesp && catDesp.length > limites.categoriasDespesa) {
          for (const c of catDesp.slice(limites.categoriasDespesa)) {
            await supabase.from("categorias").update({ bloqueado_plano: true }).eq("id", c.id);
            bloqueados.push({ tipo: "Categoria", nome: c.nome });
          }
        }
      }

      if (limites.categoriasReceita > 0) {
        const { data: catRec } = await supabase.from("categorias").select("id, nome").eq("user_id", uid).eq("tipo", "receita").eq("ativa", true).eq("bloqueado_plano", false).order("id");
        if (catRec && catRec.length > limites.categoriasReceita) {
          for (const c of catRec.slice(limites.categoriasReceita)) {
            await supabase.from("categorias").update({ bloqueado_plano: true }).eq("id", c.id);
            bloqueados.push({ tipo: "Categoria", nome: c.nome });
          }
        }
      }

      if (bloqueados.length > 0) {
        setModalDowngrade({ visivel: true, bloqueados });
      }
    }

    setPlanoState(novoPlano);
  }, [plano, session?.user?.id]);

  const verificarLimite = useCallback((tipo: keyof LimitesPlano, qtdAtual: number): boolean => {
    if (!entitlement.limitsEnabled) return true;
    const limiteCandidato = Reflect.get(limitesDoPlano(plano), tipo);
    if (typeof limiteCandidato !== "number") return true;
    const limite = limiteCandidato;
    if (dentroDoLimite(limite, qtdAtual)) return true;

    const msg = msgLimiteAtingido(tipo, plano);
    const proxPlano: TipoPlano = plano === "free" ? "smart" : "premium";
    setModalLimite({ visivel: true, mensagem: msg, planoNecessario: proxPlano });
    return false;
  }, [entitlement.limitsEnabled, plano]);

  const mostrarModalLimite = useCallback((mensagem: string, planoNecessario?: TipoPlano) => {
    setModalLimite({ visivel: true, mensagem, planoNecessario });
  }, []);

  const toggleNotificacoes = useCallback(async (value: boolean) => {
    const userId = session?.user?.id;
    if (!userId) return;
    if (value) {
      const concedida = await pedirPermissaoNotificacoes();
      if (!concedida) {
        setNotificacoesAtivas(false);
        await AsyncStorage.setItem(`@notificacoes_enabled_${userId}`, "false");
        Alert.alert(
          "Permissão de notificações",
          "O celular não autorizou as notificações do FinFlow. Permita o acesso nas configurações do sistema.",
          [
            { text: "Agora não", style: "cancel" },
            { text: "Abrir configurações", onPress: () => void Linking.openSettings() },
          ],
        );
        return;
      }
      void registrarDispositivoPush(userId);
    } else {
      await cancelarNotificacoesOpcionais(userId);
    }
    setNotificacoesAtivas(value);
    await AsyncStorage.setItem(`@notificacoes_enabled_${userId}`, value ? "true" : "false");
  }, [session?.user?.id]);

  const toggleTheme = useCallback(async () => {
    const newValue = !isDark;
    if (newValue === (systemTheme === "dark")) {
      // A escolha ficou igual ao aparelho: volta a acompanhar o sistema,
      // então uma futura troca de claro/escuro no aparelho volta a valer.
      setTemaManual(null);
      await AsyncStorage.removeItem("@dark_mode");
    } else {
      setTemaManual(newValue);
      await AsyncStorage.setItem("@dark_mode", newValue ? "true" : "false");
    }
  }, [isDark, systemTheme]);

  const toggleBiometric = useCallback(async (value: boolean) => {
    setIsBiometricEnabled(value);
    await AsyncStorage.setItem("@biometric_enabled", value ? "true" : "false");
    if (value) setIsUnlocked(true);
  }, []);

  const temCadastroPendente = pendenciasCadastro.length > 0;
  const temPopupPrioritario =
    temCadastroPendente ||
    tutorialBloqueando ||
    resumoDissolucao !== null ||
    decisoesContaDissolucao.length > 0 ||
    decisoesCaixinha.length > 0 ||
    modalAtualizacao !== null ||
    notificacoesParceria.length > 0 ||
    modalNotificacoes !== null;
  const themeContextValue = useMemo(() => ({
    isDark,
    toggleTheme,
    isBiometricEnabled,
    toggleBiometric,
    session,
    showToast,
    notificacoesAtivas,
    toggleNotificacoes,
    plano,
    setPlano,
    limites: entitlement.limitsEnabled ? limitesDoPlano(plano) : LIMITES_DESENVOLVIMENTO,
    billingEnabled: entitlement.billingEnabled,
    limitsEnabled: entitlement.limitsEnabled,
    temCadastroPendente,
    temPopupPrioritario,
    refreshEntitlement,
    verificarLimite,
    mostrarModalLimite,
  }), [
    entitlement.billingEnabled,
    entitlement.limitsEnabled,
    isBiometricEnabled,
    isDark,
    notificacoesAtivas,
    plano,
    refreshEntitlement,
    session,
    setPlano,
    showToast,
    temCadastroPendente,
    temPopupPrioritario,
    toggleBiometric,
    toggleNotificacoes,
    toggleTheme,
    verificarLimite,
    mostrarModalLimite,
  ]);

  useEffect(() => {
    if (isReady && Platform.OS !== "web") void SplashScreen.hideAsync().catch(() => {});
  }, [isReady]);

  // Segurança: se a leitura da preferência travar, a splash nativa não pode
  // ficar para sempre. Só esconde a splash; sessão e biometria seguem iguais.
  useEffect(() => {
    if (Platform.OS === "web") return;
    const limite = setTimeout(() => { void SplashScreen.hideAsync().catch(() => {}); }, 4000);
    return () => clearTimeout(limite);
  }, []);

  const temaFinFlow = finFlowTheme(isDark);

  if (!isReady || !isAuthReady || !aberturaLiberada) {
    return (
      <View style={{ flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: isDark ? "#121212" : "#FFF" }}>
        <ActivityIndicator size="large" color={temaFinFlow.success} />
      </View>
    );
  }

  if (sessaoMfaPendente) {
    return <MfaChallengeScreen isDark={isDark} userId={sessaoMfaPendente?.user?.id} />;
  }

  if (session && isBiometricEnabled && !isUnlocked) {
    return (
      <View style={[styles.lockScreen, { backgroundColor: temaFinFlow.background }]}>
        <StatusBar style={isDark ? "light" : "dark"} />
        <View pointerEvents="none" style={[styles.lockGlowTop, { backgroundColor: temaFinFlow.header }]} />
        <View pointerEvents="none" style={[styles.lockGlowBottom, { backgroundColor: temaFinFlow.primarySoft }]} />

        <View style={styles.lockContent}>
          <View style={styles.lockBrand}>
            <View style={[styles.lockBrandIcon, { backgroundColor: temaFinFlow.primary }]}>
              <MaterialIcons name="account-balance-wallet" size={23} color="#FFF" />
            </View>
            <Text style={[styles.lockBrandText, { color: temaFinFlow.text }]}>FinFlow</Text>
          </View>

          <View style={[
            styles.lockCard,
            { backgroundColor: temaFinFlow.surfaceElevated, borderColor: temaFinFlow.border },
          ]}>
            <View style={[styles.lockIconHalo, { backgroundColor: temaFinFlow.primarySoft }]}>
              <View style={[styles.lockIconCircle, { backgroundColor: temaFinFlow.primary }]}>
                <MaterialIcons name="fingerprint" size={42} color="#FFF" />
              </View>
            </View>

            <Text style={[styles.lockTitle, { color: temaFinFlow.text }]}>FinFlow protegido</Text>
            <Text style={[styles.lockDescription, { color: temaFinFlow.textMuted }]}>
              {"Confirme sua identidade para acessar suas informa\u00e7\u00f5es financeiras."}
            </Text>

            <View style={[styles.lockMethod, { backgroundColor: temaFinFlow.surfaceMuted }]}>
              <MaterialIcons name="verified-user" size={17} color={temaFinFlow.primary} />
              <Text style={[styles.lockMethodText, { color: temaFinFlow.text }]}>Biometria ou senha do dispositivo</Text>
            </View>

            {!!erroDesbloqueio && (
              <View style={styles.lockError}>
                <MaterialIcons name="error-outline" size={18} color={temaFinFlow.danger} />
                <Text style={[styles.lockErrorText, { color: temaFinFlow.danger }]}>{erroDesbloqueio}</Text>
              </View>
            )}

            <TouchableOpacity
              disabled={autenticandoBiometria}
              style={[styles.lockButton, { backgroundColor: temaFinFlow.primary, opacity: autenticandoBiometria ? 0.72 : 1 }]}
              onPress={autenticar}
              accessibilityRole="button"
              accessibilityLabel="Desbloquear o FinFlow"
            >
              {autenticandoBiometria
                ? <ActivityIndicator size="small" color="#FFF" />
                : <MaterialIcons name="lock-open" size={20} color="#FFF" />}
              <Text style={styles.lockButtonText}>
                {autenticandoBiometria ? "Aguardando confirma\u00e7\u00e3o..." : "Desbloquear com seguran\u00e7a"}
              </Text>
            </TouchableOpacity>

            <View style={styles.lockPrivacyRow}>
              <MaterialIcons name="security" size={15} color={temaFinFlow.textMuted} />
              <Text style={[styles.lockPrivacyText, { color: temaFinFlow.textMuted }]}>
                {"A verifica\u00e7\u00e3o acontece no seu aparelho. O FinFlow n\u00e3o recebe sua biometria nem a senha do dispositivo."}
              </Text>
            </View>
          </View>
        </View>
      </View>
    );
  }

  const toastCor = toastTipo === "error" ? temaFinFlow.danger : toastTipo === "info" ? temaFinFlow.info : temaFinFlow.success;
  const notificacaoParceriaAtual = notificacoesParceria[0];
  const notificacaoEhConvite = notificacaoParceriaAtual?.tipo === "convite_parceria";
  const notificacaoEhEncerramento = notificacaoParceriaAtual?.tipo === "parceria_encerrada";
  const notificacaoEhRecusa = notificacaoParceriaAtual?.tipo === "parceria_recusada" || notificacaoEhEncerramento;

  return (
    <FinFlowScreenProvider>
    <View style={{ flex: 1 }}>
      <ErrorBoundary isDark={isDark}>
        <ThemeContext.Provider value={themeContextValue}>
          <ThemeProvider value={isDark ? DarkTheme : DefaultTheme}>
            <Stack screenOptions={{ headerShown: false }}>
              <Stack.Screen name="login" />
              <Stack.Screen name="(tabs)" />
              <Stack.Screen name="reset-password" options={{ gestureEnabled: false }} />
              <Stack.Screen name="email-confirmed" />
              <Stack.Screen name="auth/callback" />
              <Stack.Screen name="seguranca" />
              <Stack.Screen name="conectar-muse" />
              <Stack.Screen name="planos" />
              <Stack.Screen
                name="flow-screen"
                options={{ animation: "none", gestureEnabled: true }}
              />
            </Stack>
            <StatusBar style={isDark ? "light" : "dark"} />
          </ThemeProvider>
        </ThemeContext.Provider>
      </ErrorBoundary>

      <FinFlowAlertHost isDark={isDark} />

      {/* Toast global */}
      <Animated.View
        pointerEvents="none"
        style={[styles.toast, { backgroundColor: toastCor, opacity: toastOpacity }]}
      >
        <Text style={styles.toastText}>{toastMsg}</Text>
      </Animated.View>

      <FinFlowScreen
        animationType="fade"
        transparent
        visible={Boolean(session?.user?.id) && pendenciasCadastro.length > 0}
        onRequestClose={() => {}}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalLimite, { backgroundColor: isDark ? "#1E1E1E" : "#FFF" }]}>
            <View style={[styles.modalLimiteTopo, { backgroundColor: "rgba(42,157,143,0.14)" }]}>
              <MaterialIcons name="person-outline" size={34} color={temaFinFlow.success} />
            </View>
            <Text style={[styles.modalLimiteTitulo, { color: isDark ? "#FFF" : "#17212B" }]}>
              Complete seu cadastro
            </Text>
            <Text style={[styles.modalLimiteMensagem, { color: isDark ? "#AAA" : temaFinFlow.textMuted }]}>
              Precisamos confirmar algumas informações obrigatórias antes de você continuar.
            </Text>

            {pendenciasCadastro.includes("data_nascimento") && (
              <View style={{ width: "100%", marginTop: 8 }}>
                <Text style={{ color: isDark ? "#DDD" : "#34404B", fontSize: 13, fontWeight: "600", marginBottom: 7 }}>
                  Data de nascimento
                </Text>
                <TextInput
                  style={{
                    width: "100%",
                    borderWidth: 1,
                    borderColor: isDark ? "#444" : temaFinFlow.fieldBorder,
                    backgroundColor: isDark ? "#292929" : "#F8FAF9",
                    color: isDark ? "#FFF" : "#17212B",
                    borderRadius: 12,
                    paddingHorizontal: 14,
                    paddingVertical: 12,
                    fontSize: 16,
                  }}
                  placeholder="DD/MM/AAAA"
                  placeholderTextColor={isDark ? "#888" : temaFinFlow.textMuted}
                  keyboardType="number-pad"
                  value={nascimentoPendente}
                  onChangeText={(valor) => setNascimentoPendente(formatarDataNascimento(valor))}
                  maxLength={10}
                  editable={!salvandoCadastroPendente}
                />
              </View>
            )}

            {pendenciasCadastro.includes("termos") && (
              <View style={{ width: "100%", marginTop: 18 }}>
                <TouchableOpacity
                  style={{ flexDirection: "row", alignItems: "flex-start" }}
                  onPress={() => setTermosPendentesAceitos((aceito) => !aceito)}
                  disabled={salvandoCadastroPendente}
                >
                  <MaterialIcons
                    name={termosPendentesAceitos ? "check-box" : "check-box-outline-blank"}
                    size={24}
                    color={termosPendentesAceitos ? "#2A9D8F" : (isDark ? "#888" : "#75808A")}
                  />
                  <Text style={{ flex: 1, color: isDark ? "#DDD" : "#34404B", fontSize: 13, lineHeight: 19, marginLeft: 9 }}>
                    Li e concordo com os Termos de Uso e a Política de Privacidade vigentes.
                  </Text>
                </TouchableOpacity>
                <View style={{ flexDirection: "row", marginTop: 10, marginLeft: 33 }}>
                  <TouchableOpacity onPress={() => Linking.openURL("https://finflowa.github.io/finflow-legal/#termos")}>
                    <Text style={{ color: temaFinFlow.success, fontSize: 12, fontWeight: "700" }}>Ver termos</Text>
                  </TouchableOpacity>
                  <Text style={{ color: isDark ? "#666" : "#A0A7AE", marginHorizontal: 8 }}>•</Text>
                  <TouchableOpacity onPress={() => Linking.openURL("https://finflowa.github.io/finflow-legal/#privacidade")}>
                    <Text style={{ color: temaFinFlow.success, fontSize: 12, fontWeight: "700" }}>Ver privacidade</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {erroCadastroPendente ? (
              <Text style={{ color: temaFinFlow.danger, fontSize: 12, lineHeight: 17, textAlign: "center", marginTop: 16 }}>
                {erroCadastroPendente}
              </Text>
            ) : null}

            <TouchableOpacity
              style={[styles.modalLimiteBtnUpgrade, { backgroundColor: temaFinFlow.success, marginTop: 18 }]}
              onPress={concluirCadastroPendente}
              disabled={salvandoCadastroPendente}
            >
              {salvandoCadastroPendente
                ? <ActivityIndicator color="#FFF" />
                : <Text style={styles.modalLimiteBtnText}>Salvar e continuar</Text>}
            </TouchableOpacity>
          </View>
        </View>
      </FinFlowScreen>

      <FinFlowOnboarding
        visible={
          Boolean(session?.user?.id) &&
          pendenciasCadastro.length === 0 &&
          tutorialVisivel
        }
        isDark={isDark}
        onSkip={concluirOuPularTutorial}
        onFinish={concluirOuPularTutorial}
      />

      <PartnershipDissolutionModals
        isDark={isDark}
        resumo={resumoDissolucao}
        decisaoConta={decisoesContaDissolucao[0] ?? null}
        mostrarResumo={
          pendenciasCadastro.length === 0 &&
          !tutorialBloqueando &&
          resumoDissolucao !== null
        }
        mostrarDecisaoConta={
          pendenciasCadastro.length === 0 &&
          !tutorialBloqueando &&
          resumoDissolucao === null &&
          decisoesContaDissolucao.length > 0
        }
        processando={processandoDissolucao}
        onConfirmarResumo={() => void confirmarResumoDissolucao()}
        onResolverConta={(manterAtiva) => void resolverContaDissolucao(manterAtiva)}
      />

      <FinFlowPopup
        animationType="fade"
        transparent
        visible={
          pendenciasCadastro.length === 0 &&
          !tutorialBloqueando &&
          resumoDissolucao === null &&
          decisoesContaDissolucao.length === 0 &&
          decisoesCaixinha.length === 0 &&
          modalAtualizacao === null &&
          Boolean(notificacaoParceriaAtual)
        }
        onRequestClose={() => {}}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalLimite, { backgroundColor: isDark ? "#1E1E1E" : "#FFF" }]}>
            <View style={[
              styles.modalLimiteTopo,
              { backgroundColor: notificacaoEhRecusa ? "rgba(231,111,81,0.14)" : "rgba(42,157,143,0.14)" },
            ]}>
              <MaterialIcons
                name={notificacaoEhConvite ? "person-add-alt-1" : notificacaoEhEncerramento ? "link-off" : notificacaoEhRecusa ? "person-remove" : "favorite"}
                size={34}
                color={notificacaoEhRecusa ? temaFinFlow.danger : temaFinFlow.success}
              />
            </View>
            <Text style={[styles.modalLimiteTitulo, { color: isDark ? "#FFF" : "#17212B" }]}>
              {notificacaoParceriaAtual?.titulo ?? "Aviso de parceria"}
            </Text>
            <Text style={[styles.modalLimiteMensagem, { color: isDark ? "#AAA" : temaFinFlow.textMuted }]}>
              {notificacaoParceriaAtual?.mensagem ?? "Existe uma novidade sobre sua parceria."}
            </Text>
            <TouchableOpacity
              style={[styles.modalLimiteBtnUpgrade, { backgroundColor: temaFinFlow.success, marginTop: 4 }]}
              onPress={() => void concluirNotificacaoParceria(notificacaoEhConvite)}
            >
              <MaterialIcons name={notificacaoEhConvite ? "settings" : "check"} size={18} color="#FFF" />
              <Text style={styles.modalLimiteBtnText}>{notificacaoEhConvite ? "Ver convite em Ajustes" : "Entendi"}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </FinFlowPopup>

      <FinFlowPopup
        animationType="fade"
        transparent
        visible={
          pendenciasCadastro.length === 0 &&
          !tutorialBloqueando &&
          resumoDissolucao === null &&
          decisoesContaDissolucao.length === 0 &&
          decisoesCaixinha.length > 0
        }
        onRequestClose={() => {}}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalLimite, { backgroundColor: isDark ? "#1E1E1E" : "#FFF" }]}>
            <View style={[styles.modalLimiteTopo, { backgroundColor: "rgba(42,157,143,0.14)" }]}>
              <MaterialIcons name="savings" size={34} color={temaFinFlow.success} />
            </View>
            <Text style={[styles.modalLimiteTitulo, { color: isDark ? "#FFF" : "#17212B" }]}>
              Caixinha após a parceria
            </Text>
            <Text style={[styles.modalLimiteMensagem, { color: isDark ? "#AAA" : temaFinFlow.textMuted }]}>
              {definindoSaldoCaixinha
                ? `Defina quanto do saldo de “${decisoesCaixinha[0]?.nome ?? ""}” ficará na sua caixinha individual.`
                : `A parceria foi encerrada. Deseja continuar com a caixinha “${decisoesCaixinha[0]?.nome ?? ""}”?`}
            </Text>

            <View style={[styles.updateList, { backgroundColor: isDark ? "#252B2A" : "#EEF7F5", borderColor: isDark ? "#334744" : "#D4EAE5" }]}>
              <Text style={{ color: isDark ? "#DDD" : "#34404B", fontSize: 13 }}>
                Saldo total na separação: R$ {Number(decisoesCaixinha[0]?.saldo_total ?? 0).toFixed(2).replace(".", ",")}
              </Text>
              <Text style={{ color: isDark ? "#DDD" : "#34404B", fontSize: 13, marginTop: 6 }}>
                Disponível para você: R$ {Number(decisoesCaixinha[0]?.saldo_disponivel ?? 0).toFixed(2).replace(".", ",")}
              </Text>
            </View>

            {definindoSaldoCaixinha ? (
              <>
                <View
                  style={{
                    width: "100%",
                    marginTop: 14,
                    borderWidth: 1,
                    borderColor: isDark ? "#444" : temaFinFlow.fieldBorder,
                    backgroundColor: isDark ? "#292929" : "#F8FAF9",
                    borderRadius: 12,
                    paddingHorizontal: 14,
                    flexDirection: "row",
                    alignItems: "center",
                  }}
                >
                  <Text style={{ color: isDark ? "#AAA" : temaFinFlow.textMuted, fontSize: 16, marginRight: 5 }}>R$</Text>
                  <TextInput
                    style={{ flex: 1, paddingVertical: 12, fontSize: 16, color: isDark ? "#FFF" : "#17212B" }}
                    placeholder="0,00"
                    placeholderTextColor={isDark ? "#888" : temaFinFlow.textMuted}
                    keyboardType="decimal-pad"
                    value={saldoCaixinha}
                    onChangeText={(texto) => setSaldoCaixinha(formatarEntradaMoeda(texto))}
                    editable={!resolvendoCaixinha}
                  />
                </View>
                <TouchableOpacity
                  style={[styles.modalLimiteBtnUpgrade, { backgroundColor: temaFinFlow.success, marginTop: 14 }]}
                  onPress={() => resolverDecisaoCaixinha(true)}
                  disabled={resolvendoCaixinha}
                >
                  {resolvendoCaixinha
                    ? <ActivityIndicator color="#FFF" />
                    : <Text style={styles.modalLimiteBtnText}>Confirmar saldo</Text>}
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.modalLimiteBtnUpgrade, { backgroundColor: isDark ? "#333" : "#E8ECEA", marginTop: 8 }]}
                  onPress={() => {
                    setDefinindoSaldoCaixinha(false);
                    setSaldoCaixinha("");
                  }}
                  disabled={resolvendoCaixinha}
                >
                  <Text style={[styles.modalLimiteBtnText, { color: isDark ? "#FFF" : "#34404B" }]}>Voltar</Text>
                </TouchableOpacity>
              </>
            ) : (
              <>
                <TouchableOpacity
                  style={[styles.modalLimiteBtnUpgrade, { backgroundColor: temaFinFlow.success, marginTop: 18 }]}
                  onPress={() => {
                    setSaldoCaixinha(
                      Number(decisoesCaixinha[0]?.saldo_disponivel ?? 0).toFixed(2).replace(".", ","),
                    );
                    setDefinindoSaldoCaixinha(true);
                  }}
                >
                  <Text style={styles.modalLimiteBtnText}>Sim, continuar</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.modalLimiteBtnUpgrade, { backgroundColor: temaFinFlow.danger, marginTop: 8 }]}
                  onPress={() => resolverDecisaoCaixinha(false)}
                  disabled={resolvendoCaixinha}
                >
                  {resolvendoCaixinha
                    ? <ActivityIndicator color="#FFF" />
                    : <Text style={styles.modalLimiteBtnText}>Não, descartar</Text>}
                </TouchableOpacity>
              </>
            )}
          </View>
        </View>
      </FinFlowPopup>

      <FinFlowPopup
        animationType="fade"
        transparent
        visible={
          pendenciasCadastro.length === 0 &&
          !tutorialBloqueando &&
          resumoDissolucao === null &&
          decisoesContaDissolucao.length === 0 &&
          decisoesCaixinha.length === 0 &&
          modalAtualizacao !== null
        }
        onRequestClose={() => {
          if (modalAtualizacao === "novidades") void dispensarNovidades();
        }}
      >
        <View style={styles.modalOverlay}>
          <View
            style={[
              styles.modalLimite,
              modalAtualizacao === "novidades" && styles.modalAtualizacaoCard,
              { backgroundColor: isDark ? "#1E1E1E" : "#FFF" },
            ]}
          >
            {modalAtualizacao === "novidades" && (
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="Fechar novidades"
                style={[
                  styles.updateCloseButton,
                  { backgroundColor: isDark ? "#2B3231" : "#EDF3F2" },
                ]}
                onPress={() => void dispensarNovidades()}
              >
                <MaterialIcons name="close" size={22} color={isDark ? "#E3E8E7" : "#42504E"} />
              </TouchableOpacity>
            )}
            <View style={[styles.modalLimiteTopo, { backgroundColor: "rgba(42,157,143,0.14)" }]}>
              <MaterialIcons name="auto-awesome" size={34} color={temaFinFlow.success} />
            </View>
            <Text style={[styles.modalLimiteTitulo, { color: isDark ? "#FFF" : "#17212B" }]}>
              Novidades no FinFlow
            </Text>
            {modalAtualizacao === "novidades" && (
              <>
                <Text style={[styles.modalLimiteMensagem, { color: isDark ? "#AAA" : temaFinFlow.textMuted, marginBottom: 14 }]}>
                  Veja o que mudou nesta versão:
                </Text>
                <ScrollView
                  style={styles.updateScroll}
                  contentContainerStyle={styles.updateScrollContent}
                  showsVerticalScrollIndicator
                  persistentScrollbar
                  nestedScrollEnabled
                >
                  <View style={[styles.updateList, { backgroundColor: isDark ? "#252B2A" : "#EEF7F5", borderColor: isDark ? "#334744" : "#D4EAE5" }]}>
                    {RELEASE_NOTES.items.map((item) => (
                      <View key={item} style={styles.updateItem}>
                        <MaterialIcons name="check-circle" size={18} color={temaFinFlow.success} />
                        <Text style={{ flex: 1, color: isDark ? "#DDD" : "#34404B", fontSize: 13, lineHeight: 19 }}>{item}</Text>
                      </View>
                    ))}
                  </View>
                </ScrollView>
                <TouchableOpacity
                  style={[styles.modalLimiteBtnUpgrade, styles.updateContinueButton, { backgroundColor: temaFinFlow.success }]}
                  onPress={() => void dispensarNovidades()}
                >
                  <MaterialIcons name="check" size={18} color="#FFF" />
                  <Text style={styles.modalLimiteBtnText}>Continuar</Text>
                </TouchableOpacity>
              </>
            )}
          </View>
        </View>
      </FinFlowPopup>

      <FinFlowPopup
        animationType="fade"
        transparent
        visible={
          pendenciasCadastro.length === 0 &&
          !tutorialBloqueando &&
          resumoDissolucao === null &&
          decisoesContaDissolucao.length === 0 &&
          decisoesCaixinha.length === 0 &&
          modalAtualizacao === null &&
          notificacoesParceria.length === 0 &&
          modalNotificacoes !== null
        }
        onRequestClose={async () => {
          if (modalNotificacoes === "pergunta" && session?.user?.id) {
            await AsyncStorage.setItem(`@notificacoes_perguntado_${session.user.id}`, "true");
          }
          setModalNotificacoes(null);
        }}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalLimite, { backgroundColor: isDark ? "#1E1E1E" : "#FFF" }]}>
            <View style={[styles.modalLimiteTopo, { backgroundColor: "rgba(42,157,143,0.14)" }]}>
              <MaterialIcons
                name={modalNotificacoes === "ativado" ? "notifications-active" : "notifications-none"}
                size={34}
                color={temaFinFlow.success}
              />
            </View>
            <Text style={[styles.modalLimiteTitulo, { color: isDark ? "#FFF" : "#17212B" }]}>
              {modalNotificacoes === "ativado" ? "Notificações ativadas" : "Ativar notificações?"}
            </Text>
            <Text style={[styles.modalLimiteMensagem, { color: isDark ? "#AAA" : temaFinFlow.textMuted }]}>
              {modalNotificacoes === "ativado"
                ? "Você receberá lembretes importantes sobre seus lançamentos."
                : "Deseja receber lembretes de lançamentos próximos do vencimento e outros avisos financeiros?"}
            </Text>

            {modalNotificacoes === "pergunta" ? (
              <>
                <TouchableOpacity
                  style={[styles.modalLimiteBtnUpgrade, { backgroundColor: temaFinFlow.success, marginTop: 14 }]}
                  onPress={async () => {
                    const uid = session?.user?.id;
                    if (!uid) return setModalNotificacoes(null);
                    const concedida = await pedirPermissaoNotificacoes();
                    await AsyncStorage.setItem(`@notificacoes_perguntado_${uid}`, "true");
                    if (!concedida) return setModalNotificacoes(null);
                    void registrarDispositivoPush(uid);
                    setNotificacoesAtivas(true);
                    await AsyncStorage.setItem(`@notificacoes_enabled_${uid}`, "true");
                    setModalNotificacoes("ativado");
                  }}
                >
                  <MaterialIcons name="notifications-active" size={18} color="#FFF" />
                  <Text style={styles.modalLimiteBtnText}>Sim, ativar</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.modalLimiteBtnFechar, { backgroundColor: isDark ? "#2C2C2C" : "#F3F4F6", marginTop: 8 }]}
                  onPress={async () => {
                    if (session?.user?.id) {
                      await AsyncStorage.setItem(`@notificacoes_perguntado_${session.user.id}`, "true");
                    }
                    setModalNotificacoes(null);
                  }}
                >
                  <Text style={[styles.modalLimiteBtnFecharText, { color: isDark ? "#AAA" : "#6B7280" }]}>
                    Agora não
                  </Text>
                </TouchableOpacity>
              </>
            ) : (
              <TouchableOpacity
                style={[styles.modalLimiteBtnUpgrade, { backgroundColor: temaFinFlow.success, marginTop: 14 }]}
                onPress={() => setModalNotificacoes(null)}
              >
                <Text style={styles.modalLimiteBtnText}>Entendi</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
      </FinFlowPopup>

      {/* Modal de downgrade — itens bloqueados */}
      <FinFlowPopup
        animationType="fade"
        transparent
        visible={modalDowngrade.visivel}
        onRequestClose={() => setModalDowngrade({ visivel: false, bloqueados: [] })}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalLimite, { backgroundColor: isDark ? "#1E1E1E" : "#FFF" }]}>
            <View style={[styles.modalLimiteTopo, { backgroundColor: "rgba(239,68,68,0.12)" }]}>
              <MaterialIcons name="info-outline" size={32} color={isDark ? "#EF4444" : temaFinFlow.danger} />
            </View>
            <Text style={[styles.modalLimiteTitulo, { color: isDark ? "#FFF" : "#111827" }]}>
              Itens arquivados automaticamente
            </Text>
            <Text style={[styles.modalLimiteMensagem, { color: isDark ? "#AAA" : "#6B7280" }]}>
              Os itens abaixo excediam o limite do plano gratuito e foram arquivados. Seus dados continuam salvos.
            </Text>
            <View style={{ width: "100%", marginBottom: 20 }}>
              {modalDowngrade.bloqueados.map((b, i) => (
                <View key={i} style={[styles.downgradeItem, { borderColor: isDark ? "#333" : "#E5E7EB" }]}>
                  <MaterialIcons name="archive" size={14} color={isDark ? "#AAA" : "#6B7280"} />
                  <Text style={{ color: isDark ? "#DDD" : "#374151", fontSize: 13, marginLeft: 8 }}>
                    <Text style={{ fontWeight: "600" }}>{b.tipo}:</Text> {b.nome}
                  </Text>
                </View>
              ))}
            </View>
            <TouchableOpacity
              style={[styles.modalLimiteBtnFechar, { backgroundColor: isDark ? "#2C2C2C" : "#F3F4F6" }]}
              onPress={() => setModalDowngrade({ visivel: false, bloqueados: [] })}
            >
              <Text style={[styles.modalLimiteBtnFecharText, { color: isDark ? "#AAA" : "#6B7280" }]}>
                Entendi
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </FinFlowPopup>

      {/* Modal de limite de plano */}
      <FinFlowPopup
        animationType="fade"
        transparent
        visible={modalLimite.visivel}
        onRequestClose={() => setModalLimite({ visivel: false, mensagem: "" })}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalLimite, { backgroundColor: isDark ? "#1E1E1E" : "#FFF" }]}>
            <View style={styles.modalLimiteTopo}>
              <MaterialIcons name="workspace-premium" size={32} color={temaFinFlow.warning} />
            </View>
            <Text style={[styles.modalLimiteTitulo, { color: isDark ? "#FFF" : "#1A1A1A" }]}>
              Limite do Plano {nomePlano(plano)}
            </Text>
            <Text style={[styles.modalLimiteMensagem, { color: isDark ? "#AAA" : "#666" }]}>
              {modalLimite.mensagem}
            </Text>
            {(modalLimite.planoNecessario || plano !== "premium") && (
              <TouchableOpacity
                style={[styles.modalLimiteBtnUpgrade, { backgroundColor: temaFinFlow.warning }]}
                onPress={() => {
                  setModalLimite({ visivel: false, mensagem: "" });
                  router.push("/planos" as any);
                }}
              >
                <MaterialIcons name="arrow-upward" size={16} color="#FFF" />
                <Text style={styles.modalLimiteBtnText}>Melhorar meu plano</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity
              style={[styles.modalLimiteBtnFechar, { backgroundColor: isDark ? "#2C2C2C" : "#F0F0F0" }]}
              onPress={() => setModalLimite({ visivel: false, mensagem: "" })}
            >
              <Text style={[styles.modalLimiteBtnFecharText, { color: isDark ? "#AAA" : "#666" }]}>
                Entendi
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </FinFlowPopup>
    </View>
    </FinFlowScreenProvider>
  );
}

const styles = StyleSheet.create({
  lockScreen: { flex: 1, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  lockGlowTop: {
    position: "absolute",
    width: 420,
    height: 420,
    borderRadius: 210,
    top: -250,
    right: -150,
    opacity: 0.24,
  },
  lockGlowBottom: {
    position: "absolute",
    width: 360,
    height: 360,
    borderRadius: 180,
    bottom: -245,
    left: -175,
    opacity: 0.48,
  },
  lockContent: { width: "100%", maxWidth: 460, paddingHorizontal: 24 },
  lockBrand: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10, marginBottom: 22 },
  lockBrandIcon: { width: 42, height: 42, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  lockBrandText: { fontSize: 24, fontWeight: "900", letterSpacing: -0.5 },
  lockCard: {
    width: "100%",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: FinFlowRadius.large,
    paddingHorizontal: 24,
    paddingTop: 28,
    paddingBottom: 24,
    ...FinFlowShadow,
  },
  lockIconHalo: { width: 88, height: 88, borderRadius: 44, alignItems: "center", justifyContent: "center", marginBottom: 18 },
  lockIconCircle: { width: 68, height: 68, borderRadius: 34, alignItems: "center", justifyContent: "center" },
  lockTitle: { fontSize: 24, lineHeight: 30, fontWeight: "900", textAlign: "center" },
  lockDescription: { maxWidth: 320, fontSize: 14, lineHeight: 21, textAlign: "center", marginTop: 8 },
  lockMethod: { width: "100%", minHeight: 44, borderRadius: FinFlowRadius.small, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, marginTop: 20, paddingHorizontal: 12 },
  lockMethodText: { fontSize: 12, fontWeight: "800", textAlign: "center" },
  lockError: { width: "100%", flexDirection: "row", alignItems: "center", gap: 8, borderRadius: FinFlowRadius.small, backgroundColor: "rgba(231,111,81,0.12)", padding: 12, marginTop: 12 },
  lockErrorText: { flex: 1, color: "#E76F51", fontSize: 12, lineHeight: 17, fontWeight: "700" },
  lockButton: { width: "100%", minHeight: 54, borderRadius: FinFlowRadius.medium, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 9, marginTop: 16, paddingHorizontal: 18 },
  lockButtonText: { color: "#FFF", fontSize: 15, fontWeight: "900", textAlign: "center" },
  lockPrivacyRow: { flexDirection: "row", alignItems: "flex-start", gap: 7, marginTop: 18, paddingHorizontal: 4 },
  lockPrivacyText: { flex: 1, fontSize: 10, lineHeight: 15, textAlign: "left" },
  toast: {
    position: "absolute",
    bottom: 90,
    left: 24,
    right: 24,
    paddingVertical: 12,
    paddingHorizontal: 18,
    borderRadius: 10,
    alignItems: "center",
    elevation: 10,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.3,
    shadowRadius: 4,
  },
  toastText: { color: "#FFF", fontWeight: "bold", fontSize: 14 },
  // Modal de limite de plano
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.75)",
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  modalLimite: {
    width: "100%",
    borderRadius: 20,
    padding: 28,
    alignItems: "center",
    elevation: 10,
  },
  modalLimiteTopo: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: "rgba(244,162,97,0.15)",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
  },
  modalLimiteTitulo: {
    fontSize: 20,
    fontWeight: "bold",
    marginBottom: 12,
    textAlign: "center",
  },
  modalLimiteMensagem: {
    fontSize: 14,
    textAlign: "center",
    lineHeight: 22,
    marginBottom: 24,
  },
  modalLimiteBtnUpgrade: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#F4A261",
    paddingVertical: 14,
    paddingHorizontal: 28,
    borderRadius: 12,
    width: "100%",
    justifyContent: "center",
    marginBottom: 10,
  },
  modalLimiteBtnText: { color: "#FFF", fontWeight: "bold", fontSize: 15 },
  modalLimiteBtnFechar: {
    paddingVertical: 12,
    paddingHorizontal: 28,
    borderRadius: 12,
    width: "100%",
    alignItems: "center",
  },
  modalLimiteBtnFecharText: { fontWeight: "600", fontSize: 14 },
  downgradeItem: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    marginBottom: 6,
  },
  updateList: { width: "100%", borderRadius: 14, padding: 14, gap: 10, borderWidth: 1 },
  updateItem: { flexDirection: "row", alignItems: "center", gap: 9 },
  modalAtualizacaoCard: {
    maxHeight: "90%",
    padding: 20,
  },
  updateScroll: {
    width: "100%",
    flexShrink: 1,
  },
  updateScrollContent: {
    paddingBottom: 2,
  },
  updateContinueButton: {
    marginTop: 14,
    marginBottom: 0,
    flexShrink: 0,
  },
  updateCloseButton: {
    position: "absolute",
    top: 12,
    right: 12,
    zIndex: 2,
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
});
