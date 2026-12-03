/**
 * Pansiyon Nöbet — Web Yer İmi (Bookmarklet) Yükleyicisi
 * Web uygulamasından sürüklenip yer imlerine eklenen buton bu dosyayı çağırarak
 * e-Okul Form Yardımcısını açık e-Okul / e-Pansiyon sekmesine yükler.
 */
(() => {
  try {
    if (window.__pnEokulAssistant && typeof window.__pnEokulAssistant.togglePanel === 'function') {
      window.__pnEokulAssistant.togglePanel();
      return;
    }

    const currentScript = document.currentScript;
    const baseUrl = (currentScript && currentScript.src)
      ? currentScript.src.replace(/\/bot-loader\.js(\?.*)?$/i, '')
      : (window.__PN_EOKUL_BASE_URL__ || '');

    if (!baseUrl) {
      alert('Pansiyon Nöbet e-Okul Botu kaynak adresi belirlenemedi.');
      return;
    }

    window.__PN_EOKUL_EMBEDDED_MODE__ = true;
    window.__PN_EOKUL_AUTO_OPEN__ = true;

    if (!document.getElementById('pn-eokul-ext-css')) {
      const link = document.createElement('link');
      link.id = 'pn-eokul-ext-css';
      link.rel = 'stylesheet';
      link.href = baseUrl + '/content.css?v=' + Date.now();
      (document.head || document.documentElement).appendChild(link);
    }

    const s = document.createElement('script');
    s.src = baseUrl + '/content.js?v=' + Date.now();
    s.onerror = () => {
      alert(
        'Tarayıcı güvenlik politikası (CSP) uzaktan bot yüklemesini engelledi.\n\n' +
        'Çözüm: Pansiyon Nöbet Web Programında "🚀 e-Okul Botu" penceresinden:\n' +
        '• "📋 Gömülü Bot Kodunu Kopyala" ile F12 → Console üzerinden doğrudan çalıştırabilir, VEYA\n' +
        '• "🧩 Chrome / Edge Eklentisini İndir" seçeneğini kullanabilirsiniz.'
      );
    };
    (document.head || document.documentElement).appendChild(s);
  } catch (err) {
    alert('e-Okul Botu başlatılamadı: ' + (err && err.message ? err.message : err));
  }
})();
