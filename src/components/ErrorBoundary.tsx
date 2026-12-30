import { Component, type ErrorInfo, type ReactNode } from 'react'
import { RotateCw } from 'lucide-react'
import OrbynLogo from './OrbynLogo'

interface ErrorBoundaryProps {
  children: ReactNode
}

interface ErrorBoundaryState {
  hasError: boolean
  message: string
}

export default class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Error inesperado en la interfaz de ViscoSquad.',
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Orbyn UI ErrorBoundary:', error, info.componentStack)
  }

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children
    }

    return (
      <div className="flex h-screen w-screen flex-col items-center justify-center bg-[#090B0E] p-6 text-slate-100 select-none">
        <div className="w-full max-w-md rounded-2xl border border-white/[0.08] bg-[#12161F] p-6 text-center shadow-2xl">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-white/[0.08] bg-[#0B0D11]">
            <OrbynLogo size={24} />
          </div>
          <h1 className="text-base font-bold text-white">Algo salió mal en la interfaz</h1>
          <p className="mt-1.5 text-xs leading-5 text-slate-400">
            ViscoSquad detectó un error inesperado al renderizar esta vista. Tus instancias, mundos y
            cuentas siguen intactos en disco.
          </p>
          {this.state.message && (
            <p className="mt-3 rounded-xl border border-white/[0.07] bg-[#0B0D11] px-3 py-2 font-mono text-[11px] text-rose-300 break-words">
              {this.state.message}
            </p>
          )}
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="sk-btn-primary mt-5 w-full justify-center py-2.5"
          >
            <RotateCw size={14} />
            <span>Recargar ViscoSquad</span>
          </button>
        </div>
      </div>
    )
  }
}
