import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  // Relative asset URLs, so the build works under any path: GitHub Pages serves it below the repository name.
  base: './',
  build: {
    // The licenses of the bundled libraries have to accompany the published build.
    license: { fileName: 'licenses.md' },
  },
  plugins: [react()],
})
