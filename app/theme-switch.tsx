'use client';

import { useEffect, useState } from 'react';

const storageKey = 'courtside-theme';
type Theme = 'original' | 'warm';

function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
}

export default function ThemeSwitch() {
  const [theme, setTheme] = useState<Theme>('original');

  useEffect(() => {
    try {
      if (window.localStorage.getItem(storageKey) === 'warm') {
        applyTheme('warm');
        setTheme('warm');
      }
    } catch {
      // The switch still works when browser storage is unavailable.
    }
  }, []);

  function toggleTheme() {
    const next = theme === 'warm' ? 'original' : 'warm';
    applyTheme(next);
    setTheme(next);
    try {
      window.localStorage.setItem(storageKey, next);
    } catch {
      // Keep the selected theme for the current page.
    }
  }

  return (
    <button className="theme-switch" type="button" aria-pressed={theme === 'warm'} onClick={toggleTheme}>
      <span className="theme-swatch" aria-hidden="true" />
      Warm theme
    </button>
  );
}
