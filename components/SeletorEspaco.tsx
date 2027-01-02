import { finFlowTheme } from "../constants/finflow-design";
import { useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { MaterialIcons } from "@expo/vector-icons";
import FinFlowPopup from "./FinFlowPopup";
import { supabase } from "../lib/supabase";
import { carregarEspaco, trocarEspaco, useEspaco } from "../lib/espaco-app";
import { ESPACO_PESSOAL } from "../web/src/lib/espacos";

/**
 * Seletor do espaço aberto no app (Pessoal ou uma empresa), no topo do Início.
 * Some para quem não tem empresas nem acesso ao controle empresarial.
 */
export default function SeletorEspaco({ userId, isDark }: { userId: string; isDark: boolean }) {
  const { espaco, empresas, disponivel } = useEspaco();
  const [aberto, setAberto] = useState(false);
  const [criando, setCriando] = useState(false);
  const [nome, setNome] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const ativas = empresas.filter((empresa) => !empresa.arquivada);
  if (!disponivel && ativas.length === 0) return null;

  const atual = ativas.find((empresa) => empresa.id === espaco.empresaId);
  const tema = finFlowTheme(isDark);
  const cores = isDark
    ? { fundo: "#132227", texto: "#F7F9F9", suave: "#9DB0B4", borda: "#24363B" }
    : { fundo: tema.surface, texto: tema.text, suave: tema.textMuted, borda: tema.fieldBorder };

  const escolher = async (empresaId: number | null) => {
    setAberto(false);
    await trocarEspaco(userId, empresaId === null ? ESPACO_PESSOAL : { empresaId });
  };

  const criar = async () => {
    const limpo = nome.trim();
    if (!limpo || limpo.length > 80) return setErro("Informe um nome de até 80 caracteres.");
    setSalvando(true);
    setErro(null);
    const { data, error } = await supabase.from("empresas").insert({ nome: limpo }).select("id").single();
    setSalvando(false);
    if (error || !data) {
      setErro(error?.message.includes("FINFLOW_EMPRESAS_LIMITE") ? "Você chegou ao limite de empresas." : error?.message.includes("FINFLOW_EMPRESAS_NAO_LIBERADAS") ? "O controle de empresas ainda não está liberado para a sua conta." : "Não foi possível criar a empresa agora.");
      return;
    }
    await carregarEspaco(userId);
    setNome("");
    setCriando(false);
    await escolher(Number(data.id));
  };

  return (
    <>
      <TouchableOpacity accessibilityRole="button" accessibilityLabel="Trocar entre Pessoal e empresas" onPress={() => setAberto(true)} style={styles.pill}>
        <View style={[styles.ponto, { backgroundColor: atual?.cor ?? "#6FCB84" }]} />
        <Text style={styles.pillTexto} numberOfLines={1}>{atual?.nome ?? "Pessoal"}</Text>
        <MaterialIcons name="swap-horiz" size={16} color="rgba(255,255,255,0.85)" />
      </TouchableOpacity>
      <FinFlowPopup visible={aberto} transparent animationType="fade" onRequestClose={() => setAberto(false)}>
        <Pressable style={styles.fundo} onPress={() => setAberto(false)}>
          <Pressable style={[styles.caixa, { backgroundColor: cores.fundo, borderColor: cores.borda }]} onPress={() => {}}>
            <Text style={[styles.titulo, { color: cores.texto }]}>Espaço aberto</Text>
            <Text style={[styles.ajuda, { color: cores.suave }]}>O Início, o Histórico, o Fluxo, os objetivos e os cartões mostram só o espaço escolhido.</Text>
            <ScrollView style={{ maxHeight: 320 }}>
              {[{ id: null as number | null, nome: "Pessoal", cor: "#6FCB84" }, ...ativas.map((empresa) => ({ id: empresa.id as number | null, nome: empresa.nome, cor: empresa.cor }))].map((opcao) => {
                const selecionado = opcao.id === espaco.empresaId;
                return (
                  <TouchableOpacity key={String(opcao.id)} accessibilityRole="button" accessibilityState={{ selected: selecionado }} onPress={() => escolher(opcao.id)} style={[styles.opcao, { borderColor: selecionado ? tema.action : cores.borda }]}>
                    <View style={[styles.ponto, { backgroundColor: opcao.cor }]} />
                    <Text style={[styles.opcaoTexto, { color: cores.texto }]} numberOfLines={1}>{opcao.nome}</Text>
                    {selecionado && <MaterialIcons name="check" size={18} color={tema.action} />}
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
            {disponivel && (criando ? (
              <View style={{ marginTop: 10 }}>
                <TextInput value={nome} onChangeText={setNome} placeholder="Nome da empresa" placeholderTextColor={cores.suave} maxLength={80} style={[styles.input, { color: cores.texto, borderColor: cores.borda }]} />
                {erro && <Text style={[styles.erro, !isDark && { color: tema.danger }]}>{erro}</Text>}
                <View style={styles.linha}>
                  <TouchableOpacity onPress={() => { setCriando(false); setErro(null); }} style={[styles.botao, { borderColor: cores.borda, borderWidth: 1 }]}><Text style={{ color: cores.suave, fontWeight: "700" }}>Cancelar</Text></TouchableOpacity>
                  <TouchableOpacity disabled={salvando} onPress={criar} style={[styles.botao, { backgroundColor: tema.action }]}>{salvando ? <ActivityIndicator color="#FFF" /> : <Text style={{ color: "#FFF", fontWeight: "800" }}>Criar</Text>}</TouchableOpacity>
                </View>
              </View>
            ) : (
              <TouchableOpacity onPress={() => setCriando(true)} style={styles.nova}><MaterialIcons name="add" size={18} color={tema.action} /><Text style={[styles.novaTexto, { color: tema.action }]}>Nova empresa</Text></TouchableOpacity>
            ))}
            <Text style={[styles.rodape, { color: cores.suave }]}>Editar e arquivar empresas: no site, em Empresas.</Text>
          </Pressable>
        </Pressable>
      </FinFlowPopup>
    </>
  );
}

const styles = StyleSheet.create({
  pill: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", gap: 6, marginTop: 8, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, backgroundColor: "rgba(255,255,255,0.14)", maxWidth: 240 },
  pillTexto: { color: "#FFF", fontSize: 13, fontWeight: "700", flexShrink: 1 },
  ponto: { width: 9, height: 9, borderRadius: 5 },
  fundo: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "center", padding: 24 },
  caixa: { borderRadius: 20, borderWidth: 1, padding: 18, width: "100%", maxWidth: 420, alignSelf: "center" },
  titulo: { fontSize: 18, fontWeight: "800" },
  ajuda: { fontSize: 13, lineHeight: 18, marginTop: 4, marginBottom: 12 },
  opcao: { flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12, marginBottom: 8 },
  opcaoTexto: { flex: 1, fontSize: 15, fontWeight: "700" },
  nova: { flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 10 },
  novaTexto: { color: "#34A164", fontWeight: "800", fontSize: 14 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15 },
  erro: { color: "#E24C4C", fontSize: 13, marginTop: 6 },
  linha: { flexDirection: "row", gap: 10, marginTop: 10, justifyContent: "flex-end" },
  botao: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 999, minWidth: 90, alignItems: "center" },
  rodape: { fontSize: 12, marginTop: 10 },
});
