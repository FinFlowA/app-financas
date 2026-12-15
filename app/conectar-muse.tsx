import { MaterialIcons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import { Alert, KeyboardAvoidingView, Platform, ScrollView, Share, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import Button from "../components/FinFlowButton";
import { FinFlowColors, FinFlowRadius, finFlowTheme } from "../constants/finflow-design";
import { definirReautenticacao, hasVerifiedFactor, totpErrorMessage, verifyTotpCode } from "../lib/mfa";
import { mensagemErroMuse, MUSE_PASSOS, MUSE_PERMISSOES, textoDeConexao, type MuseConexao, type MusePermissao } from "../lib/muse-conexao";
import { supabase } from "../lib/supabase";
import { useAppTheme } from "./_layout";

function dataHora(valor: string): string {
  const data = new Date(valor);
  const dois = (numero: number) => String(numero).padStart(2, "0");
  return `${dois(data.getDate())}/${dois(data.getMonth() + 1)}/${data.getFullYear()} às ${dois(data.getHours())}:${dois(data.getMinutes())}`;
}

export default function ConectarMuse() {
  const router = useRouter();
  const { isDark, session } = useAppTheme();
  const theme = finFlowTheme(isDark);
  const email = session?.user?.email ?? "";
  const exigeCodigo = hasVerifiedFactor(session?.user);
  const [conexoes, setConexoes] = useState<MuseConexao[] | null>(null);
  const [falhouLista, setFalhouLista] = useState(false);
  const [permissao, setPermissao] = useState<MusePermissao>("leitura");
  const [senha, setSenha] = useState("");
  const [codigo, setCodigo] = useState("");
  // A chave fica só na memória desta tela.
  const [gerado, setGerado] = useState<{ texto: string; chave: string } | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const carregar = useCallback(async () => {
    const { data, error } = await supabase.rpc("listar_conexoes_muse");
    setFalhouLista(Boolean(error));
    if (!error) setConexoes((data ?? []) as MuseConexao[]);
  }, []);

  useEffect(() => { void carregar(); }, [carregar]);

  async function conectar() {
    if (ocupado) return;
    if (!senha || (exigeCodigo && !codigo)) {
      Alert.alert("Falta confirmar", exigeCodigo ? "Digite sua senha e o código do app autenticador." : "Digite sua senha para continuar.");
      return;
    }
    setOcupado(true);
    // Entrar com a senha derruba o segundo fator até o código ser conferido.
    if (exigeCodigo) definirReautenticacao(true);
    try {
      const { error: erroSenha } = await supabase.auth.signInWithPassword({ email, password: senha });
      setSenha("");
      if (erroSenha) {
        Alert.alert(
          erroSenha.code === "over_request_rate_limit" ? "Muitas tentativas" : "Senha incorreta",
          erroSenha.code === "over_request_rate_limit" ? "Aguarde alguns minutos antes de tentar de novo." : "A senha não confere. Nada foi conectado.",
        );
        return;
      }
      if (exigeCodigo) {
        const resultado = await verifyTotpCode(supabase, codigo);
        setCodigo("");
        if (resultado !== "ok") {
          Alert.alert("Código não confere", `${totpErrorMessage(resultado)} Nada foi conectado.`);
          return;
        }
      }
      const { data, error } = await supabase.rpc("criar_conexao_muse", { p_permissao: permissao });
      if (error || !data) {
        Alert.alert("Não foi possível conectar", mensagemErroMuse(error?.message));
        return;
      }
      const { token } = data as { token: string };
      setGerado({ texto: textoDeConexao(process.env.EXPO_PUBLIC_SUPABASE_URL ?? "", permissao), chave: token });
      void carregar();
    } catch {
      Alert.alert("Não foi possível conectar", mensagemErroMuse(undefined));
    } finally {
      if (exigeCodigo) definirReautenticacao(false);
      setOcupado(false);
    }
  }

  function desconectar(conexao: MuseConexao) {
    Alert.alert("Desconectar o Muse?", `A chave com final ${conexao.final_do_token} para de funcionar na hora.`, [
      { text: "Manter", style: "cancel" },
      {
        text: "Desconectar",
        style: "destructive",
        onPress: async () => {
          const { error } = await supabase.rpc("desconectar_muse", { p_id: conexao.id });
          if (error) Alert.alert("Não foi possível desconectar", mensagemErroMuse(error.message));
          else {
            setGerado(null);
            void carregar();
          }
        },
      },
    ]);
  }

  const cartao = [styles.cartao, { backgroundColor: theme.surface, borderColor: theme.border }];
  const titulo = [styles.titulo, { color: theme.text }];
  const apoio = [styles.apoio, { color: theme.textMuted }];
  const campo = [styles.campo, { backgroundColor: theme.surfaceMuted, borderColor: theme.border, color: theme.text }];

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <View style={styles.topo}>
          <TouchableOpacity onPress={() => router.back()} accessibilityRole="button" accessibilityLabel="Voltar" hitSlop={10} style={styles.voltar}>
            <MaterialIcons name="arrow-back" size={24} color={theme.text} />
          </TouchableOpacity>
          <Text style={[styles.tituloTela, { color: theme.text }]} accessibilityRole="header">Conectar o Muse</Text>
        </View>
        <ScrollView contentContainerStyle={styles.conteudo} keyboardShouldPersistTaps="handled">
          <Text style={apoio}>O Muse é um assistente pessoal. Conectado, ele responde sobre suas finanças e, se você permitir, faz lançamentos por você.</Text>

          <View style={cartao}>
            <Text style={titulo}>Passo a passo</Text>
            {MUSE_PASSOS.map((passo, indice) => (
              <View key={passo} style={styles.passo}>
                <View style={[styles.numero, { backgroundColor: theme.primarySoft }]}><Text style={[styles.numeroTexto, { color: theme.primaryDark }]}>{indice + 1}</Text></View>
                <Text style={[styles.passoTexto, { color: theme.text }]}>{passo}</Text>
              </View>
            ))}
          </View>

          {gerado ? (
            <View style={[...cartao, { borderColor: theme.primary }]}>
              <Text style={titulo}>1. Cole este texto na conversa com o Muse</Text>
              <Text style={apoio}>O texto não contém a chave. Depois de ler, o Muse abre um campo seguro para ela. Toque em “Copiar ou enviar texto” e escolha copiar ou o próprio Muse.</Text>
              <Text selectable style={[styles.texto, { backgroundColor: theme.surfaceMuted, color: theme.text }]}>{gerado.texto}</Text>
              <Button title="Copiar ou enviar texto" color={FinFlowColors.primary} onPress={() => { void Share.share({ message: gerado.texto }).catch(() => undefined); }} />
              <Text style={titulo}>2. Cole a chave no campo seguro do Muse</Text>
              <Text style={apoio}>Use só o campo “Chave da API” que o Muse abrir. Não envie na conversa: o Muse recusa chaves que passaram pelo chat. Ela não aparece de novo. Toque em “Copiar chave” e escolha copiar.</Text>
              <Text selectable style={[styles.texto, { backgroundColor: theme.surfaceMuted, color: theme.text }]}>{gerado.chave}</Text>
              <Button title="Copiar chave" color={FinFlowColors.primary} onPress={() => { void Share.share({ message: gerado.chave }).catch(() => undefined); }} />
              <TouchableOpacity onPress={() => setGerado(null)} accessibilityRole="button" style={styles.secundario}>
                <Text style={[styles.secundarioTexto, { color: theme.primaryDark }]}>Já conectei o Muse</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={cartao}>
              <Text style={titulo}>Nova conexão</Text>
              {MUSE_PERMISSOES.map((opcao) => {
                const escolhida = permissao === opcao.valor;
                return (
                  <TouchableOpacity
                    key={opcao.valor}
                    onPress={() => setPermissao(opcao.valor)}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: escolhida }}
                    style={[styles.opcao, { borderColor: escolhida ? theme.primary : theme.border, backgroundColor: theme.surfaceMuted }]}
                  >
                    <MaterialIcons name={escolhida ? "radio-button-checked" : "radio-button-unchecked"} size={22} color={escolhida ? theme.primary : theme.textMuted} />
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.opcaoTitulo, { color: theme.text }]}>{opcao.titulo}</Text>
                      <Text style={apoio}>{opcao.descricao}</Text>
                    </View>
                  </TouchableOpacity>
                );
              })}
              <Text style={[styles.rotulo, { color: theme.text }]}>Senha do FinFlow</Text>
              <TextInput style={campo} value={senha} onChangeText={setSenha} secureTextEntry autoCapitalize="none" autoComplete="current-password" textContentType="password" maxLength={128} accessibilityLabel="Senha do FinFlow" />
              {exigeCodigo && (
                <>
                  <Text style={[styles.rotulo, { color: theme.text }]}>Código do app autenticador</Text>
                  <TextInput style={[...campo, styles.codigo]} value={codigo} onChangeText={setCodigo} keyboardType="number-pad" autoComplete="one-time-code" maxLength={7} accessibilityLabel="Código do app autenticador" />
                </>
              )}
              <Button title={ocupado ? "Aguarde" : "Gerar texto e chave"} color={FinFlowColors.primary} disabled={ocupado} onPress={() => { void conectar(); }} />
            </View>
          )}

          <View style={cartao}>
            <Text style={titulo}>Conexões ativas</Text>
            {falhouLista ? (
              <TouchableOpacity onPress={() => { void carregar(); }} accessibilityRole="button">
                <Text style={apoio}>Não foi possível carregar suas conexões. Toque para tentar de novo.</Text>
              </TouchableOpacity>
            ) : conexoes === null ? (
              <Text style={apoio}>Carregando...</Text>
            ) : conexoes.length === 0 ? (
              <Text style={apoio}>Nenhuma conexão. Gere o texto acima para conectar.</Text>
            ) : conexoes.map((conexao) => (
              <View key={conexao.id} style={[styles.conexao, { borderColor: theme.border }]}>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.opcaoTitulo, { color: theme.text }]}>{conexao.permissao === "completa" ? "Consultar e alterar" : "Só consultar"}</Text>
                  <Text style={apoio}>Chave com final {conexao.final_do_token}, criado em {dataHora(conexao.criada_em)}. {conexao.ultimo_uso_em ? `Último uso em ${dataHora(conexao.ultimo_uso_em)}.` : "Ainda não foi usado."}</Text>
                </View>
                <TouchableOpacity onPress={() => desconectar(conexao)} accessibilityRole="button" hitSlop={8}>
                  <Text style={[styles.secundarioTexto, { color: FinFlowColors.red }]}>Desconectar</Text>
                </TouchableOpacity>
              </View>
            ))}
            <Text style={apoio}>A chave funciona como uma senha da sua conta e não pede a verificação em duas etapas. Se achar que alguém a viu, desconecte e gere outra.</Text>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  topo: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  voltar: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  tituloTela: { fontSize: 20, fontWeight: "800" },
  conteudo: { paddingHorizontal: 16, paddingBottom: 40, gap: 16 },
  cartao: { borderWidth: 1, borderRadius: FinFlowRadius.medium, padding: 16, gap: 12 },
  titulo: { fontSize: 16, fontWeight: "800" },
  apoio: { fontSize: 13, lineHeight: 19 },
  passo: { flexDirection: "row", gap: 10 },
  numero: { width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  numeroTexto: { fontSize: 12, fontWeight: "800" },
  passoTexto: { flex: 1, fontSize: 14, lineHeight: 21 },
  texto: { fontSize: 12, lineHeight: 18, padding: 12, borderRadius: FinFlowRadius.small },
  opcao: { flexDirection: "row", gap: 10, borderWidth: 1, borderRadius: FinFlowRadius.small, padding: 12 },
  opcaoTitulo: { fontSize: 14, fontWeight: "800" },
  rotulo: { fontSize: 13, fontWeight: "700" },
  campo: { borderWidth: 1, borderRadius: FinFlowRadius.small, paddingHorizontal: 14, paddingVertical: 12, fontSize: 15 },
  codigo: { textAlign: "center", letterSpacing: 6 },
  secundario: { alignItems: "center", paddingVertical: 10 },
  secundarioTexto: { fontSize: 14, fontWeight: "700" },
  conexao: { flexDirection: "row", alignItems: "center", gap: 12, borderWidth: 1, borderRadius: FinFlowRadius.small, padding: 12 },
});
