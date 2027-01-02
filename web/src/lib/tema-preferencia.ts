export const CHAVE_TEMA = "finflow_web_theme";
export const CHAVE_CARIMBO = CHAVE_TEMA + "_at";
export type Tema = "dark" | "light";

// Aceita também o formato combinado durante a migração.
const formato = /^(dark|light)(?:$|[.](\d{1,15})$)/;
// A marca antiga sem valor preserva a versão, mas não identifica um tema obsoleto.
const carimbo = /^(dark|light)[.](\d{1,15})(?:[.]localAntigo[.](dark|light)|[.]localAntigo)?$/;
const atributos = "; Path=/; Max-Age=31536000; SameSite=Lax";

export function lerTema(valor?: string | null): Tema | null {
  return (formato.exec(valor ?? "")?.[1] as Tema | undefined) ?? null;
}

function versao(valor?: string | null) {
  const partes = formato.exec(valor ?? "");
  return partes ? Number(partes[2] ?? 0) : -1;
}

export function resolverTema(local?: string | null, cookie?: string | null): Tema {
  return lerTema(versao(cookie) > versao(local) ? cookie : local) ?? "dark";
}

function lerCookie(cookies: string, chave: string) {
  const prefixo = chave + "=";
  return cookies.split(";").find(item => item.trimStart().startsWith(prefixo))
    ?.trimStart().slice(prefixo.length);
}

export function temaDoCookie(cookies: string) {
  const valor = lerCookie(cookies, CHAVE_TEMA);
  return lerTema(valor) ? valor : null;
}

export function cookieDoTema(tema: Tema) {
  return CHAVE_TEMA + "=" + tema + atributos;
}

function lerFontes() {
  let local = null;
  let marcaLocal = null;
  let cookies = "";
  try {
    local = localStorage.getItem(CHAVE_TEMA);
    marcaLocal = localStorage.getItem(CHAVE_CARIMBO);
  } catch { /* Acesso restrito. */ }
  try { cookies = document.cookie; } catch { /* Cookies bloqueados. */ }
  const cookie = temaDoCookie(cookies);
  const marcaCookie = carimbo.exec(lerCookie(cookies, CHAVE_CARIMBO) ?? "");
  const comMarca = marcaCookie && marcaCookie[1] === cookie;
  const remoto = comMarca ? cookie + "." + marcaCookie[2] : cookie;
  const marcado = marcaLocal && lerTema(marcaLocal) === local && versao(marcaLocal) > 0;
  const atual = marcado ? marcaLocal : local;
  // Sem marca correspondente, uma aba antiga alterou a chave legada.
  // A exceção é um valor que sabemos ter ficado preso em modo somente leitura.
  const legado = versao(atual) === 0 && !(comMarca && marcaCookie[3] === local);
  return { local, atual, remoto, legado };
}

let pendente: ReturnType<typeof lerFontes> & { tema: Tema } | null = null;

export function readTheme(): Tema {
  const { local, atual, remoto, legado } = lerFontes();
  if (pendente && pendente.atual === atual && pendente.remoto === remoto) return pendente.tema;
  if (legado) return lerTema(local)!;
  if (!lerTema(atual) && !remoto) {
    return document.documentElement.classList.contains("dark") ? "dark" : "light";
  }
  return resolverTema(atual, remoto);
}

export function gravarTema(tema: Tema) {
  const { atual, remoto } = lerFontes();
  const marca = tema + "." + Math.max(Date.now(), versao(atual) + 1, versao(remoto) + 1);
  let localAntigo: Tema | null = null;
  try {
    localStorage.setItem(CHAVE_TEMA, tema);
    localStorage.setItem(CHAVE_CARIMBO, marca);
  } catch {
    const { local } = lerFontes();
    if ((local === "light" || local === "dark") && local !== tema) localAntigo = local;
  }
  try {
    document.cookie = cookieDoTema(tema);
    document.cookie = CHAVE_CARIMBO + "=" + marca + (localAntigo ? ".localAntigo." + localAntigo : "") + atributos;
  } catch { /* Cookies bloqueados. */ }
  pendente = null;
  const fontes = lerFontes();
  if (fontes.atual !== marca && fontes.remoto !== marca) pendente = { ...fontes, tema };
}

// Antes da pintura, o servidor já aplicou o cookie. Repete a comparação
// de lerFontes sem depender do carregamento do bundle do cliente.
export const THEME_INIT_SCRIPT = `(function(){
  var key = ${JSON.stringify(CHAVE_TEMA)}, at = ${JSON.stringify(CHAVE_CARIMBO)};
  var formato = ${formato}, carimbo = ${carimbo}, attrs = ${JSON.stringify(atributos)};
  var local, lm, cookie, cm;
  function get(name) {
    var par = document.cookie.split(";").find(function(item){
      return item.trimStart().startsWith(name + "=");
    });
    return par && par.trimStart().slice(name.length + 1);
  }
  try {
    local = formato.exec(localStorage.getItem(key));
    lm = formato.exec(localStorage.getItem(at));
  } catch (e) {}
  try {
    cookie = formato.exec(get(key));
    cm = carimbo.exec(get(at));
  } catch (e) {}
  if (!local && !cookie) return;
  var lv = Number(local && (local[2] || (lm && lm[1] === local[0] && lm[2]) || 0));
  var stamped = cookie && cm && cm[1] === cookie[0];
  var cv = Number(cookie && (stamped ? cm[2] : cookie[2] || 0));
  var stale = stamped && local && cm[3] === local[0];
  var fromCookie = !local || (cv > lv && (lv || stale));
  var tema = (fromCookie ? cookie : local)[1];
  if (!fromCookie) document.documentElement.classList.toggle("dark", tema === "dark");
  var version = fromCookie ? cv : lv;
  if (!fromCookie && !lv && cv) version = Math.max(Date.now(), cv + 1);
  var mark = tema + "." + (version || Date.now());
  try {
    if (!local || local[0] !== tema) localStorage.setItem(key, tema);
    if (!lm || lm[0] !== mark) localStorage.setItem(at, mark);
  } catch (e) {
    if (fromCookie && stale) return;
  }
  try {
    if (!cookie || cookie[0] !== tema) document.cookie = key + "=" + tema + attrs;
    if (!cm || cm[0] !== mark) document.cookie = at + "=" + mark + attrs;
  } catch (e) {}
})();`;
