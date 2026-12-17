import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = { children: ReactNode; whole?: boolean };
type State = { error: Error | null };

/**
 * Catches a crash while drawing, so one broken screen shows what went wrong
 * and a way out, instead of leaving a blank screen.
 * Set `whole` for the outermost one: its way out reloads the app at Home.
 */
export class Crash extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("josh-os: a screen crashed", error, info.componentStack);
  }

  private recover = (): void => {
    if (this.props.whole) {
      location.replace(`${location.pathname}#/home`);
      location.reload();
      return;
    }
    location.hash = "#/home";
    this.setState({ error: null });
  };

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="crash glass" role="alert">
        <h2>Something broke on this screen</h2>
        <pre>{error.message || String(error)}</pre>
        <div className="crash-actions">
          <button type="button" className="btn btn-primary" onClick={this.recover}>
            Back to Home
          </button>
          <button type="button" className="btn" onClick={() => location.reload()}>
            Reload
          </button>
        </div>
      </div>
    );
  }
}
