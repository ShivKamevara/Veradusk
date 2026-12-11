import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    // The optional, deferred WebLLM runtime is shipped upstream as one large bundle.
    chunkSizeWarningLimit: 7000,
    rollupOptions: {
      onwarn(warning, defaultHandler) {
        const source = warning.id?.replaceAll('\\', '/') ?? '';
        if (warning.code === 'INVALID_ANNOTATION' && source.includes('node_modules/zod/')) return;
        defaultHandler(warning);
      },
      output: {
        manualChunks(id) {
          if (id.includes('/node_modules/@mlc-ai/web-llm/')) return 'web-llm';
        },
      },
    },
  },
});
