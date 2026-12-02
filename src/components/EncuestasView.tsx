import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  ClipboardList,
  Clock,
  Lock,
  Send,
  Star,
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
  ya_respondio?: boolean;
  enviado_en_utc?: string | null;
}

interface SurveyOption {
  id_opcion: number;
  id_pregunta: number;
  orden: number;
  clave: string;
  etiqueta: string;
}

interface SurveyQuestion {
  id_pregunta: number;
  id_encuesta_def: number;
  orden: number;
  clave: string;
  enunciado: string;
  tipo: SurveyQuestionType;
  obligatoria: boolean;
  escala_min: number | null;
  escala_max: number | null;
  opciones: SurveyOption[];
}

interface SubmittedAnswerRecord {
  id_pregunta: number;
  clave: string;
  tipo: SurveyQuestionType;
  opciones_etiquetas: string[];
  valor_numerico: number | null;
  valor_texto: string | null;
}

interface SurveyDetail {
  id_encuesta_def: number;
  codigo: string;
  titulo: string;
  descripcion: string | null;
  activa: boolean;
  creada_en_utc: string;
  mi_participacion?: {
    ya_respondio: boolean;
    enviado_en_utc: string | null;
    respuestas?: SubmittedAnswerRecord[];
  };
  preguntas: SurveyQuestion[];
}

interface DraftAnswer {
  opcion_clave?: string;
  opciones_clave?: string[];
  valor_numerico?: number;
  valor_texto?: string;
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

export const EncuestasView: React.FC = () => {
  const [surveys, setSurveys] = useState<SurveySummary[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const [selectedSurvey, setSelectedSurvey] = useState<SurveyDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [answers, setAnswers] = useState<Record<number, DraftAnswer>>({});
  const [validationErrors, setValidationErrors] = useState<Record<number, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitBanner, setSubmitBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null
  );

  const loadSurveys = useCallback(async () => {
    setLoadingList(true);
    setListError(null);
    try {
      const res = await apiFetch('/api/encuestas-analiticas');
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'No se pudieron cargar las encuestas.');
      }
      const list = Array.isArray(data.encuestas) ? (data.encuestas as SurveySummary[]) : [];
      setSurveys(list.filter((s) => s.activa || s.ya_respondio));
    } catch (err) {
      setListError(err instanceof Error ? err.message : 'Error cargando encuestas.');
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    void loadSurveys();
  }, [loadSurveys]);

  async function openSurvey(idEncuestaDef: number) {
    setLoadingDetail(true);
    setDetailError(null);
    setSubmitBanner(null);
    setValidationErrors({});
    setAnswers({});
    try {
      const res = await apiFetch(`/api/encuestas-analiticas/${idEncuestaDef}`);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'No se pudo cargar la encuesta.');
      }
      setSelectedSurvey(data.encuesta as SurveyDetail);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : 'Error al abrir la encuesta.');
    } finally {
      setLoadingDetail(false);
    }
  }

  function toggleMultipleOption(idPregunta: number, optionClave: string) {
    setAnswers((prev) => {
      const current = prev[idPregunta]?.opciones_clave ?? [];
      const exists = current.includes(optionClave);
      const next = exists
        ? current.filter((c) => c !== optionClave)
        : [...current, optionClave];
      return {
        ...prev,
        [idPregunta]: { ...prev[idPregunta], opciones_clave: next },
      };
    });
    setValidationErrors((prev) => {
      if (!prev[idPregunta]) return prev;
      const copy = { ...prev };
      delete copy[idPregunta];
      return copy;
    });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedSurvey || submitting) return;
    if (selectedSurvey.mi_participacion?.ya_respondio) return;

    const errors: Record<number, string> = {};
    const payloadRespuestas: Array<Record<string, unknown>> = [];

    for (const q of selectedSurvey.preguntas) {
      const draft = answers[q.id_pregunta] ?? {};
      if (q.tipo === 'opcion_unica') {
        const val = draft.opcion_clave?.trim() || '';
        if (!val) {
          if (q.obligatoria) errors[q.id_pregunta] = 'Selecciona una opción para continuar.';
        } else {
          payloadRespuestas.push({ id_pregunta: q.id_pregunta, opcion_clave: val });
        }
      } else if (q.tipo === 'opcion_multiple') {
        const list = draft.opciones_clave ?? [];
        if (list.length === 0) {
          if (q.obligatoria) {
            errors[q.id_pregunta] = 'Selecciona al menos una opción para continuar.';
          }
        } else {
          payloadRespuestas.push({ id_pregunta: q.id_pregunta, opciones_clave: list });
        }
      } else if (q.tipo === 'escala') {
        if (draft.valor_numerico === undefined || draft.valor_numerico === null) {
          if (q.obligatoria) errors[q.id_pregunta] = 'Elige un valor en la escala.';
        } else {
          payloadRespuestas.push({
            id_pregunta: q.id_pregunta,
            valor_numerico: draft.valor_numerico,
          });
        }
      } else if (q.tipo === 'texto_libre') {
        const text = draft.valor_texto?.trim() || '';
        if (!text) {
          if (q.obligatoria) errors[q.id_pregunta] = 'Escribe una respuesta antes de enviar.';
        } else {
          payloadRespuestas.push({ id_pregunta: q.id_pregunta, valor_texto: text });
        }
      }
    }

    if (Object.keys(errors).length > 0) {
      setValidationErrors(errors);
      setSubmitBanner({
        type: 'err',
        text: 'Por favor completa todas las preguntas obligatorias marcadas antes de enviar.',
      });
      return;
    }

    if (payloadRespuestas.length === 0) {
      setSubmitBanner({
        type: 'err',
        text: 'Responde al menos una pregunta antes de enviar la encuesta.',
      });
      return;
    }

    setSubmitting(true);
    setSubmitBanner(null);
    try {
      const res = await apiFetch(
        `/api/encuestas-analiticas/${selectedSurvey.id_encuesta_def}/respuestas`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ respuestas: payloadRespuestas }),
        }
      );
      const data = await res.json();

      if (res.status === 409 && data.code === 'ENCUESTA_YA_RESPONDIDA') {
        setSubmitBanner({
          type: 'err',
          text: data.error || 'Ya respondiste esta encuesta anteriormente.',
        });
        await openSurvey(selectedSurvey.id_encuesta_def);
        await loadSurveys();
        return;
      }

      if (!res.ok) {
        throw new Error(data.error || 'No se pudo enviar tu respuesta.');
      }

      await openSurvey(selectedSurvey.id_encuesta_def);
      await loadSurveys();
      setSubmitBanner({
        type: 'ok',
        text: '¡Gracias por participar! Tu respuesta fue registrada correctamente.',
      });
    } catch (err) {
      setSubmitBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Ocurrió un error al enviar tus respuestas.',
      });
    } finally {
      setSubmitting(false);
    }
  }

  if (loadingDetail) {
    return (
      <div className="py-16 text-center text-sm text-[#444653]">
        Cargando preguntas de la encuesta...
      </div>
    );
  }

  if (selectedSurvey) {
    const yaRespondio = Boolean(selectedSurvey.mi_participacion?.ya_respondio);
    const submittedByQ = new Map<number, SubmittedAnswerRecord>(
      (selectedSurvey.mi_participacion?.respuestas ?? []).map((r) => [r.id_pregunta, r])
    );

    return (
      <div className="max-w-3xl mx-auto space-y-6">
        <button
          type="button"
          onClick={() => {
            setSelectedSurvey(null);
            setSubmitBanner(null);
            setValidationErrors({});
          }}
          className="inline-flex items-center gap-2 text-sm font-semibold text-[#1e40af] hover:text-[#4f46e5] transition"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Volver a encuestas de satisfacción</span>
        </button>

        <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 card-elevation space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <p className="text-xs font-semibold text-[#4f46e5]">Encuesta de satisfacción</p>
              <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#191c1e]">
                {selectedSurvey.titulo}
              </h1>
            </div>
            {yaRespondio ? (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#ecfdf5] border border-[#10b981]/30 text-xs font-semibold text-[#047857]">
                <CheckCircle2 className="w-4 h-4" />
                <span>Completada</span>
              </span>
            ) : selectedSurvey.activa ? (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#eef2ff] border border-[#4f46e5]/20 text-xs font-semibold text-[#1e40af]">
                <Clock className="w-4 h-4" />
                <span>Pendiente</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 border border-slate-200 text-xs font-semibold text-[#444653]">
                <Lock className="w-4 h-4" />
                <span>Cerrada</span>
              </span>
            )}
          </div>

          {selectedSurvey.descripcion && (
            <p className="text-sm text-[#444653] leading-relaxed">{selectedSurvey.descripcion}</p>
          )}

          {submitBanner && (
            <div
              role="status"
              className={`rounded-xl border px-4 py-3 text-sm ${
                submitBanner.type === 'ok'
                  ? 'border-[#10b981]/40 bg-[#ecfdf5] text-[#047857]'
                  : 'border-[#ba1a1a]/30 bg-[#ffdad6] text-[#93000a]'
              }`}
            >
              {submitBanner.text}
            </div>
          )}

          {yaRespondio && (
            <div className="rounded-xl border border-[#10b981]/30 bg-[#ecfdf5] px-4 py-3 text-sm text-[#047857] flex items-start gap-2.5">
              <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">Encuesta ya completada</p>
                <p className="text-xs mt-0.5">
                  Enviaste tu participación el{' '}
                  {formatDateTime(selectedSurvey.mi_participacion?.enviado_en_utc)}. Cada usuario
                  puede responder una sola vez.
                </p>
              </div>
            </div>
          )}

          {!yaRespondio && !selectedSurvey.activa && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-[#444653]">
              Esta encuesta fue cerrada por un administrador y ya no admite nuevas respuestas.
            </div>
          )}
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {selectedSurvey.preguntas.map((q, idx) => {
            const submitted = submittedByQ.get(q.id_pregunta);
            const draft = answers[q.id_pregunta] ?? {};
            const errMsg = validationErrors[q.id_pregunta];
            const min = q.escala_min ?? 1;
            const max = q.escala_max ?? 5;
            const scaleValues = Array.from({ length: max - min + 1 }, (_, i) => min + i);

            return (
              <div
                key={q.id_pregunta}
                className={`bg-white border rounded-2xl p-6 card-elevation space-y-4 ${
                  errMsg ? 'border-[#ba1a1a]' : 'border-slate-200'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <h2 className="font-display text-base sm:text-lg font-semibold text-[#191c1e]">
                    <span className="font-mono-num text-[#4f46e5] mr-2">{idx + 1}.</span>
                    {q.enunciado}
                  </h2>
                  <span
                    className={`text-xs font-semibold px-2.5 py-0.5 rounded-md shrink-0 ${
                      q.obligatoria
                        ? 'bg-[#eef2ff] text-[#1e40af]'
                        : 'bg-slate-100 text-[#444653]'
                    }`}
                  >
                    {q.obligatoria ? 'Obligatoria' : 'Opcional'}
                  </span>
                </div>

                {yaRespondio ? (
                  <div className="rounded-xl bg-[#f7f9fb] border border-slate-200 px-4 py-3 text-sm text-[#191c1e]">
                    {!submitted ? (
                      <span className="text-[#444653] italic">Sin respuesta registrada</span>
                    ) : q.tipo === 'opcion_unica' || q.tipo === 'opcion_multiple' ? (
                      <span>{submitted.opciones_etiquetas.join(', ') || '—'}</span>
                    ) : q.tipo === 'escala' ? (
                      <span className="font-mono-num font-semibold text-[#1e40af]">
                        {submitted.valor_numerico} / {max}
                      </span>
                    ) : (
                      <p className="whitespace-pre-wrap">{submitted.valor_texto}</p>
                    )}
                  </div>
                ) : (
                  <>
                    {q.tipo === 'opcion_unica' && (
                      <div className="space-y-2">
                        {q.opciones.map((opt) => {
                          const selected = draft.opcion_clave === opt.clave;
                          return (
                            <label
                              key={opt.id_opcion}
                              className={`flex items-center gap-3 min-h-[44px] px-4 py-2.5 rounded-xl border cursor-pointer transition ${
                                selected
                                  ? 'border-[#4f46e5] bg-[#eef2ff] text-[#1e40af] font-semibold'
                                  : 'border-slate-200 hover:border-slate-300 text-[#191c1e]'
                              } ${!selectedSurvey.activa ? 'opacity-60 pointer-events-none' : ''}`}
                            >
                              <input
                                type="radio"
                                name={`q-${q.id_pregunta}`}
                                value={opt.clave}
                                checked={selected}
                                disabled={!selectedSurvey.activa || submitting}
                                onChange={() => {
                                  setAnswers((prev) => ({
                                    ...prev,
                                    [q.id_pregunta]: { opcion_clave: opt.clave },
                                  }));
                                  setValidationErrors((prev) => {
                                    if (!prev[q.id_pregunta]) return prev;
                                    const copy = { ...prev };
                                    delete copy[q.id_pregunta];
                                    return copy;
                                  });
                                }}
                                className="accent-[#4f46e5] w-4 h-4 shrink-0"
                              />
                              <span className="text-sm">{opt.etiqueta}</span>
                            </label>
                          );
                        })}
                      </div>
                    )}

                    {q.tipo === 'opcion_multiple' && (
                      <div className="space-y-2">
                        <p className="text-xs text-[#444653]">Puedes seleccionar varias opciones.</p>
                        {q.opciones.map((opt) => {
                          const selected = (draft.opciones_clave ?? []).includes(opt.clave);
                          return (
                            <label
                              key={opt.id_opcion}
                              className={`flex items-center gap-3 min-h-[44px] px-4 py-2.5 rounded-xl border cursor-pointer transition ${
                                selected
                                  ? 'border-[#4f46e5] bg-[#eef2ff] text-[#1e40af] font-semibold'
                                  : 'border-slate-200 hover:border-slate-300 text-[#191c1e]'
                              } ${!selectedSurvey.activa ? 'opacity-60 pointer-events-none' : ''}`}
                            >
                              <input
                                type="checkbox"
                                checked={selected}
                                disabled={!selectedSurvey.activa || submitting}
                                onChange={() => toggleMultipleOption(q.id_pregunta, opt.clave)}
                                className="accent-[#4f46e5] w-4 h-4 shrink-0"
                              />
                              <span className="text-sm">{opt.etiqueta}</span>
                            </label>
                          );
                        })}
                      </div>
                    )}

                    {q.tipo === 'escala' && (
                      <div className="space-y-2">
                        <div className="flex flex-wrap gap-2">
                          {scaleValues.map((val) => {
                            const selected = draft.valor_numerico === val;
                            return (
                              <button
                                key={val}
                                type="button"
                                disabled={!selectedSurvey.activa || submitting}
                                onClick={() => {
                                  setAnswers((prev) => ({
                                    ...prev,
                                    [q.id_pregunta]: { valor_numerico: val },
                                  }));
                                  setValidationErrors((prev) => {
                                    if (!prev[q.id_pregunta]) return prev;
                                    const copy = { ...prev };
                                    delete copy[q.id_pregunta];
                                    return copy;
                                  });
                                }}
                                className={`min-w-[48px] min-h-[48px] px-3 rounded-xl border font-mono-num text-sm font-bold flex items-center justify-center gap-1 transition ${
                                  selected
                                    ? 'bg-[#4f46e5] border-[#4f46e5] text-white'
                                    : 'bg-white border-slate-300 text-[#191c1e] hover:border-[#4f46e5]'
                                } disabled:opacity-60`}
                              >
                                <Star
                                  className={`w-3.5 h-3.5 ${
                                    selected ? 'fill-white text-white' : 'text-amber-500'
                                  }`}
                                />
                                <span>{val}</span>
                              </button>
                            );
                          })}
                        </div>
                        {min === 1 && max === 5 && (
                          <div className="flex justify-between text-xs text-[#444653] max-w-[272px]">
                            <span>1 · Muy insatisfecho</span>
                            <span>5 · Muy satisfecho</span>
                          </div>
                        )}
                      </div>
                    )}

                    {q.tipo === 'texto_libre' && (
                      <div className="space-y-1">
                        <textarea
                          rows={3}
                          maxLength={2000}
                          disabled={!selectedSurvey.activa || submitting}
                          placeholder="Escribe tu opinión o comentario..."
                          value={draft.valor_texto ?? ''}
                          onChange={(e) => {
                            const val = e.target.value;
                            setAnswers((prev) => ({
                              ...prev,
                              [q.id_pregunta]: { valor_texto: val },
                            }));
                            setValidationErrors((prev) => {
                              if (!prev[q.id_pregunta]) return prev;
                              const copy = { ...prev };
                              delete copy[q.id_pregunta];
                              return copy;
                            });
                          }}
                          className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-[#191c1e] focus:outline-none focus:border-[#4f46e5] disabled:bg-slate-50"
                        />
                        <p className="text-right text-xs text-[#444653] font-mono-num">
                          {(draft.valor_texto ?? '').length}/2000
                        </p>
                      </div>
                    )}
                  </>
                )}

                {errMsg && <p className="text-xs font-semibold text-[#ba1a1a]">{errMsg}</p>}
              </div>
            );
          })}

          {!yaRespondio && selectedSurvey.activa && (
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-[#4f46e5] hover:bg-[#4338ca] disabled:opacity-60 text-white text-sm font-semibold transition"
              >
                <Send className="w-4 h-4" />
                <span>{submitting ? 'Enviando respuestas...' : 'Enviar encuesta'}</span>
              </button>
            </div>
          )}
        </form>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold text-[#4f46e5]">Tu opinión mejora A.B.A.</p>
          <h1 className="mt-1 font-display text-3xl font-bold text-[#191c1e]">
            Encuestas de satisfacción
          </h1>
          <p className="mt-1 text-sm text-[#444653]">
            Comparte tu experiencia con los contenidos y la plataforma. Cada encuesta admite una
            única participación por usuario.
          </p>
        </div>
      </div>

      {detailError && (
        <div className="rounded-xl border border-[#ba1a1a]/30 bg-[#ffdad6] px-4 py-3 text-sm text-[#93000a]">
          {detailError}
        </div>
      )}

      {listError && (
        <div className="rounded-xl border border-[#ba1a1a]/30 bg-[#ffdad6] px-4 py-3 text-sm text-[#93000a] flex items-center justify-between gap-4">
          <span>{listError}</span>
          <button
            type="button"
            onClick={() => void loadSurveys()}
            className="text-xs font-semibold underline shrink-0"
          >
            Reintentar
          </button>
        </div>
      )}

      {loadingList ? (
        <div className="py-16 text-center text-sm text-[#444653]">
          Cargando encuestas disponibles...
        </div>
      ) : surveys.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center card-elevation space-y-2">
          <ClipboardList className="w-10 h-10 text-slate-400 mx-auto" />
          <h2 className="font-display text-lg font-semibold text-[#191c1e]">
            No hay encuestas disponibles por ahora
          </h2>
          <p className="text-sm text-[#444653]">
            Cuando el equipo administrador publique una encuesta activa aparecerá aquí.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {surveys.map((s) => {
            const completed = Boolean(s.ya_respondio);
            return (
              <div
                key={s.id_encuesta_def}
                className="bg-white border border-slate-200 rounded-2xl p-6 card-elevation flex flex-col justify-between gap-5"
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono-num text-xs font-semibold text-[#444653]">
                      {s.total_preguntas} {s.total_preguntas === 1 ? 'pregunta' : 'preguntas'}
                    </span>
                    {completed ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#ecfdf5] border border-[#10b981]/30 text-xs font-semibold text-[#047857]">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Completada</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#eef2ff] border border-[#4f46e5]/20 text-xs font-semibold text-[#1e40af]">
                        <Clock className="w-3.5 h-3.5" />
                        <span>Disponible</span>
                      </span>
                    )}
                  </div>

                  <div>
                    <h2 className="font-display text-xl font-bold text-[#191c1e]">{s.titulo}</h2>
                    {s.descripcion && (
                      <p className="mt-1.5 text-sm text-[#444653] line-clamp-3">
                        {s.descripcion}
                      </p>
                    )}
                  </div>

                  {completed && s.enviado_en_utc && (
                    <p className="text-xs text-[#047857]">
                      Respondida el {formatDateTime(s.enviado_en_utc)}
                    </p>
                  )}
                </div>

                <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-3">
                  <span className="text-xs text-[#444653]">
                    {completed ? 'Solo lectura' : 'Respuesta única'}
                  </span>
                  <button
                    type="button"
                    onClick={() => void openSurvey(s.id_encuesta_def)}
                    className={`px-4 py-2 rounded-lg text-xs font-semibold transition ${
                      completed
                        ? 'bg-slate-100 hover:bg-slate-200 text-[#191c1e]'
                        : 'bg-[#4f46e5] hover:bg-[#4338ca] text-white'
                    }`}
                  >
                    {completed ? 'Ver mis respuestas' : 'Responder encuesta'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
