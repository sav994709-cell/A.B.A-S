import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  LifeBuoy,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  APP_VERSION,
  collectSanitizedTechContext,
  getErrorReporterContext,
  submitUserErrorReport,
  type ClientErrorSeverity,
} from '../lib/errorReporter';

interface ErrorReportModalProps {
  open: boolean;
  onClose: () => void;
  prefillDescription?: string;
}

const IMPACT_OPTIONS: Array<{
  value: ClientErrorSeverity;
  label: string;
  helper: string;
}> = [
  {
    value: 'alta',
    label: 'No me deja continuar',
    helper: 'La pantalla se bloqueó o no puedo terminar mi actividad',
  },
  {
    value: 'media',
    label: 'Algo funciona o se ve raro',
    helper: 'Un botón no responde o la información aparece incompleta',
  },
  {
    value: 'baja',
    label: 'Detalle menor',
    helper: 'Puedo seguir usando la app, pero quiero avisar',
  },
];

export const ErrorReportModal: React.FC<ErrorReportModalProps> = ({
  open,
  onClose,
  prefillDescription = '',
}) => {
  const [descripcion, setDescripcion] = useState(prefillDescription);
  const [gravedad, setGravedad] = useState<ClientErrorSeverity>('media');
  const [showContext, setShowContext] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentReportId, setSentReportId] = useState<number | null>(null);

  const runtimeCtx = getErrorReporterContext();
  const techPreview = collectSanitizedTechContext();

  useEffect(() => {
    if (open) {
      setError(null);
      setSentReportId(null);
      if (prefillDescription) {
        setDescripcion(prefillDescription);
      }
    }
  }, [open, prefillDescription]);

  if (!open) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    const res = await submitUserErrorReport({
      descripcion,
      gravedad,
      incluirUltimoError: true,
    });

    setSubmitting(false);
    if (!res.ok) {
      setError(res.error || 'No se pudo enviar tu reporte.');
      return;
    }

    setSentReportId(res.id_reporte ?? 1);
    setDescripcion('');
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="error-report-modal-title"
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4"
    >
      <div className="bg-white border border-slate-200 rounded-2xl max-w-lg w-full p-6 shadow-xl space-y-5 max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#eef2ff] text-[#1e40af] flex items-center justify-center shrink-0">
              <LifeBuoy className="w-5 h-5" />
            </div>
            <div>
              <h2
                id="error-report-modal-title"
                className="font-display text-xl font-bold text-[#191c1e]"
              >
                Reportar un problema
              </h2>
              <p className="text-xs text-[#444653] mt-0.5 leading-relaxed">
                Cuéntanos con tus palabras qué ocurrió. Se avisará de inmediato al equipo
                administrador.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar ventana de reporte"
            className="p-1.5 rounded-lg text-[#444653] hover:bg-slate-100 transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {sentReportId !== null ? (
          <div className="space-y-4 py-2">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-[#047857] shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="text-sm font-semibold text-[#065f46]">
                  ¡Gracias por avisarnos! Reporte #{sentReportId} recibido
                </p>
                <p className="text-xs text-[#047857] leading-relaxed">
                  Los administradores ya recibieron una notificación con el resumen del problema para
                  revisarlo cuanto antes.
                </p>
              </div>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg bg-[#4f46e5] hover:bg-[#4338ca] text-white text-xs font-semibold transition"
              >
                Volver a la plataforma
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <span className="block text-xs font-semibold text-[#191c1e]">
                ¿Qué tanto te afecta este problema?
              </span>
              <div className="grid grid-cols-1 gap-2">
                {IMPACT_OPTIONS.map((opt) => {
                  const selected = gravedad === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setGravedad(opt.value)}
                      className={`text-left px-3.5 py-2.5 rounded-xl border transition ${
                        selected
                          ? 'border-[#4f46e5] bg-[#eef2ff]/70 ring-1 ring-[#4f46e5]'
                          : 'border-slate-200 hover:border-slate-300 bg-white'
                      }`}
                    >
                      <p className="text-xs font-semibold text-[#191c1e]">{opt.label}</p>
                      <p className="text-[11px] text-[#444653] mt-0.5">{opt.helper}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label
                htmlFor="user-error-description"
                className="block text-xs font-semibold text-[#191c1e] mb-1.5"
              >
                ¿Qué estabas haciendo cuando ocurrió el problema?
              </label>
              <textarea
                id="user-error-description"
                rows={4}
                required
                minLength={5}
                maxLength={1200}
                value={descripcion}
                disabled={submitting}
                onChange={(e) => setDescripcion(e.target.value)}
                placeholder="Ejemplo: Estaba abriendo el video de Sumas Básicas y la pantalla se quedó cargando sin mostrar el botón..."
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-[#191c1e] focus:border-[#4f46e5] focus:outline-none focus:ring-2 focus:ring-[#4f46e5]/20"
              />
            </div>

            <div className="rounded-xl border border-slate-200 bg-[#f7f9fb] px-3.5 py-2.5">
              <button
                type="button"
                onClick={() => setShowContext((prev) => !prev)}
                className="w-full flex items-center justify-between gap-2 text-xs font-medium text-[#444653]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-[#10b981] shrink-0" />
                  <span>Contexto automático adjunto (sin contraseñas ni datos sensibles)</span>
                </span>
                {showContext ? (
                  <ChevronUp className="w-4 h-4 shrink-0" />
                ) : (
                  <ChevronDown className="w-4 h-4 shrink-0" />
                )}
              </button>

              {showContext && (
                <dl className="mt-2.5 pt-2.5 border-t border-slate-200 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px] text-[#444653]">
                  <div>
                    <dt className="font-semibold text-[#191c1e]">Pantalla actual</dt>
                    <dd>{runtimeCtx.pantalla}</dd>
                  </div>
                  <div>
                    <dt className="font-semibold text-[#191c1e]">Dispositivo / Navegador</dt>
                    <dd>
                      {String(techPreview.dispositivo)} · {String(techPreview.navegador)}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-semibold text-[#191c1e]">Hora</dt>
                    <dd>{String(techPreview.hora_local_cliente)}</dd>
                  </div>
                  <div>
                    <dt className="font-semibold text-[#191c1e]">Versión de la app</dt>
                    <dd>v{APP_VERSION}</dd>
                  </div>
                </dl>
              )}
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-[#ba1a1a] flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                disabled={submitting}
                className="px-3.5 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-[#444653] hover:bg-slate-50 transition"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={submitting || descripcion.trim().length < 5}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#4f46e5] hover:bg-[#4338ca] disabled:opacity-60 text-white text-xs font-semibold transition"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{submitting ? 'Enviando reporte...' : 'Enviar reporte'}</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

export const FloatingErrorReportWidget: React.FC = () => {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Reportar un problema en la aplicación"
        className="fixed bottom-5 right-5 z-40 print:hidden inline-flex items-center gap-2 px-3.5 py-2.5 rounded-full bg-white border border-slate-300 shadow-lg hover:border-[#4f46e5] hover:text-[#1e40af] text-xs font-semibold text-[#191c1e] transition"
      >
        <LifeBuoy className="w-4 h-4 text-[#4f46e5] shrink-0" />
        <span>Reportar problema</span>
      </button>
      <ErrorReportModal open={open} onClose={() => setOpen(false)} />
    </>
  );
};
