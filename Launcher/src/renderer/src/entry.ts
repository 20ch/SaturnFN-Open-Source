async function start() {
  if (import.meta.env.DEV && import.meta.env.MODE === 'launcher-preview' && !window.saturn) {
    const params = new URLSearchParams(location.search);
    if (!params.has('connexion')) {
      const [{ createMockApi }, { withPreviewData }] = await Promise.all([import('@/lib/mock'), import('./preview')]);
      window.saturn = withPreviewData(createMockApi(params.get('mock') === 'new' ? 'new' : 'ready', {
        language: params.get('lang') === 'en' ? 'en' : 'fr',
        partial: params.has('partial'),
        updates: params.has('updates'),
      }));
    }
  }

  await import('./main');
}

void start();
