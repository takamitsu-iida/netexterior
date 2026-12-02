import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [tailwindcss()],
  appType: 'mpa',
  server: {
    watch: {
      ignored: ['**/dist-pages/**'],
    },
  },
  build: {
    rolldownOptions: {
      input: {
        rack: fileURLToPath(new URL('./index.html', import.meta.url)),
        ports: fileURLToPath(new URL('./ports/index.html', import.meta.url)),
      },
    },
  },
});
