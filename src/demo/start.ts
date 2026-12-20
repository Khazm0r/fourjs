if (new URLSearchParams(location.search).has('world')) void import('./world');
else void import('./main');
