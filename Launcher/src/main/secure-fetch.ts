/** Release metadata and executable archives must stay on HTTPS through every redirect. */
export function secureHttpsFetch(fetchImpl: typeof fetch = fetch): typeof fetch {
  return async (input, options) => {
    let url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    for (let redirects = 0; redirects <= 5; redirects++) {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password)
        throw new Error('Le téléchargement des mises à jour exige une URL HTTPS sans identifiants.');
      const response = await fetchImpl(url, { ...options, redirect: 'manual' });
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw new Error('La redirection du téléchargement ne contient pas de destination.');
      url = new URL(location, url).href;
    }
    throw new Error('Le téléchargement des mises à jour contient trop de redirections.');
  };
}
