import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  BarChart3,
  CheckCircle2,
  Eye,
  Pencil,
  Plus,
  Power,
  Trash2,
  Users,
} from 'lucide-react';
import { apiFetch } from '../lib/api';

type SurveyQuestionType = 'opcion_unica' | 'opcion_multiple' | 'escala' | 'texto_libre';

interface SurveySummary {
  id_encuesta_def: number;
  codigo: string;
  titulo: string;
  descripcion: string | null;
  activa: boolean;
  creada_en_utc: string;
  total_preguntas: number;
  total_envios: number;
}

interface DraftOption {
  localId: string;
  clave: string;
  etiqueta: string;
  claveTouched: boolean;
}

interface DraftQuestion {
  localId: string;
  clave: string;
  claveTouched: boolean;
  enunciado: string;
  tipo: SurveyQuestionType;
  obligatoria: boolean;
  escala_min: number;
  escala_max: number;
  opciones: DraftOption[];
}

interface ReportParticipant {
  id_envio: number;
  id_usuario: number;
  nombre_completo: string;
  email: string;
  nombre_rol: string;
  enviado_en_utc: string;
  respuestas: Array<{
    id_pregunta: number;
    clave: string;
    pregunta_enunciado: string;
    tipo: SurveyQuestionType;
    valor_mostrar: string;
  }>;
}

interface SurveyReportPayload {
  encuesta: {
    id_encuesta_def: number;
    codigo: string;
    titulo: string;
    descripcion: string | null;
    activa: boolean;
  };
  filtros: {
    desde: string | null;
    hasta: string | null;
    tipo: SurveyQuestionType | null;
  };
  resumen: {
    total_envios: number;
    participantes_unicos: number;
    primera_respuesta_utc: string | null;
    ultima_respuesta_utc: string | null;
    serie_diaria: Array<{ utc_date: string; envios: number }>;
  };
  preguntas: Array<Record<string, unknown>>;
  participantes: ReportParticipant[];
}

const QUESTION_TYPE_LABELS: Record<SurveyQuestionType, string> = {
  opcion_unica: 'Opción única',
  opcion_multiple: 'Opción múltiple',
  escala: 'Escala (1 a 5)',
  texto_libre: 'Texto libre',
};

function slugifyKey(raw: string, fallback: string): string {
  const cleaned = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  return cleaned || fallback;
}

function makeLocalId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function createEmptyQuestion(index: number): DraftQuestion {
  return {
    localId: makeLocalId(),
    clave: `pregunta_${index + 1}`,
    claveTouched: false,
    enunciado: '',
    tipo: 'escala',
    obligatoria: true,
    escala_min: 1,
    escala_max: 5,
    opciones: [
      { localId: makeLocalId(), clave: 'opcion_1', etiqueta: '', claveTouched: false },
      { localId: makeLocalId(), clave: 'opcion_2', etiqueta: '', claveTouched: false },
    ],
  };
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('es-CO', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export const AdminEncuestasPanel: React.FC = () => {
  const [mode, setMode] = useState<'list' | 'form' | 'report'>('list');
  const [surveys, setSurveys] = useState<SurveySummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  // Estado del constructor (Crear / Editar)
  const [editingSurveyId, setEditingSurveyId] = useState<number | null>(null);
  const [editingHasSubmissions, setEditingHasSubmissions] = useState(false);
  const [titulo, setTitulo] = useState('');
  const [codigo, setCodigo] = useState('');
  const [codigoTouched, setCodigoTouched] = useState(false);
  const [descripcion, setDescripcion] = useState('');
  const [activa, setActiva] = useState(true);
  const [preguntas, setPreguntas] = useState<DraftQuestion[]>([createEmptyQuestion(0)]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Estado del reporte de respuestas
  const [reportSurveyId, setReportSurveyId] = useState<number | null>(null);
  const [reportData, setReportData] = useState<SurveyReportPayload | null>(null);
  const [loadingReport, setLoadingReport] = useState(false);
  const [filterDesde, setFilterDesde] = useState('');
  const [filterHasta, setFilterHasta] = useState('');
  const [filterTipo, setFilterTipo] = useState<'' | SurveyQuestionType>('');

  const loadSurveys = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch('/api/encuestas-analiticas');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudieron cargar las encuestas.');
      setSurveys(Array.isArray(data.encuestas) ? data.encuestas : []);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Error cargando encuestas.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSurveys();
  }, [loadSurveys]);

  function openNewForm() {
    setEditingSurveyId(null);
    setEditingHasSubmissions(false);
    setTitulo('');
    setCodigo('');
    setCodigoTouched(false);
    setDescripcion('');
    setActiva(true);
    setPreguntas([createEmptyQuestion(0)]);
    setFormError(null);
    setFeedback(null);
    setMode('form');
  }

  async function openEditForm(surveySummary: SurveySummary) {
    setFeedback(null);
    setFormError(null);
    setBusyId(surveySummary.id_encuesta_def);
    try {
      const res = await apiFetch(`/api/encuestas-analiticas/${surveySummary.id_encuesta_def}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo cargar la encuesta.');
      const enc = data.encuesta as {
        id_encuesta_def: number;
        codigo: string;
        titulo: string;
        descripcion: string | null;
        activa: boolean;
        preguntas: Array<{
          clave: string;
          enunciado: string;
          tipo: SurveyQuestionType;
          obligatoria: boolean;
          escala_min: number | null;
          escala_max: number | null;
          opciones: Array<{ clave: string; etiqueta: string }>;
        }>;
      };
      setEditingSurveyId(enc.id_encuesta_def);
      setEditingHasSubmissions(surveySummary.total_envios > 0);
      setTitulo(enc.titulo);
      setCodigo(enc.codigo);
      setCodigoTouched(true);
      setDescripcion(enc.descripcion ?? '');
      setActiva(Boolean(enc.activa));
      setPreguntas(
        enc.preguntas.map((q) => ({
          localId: makeLocalId(),
          clave: q.clave,
          claveTouched: true,
          enunciado: q.enunciado,
          tipo: q.tipo,
          obligatoria: q.obligatoria,
          escala_min: q.escala_min ?? 1,
          escala_max: q.escala_max ?? 5,
          opciones:
            q.opciones && q.opciones.length > 0
              ? q.opciones.map((o) => ({
                  localId: makeLocalId(),
                  clave: o.clave,
                  etiqueta: o.etiqueta,
                  claveTouched: true,
                }))
              : [
                  { localId: makeLocalId(), clave: 'opcion_1', etiqueta: '', claveTouched: false },
                  { localId: makeLocalId(), clave: 'opcion_2', etiqueta: '', claveTouched: false },
                ],
        }))
      );
      setMode('form');
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Error cargando la encuesta para edición.',
      });
    } finally {
      setBusyId(null);
    }
  }

  const fetchReport = useCallback(
    async (idEncuesta: number, desde = '', hasta = '', tipo = '') => {
      setLoadingReport(true);
      setFeedback(null);
      try {
        const params = new URLSearchParams();
        if (desde) params.set('desde', desde);
        if (hasta) params.set('hasta', hasta);
        if (tipo) params.set('tipo', tipo);
        const qs = params.toString() ? `?${params.toString()}` : '';
        const res = await apiFetch(`/api/encuestas-analiticas/${idEncuesta}/reporte${qs}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'No se pudo cargar el reporte.');
        setReportData(data as SurveyReportPayload);
      } catch (err) {
        setFeedback({
          type: 'err',
          text: err instanceof Error ? err.message : 'Error consultando respuestas.',
        });
      } finally {
        setLoadingReport(false);
      }
    },
    []
  );

  function openReport(idEncuesta: number) {
    setReportSurveyId(idEncuesta);
    setFilterDesde('');
    setFilterHasta('');
    setFilterTipo('');
    setReportData(null);
    setMode('report');
    void fetchReport(idEncuesta);
  }

  async function handleToggleActive(s: SurveySummary) {
    setBusyId(s.id_encuesta_def);
    setFeedback(null);
    try {
      const res = await apiFetch(`/api/encuestas-analiticas/${s.id_encuesta_def}/estado`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ activa: !s.activa }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo actualizar el estado.');
      setFeedback({
        type: 'ok',
        text: !s.activa
          ? `Encuesta "${s.titulo}" activada y visible para los usuarios.`
          : `Encuesta "${s.titulo}" desactivada.`,
      });
      await loadSurveys();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Error cambiando estado de la encuesta.',
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(s: SurveySummary) {
    setBusyId(s.id_encuesta_def);
    setFeedback(null);
    try {
      const res = await apiFetch(`/api/encuestas-analiticas/${s.id_encuesta_def}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo eliminar la encuesta.');
      setConfirmDeleteId(null);
      setFeedback({ type: 'ok', text: `Encuesta "${s.titulo}" eliminada correctamente.` });
      await loadSurveys();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Error eliminando la encuesta.',
      });
    } finally {
      setBusyId(null);
    }
  }

  function updateQuestion(localId: string, patch: Partial<DraftQuestion>) {
    setPreguntas((prev) =>
      prev.map((q, idx) => {
        if (q.localId !== localId) return q;
        const next = { ...q, ...patch };
        if (patch.enunciado !== undefined && !next.claveTouched) {
          next.clave = slugifyKey(patch.enunciado, `pregunta_${idx + 1}`);
        }
        return next;
      })
    );
  }

  function moveQuestion(idx: number, dir: -1 | 1) {
    const target = idx + dir;
    if (target < 0 || target >= preguntas.length) return;
    setPreguntas((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  }

  function removeQuestion(localId: string) {
    if (preguntas.length <= 1) return;
    setPreguntas((prev) => prev.filter((q) => q.localId !== localId));
  }

  function addOption(qLocalId: string) {
    setPreguntas((prev) =>
      prev.map((q) => {
        if (q.localId !== qLocalId) return q;
        const nextIdx = q.opciones.length + 1;
        return {
          ...q,
          opciones: [
            ...q.opciones,
            {
              localId: makeLocalId(),
              clave: `opcion_${nextIdx}`,
              etiqueta: '',
              claveTouched: false,
            },
          ],
        };
      })
    );
  }

  function updateOption(
    qLocalId: string,
    optLocalId: string,
    patch: Partial<DraftOption>,
    optIdx: number
  ) {
    setPreguntas((prev) =>
      prev.map((q) => {
        if (q.localId !== qLocalId) return q;
        return {
          ...q,
          opciones: q.opciones.map((o) => {
            if (o.localId !== optLocalId) return o;
            const next = { ...o, ...patch };
            if (patch.etiqueta !== undefined && !next.claveTouched) {
              next.clave = slugifyKey(patch.etiqueta, `opcion_${optIdx + 1}`);
            }
            return next;
          }),
        };
      })
    );
  }

  function removeOption(qLocalId: string, optLocalId: string) {
    setPreguntas((prev) =>
      prev.map((q) => {
        if (q.localId !== qLocalId || q.opciones.length <= 2) return q;
        return { ...q, opciones: q.opciones.filter((o) => o.localId !== optLocalId) };
      })
    );
  }

  async function handleSaveSurvey(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setFormError(null);

    const cleanTitulo = titulo.trim();
    const cleanCodigo = (codigo.trim() || slugifyKey(cleanTitulo, `encuesta_${Date.now()}`)).slice(
      0,
      80
    );

    if (!cleanTitulo) {
      setFormError('El título de la encuesta es obligatorio.');
      return;
    }
    if (!cleanCodigo) {
      setFormError('El código identificador es obligatorio.');
      return;
    }
    if (preguntas.length === 0) {
      setFormError('Debes incluir al menos una pregunta.');
      return;
    }

    const usedQKeys = new Set<string>();
    const payloadPreguntas: Array<Record<string, unknown>> = [];

    for (let i = 0; i < preguntas.length; i++) {
      const q = preguntas[i];
      const qEnunciado = q.enunciado.trim();
      const qClave = (q.clave.trim() || slugifyKey(qEnunciado, `pregunta_${i + 1}`)).slice(0, 80);

      if (!qEnunciado) {
        setFormError(`La pregunta #${i + 1} debe tener un enunciado.`);
        return;
      }
      if (usedQKeys.has(qClave)) {
        setFormError(`La clave de pregunta "${qClave}" está repetida. Usa claves únicas.`);
        return;
      }
      usedQKeys.add(qClave);

      if (q.tipo === 'opcion_unica' || q.tipo === 'opcion_multiple') {
        if (q.opciones.length < 2) {
          setFormError(`La pregunta #${i + 1} requiere al menos 2 opciones.`);
          return;
        }
        const usedOptKeys = new Set<string>();
        const cleanOpts: Array<{ clave: string; etiqueta: string }> = [];
        for (let j = 0; j < q.opciones.length; j++) {
          const o = q.opciones[j];
          const etiqueta = o.etiqueta.trim();
          const optClave = (o.clave.trim() || slugifyKey(etiqueta, `opcion_${j + 1}`)).slice(0, 80);
          if (!etiqueta) {
            setFormError(`Todas las opciones de la pregunta #${i + 1} deben tener texto.`);
            return;
          }
          if (usedOptKeys.has(optClave)) {
            setFormError(`La pregunta #${i + 1} tiene claves de opción duplicadas ("${optClave}").`);
            return;
          }
          usedOptKeys.add(optClave);
          cleanOpts.push({ clave: optClave, etiqueta });
        }
        payloadPreguntas.push({
          clave: qClave,
          enunciado: qEnunciado,
          tipo: q.tipo,
          obligatoria: q.obligatoria,
          opciones: cleanOpts,
        });
      } else if (q.tipo === 'escala') {
        const min = Number(q.escala_min);
        const max = Number(q.escala_max);
        if (!Number.isInteger(min) || !Number.isInteger(max) || min >= max || max - min > 20) {
          setFormError(
            `La pregunta #${i + 1} de escala requiere límites enteros válidos (mínimo < máximo).`
          );
          return;
        }
        payloadPreguntas.push({
          clave: qClave,
          enunciado: qEnunciado,
          tipo: q.tipo,
          obligatoria: q.obligatoria,
          escala_min: min,
          escala_max: max,
        });
      } else {
        payloadPreguntas.push({
          clave: qClave,
          enunciado: qEnunciado,
          tipo: q.tipo,
          obligatoria: q.obligatoria,
        });
      }
    }

    setSaving(true);
    try {
      const url = editingSurveyId
        ? `/api/encuestas-analiticas/${editingSurveyId}`
        : '/api/encuestas-analiticas';
      const method = editingSurveyId ? 'PUT' : 'POST';

      const res = await apiFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          codigo: cleanCodigo,
          titulo: cleanTitulo,
          descripcion: descripcion.trim() || null,
          activa,
          preguntas: payloadPreguntas,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'No se pudo guardar la encuesta.');
      }

      setFeedback({
        type: 'ok',
        text: editingSurveyId
          ? `Encuesta "${cleanTitulo}" actualizada correctamente.`
          : `Encuesta "${cleanTitulo}" creada correctamente.`,
      });
      setMode('list');
      await loadSurveys();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Error al guardar la encuesta.');
    } finally {
      setSaving(false);
    }
  }

  if (mode === 'form') {
    return (
      <div className="space-y-6">
        <button
          type="button"
          onClick={() => setMode('list')}
          className="inline-flex items-center gap-2 text-sm font-semibold text-[#1e40af] hover:text-[#4f46e5] transition"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Volver al listado de encuestas</span>
        </button>

        <form onSubmit={handleSaveSurvey} className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-2xl p-6 card-elevation space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-display text-xl font-bold text-[#1e40af]">
                {editingSurveyId ? 'Editar encuesta de satisfacción' : 'Nueva encuesta de satisfacción'}
              </h2>
              <label className="inline-flex items-center gap-2 text-sm font-medium text-[#191c1e] cursor-pointer">
                <input
                  type="checkbox"
                  checked={activa}
                  onChange={(e) => setActiva(e.target.checked)}
                  className="accent-[#4f46e5] w-4 h-4"
                />
                <span>Encuesta activa</span>
              </label>
            </div>

            {editingHasSubmissions && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900">
                Esta encuesta ya tiene respuestas registradas. Puedes editar textos, orden u
                obligatoriedad y añadir preguntas nuevas; para proteger la integridad de los datos,
                no se permite eliminar ni cambiar el tipo de preguntas ya respondidas.
              </div>
            )}

            {formError && (
              <div className="rounded-xl border border-[#ba1a1a]/30 bg-[#ffdad6] px-4 py-3 text-sm text-[#93000a]">
                {formError}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="md:col-span-2 space-y-1">
                <label className="block text-xs font-semibold text-[#444653]">
                  Título de la encuesta *
                </label>
                <input
                  required
                  value={titulo}
                  onChange={(e) => {
                    const val = e.target.value;
                    setTitulo(val);
                    if (!codigoTouched && !editingSurveyId) {
                      setCodigo(slugifyKey(val, ''));
                    }
                  }}
                  placeholder="Ej. Satisfacción con el módulo de fracciones"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-semibold text-[#444653]">
                  Código único *
                </label>
                <input
                  required
                  value={codigo}
                  onChange={(e) => {
                    setCodigoTouched(true);
                    setCodigo(e.target.value);
                  }}
                  placeholder="ej_satisfaccion_2026"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-semibold text-[#444653]">
                Descripción (opcional)
              </label>
              <textarea
                rows={2}
                value={descripcion}
                onChange={(e) => setDescripcion(e.target.value)}
                placeholder="Explica brevemente el objetivo de esta encuesta para los participantes..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <h3 className="font-display text-lg font-bold text-[#191c1e]">
                Preguntas ({preguntas.length})
              </h3>
              <button
                type="button"
                onClick={() => setPreguntas((prev) => [...prev, createEmptyQuestion(prev.length)])}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#eef2ff] hover:bg-[#e0e7ff] text-[#1e40af] text-xs font-semibold transition"
              >
                <Plus className="w-4 h-4" />
                <span>Añadir pregunta</span>
              </button>
            </div>

            {preguntas.map((q, idx) => (
              <div
                key={q.localId}
                className="bg-white border border-slate-200 rounded-2xl p-5 card-elevation space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                  <span className="font-mono-num text-xs font-bold text-[#4f46e5]">
                    Pregunta #{idx + 1}
                  </span>
                  <div className="flex items-center gap-2">
                    <label className="inline-flex items-center gap-1.5 text-xs font-medium text-[#191c1e] mr-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={q.obligatoria}
                        onChange={(e) =>
                          updateQuestion(q.localId, { obligatoria: e.target.checked })
                        }
                        className="accent-[#4f46e5]"
                      />
                      <span>Obligatoria</span>
                    </label>
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveQuestion(idx, -1)}
                      title="Subir"
                      className="p-1.5 rounded-lg border border-slate-200 text-[#444653] hover:text-[#191c1e] disabled:opacity-40"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === preguntas.length - 1}
                      onClick={() => moveQuestion(idx, 1)}
                      title="Bajar"
                      className="p-1.5 rounded-lg border border-slate-200 text-[#444653] hover:text-[#191c1e] disabled:opacity-40"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={preguntas.length <= 1}
                      onClick={() => removeQuestion(q.localId)}
                      title="Eliminar pregunta"
                      className="p-1.5 rounded-lg border border-slate-200 text-[#ba1a1a] hover:bg-[#ffdad6]/40 disabled:opacity-40"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                  <div className="md:col-span-6 space-y-1">
                    <label className="block text-xs font-semibold text-[#444653]">
                      Enunciado de la pregunta *
                    </label>
                    <input
                      required
                      value={q.enunciado}
                      onChange={(e) => updateQuestion(q.localId, { enunciado: e.target.value })}
                      placeholder="Ej. ¿Qué tan claras fueron las explicaciones?"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div className="md:col-span-3 space-y-1">
                    <label className="block text-xs font-semibold text-[#444653]">Tipo</label>
                    <select
                      value={q.tipo}
                      onChange={(e) =>
                        updateQuestion(q.localId, { tipo: e.target.value as SurveyQuestionType })
                      }
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    >
                      <option value="escala">Escala (1 a 5)</option>
                      <option value="opcion_unica">Opción única</option>
                      <option value="opcion_multiple">Opción múltiple</option>
                      <option value="texto_libre">Texto libre</option>
                    </select>
                  </div>
                  <div className="md:col-span-3 space-y-1">
                    <label className="block text-xs font-semibold text-[#444653]">Clave *</label>
                    <input
                      required
                      value={q.clave}
                      onChange={(e) =>
                        updateQuestion(q.localId, {
                          clave: e.target.value,
                          claveTouched: true,
                        })
                      }
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num"
                    />
                  </div>
                </div>

                {q.tipo === 'escala' && (
                  <div className="flex flex-wrap items-center gap-4 bg-[#f7f9fb] rounded-xl px-4 py-3 border border-slate-200">
                    <span className="text-xs font-semibold text-[#444653]">Rango de escala:</span>
                    <label className="inline-flex items-center gap-2 text-xs text-[#191c1e]">
                      <span>Mínimo</span>
                      <input
                        type="number"
                        min={0}
                        max={10}
                        value={q.escala_min}
                        onChange={(e) =>
                          updateQuestion(q.localId, { escala_min: Number(e.target.value) })
                        }
                        className="w-16 rounded-lg border border-slate-300 px-2 py-1 text-xs font-mono-num"
                      />
                    </label>
                    <label className="inline-flex items-center gap-2 text-xs text-[#191c1e]">
                      <span>Máximo</span>
                      <input
                        type="number"
                        min={1}
                        max={20}
                        value={q.escala_max}
                        onChange={(e) =>
                          updateQuestion(q.localId, { escala_max: Number(e.target.value) })
                        }
                        className="w-16 rounded-lg border border-slate-300 px-2 py-1 text-xs font-mono-num"
                      />
                    </label>
                  </div>
                )}

                {(q.tipo === 'opcion_unica' || q.tipo === 'opcion_multiple') && (
                  <div className="bg-[#f7f9fb] rounded-xl p-4 border border-slate-200 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[#444653]">
                        Opciones de respuesta (mínimo 2)
                      </span>
                      <button
                        type="button"
                        onClick={() => addOption(q.localId)}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[#1e40af] hover:text-[#4f46e5]"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Añadir opción</span>
                      </button>
                    </div>
                    <div className="space-y-2">
                      {q.opciones.map((opt, optIdx) => (
                        <div key={opt.localId} className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                          <input
                            required
                            placeholder={`Texto opción ${optIdx + 1}`}
                            value={opt.etiqueta}
                            onChange={(e) =>
                              updateOption(
                                q.localId,
                                opt.localId,
                                { etiqueta: e.target.value },
                                optIdx
                              )
                            }
                            className="sm:col-span-7 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
                          />
                          <input
                            required
                            placeholder="Clave"
                            value={opt.clave}
                            onChange={(e) =>
                              updateOption(
                                q.localId,
                                opt.localId,
                                { clave: e.target.value, claveTouched: true },
                                optIdx
                              )
                            }
                            className="sm:col-span-4 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono-num"
                          />
                          <button
                            type="button"
                            disabled={q.opciones.length <= 2}
                            onClick={() => removeOption(q.localId, opt.localId)}
                            className="sm:col-span-1 flex items-center justify-center rounded-lg border border-slate-200 bg-white text-[#ba1a1a] disabled:opacity-40 py-1.5"
                            title="Eliminar opción"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>

          <div className="flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={() => setMode('list')}
              className="px-4 py-2.5 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-[#444653]"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-6 py-2.5 rounded-lg bg-[#4f46e5] hover:bg-[#4338ca] disabled:opacity-60 text-white text-sm font-semibold transition"
            >
              {saving
                ? 'Guardando...'
                : editingSurveyId
                  ? 'Guardar cambios'
                  : 'Crear encuesta'}
            </button>
          </div>
        </form>
      </div>
    );
  }

  if (mode === 'report' && reportSurveyId !== null) {
    return (
      <div className="space-y-6">
        <button
          type="button"
          onClick={() => setMode('list')}
          className="inline-flex items-center gap-2 text-sm font-semibold text-[#1e40af] hover:text-[#4f46e5] transition"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Volver al listado de encuestas</span>
        </button>

        {loadingReport && !reportData ? (
          <div className="py-12 text-center text-sm text-[#444653]">
            Calculando resultados y respuestas de participantes...
          </div>
        ) : reportData ? (
          <>
            <div className="bg-white border border-slate-200 rounded-2xl p-6 card-elevation space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <p className="text-xs font-semibold text-[#4f46e5]">Resultados de encuesta</p>
                  <h2 className="mt-1 font-display text-2xl font-bold text-[#191c1e]">
                    {reportData.encuesta.titulo}
                  </h2>
                  {reportData.encuesta.descripcion && (
                    <p className="mt-1 text-sm text-[#444653]">
                      {reportData.encuesta.descripcion}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <div className="rounded-xl bg-[#eef2ff] border border-[#4f46e5]/20 px-4 py-2.5 text-center">
                    <p className="text-xs font-semibold text-[#1e40af]">Participantes</p>
                    <p className="font-mono-num text-2xl font-bold text-[#1e40af]">
                      {reportData.resumen.participantes_unicos}
                    </p>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-100">
                <div>
                  <label className="block text-xs font-semibold text-[#444653] mb-1">Desde</label>
                  <input
                    type="date"
                    value={filterDesde}
                    onChange={(e) => setFilterDesde(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#444653] mb-1">Hasta</label>
                  <input
                    type="date"
                    value={filterHasta}
                    onChange={(e) => setFilterHasta(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#444653] mb-1">
                    Tipo de pregunta
                  </label>
                  <select
                    value={filterTipo}
                    onChange={(e) => setFilterTipo(e.target.value as '' | SurveyQuestionType)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  >
                    <option value="">Todos los tipos</option>
                    <option value="opcion_unica">Opción única</option>
                    <option value="opcion_multiple">Opción múltiple</option>
                    <option value="escala">Escala</option>
                    <option value="texto_libre">Texto libre</option>
                  </select>
                </div>
                <div className="flex items-end gap-2">
                  <button
                    type="button"
                    disabled={loadingReport}
                    onClick={() =>
                      void fetchReport(reportSurveyId, filterDesde, filterHasta, filterTipo)
                    }
                    className="w-full px-4 py-2 rounded-lg bg-[#1e40af] hover:bg-[#1e3a8a] text-white text-xs font-semibold transition"
                  >
                    {loadingReport ? 'Filtrando...' : 'Aplicar filtros'}
                  </button>
                </div>
              </div>
            </div>

            {/* Agregados por pregunta */}
            <div className="space-y-4">
              <h3 className="font-display text-lg font-bold text-[#191c1e] flex items-center gap-2">
                <BarChart3 className="w-5 h-5 text-[#4f46e5]" />
                <span>Resumen estadístico por pregunta</span>
              </h3>
              {reportData.preguntas.map((q) => {
                const tipo = q.tipo as SurveyQuestionType;
                return (
                  <div
                    key={String(q.id_pregunta)}
                    className="bg-white border border-slate-200 rounded-2xl p-6 card-elevation space-y-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="font-display text-base font-semibold text-[#191c1e]">
                        {String(q.orden)}. {String(q.enunciado)}
                      </h4>
                      <span className="text-xs font-semibold px-2.5 py-1 rounded-md bg-slate-100 text-[#444653]">
                        {QUESTION_TYPE_LABELS[tipo]}
                      </span>
                    </div>

                    {(tipo === 'opcion_unica' || tipo === 'opcion_multiple') && (
                      <div className="space-y-2.5">
                        {(
                          q.opciones as Array<{
                            id_opcion: number;
                            etiqueta: string;
                            conteo: number;
                            porcentaje_sobre_encuestados: number;
                          }>
                        ).map((opt) => (
                          <div key={opt.id_opcion} className="space-y-1">
                            <div className="flex justify-between text-xs">
                              <span className="font-medium text-[#191c1e]">{opt.etiqueta}</span>
                              <span className="font-mono-num text-[#444653]">
                                {opt.conteo} ({opt.porcentaje_sobre_encuestados}%)
                              </span>
                            </div>
                            <div className="h-2.5 rounded-full bg-slate-100 overflow-hidden">
                              <div
                                className="h-full bg-[#4f46e5] rounded-full"
                                style={{ width: `${Math.min(100, opt.porcentaje_sobre_encuestados)}%` }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {tipo === 'escala' && (
                      <div className="space-y-3">
                        <div className="flex flex-wrap gap-4 text-xs text-[#444653]">
                          <span>
                            Promedio:{' '}
                            <strong className="font-mono-num text-[#1e40af] text-sm">
                              {q.promedio !== null ? `${String(q.promedio)} / ${String(q.escala_max)}` : '—'}
                            </strong>
                          </span>
                          <span>
                            Respuestas:{' '}
                            <strong className="font-mono-num text-[#191c1e]">
                              {String(q.total_respuestas)}
                            </strong>
                          </span>
                        </div>
                        <div className="space-y-1.5">
                          {(
                            q.distribucion as Array<{
                              valor: number;
                              conteo: number;
                              porcentaje: number;
                            }>
                          ).map((b) => (
                            <div key={b.valor} className="flex items-center gap-3 text-xs">
                              <span className="w-8 font-mono-num font-semibold text-[#191c1e]">
                                {b.valor} ★
                              </span>
                              <div className="flex-1 h-2.5 rounded-full bg-slate-100 overflow-hidden">
                                <div
                                  className="h-full bg-[#10b981] rounded-full"
                                  style={{ width: `${Math.min(100, b.porcentaje)}%` }}
                                />
                              </div>
                              <span className="w-20 text-right font-mono-num text-[#444653]">
                                {b.conteo} ({b.porcentaje}%)
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {tipo === 'texto_libre' && (
                      <div className="space-y-2">
                        {(q.respuestas as Array<{ id_respuesta: number; valor_texto: string; enviado_en_utc: string }>)
                          .length === 0 ? (
                          <p className="text-xs text-[#444653] italic">
                            Sin comentarios registrados en el rango seleccionado.
                          </p>
                        ) : (
                          (
                            q.respuestas as Array<{
                              id_respuesta: number;
                              valor_texto: string;
                              enviado_en_utc: string;
                            }>
                          ).map((r) => (
                            <div
                              key={r.id_respuesta}
                              className="rounded-xl bg-[#f7f9fb] border border-slate-200 px-3.5 py-2.5 text-sm text-[#191c1e]"
                            >
                              <p className="whitespace-pre-wrap">{r.valor_texto}</p>
                              <p className="mt-1 text-xs text-[#444653]">
                                {formatDateTime(r.enviado_en_utc)}
                              </p>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Participantes individuales */}
            <div className="bg-white border border-slate-200 rounded-2xl p-6 card-elevation space-y-4">
              <div className="flex items-center justify-between gap-3">
                <h3 className="font-display text-lg font-bold text-[#191c1e] flex items-center gap-2">
                  <Users className="w-5 h-5 text-[#1e40af]" />
                  <span>
                    Respuestas por participante ({reportData.participantes.length})
                  </span>
                </h3>
              </div>

              {reportData.participantes.length === 0 ? (
                <p className="text-sm text-[#444653]">
                  Aún no hay participaciones registradas para esta encuesta.
                </p>
              ) : (
                <div className="space-y-3">
                  {reportData.participantes.map((p) => (
                    <div
                      key={p.id_envio}
                      className="rounded-xl border border-slate-200 p-4 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                        <div>
                          <span className="font-semibold text-sm text-[#191c1e]">
                            {p.nombre_completo}
                          </span>
                          <span className="ml-2 text-xs px-2 py-0.5 rounded bg-slate-100 text-[#444653]">
                            {p.nombre_rol}
                          </span>
                          <span className="ml-2 text-xs text-[#444653]">{p.email}</span>
                        </div>
                        <span className="text-xs font-mono-num text-[#444653]">
                          {formatDateTime(p.enviado_en_utc)}
                        </span>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
                        {p.respuestas.map((r) => (
                          <div
                            key={`${p.id_envio}-${r.id_pregunta}`}
                            className="rounded-lg bg-[#f7f9fb] px-3 py-2"
                          >
                            <p className="font-semibold text-[#444653]">{r.pregunta_enunciado}</p>
                            <p className="mt-0.5 text-[#191c1e] whitespace-pre-wrap">
                              {r.valor_mostrar || '—'}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-2xl p-6 card-elevation flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-lg font-bold text-[#1e40af]">
            Gestión de Encuestas de Satisfacción
          </h2>
          <p className="text-sm text-[#444653]">
            Crea, edita, activa o desactiva encuestas y consulta las respuestas recibidas.
          </p>
        </div>
        <button
          type="button"
          onClick={openNewForm}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#4f46e5] hover:bg-[#4338ca] text-white text-xs font-semibold shrink-0 transition"
        >
          <Plus className="w-4 h-4" />
          <span>Nueva encuesta</span>
        </button>
      </div>

      {feedback && (
        <div
          role="status"
          className={`rounded-xl border px-4 py-3 text-sm ${
            feedback.type === 'ok'
              ? 'border-[#10b981]/40 bg-[#ecfdf5] text-[#047857]'
              : 'border-[#ba1a1a]/30 bg-[#ffdad6] text-[#93000a]'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {loading ? (
        <div className="py-12 text-center text-sm text-[#444653]">
          Cargando encuestas configuradas...
        </div>
      ) : surveys.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-[#444653]">
          No hay encuestas registradas todavía. Haz clic en «Nueva encuesta» para crear la primera.
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-2xl p-6 card-elevation overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-[#444653] border-b border-slate-200">
                <th className="py-2 pr-4">Encuesta</th>
                <th className="py-2 pr-4">Estado</th>
                <th className="py-2 pr-4">Preguntas</th>
                <th className="py-2 pr-4">Participantes</th>
                <th className="py-2 text-right">Acciones</th>
              </tr>
            </thead>
            <tbody>
              {surveys.map((s) => (
                <tr key={s.id_encuesta_def} className="border-b border-slate-100 last:border-b-0">
                  <td className="py-3 pr-4">
                    <p className="font-semibold text-[#191c1e]">{s.titulo}</p>
                    <p className="text-xs font-mono-num text-[#444653]">{s.codigo}</p>
                  </td>
                  <td className="py-3 pr-4">
                    {s.activa ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#ecfdf5] text-[#047857] text-xs font-semibold">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Activa</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-100 text-[#444653] text-xs font-semibold">
                        Inactiva
                      </span>
                    )}
                  </td>
                  <td className="py-3 pr-4 font-mono-num text-[#191c1e]">{s.total_preguntas}</td>
                  <td className="py-3 pr-4 font-mono-num font-semibold text-[#1e40af]">
                    {s.total_envios}
                  </td>
                  <td className="py-3 text-right">
                    <div className="inline-flex flex-wrap items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => openReport(s.id_encuesta_def)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#eef2ff] hover:bg-[#e0e7ff] text-[#1e40af] text-xs font-semibold transition"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>Respuestas</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyId === s.id_encuesta_def}
                        onClick={() => void openEditForm(s)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 hover:border-slate-300 text-[#191c1e] text-xs font-semibold transition"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>Editar</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyId === s.id_encuesta_def}
                        onClick={() => void handleToggleActive(s)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 hover:border-slate-300 text-[#444653] text-xs font-semibold transition"
                      >
                        <Power className="w-3.5 h-3.5" />
                        <span>{s.activa ? 'Desactivar' : 'Activar'}</span>
                      </button>
                      {confirmDeleteId === s.id_encuesta_def ? (
                        <>
                          <button
                            type="button"
                            disabled={busyId === s.id_encuesta_def}
                            onClick={() => void handleDelete(s)}
                            className="px-2.5 py-1.5 rounded-lg bg-[#ba1a1a] text-white text-xs font-semibold"
                          >
                            Confirmar
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2 py-1.5 text-xs text-[#444653]"
                          >
                            Cancelar
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(s.id_encuesta_def)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 text-[#ba1a1a] hover:bg-[#ffdad6]/30 text-xs font-semibold transition"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Eliminar</span>
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
