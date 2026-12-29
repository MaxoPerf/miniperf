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
  // Google Ads counts this event as a conversion. The copied text itself is never sent.
  window.trackCopy = (text, copy_method) => {
    const command = /^.*\b(npm|npx)\b.*[^/]@maxoperf\/miniperf(?![\w-])/m.exec(text);
    if (command) window.gtag('event', 'miniperf_command_copy', {command_type: command[1], copy_method});
  };
  document.addEventListener('copy', () => {
    const text = String(getSelection());
    // Someone who copies a whole page is not installing.
    if (text.length <= 500) window.trackCopy(text, 'manual');
  });
})();
