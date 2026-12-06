import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface AppErrorBoundaryProps {
  children: ReactNode;
  fallbackTitle?: string;
  onResetToHome?: () => void;
  resetLabel?: string;
}

interface AppErrorBoundaryState {
  hasError: boolean;
  errorMessage: string | null;
}

export class AppErrorBoundary extends Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  state: AppErrorBoundaryState = {
    hasError: false,
    errorMessage: null,
  };

  static getDerivedStateFromError(error: Error): AppErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Ocorreu um erro inesperado ao exibir esta tela.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[BLACK STREAM] Erro capturado na interface:', error, info);
  }

  private handleRetry = () => {
    this.setState({ hasError: false, errorMessage: null });
  };

  private handleBack = () => {
    this.setState({ hasError: false, errorMessage: null });
    this.props.onResetToHome?.();
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        role="alert"
        className="min-h-[320px] w-full flex items-center justify-center p-6 bg-[#060608] text-[#F7F7F8]"
      >
        <div className="w-full max-w-md rounded-2xl border border-red-500/35 bg-[#10090D] p-6 space-y-4 shadow-2xl">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-red-500/15 border border-red-500/35 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5 text-[#EF4444]" />
            </div>
            <div className="min-w-0 space-y-1">
              <h2 className="font-display text-base font-bold text-white">
                {this.props.fallbackTitle ?? 'Não foi possível abrir esta tela'}
              </h2>
              <p className="text-xs text-[#A1A1AA] leading-relaxed">
                O aplicativo impediu que a tela ficasse preta. Tente recarregar esta visualização ou voltar ao início.
              </p>
              {this.state.errorMessage && (
                <p className="text-[11px] font-mono-tabular text-[#FCA5A5] break-words pt-1">
                  {this.state.errorMessage}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={this.handleRetry}
              className="min-h-[38px] px-4 rounded-xl bg-[#DC2626] hover:bg-[#B91C1C] text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Tentar novamente
            </button>
            {this.props.onResetToHome && (
              <button
                type="button"
                onClick={this.handleBack}
                className="min-h-[38px] px-4 rounded-xl border border-white/[0.14] bg-white/[0.04] hover:bg-white/[0.08] text-xs font-medium text-[#E4E4E7] cursor-pointer"
              >
                {this.props.resetLabel ?? 'Voltar ao início'}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
}
