'use strict';

// Copy shown by the main process itself: native dialogs, notifications and the
// startup error box. Messages sent to the renderer stay English keys and are
// translated there (src/services/i18nCatalogue.ts).
const HOST_PT_PT = Object.freeze({
  'Choose playlist file': 'Escolher ficheiro da lista',
  'Choose guide file': 'Escolher ficheiro do guia TV',
  'Playlist': 'Lista',
  'XMLTV guide': 'Guia XMLTV',
  'Choose recordings folder': 'Escolher pasta de gravações',
  'Export backup': 'Exportar cópia de segurança',
  'Import backup': 'Importar cópia de segurança',
  'Freaky IPTV backup': 'Cópia de segurança do Freaky IPTV',
  'Save statistics image': 'Guardar imagem das estatísticas',
  'PNG image': 'Imagem PNG',
  'Export diagnostics': 'Exportar diagnóstico',
  'Freaky IPTV could not start': 'Não foi possível iniciar o Freaky IPTV',
  'An unexpected error stopped Freaky IPTV from starting. Restart the app to try again.':
    'Um erro inesperado impediu o Freaky IPTV de iniciar. Reinicia a aplicação para tentar novamente.',
  'Freaky IPTV · {time}': 'Freaky IPTV · {time}'
});

const LANGUAGES = new Set(['system', 'en', 'pt-PT']);

/** Same rules as the renderer's resolveAppLocale. */
function resolveHostLocale(language, systemLanguages = []) {
  if (language === 'en') return 'en-US';
  if (language === 'pt-PT') return 'pt-PT';
  for (const candidate of systemLanguages) {
    if (/^pt(?:-|$)/i.test(candidate)) return 'pt-PT';
    if (/^en(?:-|$)/i.test(candidate)) return 'en-US';
  }
  return 'en-US';
}

const interpolate = (text, params) =>
  text.replace(/\{(\w+)\}/g, (placeholder, name) => Object.hasOwn(params, name) ? String(params[name]) : placeholder);

/**
 * `systemLanguages` is read on each call so a system language change applies
 * while the app's language setting is "system".
 */
function createHostI18n({ systemLanguages = () => [] } = {}) {
  let language = 'system';
  const locale = () => resolveHostLocale(language, systemLanguages());
  return {
    setLanguage(value) { language = LANGUAGES.has(value) ? value : 'system'; },
    locale,
    t(text, params = {}) {
      const template = locale() === 'pt-PT' && Object.hasOwn(HOST_PT_PT, text) ? HOST_PT_PT[text] : text;
      return interpolate(template, params);
    },
    formatTime(date) {
      return new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit' }).format(date);
    }
  };
}

module.exports = { HOST_PT_PT, createHostI18n, resolveHostLocale };
