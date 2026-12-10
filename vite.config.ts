import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// Der Build erzeugt eine einzige HTML-Datei (dist/index.html), die per Doppelklick offline läuft.
export default defineConfig({
  base: './',
  plugins: [viteSingleFile()],
});
