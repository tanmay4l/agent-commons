import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
export default defineConfig({ plugins: [react()], build: { license: { fileName: 'dependency-licenses.md' }, chunkSizeWarningLimit: 800, assetsInlineLimit: 0 }, server: { proxy: { '/v1': 'http://127.0.0.1:8900', '/join.md': 'http://127.0.0.1:8900' } } });
