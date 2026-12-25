/** @type {import('tailwindcss').Config} */

// Colours that live in CSS variables flip to ink-on-shell inside a `.plate` that
// has focus, or anything `.on-plate`. They take no `/opacity` modifier.
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        core: '#0C1226',
        shell: '#E3E6EC',
        ink: '#141A2E',
        bay: 'var(--bay)',
        line: 'var(--line)',
        fill: 'var(--fill)',
        fg: 'var(--fg)',
        dim: 'var(--fg-dim)',
        faint: 'var(--fg-faint)',
        light: 'var(--light)',
        held: 'var(--held)',
        fault: 'var(--fault)',
        signal: '#0070D1',
        'ps-blue': '#0095FF',
        'ps-black': '#0C1226',
        // The neutral scale leans to the core blue, so nothing looks pasted in.
        zinc: {
          50: '#F7F9FC', 100: '#EEF1F8', 200: '#DDE3F0', 300: '#C6CFE5', 400: '#A9B4D0',
          500: '#8995B8', 600: '#66719A', 700: '#3A4570', 800: '#1D2849', 900: '#161F3A', 950: '#0C1226',
        },
      },
      borderRadius: {
        control: '0.625rem',
        tile: '0.875rem',
      },
      fontFamily: {
        display: ['"Sofia Sans Condensed"', 'system-ui', 'sans-serif'],
        sans: ['"Sofia Sans"', 'system-ui', '-apple-system', '"Segoe UI"', 'Roboto', 'sans-serif'],
      },
    },
  },
  plugins: [],
}
