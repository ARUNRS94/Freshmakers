import { Component, type ErrorInfo, type ReactNode } from 'react';
import { reportError } from '../lib/log';

/** Keeps one broken screen from blanking the whole app; the menu stays usable */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null; ref?: string }> {
  state = { error: null as Error | null, ref: undefined as string | undefined };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    reportError('screen', error, info.componentStack ?? undefined).then((ref) => ref && this.setState({ ref }));
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="card card-body stack" role="alert">
        <h3>Something went wrong on this screen</h3>
        <p className="muted">Your other work is safe. Reload the page, or choose another screen from the menu.</p>
        {this.state.ref && <p className="small">This has been recorded. Reference: <strong>{this.state.ref}</strong></p>}
        <div><button className="btn" onClick={() => window.location.reload()}>Reload</button></div>
      </div>
    );
  }
}
