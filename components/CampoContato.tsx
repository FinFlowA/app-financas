import { useTheme } from "@react-navigation/native";
import { finFlowTheme } from "../constants/finflow-design";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { MaterialIcons } from "@expo/vector-icons";
import FinFlowPopup from "./FinFlowPopup";
import { supabase } from "../lib/supabase";
import { useEspaco } from "../lib/espaco-app";
import { contatosParaLancamento, rotuloCampoContato, type Contato } from "../web/src/lib/contatos";

type Cores = { texto: string; textoSecundario: string; borda: string; fundo: string; cartao: string };

/**
 * Cliente (receita) ou fornecedor (despesa) do lançamento. Só aparece com uma
 * empresa aberta; dá para cadastrar um contato novo ali mesmo, pelo nome.
 */
export default function CampoContato({ tipo, valor, onMudar, cores }: {
  tipo: string;
  valor: number | null;
  onMudar: (id: number | null) => void;
  cores: Cores;
}) {
  const { dark } = useTheme();
  const tema = finFlowTheme(dark);
  const { espaco } = useEspaco();
  const empresaId = espaco.empresaId;
  const [contatos, setContatos] = useState<Contato[]>([]);
  const [aberto, setAberto] = useState(false);
  const [novoNome, setNovoNome] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    if (empresaId === null) return setContatos([]);
    const { data } = await supabase.from("contatos")
      .select("id, empresa_id, tipo, nome, documento, email, telefone, observacao, arquivado")
      .eq("empresa_id", empresaId)
      .order("nome");
    setContatos((data ?? []) as Contato[]);
  }, [empresaId]);

  useEffect(() => { void carregar(); }, [carregar]);

  if (empresaId === null || (tipo !== "receita" && tipo !== "despesa")) return null;
  const rotulo = rotuloCampoContato(tipo);
  const opcoes = contatosParaLancamento(contatos, tipo, valor);
  const escolhido = opcoes.find((contato) => contato.id === valor);

  const cadastrar = async () => {
    const nome = novoNome.trim();
    if (!nome || nome.length > 100) return setErro("Informe um nome de até 100 caracteres.");
    setSalvando(true);
    setErro(null);
    const { data, error } = await supabase.from("contatos")
      .insert({ empresa_id: empresaId, nome, tipo: tipo === "receita" ? "cliente" : "fornecedor" })
      .select("id")
      .single();
    setSalvando(false);
    if (error || !data) return setErro("Não foi possível cadastrar agora.");
    setNovoNome("");
    await carregar();
    onMudar(Number(data.id));
    setAberto(false);
  };

  return (
    <>
      <Text style={[styles.rotulo, { color: cores.textoSecundario }]}>{rotulo} (opcional)</Text>
      <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Escolher ${rotulo.toLowerCase()}`} onPress={() => setAberto(true)} style={[styles.campo, { borderColor: cores.borda, backgroundColor: cores.fundo }]}>
        <MaterialIcons name={tipo === "receita" ? "person-outline" : "storefront"} size={18} color={cores.textoSecundario} />
        <Text style={[styles.campoTexto, { color: escolhido ? cores.texto : cores.textoSecundario }]} numberOfLines={1}>{escolhido?.nome ?? `Sem ${rotulo.toLowerCase()}`}</Text>
        <MaterialIcons name="keyboard-arrow-down" size={20} color={cores.textoSecundario} />
      </TouchableOpacity>
      <FinFlowPopup visible={aberto} transparent animationType="fade" onRequestClose={() => setAberto(false)}>
        <Pressable style={styles.fundo} onPress={() => setAberto(false)}>
          <Pressable style={[styles.caixa, { backgroundColor: cores.cartao, borderColor: cores.borda }]} onPress={() => {}}>
            <Text style={[styles.titulo, { color: cores.texto }]}>{rotulo}</Text>
            <ScrollView style={{ maxHeight: 300 }}>
              {[{ id: null as number | null, nome: `Sem ${rotulo.toLowerCase()}` }, ...opcoes.map((contato) => ({ id: contato.id as number | null, nome: contato.nome }))].map((opcao) => {
                const selecionado = opcao.id === valor;
                return (
                  <TouchableOpacity key={String(opcao.id)} accessibilityRole="button" accessibilityState={{ selected: selecionado }} onPress={() => { onMudar(opcao.id); setAberto(false); }} style={[styles.opcao, { borderColor: selecionado ? tema.action : cores.borda }]}>
                    <Text style={[styles.opcaoTexto, { color: cores.texto }]} numberOfLines={1}>{opcao.nome}</Text>
                    {selecionado && <MaterialIcons name="check" size={18} color={tema.action} />}
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
            <Text style={[styles.subtitulo, { color: cores.textoSecundario }]}>Cadastrar novo {rotulo.toLowerCase()}</Text>
            <View style={styles.linha}>
              <TextInput value={novoNome} onChangeText={setNovoNome} placeholder="Nome" placeholderTextColor={cores.textoSecundario} maxLength={100} style={[styles.input, { color: cores.texto, borderColor: cores.borda }]} />
              <TouchableOpacity disabled={salvando} onPress={cadastrar} style={[styles.botao, { backgroundColor: tema.action }]}>{salvando ? <ActivityIndicator color="#FFF" /> : <Text style={styles.botaoTexto}>Adicionar</Text>}</TouchableOpacity>
            </View>
            {erro && <Text style={[styles.erro, !dark && { color: tema.danger }]}>{erro}</Text>}
            <Text style={[styles.rodape, { color: cores.textoSecundario }]}>Documento, telefone e e-mail: no site, em Clientes e fornecedores.</Text>
          </Pressable>
        </Pressable>
      </FinFlowPopup>
    </>
  );
}

const styles = StyleSheet.create({
  rotulo: { fontSize: 12, fontWeight: "700", marginTop: 14, marginBottom: 6 },
  campo: { flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 12 },
  campoTexto: { flex: 1, fontSize: 15, fontWeight: "600" },
  fundo: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "center", padding: 24 },
  caixa: { borderRadius: 20, borderWidth: 1, padding: 18, width: "100%", maxWidth: 420, alignSelf: "center" },
  titulo: { fontSize: 18, fontWeight: "800", marginBottom: 10 },
  subtitulo: { fontSize: 12, fontWeight: "700", marginTop: 12, marginBottom: 6 },
  opcao: { flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12, marginBottom: 8 },
  opcaoTexto: { flex: 1, fontSize: 15, fontWeight: "700" },
  linha: { flexDirection: "row", gap: 8 },
  input: { flex: 1, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15 },
  botao: { backgroundColor: "#34A164", borderRadius: 999, paddingHorizontal: 16, justifyContent: "center", minWidth: 96, alignItems: "center" },
  botaoTexto: { color: "#FFF", fontWeight: "800" },
  erro: { color: "#E24C4C", fontSize: 13, marginTop: 6 },
  rodape: { fontSize: 12, marginTop: 10 },
});
