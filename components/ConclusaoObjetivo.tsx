import { MaterialIcons } from "@expo/vector-icons";
import React, { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, ScrollView, Text, TouchableOpacity, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FinFlowColors, FinFlowShadow, finFlowTheme } from "../constants/finflow-design";
import { celebracaoObjetivo, estadoObjetivo, hojeEmSaoPaulo } from "../lib/objetivos-conclusao";
import { fmtReais } from "../lib/utils";
import CalendarioPopup from "./CalendarioPopup";
import FinFlowPopup from "./FinFlowPopup";

type Tema = ReturnType<typeof finFlowTheme>;

export function ConfirmacaoObjetivo({ objetivo, tema, fechar, confirmar }: {
  objetivo: Parameters<typeof estadoObjetivo>[0] & { nome: string };
  tema: Tema;
  fechar: () => void;
  confirmar: (data: string) => Promise<string | null>;
}) {
  const { concluido, falta } = estadoObjetivo(objetivo);
  const [data, setData] = useState(() => new Date(hojeEmSaoPaulo() + "T12:00:00"));
  const [calendario, setCalendario] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const acao = concluido ? "Reabrir objetivo" : "Concluir objetivo";
  const dia = [data.getFullYear(), data.getMonth() + 1, data.getDate()].map((n) => String(n).padStart(2, "0")).join("-");

  async function salvar() {
    if (salvando) return;
    setSalvando(true);
    const mensagem = await confirmar(dia);
    if (mensagem) {
      setErro(mensagem);
      setSalvando(false);
    }
  }

  return (
    <FinFlowPopup animationType="fade" transparent visible onRequestClose={() => !salvando && fechar()}>
      <View style={{ flex: 1, backgroundColor: tema.overlay, justifyContent: "center", padding: 22 }}>
        <ScrollView style={{ backgroundColor: tema.surface, borderRadius: 20, flexGrow: 0 }} contentContainerStyle={{ padding: 22, gap: 14 }}>
          <Text style={{ color: tema.text, fontSize: 20, fontWeight: "800" }}>{acao}?</Text>
          <Text style={{ color: tema.primaryDark, fontSize: 17, fontWeight: "700" }}>{objetivo.nome}</Text>
          {concluido ? (
            <Text style={{ color: tema.text }}>O objetivo voltará aos ativos. A data e o valor da conclusão serão apagados. O saldo atual será mantido.</Text>
          ) : (
            <>
              <Text style={{ color: tema.text, lineHeight: 23 }}>Meta {fmtReais(Number(objetivo.meta_valor))}{"\n"}Saldo atual {fmtReais(Number(objetivo.saldo_atual))}</Text>
              {falta > 0 && <Text style={{ color: tema.text, fontWeight: "600" }}>Faltam {fmtReais(falta)} para a meta. Você pode concluir mesmo assim.</Text>}
              <TouchableOpacity accessibilityRole="button" disabled={salvando} onPress={() => setCalendario(true)}
                style={{ backgroundColor: tema.surfaceMuted, borderRadius: 12, padding: 14, flexDirection: "row", gap: 10, alignItems: "center" }}>
                <MaterialIcons name="event" size={22} color={tema.primaryDark} />
                <Text style={{ flex: 1, color: tema.text }}>Data da conclusão{"\n"}{dia.split("-").reverse().join("/")}</Text>
                <MaterialIcons name="edit" size={18} color={tema.textMuted} />
              </TouchableOpacity>
              <CalendarioPopup visivel={calendario} valor={data} aoSelecionar={setData} aoFechar={() => setCalendario(false)}
                titulo="Data da conclusão" subtitulo="Escolha até hoje, no horário de São Paulo."
                dataMaxima={new Date(hojeEmSaoPaulo() + "T12:00:00")} corDestaque={FinFlowColors.primaryDark}
                cores={{ card: tema.surface, pill: tema.surfaceMuted, texto: tema.text, textoSecundario: tema.textMuted, borda: tema.border }} />
            </>
          )}
          {erro && <Text accessibilityRole="alert" style={{ color: tema.text }}>{erro}</Text>}
          <TouchableOpacity accessibilityRole="button" disabled={salvando} onPress={salvar}
            style={{ backgroundColor: FinFlowColors.primaryDark, borderRadius: 12, padding: 14 }}>
            <Text style={{ color: "#FFF", textAlign: "center", fontWeight: "800" }}>{salvando ? "Salvando…" : acao}</Text>
          </TouchableOpacity>
          <TouchableOpacity accessibilityRole="button" disabled={salvando} onPress={fechar} style={{ padding: 10 }}>
            <Text style={{ color: tema.text, textAlign: "center" }}>Cancelar</Text>
          </TouchableOpacity>
        </ScrollView>
      </View>
    </FinFlowPopup>
  );
}

export function CelebracaoObjetivo({ mensagem, tema, fechar }: {
  mensagem: string;
  tema: Tema;
  fechar: () => void;
}) {
  const { top } = useSafeAreaInsets();
  const queda = useRef(new Animated.Value(0)).current;
  const [reduzir, setReduzir] = useState(true);
  const { confete } = celebracaoObjetivo("concluir", reduzir);
  useEffect(() => {
    const timer = setTimeout(fechar, 4000);
    let ativo = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((valor) => {
      if (ativo) setReduzir(valor);
    }).catch(() => {});
    const evento = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduzir);
    return () => {
      ativo = false;
      clearTimeout(timer);
      evento.remove();
    };
  }, [fechar]);
  useEffect(() => {
    if (!confete) return;
    const animacao = Animated.timing(queda, { toValue: 1, duration: 1750, useNativeDriver: true });
    animacao.start();
    return () => animacao.stop();
  }, [confete, queda]);

  return (
    <View pointerEvents="box-none" style={{ position: "absolute", top: top + 14, left: 16, right: 16, zIndex: 100 }}>
      <View style={[FinFlowShadow, { backgroundColor: tema.surface, borderRadius: 18, padding: 12, borderWidth: 1, borderColor: tema.primary, flexDirection: "row", alignItems: "center", gap: 10 }]}>
        <MaterialIcons name="emoji-events" size={27} color={tema.primaryDark} />
        <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ flex: 1, color: tema.text, fontSize: 16, fontWeight: "700" }}>{mensagem}</Text>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Fechar comemoração" onPress={fechar} style={{ padding: 8 }}>
          <MaterialIcons name="close" size={22} color={tema.textMuted} />
        </TouchableOpacity>
      </View>
      {confete && Array.from({ length: 16 }, (_, i) => (
        <Animated.View key={i} pointerEvents="none" style={{
          position: "absolute", top: "100%", left: `${4 + i * 6}%`, width: 5, height: 10, borderRadius: 2,
          backgroundColor: i % 3 === 0 ? FinFlowColors.orange : i % 2 ? tema.primary : FinFlowColors.mint,
          opacity: queda.interpolate({ inputRange: [0, 0.6, 1], outputRange: [1, 1, 0] }),
          transform: [
            { translateY: queda.interpolate({ inputRange: [0, 1], outputRange: [0, 85 + (i * 37) % 105] }) },
            { translateX: queda.interpolate({ inputRange: [0, 1], outputRange: [0, i % 2 ? 18 : -18] }) },
            { rotate: queda.interpolate({ inputRange: [0, 1], outputRange: ["0deg", i % 2 ? "280deg" : "-350deg"] }) },
          ],
        }} />
      ))}
    </View>
  );
}
