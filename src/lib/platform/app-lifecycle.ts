import { isNativePlatform } from "@/lib/platform/capacitor";

/**
 * Primeiro e segundo plano do app nativo (`appStateChange` do `@capacitor/app`) e as telas do sistema que o próprio
 * app abre (biometria/PIN, câmera, seletor de arquivo, compartilhar, permissões, app padrão de um arquivo). Ir para
 * uma dessas telas também tira o app do primeiro plano; quem bloqueia o app ao sair (AppLock) a ignora.
 */

/**
 * Depois que a tela do sistema devolve o resultado, ainda vale por este tempo: o Android pode avisar a saída do
 * primeiro plano logo depois de a chamada resolver (ex.: abrir o arquivo em outro app resolve ao lançar a tela).
 */
export const SYSTEM_UI_RELEASE_MS = 1500;

let openSystemUi = 0;

/** Há uma tela do sistema aberta pelo app (ou acabou de fechar). */
export function isSystemUiOpen(): boolean {
  return openSystemUi > 0;
}

/** Roda `action` marcando a tela do sistema que ela abre, para a saída do primeiro plano não bloquear o app. */
export async function withSystemUi<T>(action: () => Promise<T>): Promise<T> {
  openSystemUi += 1;
  try {
    return await action();
  } finally {
    setTimeout(() => {
      openSystemUi -= 1;
    }, SYSTEM_UI_RELEASE_MS);
  }
}

/** Avisa `true` ao voltar ao primeiro plano e `false` ao sair dele. Fora do nativo, não faz nada. */
export function subscribeToAppState(handler: (active: boolean) => void) {
  if (!isNativePlatform()) {
    return () => {};
  }

  let active = true;
  let remove: (() => Promise<void>) | null = null;

  void import("@capacitor/app")
    .then(({ App }) => App.addListener("appStateChange", ({ isActive }) => handler(isActive)))
    .then((listener) => {
      if (active) {
        remove = () => listener.remove();
      } else {
        void listener.remove();
      }
    })
    .catch(() => {
      // Plugin ausente (APK antigo sem `cap sync`): sem aviso de segundo plano.
    });

  return () => {
    active = false;
    void remove?.();
  };
}
