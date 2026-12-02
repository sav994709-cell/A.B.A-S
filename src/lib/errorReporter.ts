import { getSessionToken } from './api';

export const APP_VERSION = '2.4.0';

export type ClientErrorSeverity = 'baja' | 'media' | 'alta' | 'critica';

interface RuntimeContextState {
  pantalla: string;
  accion: string;
  lastSystemError: {
    tipo: string;
    mensaje: string;
    horaUtc: string;
  } | null;
}

const runtimeState: RuntimeContextState = {
  pantalla: 'Inicio de plataforma',
  accion: 'Navegación general',
  lastSystemError: null,
};

const clientThrottleMap = new Map<string, number>();
let globalCaptureInitialized = false;

export function setErrorReporterContext(params: { pantalla?: string; accion?: string }): void {
  if (params.pantalla) runtimeState.pantalla = params.pantalla.slice(0, 100);
  if (params.accion) runtimeState.accion = params.accion.slice(0, 120);
}

export function getErrorReporterContext(): RuntimeContextState {
  return { ...runtimeState };
}

export function sanitizeClientText(raw: unknown, maxLen = 600): string {
  if (typeof raw !== 'string') return '';
  let clean = raw.trim();
  clean = clean.replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTADO]');
  clean = clean.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[JWT_REDACTADO]');
  clean = clean.replace(
    /([?&](?:reset_token|token|access_token|refresh_token|password|clave|secret|key|auth)=)[^&\s]+/gi,
    '$1[REDACTADO]'
  );
  clean = clean.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[CORREO_REDACTADO]');
  if (clean.length > maxLen) {
    clean = `${clean.slice(0, maxLen - 3)}...`;
  }
  return clean;
}

function detectBrowserSummary(ua: string): string {
  if (/Edg\/(\d+)/i.test(ua)) return `Edge ${RegExp.$1}`;
  if (/OPR\/(\d+)/i.test(ua)) return `Opera ${RegExp.$1}`;
  if (/Chrome\/(\d+)/i.test(ua) && !/Edg|OPR/i.test(ua)) return `Chrome ${RegExp.$1}`;
  if (/Firefox\/(\d+)/i.test(ua)) return `Firefox ${RegExp.$1}`;
  if (/Safari\/(\d+)/i.test(ua) && /Version\/(\d+)/i.test(ua)) return `Safari ${RegExp.$1}`;
  return 'Navegador web';
}

function detectOsAndDevice(ua: string, width: number): { os: string; dispositivo: string } {
  let os = 'Otro';
  if (/Windows NT/i.test(ua)) os = 'Windows';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS / iPadOS';
  else if (/Mac OS X/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let dispositivo = 'Escritorio';
  if (/Mobi|Android.*Mobile|iPhone/i.test(ua) || width < 640) {
    dispositivo = 'Móvil';
  } else if (/iPad|Tablet/i.test(ua) || (width >= 640 && width < 1024 && 'ontouchstart' in window)) {
    dispositivo = 'Tableta';
  }
  return { os, dispositivo };
}

export function collectSanitizedTechContext(extra?: Record<string, unknown>): Record<string, unknown> {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const width = typeof window !== 'undefined' ? window.innerWidth : 0;
  const height = typeof window !== 'undefined' ? window.innerHeight : 0;
  const { os, dispositivo } = detectOsAndDevice(ua, width);

  let timezone = 'Desconocida';
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Desconocida';
  } catch {
    timezone = 'Desconocida';
  }

  return {
    app_version: APP_VERSION,
    navegador: detectBrowserSummary(ua),
    sistema_operativo: os,
    dispositivo,
    resolucion: width && height ? `${width}x${height}` : 'Desconocida',
    idioma: typeof navigator !== 'undefined' ? navigator.language : 'es',
    zona_horaria: timezone,
    en_linea: typeof navigator !== 'undefined' ? navigator.onLine : true,
    ruta_vista: typeof window !== 'undefined' ? window.location.pathname : '/',
    hora_local_cliente: new Date().toLocaleString('es-CO'),
    ...extra,
  };
}

function shouldThrottleClientReport(key: string): boolean {
  const now = Date.now();
  const last = clientThrottleMap.get(key);
  if (last && now - last < 30_000) {
    return true;
  }
  clientThrottleMap.set(key, now);
  if (clientThrottleMap.size > 100) {
    const firstKey = clientThrottleMap.keys().next().value;
    if (firstKey) clientThrottleMap.delete(firstKey);
  }
  return false;
}

export async function submitUserErrorReport(params: {
  descripcion: string;
  gravedad: ClientErrorSeverity;
  titulo?: string;
  incluirUltimoError?: boolean;
}): Promise<{ ok: boolean; id_reporte?: number; error?: string }> {
  const descripcion = sanitizeClientText(params.descripcion, 1200);
  if (descripcion.length < 5) {
    return { ok: false, error: 'Cuéntanos brevemente qué pasó (mínimo 5 caracteres).' };
  }

  const extraContext: Record<string, unknown> = {};
  if (params.incluirUltimoError && runtimeState.lastSystemError) {
    extraContext.ultimo_error_detectado = runtimeState.lastSystemError.mensaje;
    extraContext.ultimo_error_tipo = runtimeState.lastSystemError.tipo;
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = getSessionToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  try {
    const res = await fetch('/api/error-reports', {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({
        origen: 'usuario',
        tipo_error: 'reporte_usuario',
        gravedad: params.gravedad,
        titulo: params.titulo ? sanitizeClientText(params.titulo, 120) : undefined,
        descripcion_usuario: descripcion,
        mensaje_error: descripcion,
        pantalla: runtimeState.pantalla,
        accion_en_curso: runtimeState.accion,
        contexto_tecnico: collectSanitizedTechContext(extraContext),
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      id_reporte?: number;
      error?: string;
    };
    if (!res.ok) {
      return { ok: false, error: data.error || 'No se pudo enviar el reporte en este momento.' };
    }
    return { ok: true, id_reporte: data.id_reporte };
  } catch {
    return {
      ok: false,
      error: 'No pudimos conectar con el servidor para enviar tu reporte. Verifica tu conexión.',
    };
  }
}

export function reportSystemError(params: {
  tipoError: string;
  mensaje: string;
  gravedad?: ClientErrorSeverity;
  endpoint?: string;
  statusCode?: number;
  extraContext?: Record<string, unknown>;
}): void {
  try {
    const cleanMsg = sanitizeClientText(params.mensaje, 700);
    if (!cleanMsg) return;

    // Ignorar ruido benigno del navegador o HMR en desarrollo
    if (
      /ResizeObserver loop/i.test(cleanMsg) ||
      /vite-hmr|WebSocket connection/i.test(cleanMsg)
    ) {
      return;
    }

    runtimeState.lastSystemError = {
      tipo: params.tipoError,
      mensaje: cleanMsg,
      horaUtc: new Date().toISOString(),
    };

    const throttleKey = `${params.tipoError}|${runtimeState.pantalla}|${cleanMsg.slice(0, 80)}`;
    if (shouldThrottleClientReport(throttleKey)) {
      return;
    }

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = getSessionToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    void fetch('/api/error-reports', {
      method: 'POST',
      credentials: 'include',
      keepalive: true,
      headers,
      body: JSON.stringify({
        origen: 'sistema',
        tipo_error: params.tipoError,
        gravedad: params.gravedad,
        mensaje_error: cleanMsg,
        pantalla: runtimeState.pantalla,
        accion_en_curso: runtimeState.accion,
        contexto_tecnico: collectSanitizedTechContext({
          ...(params.endpoint ? { endpoint: sanitizeClientText(params.endpoint, 120) } : {}),
          ...(params.statusCode ? { status_code: params.statusCode } : {}),
          ...params.extraContext,
        }),
      }),
    }).catch(() => {});
  } catch {
    // Nunca lanzar excepciones desde el capturador de errores
  }
}

export function initGlobalErrorCapture(): void {
  if (globalCaptureInitialized || typeof window === 'undefined') return;
  globalCaptureInitialized = true;

  window.addEventListener('error', (event: ErrorEvent) => {
    const message =
      event.error instanceof Error
        ? event.error.message
        : event.message || 'Error de ejecución en la interfaz';
    reportSystemError({
      tipoError: 'runtime_js',
      mensaje: message,
      gravedad: 'alta',
      extraContext: event.filename
        ? {
            archivo: sanitizeClientText(event.filename.split('/').pop() || 'script', 80),
            linea: event.lineno || undefined,
          }
        : undefined,
    });
  });

  window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    const reason = event.reason;
    const message =
      reason instanceof Error
        ? reason.message
        : typeof reason === 'string'
          ? reason
          : 'Promesa rechazada sin controlar';
    reportSystemError({
      tipoError: 'unhandled_promise',
      mensaje: message,
      gravedad: 'alta',
    });
  });
}
