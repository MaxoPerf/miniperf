// Only count public MiniPerf visits. The homepage hosts the Lab in a child frame.
(() => {
  if (window.self !== window.top || !['miniperf.io', 'www.miniperf.io'].includes(location.hostname)) return;
  const src = 'https://www.googletagmanager.com/gtm.js?id=GTM-WLGCCJ62';
  if (document.querySelector('script[src="' + src + '"]')) return;
  window.dataLayer = window.dataLayer || [];
  window.gtag = window.gtag || function gtag() { window.dataLayer.push(arguments); };
  window.gtag('js', new Date());
  const tag = document.createElement('script');
  tag.async = true;
  tag.src = src;
  document.head.appendChild(tag);
})();
