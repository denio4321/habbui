/** Lógica pura de la página de bienvenida (sin `chrome.*`, para probarla). */

export type WelcomeStatus = 'waiting' | 'on' | 'reload';

export interface WelcomeProbe {
  /** Lo que ve el service worker (el que registra los user scripts). */
  swOn: boolean;
  /** Lo que ve esta misma página al abrirse: si `chrome.userScripts` ya funciona aquí pero no en el worker, hace falta reiniciar. */
  pageOn: boolean;
  /** Cuándo volvió el usuario a esta pestaña tras ir a los ajustes (ms), si ha vuelto. */
  returnedAt?: number;
  now: number;
}

/** Cuánto esperar tras volver a la pestaña antes de sospechar que Chrome no refresca la API sin reiniciar. */
export const RELOAD_GRACE_MS = 6000;

/**
 * 'on' si el worker ya puede registrar scripts. 'reload' si la API se ve en la página pero no en el worker, o si el
 * usuario volvió de los ajustes hace un rato y sigue sin detectarse (puede que Chrome solo refresque la API al
 * reiniciar la extensión). Si no, 'waiting'.
 */
export function welcomeStatus(p: WelcomeProbe): WelcomeStatus {
  if (p.swOn) return 'on';
  if (p.pageOn) return 'reload';
  if (p.returnedAt != null && p.now - p.returnedAt >= RELOAD_GRACE_MS) return 'reload';
  return 'waiting';
}
