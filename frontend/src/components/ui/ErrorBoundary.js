import React from 'react';

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      errorInfo: null,
    };
    this.handleReload = this.handleReload.bind(this);
    this.handleReset = this.handleReset.bind(this);
    this.handleDismiss = this.handleDismiss.bind(this);
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    console.error('ErrorBoundary caught an error:', error, errorInfo);
    this.setState({ errorInfo });
    if (this.props.onError) {
      try {
        this.props.onError(error, errorInfo);
      } catch {
        /* ignore */
      }
    }
  }

  handleReload() {
    window.location.reload();
  }

  handleReset() {
    try {
      localStorage.clear();
      sessionStorage.clear();
    } catch {
      /* ignore */
    }
    window.location.reload();
  }

  handleDismiss() {
    this.setState({ hasError: false, error: null, errorInfo: null });
  }

  render() {
    if (this.state.hasError) {
      const { error, errorInfo } = this.state;
      const errorMessage = error?.message || String(error || 'Unknown error');
      const errorStack = error?.stack || '';
      const componentStack = errorInfo?.componentStack || '';

      const h = React.createElement;
      const button = (label, onClick, look) => h('button', {
        type: 'button', onClick,
        className: `plate inline-flex items-center justify-center min-h-[3rem] px-5 mr-3 mt-3 border border-transparent rounded-control font-display font-bold text-lg ${look}`,
      }, label);
      const details = `${errorStack || errorMessage}${componentStack ? `\n\nComponents:${componentStack}` : ''}`;

      // Plain English on purpose: the translations may be what failed.
      return h('div', { role: 'alert', className: 'min-h-full bg-core text-fg p-6 md:p-12' },
        h('div', { className: 'max-w-4xl mx-auto flex' },
          h('span', { className: 'status-light !h-auto', 'data-tone': 'fault', 'aria-hidden': true }),
          h('div', { className: 'ml-6 min-w-0 flex-1' },
            h('h1', { className: 'text-4xl md:text-5xl leading-none' }, this.props.title || 'Something went wrong'),
            h('p', { className: 'mt-4 text-lg leading-snug text-dim max-w-[65ch]' },
              'Payloads that are running are not affected. Reload the page first. If the error comes back, clear the settings saved in this browser.'),
            h('p', { className: 'mt-4 text-lg font-semibold text-fault break-words select-text' }, errorMessage),
            h('div', { className: 'mt-3 flex flex-wrap' },
              button('Reload page', this.handleReload, 'bg-signal text-white'),
              button('Clear saved settings and reload', this.handleReset, 'bg-fill text-fg'),
              this.props.canDismiss ? button('Try to continue', this.handleDismiss, 'bg-fill text-fg') : null
            ),
            h('p', { className: 'mt-8 text-base font-semibold text-dim' }, 'Details for a bug report'),
            h('pre', { className: 'field mt-2 p-4 max-h-72 overflow-auto whitespace-pre-wrap break-words select-text text-sm leading-normal font-mono' }, details)
          )
        )
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
