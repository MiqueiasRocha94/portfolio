import { usaCookieDeRenovacao } from "@/lib/auth/canal";
import { criarProvaDpop, tokenVinculado } from "@/lib/auth/dpop";
import { clearSession, getSession, saveSession, sessaoRenovavel, subscribeSession, type AuthSession } from "@/lib/auth/session";
import { runtimeUrl } from "@/lib/env/runtime-config";
import { apiFetch, HttpError } from "@/lib/http";
import { isNativePlatform } from "@/lib/platform/capacitor";
import type { SessaoAcesso } from "@/types/acesso";

/**
 * Transporte da API (`/auth/*` e `/private/*`) usado pelos services
 * `acesso` e `entidades` (docs/autenticacao-e-permissoes.md → "Canais, vinculação e renovação do token"):
 *
 * - web e nativo: prova `DPoP` em toda chamada (inclusive login e refresh);
 *   token vinculado (`cnf.jkt`) vai como `Authorization: DPoP`. O backend
 *   recusa token de usuario em `Bearer`. `DPoP-Nonce` do servidor, se vier,
 *   entra na proxima prova.
 * - web: auth com `credentials: include` (refresh token em cookie HttpOnly).
 * - 401 com o token da sessao renovavel → renova UMA vez e repete a chamada;
 *   401 que persiste (ou sem renovacao possivel) → logout automatico.
 */

/**
 * Raiz da autenticação (`NEXT_PUBLIC_API_AUTH_URL`, docs/comunicacao-api.md → "Raízes de API").
 * Sem fallback: vazia = dev-backend. Lida em runtime (`runtimeUrl`): o pacote da atualização
 * remota pode trocá-la.
 */
export const authApiUrl = () => runtimeUrl("authApiUrl");

/** Rota que entrega ao app a raiz das APIs da aplicação (chave `API_BASE_URL` do D1). */
export const API_BASE_ROUTE = "/private/api-base";

/** Rotas da tela Cloudflare: servidas pelo Worker que guarda o token, na raiz da autenticação. */
const CLOUDFLARE_ROUTES = "/private/cloudflare/";

/** Rotas que ficam na raiz da autenticação mesmo sendo `/private/*`; as dos módulos usam `raizAutenticacao`. */
const naRaizDaAutenticacao = (caminho: string) =>
  caminho === API_BASE_ROUTE || caminho.startsWith(CLOUDFLARE_ROUTES);

/** Raiz das APIs da aplicação no app, buscada uma vez por sessão; o logout a descarta. */
let apiBaseNativa: Promise<string> | null = null;

subscribeSession((sessao) => {
  if (!sessao) apiBaseNativa = null;
});

async function buscarApiBase(token: string): Promise<string> {
  try {
    const response = await chamarApi(API_BASE_ROUTE, { token });
    // Servidor sem a rota que responde a página do site (200 HTML) em vez de 404: mesmo caso do 404.
    if (!response.headers.get("Content-Type")?.includes("application/json")) return "";
    const { apiBaseUrl } = (await response.json()) as { apiBaseUrl?: unknown };
    return typeof apiBaseUrl === "string" ? apiBaseUrl.trim().replace(/\/+$/, "") : "";
  } catch (erro) {
    // Servidor sem a rota (versão anterior): vale a raiz da autenticação.
    if (erro instanceof HttpError && erro.status === 404) return "";
    throw erro;
  }
}

/**
 * Raiz de cada chamada (docs/comunicacao-api.md → "Raízes de API"): `/auth/*`, a própria
 * `/private/api-base`, `/private/cloudflare/*` e as chamadas com `raizAutenticacao` (rotas do Worker, como os hosts
 * Docker) na raiz da autenticação; as demais `/private/*` na raiz das APIs da aplicação — no app, a de
 * `/private/api-base`; na web, `NEXT_PUBLIC_API_BASE_URL` do build. Raiz da aplicação vazia → a da autenticação.
 */
async function raizDe(caminho: string, token?: string, raizAutenticacao = false): Promise<string> {
  const auth = authApiUrl();
  if (raizAutenticacao || !caminho.startsWith("/private/") || naRaizDaAutenticacao(caminho)) return auth;
  if (!isNativePlatform()) return runtimeUrl("apiBaseUrl") || auth;
  if (!token) return auth;
  if (!apiBaseNativa) {
    const busca = buscarApiBase(token);
    apiBaseNativa = busca;
    // Falha não fica guardada: a próxima chamada tenta de novo.
    busca.catch(() => {
      if (apiBaseNativa === busca) apiBaseNativa = null;
    });
  }
  return (await apiBaseNativa) || auth;
}

type OpcoesApi = RequestInit & {
  token?: string;
  /** `false` nas chamadas que nao podem disparar renovacao (refresh, logout). */
  renovar?: boolean;
  /** Rota `/private/*` servida pelo Worker, na raiz da autenticação (ex.: hosts Docker). */
  raizAutenticacao?: boolean;
};

let nonceDpop: string | undefined;

function guardarNonce(headers: Headers | undefined) {
  const nonce = headers?.get("DPoP-Nonce");
  if (nonce) {
    nonceDpop = nonce;
  }
}

/** O servidor pediu nonce antes de avaliar a chamada (nao conta tentativa de login). */
function pediuNonce(erro: HttpError): boolean {
  return (erro.status === 400 || erro.status === 401)
    && Boolean(erro.headers?.get("WWW-Authenticate")?.includes("use_dpop_nonce"));
}

async function enviar(
  caminho: string,
  init: RequestInit,
  token?: string,
  raizAutenticacao = false,
  repetiuNonce = false,
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (token) {
    headers.set("Authorization", `${tokenVinculado(token) ? "DPoP" : "Bearer"} ${token}`);
  }
  const metodo = init.method ?? "GET";
  let raiz = await raizDe(caminho, token, raizAutenticacao);
  headers.set("DPoP", await criarProvaDpop(metodo, `${raiz}${caminho}`, { token, nonce: nonceDpop }));
  const credentials = usaCookieDeRenovacao() && caminho.startsWith("/auth/") ? "include" : init.credentials;

  try {
    const response = await apiFetch(caminho, { ...init, headers, credentials, baseUrl: raiz });
    guardarNonce(response.headers);
    return response;
  } catch (erro) {
    if (erro instanceof HttpError) {
      guardarNonce(erro.headers);
      if (!repetiuNonce && pediuNonce(erro)) {
        return enviar(caminho, init, token, raizAutenticacao, true);
      }
    }
    throw erro;
  }
}

let renovacao: Promise<AuthSession | null> | null = null;

/**
 * `POST /auth/refresh` — uma renovacao por vez (chamadas simultaneas
 * aguardam a mesma). Refresh recusado (401/403) derruba a sessao; rede/5xx
 * propaga o erro e mantem a sessao para a proxima tentativa.
 */
export function renovarSessao(): Promise<AuthSession | null> {
  renovacao ??= (async () => {
    const atual = getSession();
    if (!atual || !sessaoRenovavel(atual)) {
      return null;
    }
    const init: RequestInit = { method: "POST" };
    if (atual.refreshToken) {
      init.body = JSON.stringify({ refreshToken: atual.refreshToken });
    }
    try {
      const response = await enviar("/auth/refresh", init);
      return saveSession((await response.json()) as SessaoAcesso, atual);
    } catch (erro) {
      if (erro instanceof HttpError && (erro.status === 401 || erro.status === 403)) {
        clearSession();
        return null;
      }
      throw erro;
    }
  })().finally(() => {
    renovacao = null;
  });
  return renovacao;
}

/**
 * Logout automatico: 401 que sobrou depois da renovacao = sessao invalida.
 * Derruba a sessao (o AuthContext ouve e o PortalGate leva ao login) so se o
 * token recusado ainda for o da sessao — resposta atrasada de uma sessao antiga
 * nao derruba a nova.
 */
function encerrarSeSessaoRecusada(erro: unknown, token: string) {
  if (erro instanceof HttpError && erro.status === 401 && getSession()?.accessToken === token) {
    clearSession();
  }
}

/**
 * Chamada a API. Erros chegam como `HttpError` (a decisao fica no chamador),
 * exceto o 401 de chamada autenticada sem renovacao possivel: alem de propagar,
 * encerra a sessao (logout automatico).
 */
export async function chamarApi(caminho: string, opcoes: OpcoesApi = {}): Promise<Response> {
  const { token, renovar = true, raizAutenticacao = false, ...init } = opcoes;
  try {
    return await enviar(caminho, init, token, raizAutenticacao);
  } catch (erro) {
    if (!renovar || !token || !(erro instanceof HttpError) || erro.status !== 401) {
      throw erro;
    }
    const atual = getSession();
    if (!atual || !sessaoRenovavel(atual)) {
      encerrarSeSessaoRecusada(erro, token);
      throw erro;
    }
    // Outra chamada ja renovou: so repete com o token atual.
    const vigente = atual.accessToken !== token ? atual : await renovarSessao();
    if (!vigente) {
      // Refresh recusado: `renovarSessao` ja encerrou a sessao.
      throw erro;
    }
    try {
      return await enviar(caminho, init, vigente.accessToken, raizAutenticacao);
    } catch (repetido) {
      encerrarSeSessaoRecusada(repetido, vigente.accessToken);
      throw repetido;
    }
  }
}
