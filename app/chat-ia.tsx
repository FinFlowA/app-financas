import { MaterialIcons } from "@expo/vector-icons";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Image } from "expo-image";
import { useRouter } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  Easing,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from "react-native";
import Modal from "../components/FinFlowPopup";
import AnelCota from "../components/AnelCota";
import IndicadorDigitando from "../components/IndicadorDigitando";
import { useSobreposicaoTeclado } from "../hooks/use-teclado";
import { lerCotaConsultas } from "../lib/cota-ia";
import { SafeAreaView } from "react-native-safe-area-context";

import { FinFlowColors, FinFlowRadius, FinFlowShadow, finFlowTheme } from "../constants/finflow-design";
import { usuarioPodeAcessarIA } from "../constants/features";
import { parseFinanceAiHttpResponse } from "../lib/finance-ai/validation";
import { formatAssistantMessage } from "../lib/assistant-message-format";
import { inFinnVoice } from "../lib/finn-voice";
import { saudacaoPorHora } from "../lib/saudacao";
import { finnProductGuidance } from "../lib/finn-product-guidance";
import { getOptionalSecureStore } from "../lib/optional-native-modules";
import { supabase } from "../lib/supabase";
import { useAppTheme } from "./_layout";

type MarketIndicators = {
  selic_rate_annual: number | null;
  selic_reference_date: string | null;
  cdi_rate_annual: number | null;
  cdi_reference_date: string | null;
  ipca_12m_percent: number | null;
  ipca_reference_date: string | null;
  igpm_12m_percent: number | null;
  igpm_reference_date: string | null;
  source: "bcb_sgs";
};

type AccountBalancesCardData = {
  accounts: { name: string; balance: number }[];
  hiddenCount: number;
  totalBalance: number;
};

type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  createdAt?: string;
  marketIndicators?: MarketIndicators;
  accountBalances?: AccountBalancesCardData;
};

function shortReferenceDate(value: string | null): string | null {
  const match = value ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
  return match ? `${match[3]}/${match[2]}` : null;
}

function IndicatorTile({
  label, rate, referenceDate, theme, suffix = "% a.a.",
}: {
  label: string;
  rate: number | null;
  referenceDate: string | null;
  theme: ReturnType<typeof finFlowTheme>;
  suffix?: string;
}) {
  const shortDate = shortReferenceDate(referenceDate);
  return (
    <View style={[styles.marketIndicatorCard, { backgroundColor: theme.surfaceMuted, borderColor: theme.border }]}>
      <Text style={[styles.marketIndicatorLabel, { color: theme.textMuted }]}>{label}</Text>
      {rate === null
        ? <Text style={[styles.marketIndicatorValueMuted, { color: theme.textMuted }]}>Indisponível</Text>
        : <Text style={[styles.marketIndicatorValue, { color: theme.primaryDark }]}>{rate.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}{suffix}</Text>}
      {shortDate && <Text style={[styles.marketIndicatorDate, { color: theme.textMuted }]}>ref. {shortDate}</Text>}
    </View>
  );
}

/** Cartão visual com os indicadores públicos do BCB citados na resposta — em
 * vez de deixar os números presos no meio do texto corrido. */
function MarketIndicatorsCard({ indicators, theme }: { indicators: MarketIndicators; theme: ReturnType<typeof finFlowTheme> }) {
  return (
    <View style={styles.marketIndicatorsWrap}>
      <View style={styles.marketIndicatorsRow}>
        <IndicatorTile label="Selic" rate={indicators.selic_rate_annual} referenceDate={indicators.selic_reference_date} theme={theme} />
        <IndicatorTile label="CDI" rate={indicators.cdi_rate_annual} referenceDate={indicators.cdi_reference_date} theme={theme} />
        <IndicatorTile label="IPCA 12m" rate={indicators.ipca_12m_percent} referenceDate={indicators.ipca_reference_date} theme={theme} suffix="%" />
        <IndicatorTile label="IGP-M 12m" rate={indicators.igpm_12m_percent} referenceDate={indicators.igpm_reference_date} theme={theme} suffix="%" />
      </View>
      <Text style={[styles.marketIndicatorSource, { color: theme.textMuted }]}>Fonte: Banco Central (SGS)</Text>
    </View>
  );
}

function formatMoney(value: number): string {
  return value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

/** Cartão visual com o saldo por conta — já vem limitado às de maior saldo
 * (no máximo 6) para não poluir a tela de quem tem muitas contas cadastradas. */
function AccountBalancesCard({ accounts, theme }: { accounts: AccountBalancesCardData; theme: ReturnType<typeof finFlowTheme> }) {
  return (
    <View style={styles.accountBalancesWrap}>
      <View style={styles.accountBalancesRow}>
        {accounts.accounts.map((account, index) => (
          <View key={`${account.name}-${index}`} style={[styles.accountBalanceCard, { backgroundColor: theme.surfaceMuted, borderColor: theme.border }]}>
            <Text style={[styles.accountBalanceName, { color: theme.textMuted }]} numberOfLines={1}>{account.name}</Text>
            <Text style={[styles.accountBalanceValue, { color: theme.primaryDark }]}>{formatMoney(account.balance)}</Text>
          </View>
        ))}
        {accounts.hiddenCount > 0 && (
          <Text style={[styles.accountBalanceHidden, { color: theme.textMuted }]}>
            +{accounts.hiddenCount} {accounts.hiddenCount === 1 ? "conta" : "contas"}
          </Text>
        )}
      </View>
    </View>
  );
}

function AssistantMessageText({ text, color }: { text: string; color: string }) {
  const blocks = formatAssistantMessage(text);
  return (
    <View style={styles.assistantMessageContent}>
      {blocks.map((block, blockIndex) => (
        <Text key={`${blockIndex}-${block.parts[0]?.text ?? ""}`} style={[styles.messageText, { color }]}>
          {block.parts.map((part, partIndex) => (
            <Text key={`${partIndex}-${part.text}`} style={part.emphasis ? styles.messageEmphasis : undefined}>
              {part.text}
            </Text>
          ))}
        </Text>
      ))}
    </View>
  );
}

type AiQuota = {
  plan?: "free" | "smart" | "premium" | string;
  limit?: number;
  used?: number;
  remaining?: number;
  model_limit?: number;
  model_used?: number;
  model_remaining?: number;
  limits_enabled?: boolean;
  window_end?: string;
};

type PendingAction = {
  id: string;
  confirmationToken: string;
  actionType: string;
  expiresAt: string;
  preview?: {
    title?: string;
    summary?: string;
    consequences?: string[];
  };
};

type FinanceAiResponse = {
  kind?: "answer" | "clarify" | "proposal" | "navigate" | "executed" | "cancelled";
  conversationId?: string | null;
  message?: string;
  route?: string;
  quota?: AiQuota;
  marketIndicators?: MarketIndicators;
  accountBalances?: AccountBalancesCardData;
  messages?: {
    id: string;
    role: "user" | "assistant";
    text: string;
    createdAt?: string;
    marketIndicators?: MarketIndicators;
    accountBalances?: AccountBalancesCardData;
  }[];
  pendingAction?: PendingAction;
  choices?: string[];
  missingFields?: string[];
  action?: {
    ok?: boolean;
    error_code?: string;
  };
  cleared?: boolean;
  error?: string;
};

class FinanceAiRequestError extends Error {
  readonly code?: string;
  readonly status?: number;

  constructor(message: string, code?: string, status?: number) {
    super(message);
    this.name = "FinanceAiRequestError";
    this.code = code;
    this.status = status;
  }
}

const WELCOME_MESSAGE = "Olá! Eu sou o Finn, seu assistente financeiro no FinFlow. Posso conversar, explicar seus números e preparar ações para você revisar. Nenhuma alteração é feita sem você tocar em Confirmar.";
const INLINE_CHOICE_LIMIT = 4;
// Tamanho da foto do Finn nos dados do contato (px).
const CONTATO_FOTO = 104;

function normalizeChoice(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
}
function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function actionTitle(action: PendingAction): string {
  return action.preview?.title?.trim() || "Revise a ação financeira";
}

function actionSummary(action: PendingAction): string {
  return action.preview?.summary?.trim() || "Confira todas as informações antes de confirmar.";
}

const volatileWebStorage = new Map<string, string>();

function browserSessionStorage(): Storage | null {
  if (Platform.OS !== "web") return null;
  try {
    return typeof globalThis.sessionStorage === "undefined" ? null : globalThis.sessionStorage;
  } catch {
    return null;
  }
}

async function secureStorageGetItem(key: string): Promise<string | null> {
  if (Platform.OS === "web") {
    try {
      return browserSessionStorage()?.getItem(key) ?? volatileWebStorage.get(key) ?? null;
    } catch {
      return volatileWebStorage.get(key) ?? null;
    }
  }
  try {
    return await getOptionalSecureStore()?.getItemAsync(key) ?? null;
  } catch {
    return null;
  }
}

async function secureStorageSetItem(key: string, value: string): Promise<void> {
  if (Platform.OS === "web") {
    volatileWebStorage.set(key, value);
    try {
      browserSessionStorage()?.setItem(key, value);
    } catch {
      // A memória da aba permanece como fallback sem persistência duradoura.
    }
    return;
  }
  try {
    const secureStore = getOptionalSecureStore();
    if (!secureStore) return;
    await secureStore.setItemAsync(key, value, {
      keychainAccessible: secureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
  } catch {
    // O servidor continua sendo a fonte de verdade da conversa e da proposta.
  }
}

async function secureStorageRemoveItem(key: string): Promise<void> {
  if (Platform.OS === "web") {
    volatileWebStorage.delete(key);
    try {
      browserSessionStorage()?.removeItem(key);
    } catch {
      // O fallback em memória já foi limpo.
    }
    return;
  }
  try {
    await getOptionalSecureStore()?.deleteItemAsync(key);
  } catch {
    // A expiração e o cancelamento continuam protegidos no servidor.
  }
}

async function migrateLegacyNativeStorage(legacyKey: string, secureKey: string): Promise<string | null> {
  if (Platform.OS === "web") return null;
  try {
    const legacyValue = await AsyncStorage.getItem(legacyKey);
    // Remove primeiro o texto simples; se o cofre falhar, o valor permanece
    // apenas em memória nesta abertura e será recuperado do servidor depois.
    await AsyncStorage.removeItem(legacyKey);
    if (legacyValue) await secureStorageSetItem(secureKey, legacyValue);
    return legacyValue;
  } catch {
    try {
      await AsyncStorage.removeItem(legacyKey);
    } catch {
      // Nova tentativa ocorrerá na próxima abertura.
    }
    return null;
  }
}

async function removeLegacyNativeStorage(key: string): Promise<void> {
  if (Platform.OS === "web") return;
  try {
    await AsyncStorage.removeItem(key);
  } catch {
    // A remoção será tentada novamente na próxima abertura.
  }
}

function parseCachedPendingAction(value: string | null): PendingAction | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    const preview = parsed.preview && typeof parsed.preview === "object" && !Array.isArray(parsed.preview)
      ? parsed.preview as Record<string, unknown>
      : undefined;
    const action: PendingAction = {
      id: typeof parsed.id === "string" ? parsed.id : "",
      confirmationToken: typeof parsed.confirmationToken === "string" ? parsed.confirmationToken : "",
      actionType: typeof parsed.actionType === "string" ? parsed.actionType : "",
      expiresAt: typeof parsed.expiresAt === "string" ? parsed.expiresAt : "",
      ...(preview ? {
        preview: {
          ...(typeof preview.title === "string" ? { title: preview.title } : {}),
          ...(typeof preview.summary === "string" ? { summary: preview.summary } : {}),
          ...(Array.isArray(preview.consequences) && preview.consequences.every((item) => typeof item === "string")
            ? { consequences: preview.consequences.slice(0, 20) as string[] }
            : {}),
        },
      } : {}),
    };
    if (!/^[0-9a-f-]{36}$/i.test(action.id)
      || !/^[0-9a-f-]{36}$/i.test(action.confirmationToken)
      || !action.actionType
      || !Number.isFinite(Date.parse(action.expiresAt))
      || Date.parse(action.expiresAt) <= Date.now()) return null;
    return action;
  } catch {
    return null;
  }
}

async function invokeFinanceAi(body: Record<string, unknown>, accessToken?: string): Promise<FinanceAiResponse> {
  const { data, error } = await supabase.functions.invoke("finance-ai", {
    body,
    // Vincula toda a operação ao usuário que a iniciou. Sem isso, uma troca
    // de conta durante uma chamada composta (cancelar + limpar, por exemplo)
    // poderia fazer a etapa seguinte usar a sessão nova.
    ...(accessToken ? { headers: { Authorization: `Bearer ${accessToken}` } } : {}),
  });
  if (error) {
    let message = body.mode === "confirm"
      ? "Não foi possível confirmar o resultado. Toque novamente em Confirmar: o FinFlow verificará a mesma ação sem duplicá-la."
      : "Não consegui processar sua solicitação agora. Nenhuma nova alteração financeira foi iniciada.";
    let code: string | undefined;
    let status: number | undefined;
    const context = (error as { context?: unknown }).context;
    if (typeof Response !== "undefined" && context instanceof Response) {
      status = context.status;
      try {
        const payload = await context.clone().json() as FinanceAiResponse;
        if (typeof payload?.error === "string") code = payload.error;
        if (payload?.message) message = payload.message;
      } catch {
        // Mantém a mensagem segura; nunca exibe detalhes internos do servidor.
      }
    }
    const diagnosticMessage = __DEV__ && code ? `${message} [${code}]` : message;
    throw new FinanceAiRequestError(diagnosticMessage, code, status);
  }
  const validation = parseFinanceAiHttpResponse(data);
  if (!validation.ok) throw new Error("Não consegui validar minha resposta. Nenhuma ação foi realizada.");
  const response = validation.value as FinanceAiResponse;
  if (response.error) {
    throw new FinanceAiRequestError(
      response.message || "A solicitação não pôde ser concluída.",
      response.error,
    );
  }
  return response;
}

function isTerminalConfirmationError(error: unknown): boolean {
  if (!(error instanceof FinanceAiRequestError)) return false;
  return error.status === 404
    || error.status === 409
    || error.code === "AI_PLAN_RESOURCE_LIMIT"
    || error.code === "AI_ACTION_STATE_CHANGED"
    || error.code === "AI_ACTION_EXPIRED"
    || error.code === "AI_ACTION_CANCELLED"
    || error.code === "AI_ACTION_NOT_EXECUTABLE"
    || error.code === "AI_ACTION_NOT_FOUND"
    || error.code === "PENDING_ACTION_EXPIRED"
    || error.code === "PENDING_ACTION_NOT_FOUND";
}

export default function ChatIAScreen() {
  const router = useRouter();
  const { isDark, session, limites, limitsEnabled, showToast } = useAppTheme();
  const theme = finFlowTheme(isDark);
  const entranceProgress = useRef(new Animated.Value(0)).current;
  const scrollRef = useRef<ScrollView>(null);
  const inputRef = useRef<TextInput>(null);
  const areaChatRef = useRef<View>(null);
  const tecladoAndroid = useSobreposicaoTeclado(areaChatRef, Platform.OS === "android");
  const sendingRef = useRef(false);
  const clearingRef = useRef(false);
  const previousUserIdRef = useRef<string | null>(session?.user?.id ?? null);
  const mountedRef = useRef(true);
  const sessionEpochRef = useRef(0);
  const activeUserIdRef = useRef<string | null>(session?.user?.id ?? null);
  const activeAccessTokenRef = useRef<string | undefined>(
    typeof session?.access_token === "string" ? session.access_token : undefined,
  );

  const sessionUserId = session?.user?.id ?? null;
  activeAccessTokenRef.current = typeof session?.access_token === "string" ? session.access_token : undefined;
  if (activeUserIdRef.current !== sessionUserId) {
    activeUserIdRef.current = sessionUserId;
    sessionEpochRef.current += 1;
  }

  const userId = session?.user?.id ?? "anonymous";
  const conversationStorageKey = `finflow_ai_conversation_${userId}`;
  const legacyConversationStorageKey = `@finflow_ai_conversation_${userId}`;
  const pendingStorageKey = `finflow_ai_pending_${userId}`;
  const hasAccess = usuarioPodeAcessarIA(
    limitsEnabled && limites.iaOperacional,
    limitsEnabled,
  );

  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((reduceMotion) => {
      if (!active) return;
      Animated.timing(entranceProgress, {
        toValue: 1,
        duration: reduceMotion ? 1 : 460,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start();
    });
    return () => { active = false; };
  }, [entranceProgress]);

  const [messages, setMessages] = useState<ChatMessage[]>([
    { id: "welcome", role: "assistant", text: WELCOME_MESSAGE },
  ]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [clarificationChoices, setClarificationChoices] = useState<string[]>([]);
  const [clarificationField, setClarificationField] = useState<string | null>(null);
  const [quota, setQuota] = useState<AiQuota | null>(null);
  const [clearModalVisible, setClearModalVisible] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);

  const operationIsCurrent = useCallback((epoch: number, expectedUserId: string | null) => (
    mountedRef.current
    && sessionEpochRef.current === epoch
    && activeUserIdRef.current === expectedUserId
  ), []);

  useEffect(() => {
    // O setup explícito é necessário porque o StrictMode executa
    // setup/cleanup/setup em desenvolvimento.
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sessionEpochRef.current += 1;
    };
  }, []);

  useEffect(() => {
    // Uma sessão nova nunca herda travas visuais de uma requisição iniciada
    // pela conta anterior. A resposta antiga ainda é descartada pelo epoch.
    sendingRef.current = false;
    clearingRef.current = false;
    setLoading(false);
    setClearing(false);
    setClearModalVisible(false);
    setClearError(null);
  }, [sessionUserId]);

  // Consultas ao Finn restantes no dia, mostradas como um círculo que esvazia
  // ao lado do campo de digitação (o número aparece ao tocar nele).
  const cotaConsultas = useMemo(() => lerCotaConsultas(quota), [quota]);
  // Status no cabeçalho, como num contato: "digitando…" enquanto ele responde.
  const [contatoVisivel, setContatoVisivel] = useState(false);
  const statusFinn = !hasAccess ? "indisponível no seu plano" : loading ? "digitando…" : "online";
  const corCota = cotaConsultas?.nivel === "critica"
    ? theme.error
    : cotaConsultas?.nivel === "atencao" ? theme.overdue : theme.primary;

  // As mesmas sugestões do site, com uma linha dizendo o que cada uma faz.
  const suggestions = useMemo(() => [
    { icon: "account-balance-wallet" as const, text: "Qual é meu saldo atual?", hint: "O saldo de cada conta e o total" },
    limitsEnabled && !limites.iaAnalitica
      ? { icon: "receipt-long" as const, text: "Quais despesas tenho neste mês?", hint: "O que já saiu e o que ainda vai vencer" }
      : { icon: "insights" as const, text: "Como estão meus gastos?", hint: "Um resumo dos seus gastos do mês" },
    { icon: "add-card" as const, text: "Registrar uma despesa", hint: "Eu preparo e você confere antes de salvar" },
    { icon: "savings" as const, text: "Criar um objetivo", hint: "Para guardar dinheiro para uma meta" },
  ], [limites.iaAnalitica, limitsEnabled]);

  // Conversa nova: o Finn se apresenta (ilustração, saudação e sugestões) no
  // lugar do balão de boas-vindas, como no site.
  const mostrarApresentacao = hasAccess && !loadingHistory && !pendingAction
    && messages.length <= 1 && messages[0]?.id === "welcome";
  // Mesmo nome e mesma saudação do Início.
  const nomeSaudacao = session?.user?.user_metadata?.nome_usuario || session?.user?.email?.split("@")[0] || "";
  const primeiroNome = String(nomeSaudacao).trim().split(/\s+/)[0] ?? "";
  const { height: alturaTela } = useWindowDimensions();
  const apresentacaoCompacta = alturaTela < 720;
  const corFinnTexto = isDark ? "#8FC3FF" : theme.info;
  const corFinnBrilho = isDark ? "rgba(90, 168, 255, 0.24)" : "rgba(75, 157, 255, 0.2)";

  // O Finn flutua devagar na apresentação; parado com "reduzir movimento".
  const flutuacao = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!mostrarApresentacao) return;
    let ativo = true;
    let laco: Animated.CompositeAnimation | null = null;
    void AccessibilityInfo.isReduceMotionEnabled().then((reduzirMovimento) => {
      if (!ativo || reduzirMovimento) return;
      laco = Animated.loop(Animated.sequence([
        Animated.timing(flutuacao, { toValue: 1, duration: 2400, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
        Animated.timing(flutuacao, { toValue: 0, duration: 2400, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      ]));
      laco.start();
    });
    return () => { ativo = false; laco?.stop(); };
  }, [flutuacao, mostrarApresentacao]);

  const autocompleteChoices = useMemo(() => {
    const query = normalizeChoice(input);
    if (clarificationChoices.length <= INLINE_CHOICE_LIMIT || !query) return [];
    return clarificationChoices
      .filter((choice) => normalizeChoice(choice).includes(query))
      .slice(0, 6);
  }, [clarificationChoices, input]);

  const appendAssistant = useCallback((text: string, marketIndicators?: MarketIndicators, accountBalances?: AccountBalancesCardData) => {
    setMessages((current) => [...current, { id: makeId("assistant"), role: "assistant", text, marketIndicators, accountBalances }]);
  }, []);

  const savePendingAction = useCallback(async (action: PendingAction | null) => {
    setPendingAction(action);
    if (action) await secureStorageSetItem(pendingStorageKey, JSON.stringify(action));
    else await secureStorageRemoveItem(pendingStorageKey);
  }, [pendingStorageKey]);

  useEffect(() => {
    const currentUserId = session?.user?.id ?? null;
    const previousUserId = previousUserIdRef.current;
    if (previousUserId && previousUserId !== currentUserId) {
      void secureStorageRemoveItem(`finflow_ai_pending_${previousUserId}`);
      void secureStorageRemoveItem(`finflow_ai_conversation_${previousUserId}`);
      void removeLegacyNativeStorage(`@finflow_ai_conversation_${previousUserId}`);
      void removeLegacyNativeStorage(`@finflow_ai_pending_${previousUserId}`);
    }
    previousUserIdRef.current = currentUserId;
  }, [session?.user?.id]);

  useEffect(() => {
    let active = true;
    const operationEpoch = sessionEpochRef.current;
    const operationUserId = session?.user?.id ?? null;
    const accessToken = activeAccessTokenRef.current;
    async function loadHistory() {
      setMessages([{ id: "welcome", role: "assistant", text: WELCOME_MESSAGE }]);
      setConversationId(null);
      setPendingAction(null);
      setClarificationChoices([]);
      setQuota(null);
      setInput("");
      setLoadingHistory(true);

      if (!session?.user?.id) {
        if (active) setLoadingHistory(false);
        return;
      }

      try {
        const [securedConversation, storedPending] = await Promise.all([
          secureStorageGetItem(conversationStorageKey),
          secureStorageGetItem(pendingStorageKey),
        ]);
        const storedConversation = securedConversation
          ?? await migrateLegacyNativeStorage(legacyConversationStorageKey, conversationStorageKey);
        // Tokens de confirmação antigos em texto simples não são migrados.
        await removeLegacyNativeStorage(`@finflow_ai_pending_${session.user.id}`);
        const parsedPending = parseCachedPendingAction(storedPending);
        if (parsedPending) {
          if (active) setPendingAction(parsedPending);
        } else if (storedPending) {
          await secureStorageRemoveItem(pendingStorageKey);
        }

        const response = await invokeFinanceAi({
          mode: "history",
          ...(storedConversation ? { conversationId: storedConversation } : {}),
        }, accessToken);
        if (!active || !operationIsCurrent(operationEpoch, operationUserId)) return;
        // `null` é uma resposta autoritativa do servidor: o ID local pode ter
        // sido apagado, expirado ou pertencer a outra sessão antiga.
        const resolvedConversationId = response.conversationId ?? null;
        setConversationId(resolvedConversationId);
        if (response.conversationId && response.conversationId !== storedConversation) {
          await secureStorageSetItem(conversationStorageKey, response.conversationId);
        } else if (!response.conversationId && storedConversation) {
          await secureStorageRemoveItem(conversationStorageKey);
        }
        if (!active || !operationIsCurrent(operationEpoch, operationUserId)) return;
        setQuota(response.quota ?? null);
        if (response.messages?.length) {
          setMessages(response.messages.map((message) => ({
            id: String(message.id),
            role: message.role === "user" ? "user" : "assistant",
            text: message.text,
            createdAt: message.createdAt,
            marketIndicators: message.marketIndicators,
            accountBalances: message.accountBalances,
          })));
        } else {
          setMessages([{ id: "welcome", role: "assistant", text: WELCOME_MESSAGE }]);
        }
      } catch {
        // O histórico é uma conveniência. A tela continua utilizável e tentará novamente no envio.
      } finally {
        if (active) setLoadingHistory(false);
      }
    }
    void loadHistory();
    return () => { active = false; };
  }, [conversationStorageKey, legacyConversationStorageKey, operationIsCurrent, pendingStorageKey, session?.user?.id]);

  useEffect(() => {
    // Na apresentação a tela fica no topo: rolar até o fim esconderia o Finn em celulares baixos.
    if (mostrarApresentacao) return;
    const timer = setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 80);
    return () => clearTimeout(timer);
  }, [loading, messages, mostrarApresentacao, pendingAction]);

  const applyResponse = useCallback(async (
    response: FinanceAiResponse,
    operationEpoch: number,
    operationUserId: string | null,
  ) => {
    if (!operationIsCurrent(operationEpoch, operationUserId)) return;
    if (response.conversationId) {
      setConversationId(response.conversationId);
      await secureStorageSetItem(conversationStorageKey, response.conversationId);
    }
    if (!operationIsCurrent(operationEpoch, operationUserId)) return;
    if (response.quota) setQuota(response.quota);
    if (response.message) appendAssistant(response.message, response.marketIndicators, response.accountBalances);
    setClarificationChoices(response.kind === "clarify" && Array.isArray(response.choices)
      ? response.choices
      : []);
    setClarificationField(response.kind === "clarify" && Array.isArray(response.missingFields)
      ? response.missingFields[0] ?? null
      : null);
    if (response.pendingAction) await savePendingAction(response.pendingAction);
    if (response.kind === "navigate" && response.route) {
      setTimeout(() => {
        if (operationIsCurrent(operationEpoch, operationUserId)) router.push(response.route as never);
      }, 250);
    }
  }, [appendAssistant, conversationStorageKey, operationIsCurrent, router, savePendingAction]);

  const sendMessage = useCallback(async (suggested?: string) => {
    const typed = (suggested ?? input).trim();
    const normalizedTyped = normalizeChoice(typed);
    const matchingChoices = suggested || clarificationChoices.length <= INLINE_CHOICE_LIMIT || !normalizedTyped
      ? []
      : clarificationChoices.filter((choice) => normalizeChoice(choice).includes(normalizedTyped));
    const text = (suggested ?? (matchingChoices.length === 1 ? matchingChoices[0] : typed)).trim();
    if (!text || loading || sendingRef.current || clearingRef.current || clearModalVisible) return;
    if (pendingAction) {
      showToast("Confirme ou cancele a ação exibida antes de continuar.", "info");
      return;
    }
    const productGuidance = finnProductGuidance(text, messages.slice(-4).map((message) => message.text).join("\n"));
    if (productGuidance) {
      setInput("");
      setClarificationChoices([]);
      setClarificationField(null);
      setMessages((current) => [
        ...current,
        { id: makeId("user"), role: "user", text },
        { id: makeId("assistant"), role: "assistant", text: productGuidance },
      ]);
      requestAnimationFrame(() => inputRef.current?.focus());
      return;
    }
    const operationEpoch = sessionEpochRef.current;
    const operationUserId = session?.user?.id ?? null;
    const accessToken = typeof session?.access_token === "string" ? session.access_token : undefined;
    if (!operationUserId || !accessToken) {
      showToast("Sua sessão expirou. Entre novamente para usar a IA financeira.", "error");
      return;
    }

    sendingRef.current = true;
    setLoading(true);
    setInput("");
    setClarificationChoices([]);
    setClarificationField(null);
    setMessages((current) => [...current, { id: makeId("user"), role: "user", text }]);
    try {
      const response = await invokeFinanceAi({
        mode: "message",
        message: text,
        conversationId,
        requestId: makeId("request"),
      }, accessToken);
      await applyResponse(response, operationEpoch, operationUserId);
    } catch (error) {
      if (operationIsCurrent(operationEpoch, operationUserId)) {
        appendAssistant(error instanceof Error ? error.message : "Não consegui processar sua solicitação agora.");
      }
    } finally {
      if (operationIsCurrent(operationEpoch, operationUserId)) {
        sendingRef.current = false;
        setLoading(false);
        requestAnimationFrame(() => inputRef.current?.focus());
      }
    }
  }, [appendAssistant, applyResponse, clarificationChoices, clearModalVisible, conversationId, input, loading, messages, operationIsCurrent, pendingAction, session?.access_token, session?.user?.id, showToast]);

  const confirmAction = useCallback(async () => {
    if (!pendingAction || loading || clearingRef.current || clearModalVisible) return;
    if (Date.parse(pendingAction.expiresAt) <= Date.now()) {
      await savePendingAction(null);
      appendAssistant("Essa confirmação expirou. Peça novamente para eu preparar a ação.");
      return;
    }
    const operationEpoch = sessionEpochRef.current;
    const operationUserId = session?.user?.id ?? null;
    const accessToken = typeof session?.access_token === "string" ? session.access_token : undefined;
    if (!operationUserId || !accessToken) {
      showToast("Sua sessão expirou. Entre novamente para confirmar esta ação.", "error");
      return;
    }
    setLoading(true);
    try {
      const response = await invokeFinanceAi({
        mode: "confirm",
        conversationId,
        actionId: pendingAction.id,
        confirmationToken: pendingAction.confirmationToken,
      }, accessToken);
      if (!operationIsCurrent(operationEpoch, operationUserId)) return;
      await savePendingAction(null);
      await applyResponse(response, operationEpoch, operationUserId);
    } catch (error) {
      if (operationIsCurrent(operationEpoch, operationUserId)) {
        // Falhas terminais significam que o servidor já expirou, cancelou ou
        // marcou a proposta como falha. Erros ambíguos de rede mantêm o token
        // para permitir replay idempotente sem duplicar a ação.
        if (isTerminalConfirmationError(error)) await savePendingAction(null);
        appendAssistant(error instanceof Error ? error.message : "Não foi possível confirmar. Nenhuma ação foi realizada.");
      }
    } finally {
      if (operationIsCurrent(operationEpoch, operationUserId)) setLoading(false);
    }
  }, [appendAssistant, applyResponse, clearModalVisible, conversationId, loading, operationIsCurrent, pendingAction, savePendingAction, session?.access_token, session?.user?.id, showToast]);

  const cancelAction = useCallback(async () => {
    if (!pendingAction || loading || clearingRef.current || clearModalVisible) return;
    const operationEpoch = sessionEpochRef.current;
    const operationUserId = session?.user?.id ?? null;
    const accessToken = typeof session?.access_token === "string" ? session.access_token : undefined;
    if (!operationUserId || !accessToken) {
      showToast("Sua sessão expirou. Entre novamente para cancelar esta ação.", "error");
      return;
    }
    setLoading(true);
    try {
      const response = await invokeFinanceAi({ mode: "cancel", actionId: pendingAction.id }, accessToken);
      if (!operationIsCurrent(operationEpoch, operationUserId)) return;
      await savePendingAction(null);
      await applyResponse(response, operationEpoch, operationUserId);
    } catch (error) {
      if (operationIsCurrent(operationEpoch, operationUserId)) {
        if (isTerminalConfirmationError(error)) await savePendingAction(null);
        appendAssistant(error instanceof Error ? error.message : "Não foi possível cancelar agora.");
      }
    } finally {
      if (operationIsCurrent(operationEpoch, operationUserId)) setLoading(false);
    }
  }, [appendAssistant, applyResponse, clearModalVisible, loading, operationIsCurrent, pendingAction, savePendingAction, session?.access_token, session?.user?.id, showToast]);

  const openClearModal = useCallback(() => {
    if (loading || sendingRef.current || clearingRef.current) return;
    setClearError(null);
    setClearModalVisible(true);
  }, [loading]);

  const closeClearModal = useCallback(() => {
    if (clearingRef.current) return;
    setClearError(null);
    setClearModalVisible(false);
  }, []);

  const clearConversation = useCallback(async () => {
    if (loading || sendingRef.current || clearingRef.current) return;
    const operationEpoch = sessionEpochRef.current;
    const operationUserId = session?.user?.id ?? null;
    const accessToken = typeof session?.access_token === "string" ? session.access_token : undefined;
    if (!operationUserId || !accessToken) {
      setClearError("Sua sessão expirou. Entre novamente para limpar a conversa.");
      return;
    }
    clearingRef.current = true;
    setClearing(true);
    setClearError(null);
    let proposalCancellationWarning = false;

    try {
      if (pendingAction) {
        try {
          const cancelResponse = await invokeFinanceAi({ mode: "cancel", actionId: pendingAction.id }, accessToken);
          proposalCancellationWarning = cancelResponse.kind !== "cancelled" || cancelResponse.action?.ok !== true;
        } catch {
          // Limpar o histórico é um direito independente. A proposta não
          // confirmada permanece inerte no servidor e expira automaticamente.
          proposalCancellationWarning = true;
        }
        if (!operationIsCurrent(operationEpoch, operationUserId)) return;
        await savePendingAction(null);
      }

      const clearResponse = await invokeFinanceAi({
        mode: "clear",
        ...(conversationId ? { conversationId } : {}),
      }, accessToken);
      if (!operationIsCurrent(operationEpoch, operationUserId)) return;
      if (clearResponse.cleared !== true) {
        throw new Error("O servidor não confirmou a limpeza da conversa.");
      }

      setConversationId(null);
      setQuota(clearResponse.quota ?? quota);
      await secureStorageRemoveItem(conversationStorageKey);
      await savePendingAction(null);
      setMessages([{ id: "welcome", role: "assistant", text: WELCOME_MESSAGE }]);
      setClarificationChoices([]);
      setClearModalVisible(false);
      showToast(
        proposalCancellationWarning
          ? "Histórico apagado. A proposta não confirmada expirará automaticamente."
          : "Conversa limpa com segurança.",
        proposalCancellationWarning ? "info" : "success",
      );
    } catch (error) {
      if (operationIsCurrent(operationEpoch, operationUserId)) {
        const message = error instanceof Error
          ? error.message
          : "Não foi possível limpar a conversa agora.";
        setClearError(message);
      }
    } finally {
      if (operationIsCurrent(operationEpoch, operationUserId)) {
        clearingRef.current = false;
        setClearing(false);
      }
    }
  }, [conversationId, conversationStorageKey, loading, operationIsCurrent, pendingAction, quota, savePendingAction, session?.access_token, session?.user?.id, showToast]);

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: theme.background }]} edges={["top", "bottom"]}>
      <Animated.View style={[styles.flex, {
        opacity: entranceProgress,
        transform: [{ translateY: entranceProgress.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) }],
      }]}>
      <KeyboardAvoidingView
        style={styles.flex}
        enabled={Platform.OS === "ios"}
        behavior="padding"
        keyboardVerticalOffset={8}
      >
        {/* Android edge-to-edge: o KeyboardAvoidingView não descontava a área
            segura acima dele e o campo ficava cortado em alguns aparelhos. */}
        <View ref={areaChatRef} style={[styles.flex, { paddingBottom: tecladoAndroid }]}>
        <View style={[styles.header, { backgroundColor: theme.header }]}>
          <View style={styles.headerTopRow}>
            <TouchableOpacity onPress={() => router.back()} style={styles.headerIcon} accessibilityLabel="Voltar">
              <MaterialIcons name="arrow-back" size={23} color="#FFF" />
            </TouchableOpacity>
            {/* Como um contato do WhatsApp: foto, nome e status; tocar abre os
                dados do Finn. */}
            <TouchableOpacity
              style={styles.headerIdentity}
              onPress={() => setContatoVisivel(true)}
              accessibilityRole="button"
              accessibilityLabel={`Finn, ${statusFinn}. Ver informações do Finn`}
            >
              <Animated.View style={[styles.headerFinnAvatar, {
                transform: [
                  { translateY: entranceProgress.interpolate({ inputRange: [0, 0.72, 1], outputRange: [12, -3, 0] }) },
                  { scale: entranceProgress.interpolate({ inputRange: [0, 0.72, 1], outputRange: [0.7, 1.08, 1] }) },
                ],
              }]}>
                <Image
                  source={require("../assets/images/finn-chat-header.png")}
                  style={styles.headerFinnImage}
                  contentFit="contain"
                  accessibilityLabel="Finn, mascote do FinFlow"
                />
              </Animated.View>
              <View style={styles.headerIdentityText}>
                <Text style={styles.headerTitle}>Finn</Text>
                <Text style={[styles.headerStatus, loading && hasAccess && styles.headerStatusTyping]} numberOfLines={1}>
                  {statusFinn}
                </Text>
              </View>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={openClearModal}
              style={[styles.headerIcon, (loading || clearing) && styles.disabled]}
              accessibilityLabel="Limpar conversa"
              disabled={loading || clearing}
            >
              <MaterialIcons name="delete-outline" size={22} color="#FFF" />
            </TouchableOpacity>
          </View>
        </View>

        <ScrollView
          ref={scrollRef}
          style={styles.flex}
          contentContainerStyle={[styles.messagesContent, mostrarApresentacao && styles.messagesContentApresentacao]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {loadingHistory && <ActivityIndicator color={theme.primary} style={styles.historyLoader} />}

          {!hasAccess && !loadingHistory && (
            <View style={[styles.accessNotice, { backgroundColor: theme.surface, borderColor: theme.border }]}>
              <View style={[styles.accessNoticeIcon, { backgroundColor: theme.primarySoft }]}>
                <MaterialIcons name="lock-outline" size={21} color={theme.primary} />
              </View>
              <View style={styles.accessNoticeCopy}>
                <Text style={[styles.accessNoticeTitle, { color: theme.text }]}>Consultas pausadas no seu plano</Text>
                <Text style={[styles.accessNoticeText, { color: theme.textMuted }]}>Seu histórico continua disponível e pode ser apagado a qualquer momento.</Text>
              </View>
              <TouchableOpacity style={[styles.accessNoticeButton, { backgroundColor: theme.action }]} onPress={() => router.push("/planos")}>
                <Text style={styles.accessNoticeButtonText}>Planos</Text>
              </TouchableOpacity>
            </View>
          )}

          {!mostrarApresentacao && messages.map((message) => {
            const isUser = message.role === "user";
            return (
              <View key={message.id}>
                <View style={[styles.messageRow, isUser && styles.messageRowUser]}>
                  {!isUser && (
                    <View style={[styles.avatar, { backgroundColor: theme.primarySoft }]}>
                      <Image
                        source={require("../assets/images/finn-message-avatar.png")}
                        style={styles.avatarFinn}
                        contentFit="cover"
                        accessibilityLabel="Finn, assistente financeiro do FinFlow"
                      />
                    </View>
                  )}
                  <View
                    style={[
                      styles.bubble,
                      isUser
                        ? { backgroundColor: theme.action, borderBottomRightRadius: 6 }
                        : { backgroundColor: theme.surface, borderColor: theme.border, borderBottomLeftRadius: 6 },
                      !isUser && styles.assistantBubble,
                    ]}
                  >
                    {isUser
                      ? <Text style={[styles.messageText, { color: "#FFF" }]}>{message.text}</Text>
                      : <AssistantMessageText text={inFinnVoice(message.text)} color={theme.text} />}
                  </View>
                </View>
                {!isUser && message.marketIndicators && <MarketIndicatorsCard indicators={message.marketIndicators} theme={theme} />}
                {!isUser && message.accountBalances && <AccountBalancesCard accounts={message.accountBalances} theme={theme} />}
              </View>
            );
          })}

          {mostrarApresentacao && (
            <View style={styles.hero}>
              <View style={[styles.heroArt, apresentacaoCompacta && styles.heroArtCompacta]} accessible={false}>
                <Animated.View
                  style={[styles.heroGlow, apresentacaoCompacta && styles.heroGlowCompacto, {
                    backgroundColor: corFinnBrilho,
                    opacity: flutuacao.interpolate({ inputRange: [0, 1], outputRange: [0.7, 1] }),
                    transform: [{ scale: flutuacao.interpolate({ inputRange: [0, 1], outputRange: [1, 1.08] }) }],
                  }]}
                />
                <Animated.View style={{ transform: [{ translateY: flutuacao.interpolate({ inputRange: [0, 1], outputRange: [0, -7] }) }] }}>
                  <Image
                    source={require("../assets/images/finn-chat-header.png")}
                    style={[styles.heroFinn, apresentacaoCompacta && styles.heroFinnCompacto]}
                    contentFit="contain"
                    accessibilityLabel="Finn, mascote do FinFlow"
                  />
                </Animated.View>
              </View>
              <Text style={[styles.heroEyebrow, { color: corFinnTexto }]}>Finn · seu assistente financeiro</Text>
              <Text style={[styles.heroTitle, { color: theme.text }]} accessibilityRole="header">
                {saudacaoPorHora()}{primeiroNome ? `, ${primeiroNome}` : ""}! Como posso ajudar?
              </Text>
              <Text style={[styles.heroText, { color: theme.textMuted }]}>
                Posso explicar seus números, tirar dúvidas e preparar lançamentos e objetivos para você revisar.
              </Text>
              <View style={styles.heroSuggestions}>
                {suggestions.map((suggestion) => (
                  <TouchableOpacity
                    key={suggestion.text}
                    style={[styles.heroSuggestion, { backgroundColor: theme.surface, borderColor: theme.border }]}
                    onPress={() => void sendMessage(suggestion.text)}
                    disabled={loading}
                    accessibilityRole="button"
                    accessibilityLabel={suggestion.text}
                    accessibilityHint={suggestion.hint}
                  >
                    <View style={[styles.heroSuggestionIcon, { backgroundColor: isDark ? "rgba(82, 184, 122, 0.16)" : "rgba(52, 161, 100, 0.12)" }]}>
                      <MaterialIcons name={suggestion.icon} size={20} color={theme.primaryDark} />
                    </View>
                    <View style={styles.heroSuggestionCopy}>
                      <Text style={[styles.heroSuggestionText, { color: theme.text }]}>{suggestion.text}</Text>
                      <Text style={[styles.heroSuggestionHint, { color: theme.textMuted }]}>{suggestion.hint}</Text>
                    </View>
                    <MaterialIcons name="chevron-right" size={20} color={theme.textMuted} />
                  </TouchableOpacity>
                ))}
              </View>
              <View style={styles.trustRow}>
                {([
                  ["lock-outline", "Nada é alterado sem a sua confirmação"],
                  ["insights", "Explica os números do seu FinFlow"],
                  ["verified-user", "Conexão protegida"],
                ] as const).map(([icone, texto]) => (
                  <View key={texto} style={styles.trustItem}>
                    <MaterialIcons name={icone} size={14} color={theme.primary} />
                    <Text style={[styles.trustText, { color: theme.textMuted }]}>{texto}</Text>
                  </View>
                ))}
              </View>
            </View>
          )}

          {pendingAction && (
            <View style={[styles.proposalCard, { backgroundColor: theme.surface, borderColor: theme.primary }]}>
              <View style={styles.proposalHeader}>
                <View style={[styles.proposalIcon, { backgroundColor: theme.primarySoft }]}>
                  <MaterialIcons name="fact-check" size={22} color={theme.primary} />
                </View>
                <View style={styles.proposalHeading}>
                  <Text style={[styles.proposalEyebrow, { color: theme.primary }]}>AGUARDANDO SUA CONFIRMAÇÃO</Text>
                  <Text style={[styles.proposalTitle, { color: theme.text }]}>{actionTitle(pendingAction)}</Text>
                </View>
              </View>
              <Text style={[styles.proposalSummary, { color: theme.text }]}>{actionSummary(pendingAction)}</Text>
              {(pendingAction.preview?.consequences ?? []).map((item) => (
                <View key={item} style={styles.consequenceRow}>
                  <MaterialIcons name="info-outline" size={16} color={theme.textMuted} />
                  <Text style={[styles.consequenceText, { color: theme.textMuted }]}>{item}</Text>
                </View>
              ))}
              <View style={[styles.confirmationNotice, { backgroundColor: isDark ? "#302B1E" : "#FFF7DE" }]}>
                <MaterialIcons name="lock-outline" size={16} color={isDark ? "#F6D58A" : theme.warning} />
                <Text style={[styles.confirmationNoticeText, { color: isDark ? "#F6D58A" : "#8A5A08" }]}>A ação só será executada pelo botão Confirmar abaixo.</Text>
              </View>
              <View style={styles.proposalActions}>
                <TouchableOpacity
                  style={[styles.cancelButton, { borderColor: theme.border, backgroundColor: theme.surfaceMuted }]}
                  onPress={() => void cancelAction()}
                  disabled={loading}
                >
                  <Text style={[styles.cancelButtonText, { color: theme.text }]}>Cancelar</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.confirmButton, { backgroundColor: theme.action }, loading && styles.disabled]}
                  onPress={() => void confirmAction()}
                  disabled={loading}
                >
                  {loading ? <ActivityIndicator size="small" color="#FFF" /> : <MaterialIcons name="check" size={19} color="#FFF" />}
                  <Text style={styles.confirmButtonText}>Confirmar</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          {!pendingAction && clarificationChoices.length > 0 && clarificationChoices.length <= INLINE_CHOICE_LIMIT && (
            <View style={[styles.choiceCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
              <Text style={[styles.choiceTitle, { color: theme.textMuted }]}>Escolha uma opção</Text>
              <View style={styles.choiceGrid}>
                {clarificationChoices.map((choice) => (
                  <TouchableOpacity
                    key={choice}
                    style={[styles.choiceButton, { backgroundColor: theme.surfaceMuted, borderColor: theme.primary }]}
                    onPress={() => void sendMessage(choice)}
                    disabled={loading}
                    accessibilityRole="button"
                    accessibilityLabel={`Selecionar ${choice}`}
                  >
                    <Text style={[styles.choiceButtonText, { color: theme.text }]}>{choice}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          )}

          {loading && !pendingAction && (
            <View style={styles.typingRow}>
              <View style={[styles.avatar, { backgroundColor: theme.primarySoft }]}>
                <Image
                  source={require("../assets/images/finn-message-avatar.png")}
                  style={styles.avatarFinn}
                  contentFit="cover"
                  accessibilityLabel="Finn, assistente financeiro do FinFlow"
                />
              </View>
              <View style={[styles.typingBubble, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                <IndicadorDigitando cor={theme.textMuted} />
              </View>
            </View>
          )}
        </ScrollView>

        <View style={[styles.composerArea, { backgroundColor: theme.background, borderTopColor: theme.border }]}>
          {pendingAction && (
            <Text style={[styles.pendingComposerText, { color: theme.textMuted }]}>Confirme ou cancele a proposta para continuar.</Text>
          )}
          {!pendingAction && autocompleteChoices.length > 0 && (
            <View style={[styles.autocompletePanel, { backgroundColor: theme.surface, borderColor: theme.border }]}>
              {autocompleteChoices.map((choice) => (
                  <TouchableOpacity
                    key={choice}
                    style={[styles.autocompleteOption, { borderBottomColor: theme.border }]}
                    onPress={() => void sendMessage(choice)}
                    disabled={loading}
                    accessibilityRole="button"
                    accessibilityLabel={`Selecionar ${choice}`}
                  >
                    <MaterialIcons name="search" size={18} color={theme.primary} />
                    <Text style={[styles.autocompleteText, { color: theme.text }]}>{choice}</Text>
                  </TouchableOpacity>
              ))}
            </View>
          )}
          <View style={[styles.composer, { backgroundColor: theme.surface, borderColor: pendingAction ? theme.border : theme.primary }]}>
            {cotaConsultas && (
              <TouchableOpacity
                style={styles.quotaRing}
                onPress={() => showToast(`${cotaConsultas.restantes} de ${cotaConsultas.limite} consultas ao Finn restantes hoje.`, "info")}
                accessibilityRole="button"
                accessibilityLabel={`${cotaConsultas.restantes} de ${cotaConsultas.limite} consultas restantes hoje`}
              >
                <AnelCota fracao={cotaConsultas.fracao} cor={corCota} corTrilho={theme.border} />
              </TouchableOpacity>
            )}
            <TextInput
              ref={inputRef}
              style={[styles.input, { color: theme.text }]}
              placeholder={!hasAccess
                ? "Disponível nos planos Smart e Premium"
                : pendingAction
                  ? "Aguardando sua decisão"
                  : clarificationChoices.length > INLINE_CHOICE_LIMIT
                    ? `Digite para buscar ${clarificationField === "category_id" ? "uma categoria" : "uma opção"}`
                    : "Pergunte ou peça uma ação financeira"}
              placeholderTextColor={theme.textMuted}
              value={input}
              onChangeText={setInput}
              multiline
              maxLength={2_000}
              editable={hasAccess && !pendingAction && !loading && !clearModalVisible && !clearing}
              returnKeyType="send"
              blurOnSubmit={false}
              onSubmitEditing={() => { if (!input.includes("\n")) void sendMessage(); }}
              accessibilityLabel="Mensagem para a IA financeira"
            />
            <TouchableOpacity
              style={[styles.sendButton, { backgroundColor: theme.action }, (!hasAccess || !input.trim() || loading || pendingAction || clearModalVisible || clearing) && styles.disabled]}
              onPress={() => void sendMessage()}
              disabled={!hasAccess || !input.trim() || loading || Boolean(pendingAction) || clearModalVisible || clearing}
              accessibilityLabel="Enviar mensagem"
            >
              <MaterialIcons name="arrow-upward" size={21} color="#FFF" />
            </TouchableOpacity>
          </View>
          <Text style={[styles.disclaimer, { color: theme.textMuted }]}>Revise valores e datas. A IA não substitui orientação profissional.</Text>
        </View>
        </View>
      </KeyboardAvoidingView>
      </Animated.View>

      <Modal
        visible={clearModalVisible}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={closeClearModal}
      >
        <View style={[styles.clearModalOverlay, { backgroundColor: theme.overlay }]}>
          <View
            style={[styles.clearModalCard, { backgroundColor: theme.surface, borderColor: theme.border }]}
            accessibilityViewIsModal
          >
            <View style={[styles.clearModalIcon, { backgroundColor: isDark ? "#3B2525" : "#FDE9E7" }]}>
              <MaterialIcons name="delete-outline" size={28} color={theme.error} />
            </View>
            <Text style={[styles.clearModalTitle, { color: theme.text }]}>Limpar conversa?</Text>
            <Text style={[styles.clearModalText, { color: theme.textMuted }]}>O histórico deste chat será apagado do servidor. Seus dados financeiros não serão alterados.</Text>

            {pendingAction && (
              <View style={[styles.clearPendingNotice, { backgroundColor: theme.surfaceMuted, borderColor: theme.border }]}>
                <MaterialIcons name="info-outline" size={18} color={theme.primary} />
                <Text style={[styles.clearPendingNoticeText, { color: theme.text }]}>A proposta financeira pendente será cancelada antes da limpeza.</Text>
              </View>
            )}

            {clearError && (
              <View style={[styles.clearErrorBox, { backgroundColor: isDark ? "#3B2525" : "#FDE9E7" }]}>
                <MaterialIcons name="error-outline" size={18} color={theme.error} />
                <Text style={[styles.clearErrorText, { color: theme.error }]}>{clearError}</Text>
              </View>
            )}

            <View style={styles.clearModalActions}>
              <TouchableOpacity
                style={[styles.clearModalCancel, { backgroundColor: theme.surfaceMuted, borderColor: theme.border }, clearing && styles.disabled]}
                onPress={closeClearModal}
                disabled={clearing}
                accessibilityLabel="Manter conversa"
              >
                <Text style={[styles.clearModalCancelText, { color: theme.text }]}>Manter</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.clearModalConfirm, { backgroundColor: theme.dangerFill }, clearing && styles.disabled]}
                onPress={() => void clearConversation()}
                disabled={clearing || loading}
                accessibilityLabel="Confirmar limpeza da conversa"
              >
                {clearing
                  ? <ActivityIndicator size="small" color="#FFF" />
                  : <MaterialIcons name="delete-outline" size={19} color="#FFF" />}
                <Text style={styles.clearModalConfirmText}>{clearing ? "Limpando..." : "Limpar"}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Dados do contato, como ao tocar num contato do WhatsApp. */}
      <Modal
        visible={contatoVisivel}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setContatoVisivel(false)}
      >
        <View style={[styles.clearModalOverlay, { backgroundColor: theme.overlay }]}>
          <TouchableOpacity style={StyleSheet.absoluteFill} onPress={() => setContatoVisivel(false)} accessibilityLabel="Fechar informações do Finn" />
          <View style={[styles.clearModalCard, { backgroundColor: theme.surface, borderColor: theme.border }]} accessibilityViewIsModal>
            {/* Foto de contato animada: o Finn acenando em loop (vídeo gerado a
                partir da arte dele, convertido para WebP animado, que pesa 10×
                menos que o GIF equivalente). */}
            <View style={[styles.contatoFoto, { borderColor: theme.border }]}>
              <Image
                source={require("../assets/images/finn-acenando.webp")}
                style={styles.contatoFotoImagem}
                contentFit="cover"
                autoplay
                accessibilityLabel="Finn acenando"
              />
            </View>
            <Text style={[styles.contatoNome, { color: theme.text }]}>Finn</Text>
            <Text style={[styles.contatoStatus, { color: theme.textMuted }]}>Assistente do FinFlow · {statusFinn}</Text>

            <View style={[styles.contatoSecao, { backgroundColor: theme.surfaceMuted, borderColor: theme.border }]}>
              <Text style={[styles.contatoSecaoTitulo, { color: theme.textMuted }]}>Recado</Text>
              <Text style={[styles.contatoSecaoTexto, { color: theme.text }]}>
                Converso sobre o seu dinheiro, explico seus números e preparo lançamentos para você revisar. Nada muda sem você tocar em Confirmar.
              </Text>
            </View>

            {cotaConsultas && (
              <View style={[styles.contatoSecao, styles.contatoCota, { backgroundColor: theme.surfaceMuted, borderColor: theme.border }]}>
                <AnelCota fracao={cotaConsultas.fracao} cor={corCota} corTrilho={theme.border} tamanho={34} />
                <View style={styles.flex}>
                  <Text style={[styles.contatoSecaoTitulo, { color: theme.textMuted }]}>Consultas hoje</Text>
                  <Text style={[styles.contatoSecaoTexto, { color: theme.text }]}>
                    {cotaConsultas.restantes} de {cotaConsultas.limite} disponíveis. A contagem recomeça todo dia.
                  </Text>
                </View>
              </View>
            )}

            <TouchableOpacity
              style={[styles.contatoFechar, { backgroundColor: theme.action }]}
              onPress={() => setContatoVisivel(false)}
              accessibilityRole="button"
            >
              <Text style={styles.contatoFecharTexto}>Voltar à conversa</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  safeArea: { flex: 1 },
  // Barra compacta de contato (estilo WhatsApp): voltar, foto, nome/status e ações.
  header: {
    borderBottomLeftRadius: 22,
    borderBottomRightRadius: 22,
    paddingHorizontal: 10,
    paddingTop: 6,
    paddingBottom: 10,
    ...FinFlowShadow,
  },
  headerTopRow: { minHeight: 52, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  headerIcon: { width: 42, height: 42, borderRadius: 21, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.12)" },
  headerIdentity: { flex: 1, minHeight: 48, flexDirection: "row", alignItems: "center", gap: 10, marginHorizontal: 8 },
  headerFinnAvatar: { width: 42, height: 42, borderRadius: 21, alignItems: "center", justifyContent: "center", overflow: "hidden", backgroundColor: "rgba(255,255,255,0.13)", borderWidth: 1, borderColor: "rgba(255,255,255,0.20)" },
  headerFinnImage: { width: 42, height: 42 },
  headerIdentityText: { flex: 1, minWidth: 0 },
  headerTitle: { color: "#FFF", fontSize: 17, fontWeight: "900" },
  headerStatus: { color: "rgba(255,255,255,0.74)", fontSize: 12, fontWeight: "600", marginTop: 1 },
  headerStatusTyping: { color: "#B8F4D7" },
  contatoFoto: { width: CONTATO_FOTO, height: CONTATO_FOTO, borderRadius: CONTATO_FOTO / 2, borderWidth: 1, overflow: "hidden", alignItems: "center", justifyContent: "center", marginBottom: 12 },
  contatoFotoImagem: { width: CONTATO_FOTO, height: CONTATO_FOTO },
  contatoNome: { fontSize: 22, fontWeight: "900" },
  contatoStatus: { fontSize: 12.5, fontWeight: "600", marginTop: 3, marginBottom: 16, textAlign: "center" },
  contatoSecao: { width: "100%", borderWidth: 1, borderRadius: 15, paddingHorizontal: 13, paddingVertical: 11, marginBottom: 10 },
  contatoCota: { flexDirection: "row", alignItems: "center", gap: 12 },
  contatoSecaoTitulo: { fontSize: 10.5, fontWeight: "900", letterSpacing: 0.4, textTransform: "uppercase", marginBottom: 3 },
  contatoSecaoTexto: { fontSize: 13, lineHeight: 19, fontWeight: "600" },
  contatoFechar: { width: "100%", minHeight: 48, borderRadius: 14, alignItems: "center", justifyContent: "center", marginTop: 6 },
  contatoFecharTexto: { color: "#FFF", fontSize: 14, fontWeight: "900" },
  messagesContent: { paddingHorizontal: 14, paddingTop: 20, paddingBottom: 20 },
  messagesContentApresentacao: { flexGrow: 1, justifyContent: "center" },
  historyLoader: { marginVertical: 15 },
  accessNotice: { borderWidth: 1, borderRadius: FinFlowRadius.medium, padding: 12, flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 15 },
  accessNoticeIcon: { width: 40, height: 40, borderRadius: 13, alignItems: "center", justifyContent: "center" },
  accessNoticeCopy: { flex: 1 },
  accessNoticeTitle: { fontSize: 13, lineHeight: 18, fontWeight: "900" },
  accessNoticeText: { fontSize: 10.5, lineHeight: 15, fontWeight: "600", marginTop: 2 },
  accessNoticeButton: { minHeight: 36, borderRadius: 12, alignItems: "center", justifyContent: "center", paddingHorizontal: 11 },
  accessNoticeButtonText: { color: "#FFF", fontSize: 11, fontWeight: "900" },
  messageRow: { flexDirection: "row", alignItems: "flex-end", gap: 8, marginBottom: 13, paddingRight: 36 },
  messageRowUser: { justifyContent: "flex-end", paddingRight: 0, paddingLeft: 52 },
  avatar: { width: 34, height: 34, borderRadius: 12, alignItems: "center", justifyContent: "center", overflow: "hidden", borderWidth: 1, borderColor: "rgba(73, 180, 232, 0.32)" },
  avatarFinn: { width: 34, height: 34 },
  bubble: { maxWidth: "88%", borderRadius: 18, paddingHorizontal: 14, paddingVertical: 11 },
  assistantBubble: { borderWidth: 1 },
  messageText: { fontSize: 14, lineHeight: 20.5, fontWeight: "500" },
  assistantMessageContent: { gap: 8 },
  messageEmphasis: { fontWeight: "900", fontVariant: ["tabular-nums"] },
  marketIndicatorsWrap: { marginTop: -6, marginBottom: 13, marginLeft: 42, paddingRight: 36 },
  marketIndicatorsRow: { flexDirection: "row", gap: 7 },
  marketIndicatorCard: { flex: 1, minWidth: 0, borderWidth: 1, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 8, gap: 2 },
  marketIndicatorLabel: { fontSize: 9.5, fontWeight: "800", letterSpacing: 0.3, textTransform: "uppercase" },
  marketIndicatorValue: { fontSize: 14, fontWeight: "900", fontVariant: ["tabular-nums"] },
  marketIndicatorValueMuted: { fontSize: 11, fontWeight: "700" },
  marketIndicatorDate: { fontSize: 9, fontWeight: "600" },
  marketIndicatorSource: { marginTop: 5, fontSize: 9, fontWeight: "600" },
  accountBalancesWrap: { marginTop: -6, marginBottom: 13, marginLeft: 42, paddingRight: 36 },
  accountBalancesRow: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  accountBalanceCard: { flex: 1, minWidth: "45%", borderWidth: 1, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 8, gap: 2 },
  accountBalanceName: { fontSize: 9.5, fontWeight: "800", letterSpacing: 0.3, textTransform: "uppercase" },
  accountBalanceValue: { fontSize: 14, fontWeight: "900", fontVariant: ["tabular-nums"] },
  accountBalanceHidden: { alignSelf: "center", fontSize: 10.5, fontWeight: "700", paddingHorizontal: 4 },
  // Apresentação do Finn (mesmas medidas do site, ajustadas ao celular).
  hero: { alignItems: "center", paddingBottom: 6 },
  heroArt: { width: 150, height: 150, alignItems: "center", justifyContent: "center" },
  heroArtCompacta: { width: 112, height: 112 },
  heroGlow: { position: "absolute", width: 116, height: 116, borderRadius: 58 },
  heroGlowCompacto: { width: 88, height: 88, borderRadius: 44 },
  heroFinn: { width: 150, height: 150 },
  heroFinnCompacto: { width: 112, height: 112 },
  heroEyebrow: { marginTop: 10, fontSize: 10.5, fontWeight: "800", letterSpacing: 1.3, textTransform: "uppercase", textAlign: "center" },
  heroTitle: { marginTop: 6, fontSize: 23, lineHeight: 28, fontWeight: "900", letterSpacing: -0.5, textAlign: "center" },
  heroText: { marginTop: 8, maxWidth: 420, fontSize: 13.5, lineHeight: 20, textAlign: "center" },
  heroSuggestions: { width: "100%", maxWidth: 560, gap: 9, marginTop: 20 },
  heroSuggestion: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 62, borderWidth: 1, borderRadius: FinFlowRadius.medium, paddingHorizontal: 13, paddingVertical: 11 },
  heroSuggestionIcon: { width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  heroSuggestionCopy: { flex: 1, minWidth: 0 },
  heroSuggestionText: { fontSize: 13.5, lineHeight: 18, fontWeight: "800" },
  heroSuggestionHint: { fontSize: 12, lineHeight: 16, marginTop: 2 },
  trustRow: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", columnGap: 16, rowGap: 8, marginTop: 18, maxWidth: 560 },
  trustItem: { flexDirection: "row", alignItems: "center", gap: 5 },
  trustText: { fontSize: 11.5, lineHeight: 15 },
  choiceCard: { borderWidth: 1, borderRadius: FinFlowRadius.medium, padding: 12, marginTop: 2, marginBottom: 14 },
  choiceTitle: { fontSize: 11, lineHeight: 16, fontWeight: "800", textTransform: "uppercase", letterSpacing: 0.45, marginBottom: 9 },
  choiceGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  choiceButton: { minHeight: 48, minWidth: 112, maxWidth: "100%", borderWidth: 1, borderRadius: 14, paddingHorizontal: 16, alignItems: "center", justifyContent: "center" },
  choiceButtonText: { fontSize: 13, lineHeight: 18, fontWeight: "800", textAlign: "center" },
  proposalCard: { borderWidth: 1.5, borderRadius: FinFlowRadius.large, padding: 16, marginTop: 5, marginBottom: 14, ...FinFlowShadow },
  proposalHeader: { flexDirection: "row", alignItems: "center", gap: 11 },
  proposalIcon: { width: 43, height: 43, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  proposalHeading: { flex: 1 },
  proposalEyebrow: { fontSize: 9.5, lineHeight: 13, fontWeight: "900", letterSpacing: 0.45 },
  proposalTitle: { fontSize: 17, lineHeight: 22, fontWeight: "900", marginTop: 2 },
  proposalSummary: { fontSize: 14, lineHeight: 21, fontWeight: "600", marginTop: 14, marginBottom: 9 },
  consequenceRow: { flexDirection: "row", alignItems: "flex-start", gap: 7, marginTop: 6 },
  consequenceText: { flex: 1, fontSize: 12, lineHeight: 17, fontWeight: "600" },
  confirmationNotice: { minHeight: 42, borderRadius: 12, flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 11, paddingVertical: 8, marginTop: 13 },
  confirmationNoticeText: { flex: 1, fontSize: 10.5, lineHeight: 15, fontWeight: "800" },
  proposalActions: { flexDirection: "row", gap: 9, marginTop: 13 },
  cancelButton: { flex: 1, minHeight: 48, borderRadius: 14, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  cancelButtonText: { fontSize: 13, fontWeight: "800" },
  confirmButton: { flex: 1.25, minHeight: 48, borderRadius: 14, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7 },
  confirmButtonText: { color: "#FFF", fontSize: 13, fontWeight: "900" },
  typingRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 2, marginBottom: 12 },
  typingBubble: { minHeight: 42, borderWidth: 1, borderRadius: 17, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 13 },
  composerArea: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, paddingTop: 9, paddingBottom: Platform.OS === "ios" ? 3 : 7 },
  pendingComposerText: { fontSize: 10.5, textAlign: "center", fontWeight: "700", marginBottom: 6 },
  autocompletePanel: { maxHeight: 280, borderWidth: 1, borderRadius: 16, marginBottom: 8, overflow: "hidden", ...FinFlowShadow },
  autocompleteOption: { minHeight: 48, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 10 },
  autocompleteText: { flex: 1, fontSize: 14, lineHeight: 20, fontWeight: "700" },
  composer: { minHeight: 54, maxHeight: 132, borderWidth: 1.2, borderRadius: 19, flexDirection: "row", alignItems: "flex-end", paddingLeft: 8, paddingRight: 6, paddingVertical: 6 },
  quotaRing: { width: 36, height: 42, alignItems: "center", justifyContent: "center", marginRight: 4 },
  input: { flex: 1, minHeight: 40, maxHeight: 112, fontSize: 14, lineHeight: 20, paddingTop: 9, paddingBottom: 8, paddingRight: 8, textAlignVertical: "top" },
  sendButton: { width: 42, height: 42, borderRadius: 15, alignItems: "center", justifyContent: "center" },
  disabled: { opacity: 0.42 },
  disclaimer: { fontSize: 9.5, textAlign: "center", lineHeight: 13, marginTop: 5 },
  clearModalOverlay: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 22 },
  clearModalCard: { width: "100%", maxWidth: 420, borderRadius: FinFlowRadius.large, borderWidth: 1, paddingHorizontal: 20, paddingTop: 23, paddingBottom: 18, alignItems: "center", ...FinFlowShadow },
  clearModalIcon: { width: 58, height: 58, borderRadius: 20, alignItems: "center", justifyContent: "center", marginBottom: 14 },
  clearModalTitle: { fontSize: 21, lineHeight: 27, fontWeight: "900", textAlign: "center" },
  clearModalText: { marginTop: 7, fontSize: 13, lineHeight: 19, fontWeight: "500", textAlign: "center" },
  clearPendingNotice: { width: "100%", borderRadius: 13, borderWidth: 1, flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 11, paddingVertical: 10, marginTop: 15 },
  clearPendingNoticeText: { flex: 1, fontSize: 11.5, lineHeight: 16, fontWeight: "700" },
  clearErrorBox: { width: "100%", borderRadius: 13, flexDirection: "row", alignItems: "flex-start", gap: 9, paddingHorizontal: 11, paddingVertical: 10, marginTop: 12 },
  clearErrorText: { flex: 1, color: FinFlowColors.red, fontSize: 11.5, lineHeight: 16, fontWeight: "800" },
  clearModalActions: { width: "100%", flexDirection: "row", gap: 9, marginTop: 18 },
  clearModalCancel: { flex: 1, minHeight: 48, borderRadius: 14, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  clearModalCancelText: { fontSize: 13, fontWeight: "800" },
  clearModalConfirm: { flex: 1.15, minHeight: 48, borderRadius: 14, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7 },
  clearModalConfirmText: { color: "#FFF", fontSize: 13, fontWeight: "900" },
  lockedHeader: { minHeight: 74, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, borderBottomLeftRadius: 22, borderBottomRightRadius: 22 },
  headerIconPlaceholder: { width: 42, height: 42 },
  lockedContent: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 32, paddingBottom: 65 },
  lockedIcon: { width: 76, height: 76, borderRadius: 26, alignItems: "center", justifyContent: "center", marginBottom: 18 },
  lockedEyebrow: { marginBottom: 8, fontSize: 11, fontWeight: "900", letterSpacing: 1.5 },
  lockedTitle: { fontSize: 23, fontWeight: "900", textAlign: "center" },
  lockedText: { fontSize: 14, lineHeight: 21, textAlign: "center", marginTop: 8, maxWidth: 310 },
  maintenanceNotice: { maxWidth: 340, marginTop: 22, borderWidth: 1, borderRadius: FinFlowRadius.medium, paddingHorizontal: 14, paddingVertical: 13, flexDirection: "row", alignItems: "center", gap: 10 },
  maintenanceNoticeText: { flex: 1, fontSize: 12, lineHeight: 18, fontWeight: "600" },
  upgradeButton: { minWidth: 180, minHeight: 50, borderRadius: FinFlowRadius.medium, alignItems: "center", justifyContent: "center", marginTop: 22 },
  upgradeButtonText: { color: "#FFF", fontSize: 14, fontWeight: "900" },
});
