import crypto from 'node:crypto';
import type { AuthUser } from './auth.ts';
import { db } from './db.ts';
import { sendAdminErrorNotificationEmail } from './mailer.ts';

export type ErrorOrigin = 'usuario' | 'sistema';
export type ErrorSeverity = 'baja' | 'media' | 'alta' | 'critica';
export type ErrorStatus = 'nuevo' | 'en_revision' | 'resuelto';

export interface ErrorReportSample {
  occurred_at_utc: string;
  actor_label: string;
  actor_role: string;
  pantalla: string | null;
  accion_en_curso: string | null;
  descripcion_usuario: string | null;
}

export interface ErrorReportRecord {
  id_reporte: number;
  fingerprint: string;
  origen: ErrorOrigin;
  tipo_error: string;
  gravedad: ErrorSeverity;
  estado: ErrorStatus;
  titulo: string;
  mensaje_error: string;
  descripcion_usuario: string | null;
  pantalla: string | null;
  accion_en_curso: string | null;
  contexto_tecnico: Record<string, unknown> | null;
  ultimo_reportante_nombre: string | null;
  ultimo_reportante_rol: string | null;
  ocurrencias_count: number;
  usuarios_afectados_count: number;
  muestras_recientes: ErrorReportSample[];
  nota_resolucion: string | null;
  primera_ocurrencia_utc: string;
  ultima_ocurrencia_utc: string;
  actualizado_en_utc: string;
}

export interface AdminErrorNotificationItem {
  id_notificacion: number;
  id_reporte: number;
  tipo_aviso: 'nuevo_reporte' | 'reapertura' | 'umbral_repeticion';
  titulo: string;
  resumen: string;
  gravedad: ErrorSeverity;
  leida: boolean;
  creada_en_utc: string;
  leida_en_utc: string | null;
}

const SENSITIVE_KEY_PATTERN =
  /(password|contrasena|clave|secret|token|authorization|cookie|session|api_?key|email|correo|telefono|celular|direccion|dni|cedula|tarjeta|card|cvv)/i;

const ESCALATION_THRESHOLDS = new Set([10, 50, 100, 250, 500]);

const REPORT_HASH_SECRET =
  process.env.TELEMETRY_HASH_SECRET ||
  process.env.SESSION_SECRET ||
  'aba-error-report-hmac-2026';

export function sanitizeErrorString(raw: unknown, maxLen = 1000): string {
  if (typeof raw !== 'string') return '';
  let clean = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ').trim();

  // Redactar tokens Bearer, JWT y claves comunes
  clean = clean.replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTADO]');
  clean = clean.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[JWT_REDACTADO]');
  clean = clean.replace(/\b(AIza[0-9A-Za-z_-]{20,}|sk-[0-9A-Za-z_-]{16,}|re_[0-9A-Za-z_-]{16,})\b/g, '[CLAVE_REDACTADA]');

  // Redactar parámetros sensibles en URLs o cadenas tipo key=value
  clean = clean.replace(
    /([?&](?:reset_token|token|access_token|refresh_token|password|clave|secret|key|auth|session)=)[^&\s]+/gi,
    '$1[REDACTADO]'
  );
  clean = clean.replace(
    /\b(password|contrasena|token|secret|authorization|cookie)\s*[:=]\s*["']?[^"'\s,;]+["']?/gi,
    '$1=[REDACTADO]'
  );

  // Redactar correos electrónicos en trazas técnicas o mensajes
  clean = clean.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[CORREO_REDACTADO]');

  if (clean.length > maxLen) {
    clean = `${clean.slice(0, maxLen - 3)}...`;
  }
  return clean;
}

export function sanitizeTechnicalContext(
  raw: unknown,
  depth = 0
): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (depth > 3) return null;

  const result: Record<string, unknown> = {};
  const entries = Object.entries(raw as Record<string, unknown>).slice(0, 25);

  for (const [key, val] of entries) {
    const safeKey = key.trim().slice(0, 60);
    if (!safeKey || SENSITIVE_KEY_PATTERN.test(safeKey)) {
      continue;
    }

    if (val === null || val === undefined) continue;
    if (typeof val === 'boolean') {
      result[safeKey] = val;
    } else if (typeof val === 'number') {
      if (Number.isFinite(val)) result[safeKey] = val;
    } else if (typeof val === 'string') {
      const cleaned = sanitizeErrorString(val, 300);
      if (cleaned) result[safeKey] = cleaned;
    } else if (Array.isArray(val)) {
      result[safeKey] = val
        .slice(0, 10)
        .map((item) => (typeof item === 'string' ? sanitizeErrorString(item, 120) : item))
        .filter((item) => typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean');
    } else if (typeof val === 'object') {
      const nested = sanitizeTechnicalContext(val, depth + 1);
      if (nested && Object.keys(nested).length > 0) {
        result[safeKey] = nested;
      }
    }
  }

  return Object.keys(result).length > 0 ? result : null;
}

function normalizeForFingerprint(text: string): string {
  return text
    .toLowerCase()
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
    .replace(/\b\d{2,}\b/g, '<num>')
    .replace(/:\d+:\d+/g, ':<line>:<col>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 220);
}

export function buildErrorFingerprint(params: {
  origen: ErrorOrigin;
  tipoError: string;
  mensaje: string;
  pantalla?: string | null;
  endpoint?: string | null;
}): string {
  const base = [
    params.origen,
    params.tipoError.toLowerCase().trim(),
    normalizeForFingerprint(params.pantalla || ''),
    normalizeForFingerprint(params.endpoint || ''),
    normalizeForFingerprint(params.mensaje),
  ].join('|');

  return crypto.createHash('sha256').update(base).digest('hex').slice(0, 32);
}

export function estimateSeverity(params: {
  origen: ErrorOrigin;
  tipoError: string;
  requestedSeverity?: string | null;
  statusCode?: number | null;
  mensaje: string;
}): ErrorSeverity {
  const req = params.requestedSeverity?.toLowerCase().trim();
  if (req === 'critica' || req === 'alta' || req === 'media' || req === 'baja') {
    return req;
  }

  if (params.tipoError === 'react_render' || params.tipoError === 'backend_exception') {
    return 'critica';
  }
  if (params.statusCode && params.statusCode >= 500) {
    return 'alta';
  }
  if (
    params.tipoError === 'runtime_js' ||
    params.tipoError === 'unhandled_promise' ||
    params.tipoError === 'network_error'
  ) {
    return 'alta';
  }
  if (params.origen === 'usuario') {
    return 'media';
  }
  return 'media';
}

function pseudonymizeReporterHash(user?: AuthUser | null, fallbackIp?: string | null): string {
  const raw = user ? `user:${user.id_usuario}` : `anon:${fallbackIp || 'unknown'}`;
  return crypto.createHmac('sha256', REPORT_HASH_SECRET).update(raw).digest('hex').slice(0, 24);
}

function formatSafeReporterLabel(user?: AuthUser | null, origen: ErrorOrigin = 'sistema'): string {
  if (!user) {
    return origen === 'usuario' ? 'Usuario sin sesión iniciada' : 'Automático del sistema';
  }
  const initial = user.apellido ? `${user.apellido.trim().charAt(0).toUpperCase()}.` : '';
  return `${user.nombre.trim()} ${initial}`.trim();
}

export interface RecordErrorReportInput {
  origen: ErrorOrigin;
  tipoError: string;
  gravedad?: string | null;
  titulo?: string | null;
  mensajeError: string;
  descripcionUsuario?: string | null;
  pantalla?: string | null;
  accionEnCurso?: string | null;
  contextoTecnico?: Record<string, unknown> | null;
  user?: AuthUser | null;
  clientIp?: string | null;
}

export interface RecordErrorReportResult {
  report: ErrorReportRecord;
  grouped: boolean;
  notified: boolean;
  tipoAviso: 'nuevo_reporte' | 'reapertura' | 'umbral_repeticion' | null;
}

function safeParseJsonArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function safeParseJsonObject(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function mapRowToRecord(row: Record<string, unknown>): ErrorReportRecord {
  return {
    id_reporte: Number(row.id_reporte),
    fingerprint: String(row.fingerprint),
    origen: row.origen as ErrorOrigin,
    tipo_error: String(row.tipo_error),
    gravedad: row.gravedad as ErrorSeverity,
    estado: row.estado as ErrorStatus,
    titulo: String(row.titulo),
    mensaje_error: String(row.mensaje_error),
    descripcion_usuario: row.descripcion_usuario ? String(row.descripcion_usuario) : null,
    pantalla: row.pantalla ? String(row.pantalla) : null,
    accion_en_curso: row.accion_en_curso ? String(row.accion_en_curso) : null,
    contexto_tecnico: safeParseJsonObject(
      typeof row.contexto_tecnico_json === 'string' ? row.contexto_tecnico_json : null
    ),
    ultimo_reportante_nombre: row.ultimo_reportante_nombre
      ? String(row.ultimo_reportante_nombre)
      : null,
    ultimo_reportante_rol: row.ultimo_reportante_rol ? String(row.ultimo_reportante_rol) : null,
    ocurrencias_count: Number(row.ocurrencias_count ?? 1),
    usuarios_afectados_count: Number(row.usuarios_afectados_count ?? 1),
    muestras_recientes: safeParseJsonArray<ErrorReportSample>(
      typeof row.muestras_recientes_json === 'string' ? row.muestras_recientes_json : null
    ),
    nota_resolucion: row.nota_resolucion ? String(row.nota_resolucion) : null,
    primera_ocurrencia_utc: String(row.primera_ocurrencia_utc),
    ultima_ocurrencia_utc: String(row.ultima_ocurrencia_utc),
    actualizado_en_utc: String(row.actualizado_en_utc),
  };
}

function severityRank(sev: ErrorSeverity): number {
  switch (sev) {
    case 'critica':
      return 4;
    case 'alta':
      return 3;
    case 'media':
      return 2;
    case 'baja':
      return 1;
  }
}

function dispatchAdminNotifications(params: {
  report: ErrorReportRecord;
  tipoAviso: 'nuevo_reporte' | 'reapertura' | 'umbral_repeticion';
  nowUtc: string;
}): void {
  const admins = db
    .prepare(
      `SELECT id_usuario, nombre, email
       FROM usuario
       WHERE id_rol = 1`
    )
    .all() as Array<{ id_usuario: number; nombre: string; email: string }>;

  if (admins.length === 0) return;

  const actorInfo =
    params.report.origen === 'usuario'
      ? `Reportado por ${params.report.ultimo_reportante_nombre || 'usuario'} (${params.report.ultimo_reportante_rol || 'Sin sesión'})`
      : 'Detectado automáticamente por el sistema';

  const screenInfo = params.report.pantalla ? ` en "${params.report.pantalla}"` : '';
  const baseMsg = params.report.descripcion_usuario || params.report.mensaje_error;
  const resumen = `${baseMsg.slice(0, 180)} — ${actorInfo}${screenInfo} (Gravedad: ${params.report.gravedad.toUpperCase()})`;

  const notifTitulo =
    params.tipoAviso === 'reapertura'
      ? `Reapareció: ${params.report.titulo}`
      : params.tipoAviso === 'umbral_repeticion'
        ? `Repetición (${params.report.ocurrencias_count}x): ${params.report.titulo}`
        : params.report.titulo;

  const insertNotif = db.prepare(
    `INSERT INTO admin_error_notification
       (id_reporte, id_admin_usuario, tipo_aviso, titulo, resumen, gravedad, leida, creada_en_utc)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
  );

  for (const admin of admins) {
    insertNotif.run(
      params.report.id_reporte,
      admin.id_usuario,
      params.tipoAviso,
      notifTitulo.slice(0, 140),
      resumen.slice(0, 320),
      params.report.gravedad,
      params.nowUtc
    );

    // Envío asíncrono no bloqueante (Resend si hay RESEND_API_KEY o buzón dev)
    void sendAdminErrorNotificationEmail({
      to: admin.email,
      adminNombre: admin.nombre,
      reportId: params.report.id_reporte,
      tipoAviso: params.tipoAviso,
      titulo: params.report.titulo,
      resumen: baseMsg.slice(0, 260),
      gravedad: params.report.gravedad,
      origen: params.report.origen,
      reportante: params.report.ultimo_reportante_nombre || 'Sistema',
      pantalla: params.report.pantalla || 'General',
      ocurridoEnUtc: params.nowUtc,
      ocurrenciasCount: params.report.ocurrencias_count,
    }).catch(() => {});
  }
}

export function recordErrorReport(input: RecordErrorReportInput): RecordErrorReportResult {
  const nowUtc = new Date().toISOString();
  const origen: ErrorOrigin = input.origen === 'usuario' ? 'usuario' : 'sistema';
  const tipoError = sanitizeErrorString(input.tipoError || (origen === 'usuario' ? 'reporte_usuario' : 'runtime_js'), 60) || 'general';

  const cleanDescUsuario = input.descripcionUsuario
    ? sanitizeErrorString(input.descripcionUsuario, 1200)
    : null;
  const cleanMensaje =
    sanitizeErrorString(input.mensajeError, 900) ||
    cleanDescUsuario ||
    'Error inesperado en la aplicación';
  const cleanPantalla = input.pantalla ? sanitizeErrorString(input.pantalla, 120) : null;
  const cleanAccion = input.accionEnCurso ? sanitizeErrorString(input.accionEnCurso, 140) : null;
  const cleanContext = sanitizeTechnicalContext(input.contextoTecnico);

  const statusCode =
    cleanContext && typeof cleanContext.status_code === 'number' ? cleanContext.status_code : null;
  const endpoint =
    cleanContext && typeof cleanContext.endpoint === 'string' ? cleanContext.endpoint : null;

  const gravedad = estimateSeverity({
    origen,
    tipoError,
    requestedSeverity: input.gravedad,
    statusCode,
    mensaje: cleanMensaje,
  });

  const cleanTitulo =
    sanitizeErrorString(input.titulo || '', 120) ||
    (origen === 'usuario'
      ? `Reporte de usuario${cleanPantalla ? ` en ${cleanPantalla}` : ''}`
      : `${tipoError.replace(/_/g, ' ')}: ${cleanMensaje.slice(0, 75)}`);

  const fingerprint = buildErrorFingerprint({
    origen,
    tipoError,
    mensaje: origen === 'usuario' && cleanDescUsuario ? cleanDescUsuario : cleanMensaje,
    pantalla: cleanPantalla,
    endpoint,
  });

  const actorHash = pseudonymizeReporterHash(input.user, input.clientIp);
  const actorLabel = formatSafeReporterLabel(input.user, origen);
  const actorRole = input.user?.nombre_rol ?? (origen === 'usuario' ? 'Visitante' : 'Sistema');
  const sample: ErrorReportSample = {
    occurred_at_utc: nowUtc,
    actor_label: actorLabel,
    actor_role: actorRole,
    pantalla: cleanPantalla,
    accion_en_curso: cleanAccion,
    descripcion_usuario: cleanDescUsuario,
  };

  let reportId = 0;
  let grouped = false;
  let tipoAviso: 'nuevo_reporte' | 'reapertura' | 'umbral_repeticion' | null = null;

  db.exec('BEGIN IMMEDIATE TRANSACTION;');
  try {
    const existing = db
      .prepare('SELECT * FROM error_report WHERE fingerprint = ?')
      .get(fingerprint) as Record<string, unknown> | undefined;

    if (!existing) {
      const insertRes = db
        .prepare(
          `INSERT INTO error_report (
             fingerprint, origen, tipo_error, gravedad, estado, titulo, mensaje_error,
             descripcion_usuario, pantalla, accion_en_curso, contexto_tecnico_json,
             ultimo_reportante_nombre, ultimo_reportante_rol, ultimo_id_usuario,
             ocurrencias_count, usuarios_afectados_count, usuarios_afectados_hashes_json,
             muestras_recientes_json, nota_resolucion, primera_ocurrencia_utc,
             ultima_ocurrencia_utc, actualizado_en_utc
           ) VALUES (?, ?, ?, ?, 'nuevo', ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?, NULL, ?, ?, ?)`
        )
        .run(
          fingerprint,
          origen,
          tipoError,
          gravedad,
          cleanTitulo,
          cleanMensaje,
          cleanDescUsuario,
          cleanPantalla,
          cleanAccion,
          cleanContext ? JSON.stringify(cleanContext) : null,
          actorLabel,
          actorRole,
          input.user?.id_usuario ?? null,
          JSON.stringify([actorHash]),
          JSON.stringify([sample]),
          nowUtc,
          nowUtc,
          nowUtc
        );
      reportId = Number(insertRes.lastInsertRowid);
      grouped = false;
      tipoAviso = 'nuevo_reporte';
    } else {
      reportId = Number(existing.id_reporte);
      grouped = true;
      const prevEstado = String(existing.estado) as ErrorStatus;
      const prevGravedad = String(existing.gravedad) as ErrorSeverity;
      const nextGravedad = severityRank(gravedad) > severityRank(prevGravedad) ? gravedad : prevGravedad;
      const nextEstado: ErrorStatus = prevEstado === 'resuelto' ? 'nuevo' : prevEstado;
      const nextCount = Number(existing.ocurrencias_count ?? 1) + 1;

      const hashes = safeParseJsonArray<string>(
        typeof existing.usuarios_afectados_hashes_json === 'string'
          ? existing.usuarios_afectados_hashes_json
          : '[]'
      );
      if (!hashes.includes(actorHash) && hashes.length < 500) {
        hashes.push(actorHash);
      }

      const samples = safeParseJsonArray<ErrorReportSample>(
        typeof existing.muestras_recientes_json === 'string'
          ? existing.muestras_recientes_json
          : '[]'
      );
      samples.unshift(sample);
      if (samples.length > 5) {
        samples.length = 5;
      }

      db.prepare(
        `UPDATE error_report
         SET gravedad = ?,
             estado = ?,
             descripcion_usuario = COALESCE(?, descripcion_usuario),
             pantalla = COALESCE(?, pantalla),
             accion_en_curso = COALESCE(?, accion_en_curso),
             contexto_tecnico_json = COALESCE(?, contexto_tecnico_json),
             ultimo_reportante_nombre = ?,
             ultimo_reportante_rol = ?,
             ultimo_id_usuario = COALESCE(?, ultimo_id_usuario),
             ocurrencias_count = ?,
             usuarios_afectados_count = ?,
             usuarios_afectados_hashes_json = ?,
             muestras_recientes_json = ?,
             ultima_ocurrencia_utc = ?,
             actualizado_en_utc = ?
         WHERE id_reporte = ?`
      ).run(
        nextGravedad,
        nextEstado,
        cleanDescUsuario,
        cleanPantalla,
        cleanAccion,
        cleanContext ? JSON.stringify(cleanContext) : null,
        actorLabel,
        actorRole,
        input.user?.id_usuario ?? null,
        nextCount,
        hashes.length,
        JSON.stringify(hashes),
        JSON.stringify(samples),
        nowUtc,
        nowUtc,
        reportId
      );

      if (prevEstado === 'resuelto') {
        tipoAviso = 'reapertura';
      } else if (ESCALATION_THRESHOLDS.has(nextCount)) {
        tipoAviso = 'umbral_repeticion';
      }
    }

    db.exec('COMMIT;');
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Ignorar
    }
    throw err;
  }

  const savedRow = db
    .prepare('SELECT * FROM error_report WHERE id_reporte = ?')
    .get(reportId) as Record<string, unknown>;
  const report = mapRowToRecord(savedRow);

  if (tipoAviso) {
    dispatchAdminNotifications({ report, tipoAviso, nowUtc });
  }

  return {
    report,
    grouped,
    notified: tipoAviso !== null,
    tipoAviso,
  };
}

export function listErrorReports(filters?: {
  estado?: string;
  gravedad?: string;
  origen?: string;
  desde?: string;
  hasta?: string;
  q?: string;
  limit?: number;
}): {
  reports: ErrorReportRecord[];
  summary: {
    total_grupos: number;
    nuevos: number;
    en_revision: number;
    resueltos: number;
    criticos_o_altos_abiertos: number;
    total_ocurrencias: number;
  };
} {
  const where: string[] = [];
  const params: Array<string | number> = [];

  if (filters?.estado && ['nuevo', 'en_revision', 'resuelto'].includes(filters.estado)) {
    where.push('estado = ?');
    params.push(filters.estado);
  }
  if (filters?.gravedad && ['baja', 'media', 'alta', 'critica'].includes(filters.gravedad)) {
    where.push('gravedad = ?');
    params.push(filters.gravedad);
  }
  if (filters?.origen && ['usuario', 'sistema'].includes(filters.origen)) {
    where.push('origen = ?');
    params.push(filters.origen);
  }
  if (filters?.desde && /^\d{4}-\d{2}-\d{2}$/.test(filters.desde)) {
    where.push('substr(ultima_ocurrencia_utc, 1, 10) >= ?');
    params.push(filters.desde);
  }
  if (filters?.hasta && /^\d{4}-\d{2}-\d{2}$/.test(filters.hasta)) {
    where.push('substr(ultima_ocurrencia_utc, 1, 10) <= ?');
    params.push(filters.hasta);
  }
  if (filters?.q && filters.q.trim()) {
    const like = `%${filters.q.trim().slice(0, 100)}%`;
    where.push('(titulo LIKE ? OR mensaje_error LIKE ? OR COALESCE(descripcion_usuario, \'\') LIKE ? OR COALESCE(pantalla, \'\') LIKE ?)');
    params.push(like, like, like, like);
  }

  const limit = Math.min(Math.max(Number(filters?.limit) || 100, 1), 250);
  const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  const rows = db
    .prepare(
      `SELECT *
       FROM error_report
       ${whereClause}
       ORDER BY
         CASE estado WHEN 'nuevo' THEN 0 WHEN 'en_revision' THEN 1 ELSE 2 END ASC,
         ultima_ocurrencia_utc DESC,
         id_reporte DESC
       LIMIT ?`
    )
    .all(...params, limit) as Array<Record<string, unknown>>;

  const stats = db
    .prepare(
      `SELECT
         COUNT(*) as total_grupos,
         COALESCE(SUM(CASE WHEN estado = 'nuevo' THEN 1 ELSE 0 END), 0) as nuevos,
         COALESCE(SUM(CASE WHEN estado = 'en_revision' THEN 1 ELSE 0 END), 0) as en_revision,
         COALESCE(SUM(CASE WHEN estado = 'resuelto' THEN 1 ELSE 0 END), 0) as resueltos,
         COALESCE(SUM(CASE WHEN estado != 'resuelto' AND gravedad IN ('critica', 'alta') THEN 1 ELSE 0 END), 0) as criticos_o_altos_abiertos,
         COALESCE(SUM(ocurrencias_count), 0) as total_ocurrencias
       FROM error_report`
    )
    .get() as Record<string, number>;

  return {
    reports: rows.map(mapRowToRecord),
    summary: {
      total_grupos: Number(stats?.total_grupos ?? 0),
      nuevos: Number(stats?.nuevos ?? 0),
      en_revision: Number(stats?.en_revision ?? 0),
      resueltos: Number(stats?.resueltos ?? 0),
      criticos_o_altos_abiertos: Number(stats?.criticos_o_altos_abiertos ?? 0),
      total_ocurrencias: Number(stats?.total_ocurrencias ?? 0),
    },
  };
}

export function updateErrorReportStatus(params: {
  idReporte: number;
  estado: ErrorStatus;
  notaResolucion?: string | null;
}): { ok: true; report: ErrorReportRecord } | { ok: false; status: number; error: string } {
  if (!['nuevo', 'en_revision', 'resuelto'].includes(params.estado)) {
    return { ok: false, status: 400, error: 'Estado inválido. Usa nuevo, en_revision o resuelto.' };
  }

  const existing = db
    .prepare('SELECT id_reporte FROM error_report WHERE id_reporte = ?')
    .get(params.idReporte) as { id_reporte: number } | undefined;

  if (!existing) {
    return { ok: false, status: 404, error: 'Reporte de error no encontrado.' };
  }

  const nowUtc = new Date().toISOString();
  const cleanNote =
    typeof params.notaResolucion === 'string'
      ? sanitizeErrorString(params.notaResolucion, 400) || null
      : null;

  db.prepare(
    `UPDATE error_report
     SET estado = ?,
         nota_resolucion = COALESCE(?, nota_resolucion),
         actualizado_en_utc = ?
     WHERE id_reporte = ?`
  ).run(params.estado, cleanNote, nowUtc, params.idReporte);

  // Si pasa a resuelto o en revisión, marcar notificaciones asociadas como leídas opcionalmente?
  // Mejor mantener el estado de lectura independiente para no ocultar avisos no vistos por otros admins.

  const updated = db
    .prepare('SELECT * FROM error_report WHERE id_reporte = ?')
    .get(params.idReporte) as Record<string, unknown>;

  return { ok: true, report: mapRowToRecord(updated) };
}

export function listAdminNotifications(adminUserId: number, limit = 25): {
  notifications: AdminErrorNotificationItem[];
  unread_count: number;
} {
  const safeLimit = Math.min(Math.max(limit, 1), 100);
  const rows = db
    .prepare(
      `SELECT id_notificacion, id_reporte, tipo_aviso, titulo, resumen, gravedad, leida, creada_en_utc, leida_en_utc
       FROM admin_error_notification
       WHERE id_admin_usuario = ?
       ORDER BY leida ASC, id_notificacion DESC
       LIMIT ?`
    )
    .all(adminUserId, safeLimit) as Array<Record<string, unknown>>;

  const unread = db
    .prepare(
      `SELECT COUNT(*) as total
       FROM admin_error_notification
       WHERE id_admin_usuario = ? AND leida = 0`
    )
    .get(adminUserId) as { total: number };

  return {
    notifications: rows.map((r) => ({
      id_notificacion: Number(r.id_notificacion),
      id_reporte: Number(r.id_reporte),
      tipo_aviso: r.tipo_aviso as 'nuevo_reporte' | 'reapertura' | 'umbral_repeticion',
      titulo: String(r.titulo),
      resumen: String(r.resumen),
      gravedad: r.gravedad as ErrorSeverity,
      leida: Number(r.leida) === 1,
      creada_en_utc: String(r.creada_en_utc),
      leida_en_utc: r.leida_en_utc ? String(r.leida_en_utc) : null,
    })),
    unread_count: Number(unread?.total ?? 0),
  };
}

export function markAdminNotificationsRead(params: {
  adminUserId: number;
  notificationId?: number | null;
}): { updated: number } {
  const nowUtc = new Date().toISOString();
  if (params.notificationId && Number.isInteger(params.notificationId) && params.notificationId > 0) {
    const res = db
      .prepare(
        `UPDATE admin_error_notification
         SET leida = 1, leida_en_utc = ?
         WHERE id_notificacion = ? AND id_admin_usuario = ? AND leida = 0`
      )
      .run(nowUtc, params.notificationId, params.adminUserId);
    return { updated: Number(res.changes ?? 0) };
  }

  const res = db
    .prepare(
      `UPDATE admin_error_notification
       SET leida = 1, leida_en_utc = ?
       WHERE id_admin_usuario = ? AND leida = 0`
    )
    .run(nowUtc, params.adminUserId);
  return { updated: Number(res.changes ?? 0) };
}

// Limitador simple en memoria para evitar abuso en POST /api/error-reports (máx. 30 por minuto por IP)
const ipRateBuckets = new Map<string, { count: number; resetAtMs: number }>();

export function allowErrorReportFromIp(ip: string): boolean {
  const now = Date.now();
  const key = ip || 'unknown';
  const current = ipRateBuckets.get(key);
  if (!current || current.resetAtMs <= now) {
    ipRateBuckets.set(key, { count: 1, resetAtMs: now + 60_000 });
    return true;
  }
  if (current.count >= 30) {
    return false;
  }
  current.count += 1;
  return true;
}

export function resetErrorReportRateLimitForTest(): void {
  ipRateBuckets.clear();
}
