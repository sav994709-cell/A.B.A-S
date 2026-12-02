import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, CheckCheck } from 'lucide-react';
import { apiFetch } from '../lib/api';

interface NotificationSummary {
  id_notificacion: number;
  id_reporte: number;
  tipo_aviso: 'nuevo_reporte' | 'reapertura' | 'umbral_repeticion';
  titulo: string;
  resumen: string;
  gravedad: 'baja' | 'media' | 'alta' | 'critica';
  leida: boolean;
  creada_en_utc: string;
}

interface AdminNotificationBellProps {
  onOpenErrorPanel: () => void;
  refreshSignal?: number;
}

export const AdminNotificationBell: React.FC<AdminNotificationBellProps> = ({
  onOpenErrorPanel,
  refreshSignal = 0,
}) => {
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationSummary[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);

  const loadNotifications = useCallback(async () => {
    try {
      const res = await apiFetch('/api/admin/error-notifications?limit=8');
      if (!res.ok) return;
      const data = await res.json();
      setNotifications(Array.isArray(data.notifications) ? data.notifications : []);
      setUnreadCount(Number(data.unread_count ?? 0));
    } catch {
      // Silencioso
    }
  }, []);

  useEffect(() => {
    void loadNotifications();
    const id = window.setInterval(() => {
      void loadNotifications();
    }, 30_000);
    return () => window.clearInterval(id);
  }, [loadNotifications, refreshSignal]);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, []);

  async function markAllRead() {
    const res = await apiFetch('/api/admin/error-notifications/read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    if (res.ok) {
      await loadNotifications();
    }
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => {
          setOpen((prev) => !prev);
          if (!open) void loadNotifications();
        }}
        aria-label={`Notificaciones de errores (${unreadCount} sin leer)`}
        title="Avisos de errores y reportes"
        className="relative p-2 rounded-lg border border-slate-200 bg-white hover:border-[#4f46e5] text-[#444653] hover:text-[#1e40af] transition"
      >
        <Bell className="w-4 h-4" />
        {unreadCount > 0 && (
          <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#ba1a1a] text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 mt-2 w-80 sm:w-96 bg-white border border-slate-200 rounded-2xl shadow-xl z-50 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2 bg-[#f7f9fb]">
            <div>
              <p className="font-display text-sm font-bold text-[#191c1e]">
                Avisos de Errores
              </p>
              <p className="text-[11px] text-[#444653]">
                {unreadCount > 0
                  ? `${unreadCount} aviso(s) nuevo(s) sin leer`
                  : 'Todos los avisos revisados'}
              </p>
            </div>
            {unreadCount > 0 && (
              <button
                type="button"
                onClick={() => void markAllRead()}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#4f46e5] hover:underline"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                <span>Marcar leídos</span>
              </button>
            )}
          </div>

          <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
            {notifications.length === 0 ? (
              <p className="p-4 text-xs text-[#444653] text-center">
                No hay avisos de errores registrados todavía.
              </p>
            ) : (
              notifications.map((n) => (
                <button
                  key={n.id_notificacion}
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onOpenErrorPanel();
                  }}
                  className={`w-full text-left px-4 py-3 hover:bg-slate-50 transition space-y-1 ${
                    n.leida ? 'opacity-75' : 'bg-[#eef2ff]/35'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-bold uppercase text-[#ba1a1a]">
                      {n.gravedad}
                    </span>
                    <span className="text-[10px] text-[#444653] font-mono-num">
                      {new Date(n.creada_en_utc).toLocaleString('es-CO', {
                        dateStyle: 'short',
                        timeStyle: 'short',
                      })}
                    </span>
                  </div>
                  <p className="text-xs font-semibold text-[#191c1e] truncate">{n.titulo}</p>
                  <p className="text-[11px] text-[#444653] line-clamp-2">{n.resumen}</p>
                </button>
              ))
            )}
          </div>

          <div className="px-4 py-2.5 border-t border-slate-200 bg-[#f7f9fb]">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenErrorPanel();
              }}
              className="w-full py-1.5 rounded-lg bg-[#1e40af] hover:bg-[#1e3a8a] text-white text-xs font-semibold transition"
            >
              Abrir bandeja de errores
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
