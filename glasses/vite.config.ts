import react from '@vitejs/plugin-react';
import {defineConfig} from 'vite';

export default defineConfig({
  // Relative asset URLs so the build works from any path.
  base: './',
  plugins: [react()],
});
