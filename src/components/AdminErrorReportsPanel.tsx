import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  RefreshCw,
  Search,
  ShieldAlert,
  User,
  Wrench,
} from 'lucide-react';
import { apiFetch } from '../lib/api';

type ErrorOrigin = 'usuario' | 'sistema';
type ErrorSeverity = 'baja' | 'media' | 'alta' | 'critica';
type ErrorStatus = 'nuevo' | 'en_revision' | 'resuelto';

interface ErrorReportSample {
  occurred_at_utc: string;
  actor_label: string;
  actor_role: string;
  pantalla: string | null;
  accion_en_curso: string | null;
  descripcion_usuario: string | null;
}

interface ErrorReportItem {
  id_reporte: number;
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
}

interface ErrorSummary {
  total_grupos: number;
  nuevos: number;
  en_revision: number;
  resueltos: number;
  criticos_o_altos_abiertos: number;
  total_ocurrencias: number;
}

interface AdminNotificationItem {
  id_notificacion: number;
  id_reporte: number;
  tipo_aviso: 'nuevo_reporte' | 'reapertura' | 'umbral_repeticion';
  titulo: string;
  resumen: string;
  gravedad: ErrorSeverity;
  leida: boolean;
  creada_en_utc: string;
}

interface AdminErrorReportsPanelProps {
  onNotificationsChanged?: () => void;
}

function formatLocalDateTime(isoUtc: string): string {
  const date = new Date(isoUtc);
  if (Number.isNaN(date.getTime())) return isoUtc;
  return date.toLocaleString('es-CO', {
    dateStyle: 'short',
    timeStyle: 'short',
  });
}

function getSeverityBadge(grav: ErrorSeverity): { label: string; cls: string } {
  switch (grav) {
    case 'critica':
      return { label: 'Crítica', cls: 'bg-rose-100 text-rose-800 border-rose-300' };
    case 'alta':
      return { label: 'Alta', cls: 'bg-amber-100 text-amber-900 border-amber-300' };
    case 'media':
      return { label: 'Media', cls: 'bg-indigo-100 text-indigo-800 border-indigo-200' };
    case 'baja':
      return { label: 'Baja', cls: 'bg-slate-100 text-slate-700 border-slate-300' };
  }
}

function getStatusBadge(status: ErrorStatus): { label: string; cls: string } {
  switch (status) {
    case 'nuevo':
      return { label: 'Nuevo', cls: 'bg-rose-50 text-[#ba1a1a] border-rose-200' };
    case 'en_revision':
      return { label: 'En revisión', cls: 'bg-amber-50 text-amber-800 border-amber-200' };
    case 'resuelto':
      return { label: 'Resuelto', cls: 'bg-emerald-50 text-[#047857] border-emerald-200' };
  }
}

export const AdminErrorReportsPanel: React.FC<AdminErrorReportsPanelProps> = ({
  onNotificationsChanged,
}) => {
  const [reports, setReports] = useState<ErrorReportItem[]>([]);
  const [summary, setSummary] = useState<ErrorSummary | null>(null);
  const [notifications, setNotifications] = useState<AdminNotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);

  const [estadoFilter, setEstadoFilter] = useState<string>('all');
  const [gravedadFilter, setGravedadFilter] = useState<string>('all');
  const [origenFilter, setOrigenFilter] = useState<string>('all');
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [noteDrafts, setNoteDrafts] = useState<Record<number, string>>({});
  const [updatingId, setUpdatingId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);

    const qs = new URLSearchParams();
    if (estadoFilter !== 'all') qs.set('estado', estadoFilter);
    if (gravedadFilter !== 'all') qs.set('gravedad', gravedadFilter);
    if (origenFilter !== 'all') qs.set('origen', origenFilter);
    if (desde) qs.set('desde', desde);
    if (hasta) qs.set('hasta', hasta);
    if (searchQuery.trim()) qs.set('q', searchQuery.trim());

    try {
      const [reportsRes, notifRes] = await Promise.all([
        apiFetch(`/api/admin/error-reports?${qs.toString()}`),
        apiFetch('/api/admin/error-notifications?limit=10'),
      ]);

      const reportsJson = await reportsRes.json();
      if (!reportsRes.ok) {
        throw new Error(reportsJson.error || 'No se pudieron cargar los reportes de error.');
      }

      setReports(Array.isArray(reportsJson.reports) ? reportsJson.reports : []);
      setSummary(reportsJson.summary || null);

      if (notifRes.ok) {
        const notifJson = await notifRes.json();
        setNotifications(Array.isArray(notifJson.notifications) ? notifJson.notifications : []);
        setUnreadCount(Number(notifJson.unread_count ?? 0));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando los reportes.');
    } finally {
      setLoading(false);
    }
  }, [estadoFilter, gravedadFilter, origenFilter, desde, hasta, searchQuery]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function handleStatusChange(idReporte: number, nextStatus: ErrorStatus) {
    setUpdatingId(idReporte);
    setError(null);
    try {
      const note = noteDrafts[idReporte];
      const res = await apiFetch(`/api/admin/error-reports/${idReporte}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          estado: nextStatus,
          ...(note && note.trim() ? { nota_resolucion: note.trim() } : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || 'No se pudo actualizar el estado.');
      }
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error actualizando el estado.');
    } finally {
      setUpdatingId(null);
    }
  }

  async function handleMarkAllRead() {
    const res = await apiFetch('/api/admin/error-notifications/read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    if (res.ok) {
      await loadData();
      onNotificationsChanged?.();
    }
  }

  return (
    <div className="space-y-6">
      {/* KPIs resumen */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-4 card-elevation">
          <p className="text-xs font-medium text-[#444653]">Nuevos sin revisar</p>
          <p className="mt-1 font-display text-2xl font-bold text-[#ba1a1a] tabular-nums">
            {summary?.nuevos ?? 0}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-4 card-elevation">
          <p className="text-xs font-medium text-[#444653]">En revisión</p>
          <p className="mt-1 font-display text-2xl font-bold text-amber-700 tabular-nums">
            {summary?.en_revision ?? 0}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-4 card-elevation">
          <p className="text-xs font-medium text-[#444653]">Resueltos</p>
          <p className="mt-1 font-display text-2xl font-bold text-[#047857] tabular-nums">
            {summary?.resueltos ?? 0}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-4 card-elevation">
          <p className="text-xs font-medium text-[#444653]">Altos / Críticos abiertos</p>
          <p className="mt-1 font-display text-2xl font-bold text-[#1e40af] tabular-nums">
            {summary?.criticos_o_altos_abiertos ?? 0}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-4 card-elevation col-span-2 lg:col-span-1">
          <p className="text-xs font-medium text-[#444653]">Ocurrencias totales</p>
          <p className="mt-1 font-display text-2xl font-bold text-[#191c1e] tabular-nums">
            {summary?.total_ocurrencias ?? 0}
          </p>
        </div>
      </div>

      {/* Avisos recientes para administradores */}
      {notifications.length > 0 && (
        <section className="bg-white border border-slate-200 rounded-2xl p-5 card-elevation space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 text-[#4f46e5]" />
              <h2 className="font-display text-base font-bold text-[#191c1e]">
                Avisos recientes del sistema
              </h2>
              {unreadCount > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-rose-100 text-[#ba1a1a] text-[11px] font-bold tabular-nums">
                  {unreadCount} sin leer
                </span>
              )}
            </div>
            {unreadCount > 0 && (
              <button
                type="button"
                onClick={() => void handleMarkAllRead()}
                className="text-xs font-semibold text-[#4f46e5] hover:underline"
              >
                Marcar todos como leídos
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {notifications.slice(0, 4).map((n) => {
              const sev = getSeverityBadge(n.gravedad);
              return (
                <div
                  key={n.id_notificacion}
                  className={`rounded-xl border p-3 text-xs space-y-1 ${
                    n.leida
                      ? 'border-slate-200 bg-slate-50/50 text-[#444653]'
                      : 'border-indigo-200 bg-[#eef2ff]/45 text-[#191c1e]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className={`px-1.5 py-0.5 rounded border text-[10px] font-bold ${sev.cls}`}>
                      {sev.label}
                    </span>
                    <span className="text-[11px] text-[#444653] font-mono-num">
                      {formatLocalDateTime(n.creada_en_utc)}
                    </span>
                  </div>
                  <p className="font-semibold truncate">{n.titulo}</p>
                  <p className="text-[11px] text-[#444653] line-clamp-2">{n.resumen}</p>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Filtros */}
      <section className="bg-white border border-slate-200 rounded-2xl p-5 card-elevation space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-lg font-bold text-[#191c1e]">
            Bandeja de Errores y Reportes de Usuarios
          </h2>
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-[#444653] hover:text-[#191c1e] hover:bg-slate-50 transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Actualizar</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
          <div className="relative lg:col-span-2">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar por pantalla, descripción o error..."
              className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 text-xs text-[#191c1e] focus:border-[#4f46e5] focus:outline-none"
            />
          </div>

          <select
            aria-label="Filtrar por estado"
            value={estadoFilter}
            onChange={(e) => setEstadoFilter(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-xs text-[#191c1e]"
          >
            <option value="all">Todos los estados</option>
            <option value="nuevo">Nuevos</option>
            <option value="en_revision">En revisión</option>
            <option value="resuelto">Resueltos</option>
          </select>

          <select
            aria-label="Filtrar por gravedad"
            value={gravedadFilter}
            onChange={(e) => setGravedadFilter(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-xs text-[#191c1e]"
          >
            <option value="all">Todas las gravedades</option>
            <option value="critica">Crítica</option>
            <option value="alta">Alta</option>
            <option value="media">Media</option>
            <option value="baja">Baja</option>
          </select>

          <select
            aria-label="Filtrar por origen"
            value={origenFilter}
            onChange={(e) => setOrigenFilter(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-xs text-[#191c1e]"
          >
            <option value="all">Usuario y Sistema</option>
            <option value="usuario">Solo reportes de usuario</option>
            <option value="sistema">Solo errores automáticos</option>
          </select>

          <div className="grid grid-cols-2 gap-1.5">
            <input
              type="date"
              aria-label="Desde fecha"
              value={desde}
              onChange={(e) => setDesde(e.target.value)}
              className="rounded-lg border border-slate-300 px-2 py-2 text-[11px] text-[#191c1e]"
            />
            <input
              type="date"
              aria-label="Hasta fecha"
              value={hasta}
              onChange={(e) => setHasta(e.target.value)}
              className="rounded-lg border border-slate-300 px-2 py-2 text-[11px] text-[#191c1e]"
            />
          </div>
        </div>

        {error && (
          <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-[#ba1a1a]">
            {error}
          </div>
        )}

        {loading && reports.length === 0 ? (
          <p className="py-8 text-center text-xs text-[#444653]">Cargando reportes...</p>
        ) : reports.length === 0 ? (
          <div className="py-10 text-center space-y-2 border border-dashed border-slate-200 rounded-xl">
            <CheckCircle2 className="w-7 h-7 text-[#10b981] mx-auto" />
            <p className="text-sm font-semibold text-[#191c1e]">
              No hay errores que coincidan con estos filtros
            </p>
            <p className="text-xs text-[#444653]">
              Cuando un usuario envíe un reporte o el sistema detecte un fallo, aparecerá aquí agrupado.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {reports.map((rep) => {
              const sev = getSeverityBadge(rep.gravedad);
              const st = getStatusBadge(rep.estado);
              const isExpanded = expandedId === rep.id_reporte;

              return (
                <article
                  key={rep.id_reporte}
                  className="border border-slate-200 rounded-xl p-4 space-y-3 hover:border-slate-300 transition"
                >
                  <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
                    <div className="space-y-1.5 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono-num text-[11px] font-bold text-[#444653]">
                          #{rep.id_reporte}
                        </span>
                        <span className={`px-2 py-0.5 rounded-md border text-[11px] font-bold ${st.cls}`}>
                          {st.label}
                        </span>
                        <span className={`px-2 py-0.5 rounded-md border text-[11px] font-bold ${sev.cls}`}>
                          {sev.label}
                        </span>
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-[11px] font-semibold text-[#444653]">
                          {rep.origen === 'usuario' ? (
                            <>
                              <User className="w-3 h-3 text-[#4f46e5]" />
                              <span>Reporte de usuario</span>
                            </>
                          ) : (
                            <>
                              <ShieldAlert className="w-3 h-3 text-amber-700" />
                              <span>Automático ({rep.tipo_error})</span>
                            </>
                          )}
                        </span>
                        {rep.ocurrencias_count > 1 && (
                          <span className="px-2 py-0.5 rounded-md bg-[#eef2ff] text-[#1e40af] text-[11px] font-bold tabular-nums">
                            {rep.ocurrencias_count} ocurrencias · {rep.usuarios_afectados_count}{' '}
                            {rep.usuarios_afectados_count === 1 ? 'usuario' : 'usuarios'}
                          </span>
                        )}
                      </div>

                      <h3 className="font-display text-base font-bold text-[#191c1e]">
                        {rep.titulo}
                      </h3>

                      <p className="text-xs text-[#191c1e] bg-[#f7f9fb] border border-slate-200/80 rounded-lg px-3 py-2 leading-relaxed">
                        {rep.descripcion_usuario || rep.mensaje_error}
                      </p>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[#444653]">
                        <span>
                          <strong>Reportante:</strong> {rep.ultimo_reportante_nombre || 'Sistema'}{' '}
                          {rep.ultimo_reportante_rol ? `(${rep.ultimo_reportante_rol})` : ''}
                        </span>
                        {rep.pantalla && (
                          <span>
                            <strong>Pantalla:</strong> {rep.pantalla}
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          <span>Última vez: {formatLocalDateTime(rep.ultima_ocurrencia_utc)}</span>
                        </span>
                      </div>
                    </div>

                    {/* Acciones de estado */}
                    <div className="flex flex-wrap lg:flex-col items-stretch gap-2 shrink-0">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={updatingId === rep.id_reporte || rep.estado === 'nuevo'}
                          onClick={() => void handleStatusChange(rep.id_reporte, 'nuevo')}
                          className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition ${
                            rep.estado === 'nuevo'
                              ? 'bg-[#ba1a1a] text-white border-[#ba1a1a]'
                              : 'bg-white border-slate-200 text-[#444653] hover:border-slate-300'
                          }`}
                        >
                          Nuevo
                        </button>
                        <button
                          type="button"
                          disabled={updatingId === rep.id_reporte || rep.estado === 'en_revision'}
                          onClick={() => void handleStatusChange(rep.id_reporte, 'en_revision')}
                          className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition ${
                            rep.estado === 'en_revision'
                              ? 'bg-amber-600 text-white border-amber-600'
                              : 'bg-white border-slate-200 text-[#444653] hover:border-slate-300'
                          }`}
                        >
                          En revisión
                        </button>
                        <button
                          type="button"
                          disabled={updatingId === rep.id_reporte || rep.estado === 'resuelto'}
                          onClick={() => void handleStatusChange(rep.id_reporte, 'resuelto')}
                          className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition ${
                            rep.estado === 'resuelto'
                              ? 'bg-[#047857] text-white border-[#047857]'
                              : 'bg-white border-slate-200 text-[#444653] hover:border-slate-300'
                          }`}
                        >
                          Resuelto
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => setExpandedId(isExpanded ? null : rep.id_reporte)}
                        className="inline-flex items-center justify-center gap-1 text-[11px] font-semibold text-[#4f46e5] hover:underline py-1"
                      >
                        <Wrench className="w-3 h-3" />
                        <span>{isExpanded ? 'Ocultar contexto' : 'Ver detalle técnico'}</span>
                        {isExpanded ? (
                          <ChevronUp className="w-3 h-3" />
                        ) : (
                          <ChevronDown className="w-3 h-3" />
                        )}
                      </button>
                    </div>
                  </div>

                  {rep.nota_resolucion && !isExpanded && (
                    <p className="text-[11px] text-[#047857] bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-1.5">
                      <strong>Nota de seguimiento:</strong> {rep.nota_resolucion}
                    </p>
                  )}

                  {isExpanded && (
                    <div className="pt-3 border-t border-slate-200 space-y-3 text-xs">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div className="bg-[#f7f9fb] rounded-xl p-3 border border-slate-200 space-y-1.5">
                          <p className="font-semibold text-[#191c1e]">Contexto técnico sanitizado</p>
                          {rep.contexto_tecnico ? (
                            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
                              {Object.entries(rep.contexto_tecnico).map(([k, v]) => (
                                <React.Fragment key={k}>
                                  <dt className="text-[#444653] font-medium truncate">{k}</dt>
                                  <dd className="text-[#191c1e] font-mono-num truncate">
                                    {typeof v === 'object' ? JSON.stringify(v) : String(v)}
                                  </dd>
                                </React.Fragment>
                              ))}
                            </dl>
                          ) : (
                            <p className="text-[11px] text-[#444653]">Sin metadatos adicionales.</p>
                          )}
                          <p className="text-[11px] text-[#444653] pt-1">
                            Primera ocurrencia: {formatLocalDateTime(rep.primera_ocurrencia_utc)}
                          </p>
                        </div>

                        <div className="bg-[#f7f9fb] rounded-xl p-3 border border-slate-200 space-y-2">
                          <p className="font-semibold text-[#191c1e]">Nota de revisión / resolución</p>
                          <div className="flex gap-2">
                            <input
                              type="text"
                              value={noteDrafts[rep.id_reporte] ?? rep.nota_resolucion ?? ''}
                              onChange={(e) =>
                                setNoteDrafts((prev) => ({
                                  ...prev,
                                  [rep.id_reporte]: e.target.value,
                                }))
                              }
                              placeholder="Ej: Corregido el enlace en el video 4..."
                              className="flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                            />
                            <button
                              type="button"
                              disabled={updatingId === rep.id_reporte}
                              onClick={() => void handleStatusChange(rep.id_reporte, rep.estado)}
                              className="px-3 py-1.5 rounded-lg bg-[#1e40af] text-white text-[11px] font-semibold"
                            >
                              Guardar nota
                            </button>
                          </div>
                          {rep.muestras_recientes.length > 0 && (
                            <div className="space-y-1 pt-1">
                              <p className="text-[11px] font-semibold text-[#444653]">
                                Últimas ocurrencias ({rep.muestras_recientes.length})
                              </p>
                              <ul className="space-y-1 text-[11px] text-[#444653]">
                                {rep.muestras_recientes.map((m, idx) => (
                                  <li key={idx} className="truncate">
                                    • {formatLocalDateTime(m.occurred_at_utc)} — {m.actor_label} (
                                    {m.actor_role}){m.pantalla ? ` en ${m.pantalla}` : ''}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
