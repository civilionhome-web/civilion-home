import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { cpSync, existsSync } from 'node:fs';

// VITE_COMPANY picks the company (kerala | dubai); unset = Kerala, exactly as before.
const company = (process.env.VITE_COMPANY || 'kerala').toLowerCase();
const APP_NAMES = { kerala: 'Civilion Home', dubai: 'CiviLion Home' };

// For any company other than Kerala: swap the app name in index.html and copy that
// company's logos, icons and manifest from companies/<name>/public over the Kerala ones.
function companyFiles() {
  let outDir = 'dist';
  return {
    name: 'company-files',
    configResolved(c) { outDir = c.build.outDir; },
    transformIndexHtml(html) {
      return company === 'kerala' ? html : html.replaceAll('Civilion Home', APP_NAMES[company] || APP_NAMES.kerala);
    },
    closeBundle() {
      const dir = `companies/${company}/public`;
      if (company !== 'kerala' && existsSync(dir)) cpSync(dir, outDir, { recursive: true });
    },
  };
}

export default defineConfig({
  // On GitHub Pages the site may live at /<repo-name>/ — the deploy workflow sets VITE_BASE.
  base: process.env.VITE_BASE || '/',
  plugins: [react(), companyFiles()],
  build: {
    chunkSizeWarningLimit: 900,
  },
});
