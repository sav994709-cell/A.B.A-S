import React from 'react';
import { AlertTriangle, LifeBuoy, RotateCw } from 'lucide-react';
import { reportSystemError } from '../lib/errorReporter';
import { ErrorReportModal } from './ErrorReportModal';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  reportOpen: boolean;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: '',
      reportOpen: false,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return {
      hasError: true,
      errorMessage: error?.message || 'Error inesperado al mostrar esta pantalla.',
    };
  }

  componentDidCatch(error: Error): void {
    reportSystemError({
      tipoError: 'react_render',
      mensaje: error?.message || 'Fallo de renderizado en interfaz',
      gravedad: 'critica',
    });
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-screen bg-[#f7f9fb] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-8 text-center space-y-5 shadow-sm">
          <div className="w-12 h-12 rounded-2xl bg-amber-50 text-amber-700 flex items-center justify-center mx-auto">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <div className="space-y-2">
            <h1 className="font-display text-xl font-bold text-[#191c1e]">
              Algo no salió como esperábamos
            </h1>
            <p className="text-sm text-[#444653] leading-relaxed">
              Ocurrió un fallo inesperado en esta pantalla. Ya registramos el aviso automático para
              revisarlo, y si quieres puedes contarnos qué estabas haciendo.
            </p>
          </div>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#4f46e5] hover:bg-[#4338ca] text-white text-xs font-semibold transition"
            >
              <RotateCw className="w-4 h-4" />
              <span>Recargar pantalla</span>
            </button>
            <button
              type="button"
              onClick={() => this.setState({ reportOpen: true })}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-[#191c1e] text-xs font-semibold transition"
            >
              <LifeBuoy className="w-4 h-4 text-[#4f46e5]" />
              <span>Enviar detalle al equipo</span>
            </button>
          </div>
        </div>

        <ErrorReportModal
          open={this.state.reportOpen}
          onClose={() => this.setState({ reportOpen: false })}
          prefillDescription="La pantalla dejó de mostrarse correctamente mientras usaba la aplicación."
        />
      </div>
    );
  }
}
