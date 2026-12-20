import { defineConfig, type PreviewServer, type ViteDevServer } from 'vite';

// Only the opt-in CPU first frame shares memory with its workers.
function isolateHybrid({ middlewares }: ViteDevServer | PreviewServer) {
  middlewares.use((req, res, next) => {
    const url = req.url ?? '';
    if (url.startsWith('/?') || url.startsWith('/index.html?')) {
      const params = new URLSearchParams(url.slice(url.indexOf('?') + 1));
      if (params.get('renderer') === 'hybrid' && !params.has('world')) {
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
        res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
      }
    }
    next();
  });
}

export default defineConfig({
  plugins: [{
    name: 'four-hybrid-isolation',
    configureServer: isolateHybrid,
    configurePreviewServer: isolateHybrid,
  }],
});
