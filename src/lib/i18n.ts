import type { AppLocale } from '../../shared/domain';

export const TRANSLATIONS: Record<AppLocale, Record<string, string>> = {
  en: {
    'nav.overview': 'Beranda',
    'nav.content': 'Konten',
    'nav.publishing': 'Publish',
    'nav.analytics': 'Analytics',
    'nav.settings': 'Settings',
    'action.newProject': 'Konten Baru',
    'action.searchPlaceholder': 'Cari proyek, ide, video, klaim...',
    'action.signOut': 'Keluar',
    'action.switchLive': 'Beralih ke Akun Live',
    'demo.banner':
      'DEMO WORKSPACE — Data contoh terisolasi. Akun Live tidak pernah bercampur dengan data DEMO.',
    'workspace.label': 'Workspace',
    'workspace.liveManual': 'Live · Editorial',
    'workspace.demoIsolated': 'DEMO Terisolasi',
    'notifications.title': 'Notifikasi',
    'notifications.empty': 'Belum ada notifikasi.',
    'notifications.markAll': 'Tandai semua dibaca',
    'search.title': 'Pencarian Workspace',
    'search.noResults': 'Tidak ada data yang cocok di workspace ini.',
  },
  id: {
    'nav.overview': 'Beranda',
    'nav.content': 'Konten',
    'nav.publishing': 'Publish',
    'nav.analytics': 'Analytics',
    'nav.settings': 'Settings',
    'action.newProject': 'Konten Baru',
    'action.searchPlaceholder': 'Cari proyek, ide, video, klaim...',
    'action.signOut': 'Keluar',
    'action.switchLive': 'Beralih ke Akun Live',
    'demo.banner':
      'RUANG KERJA DEMO — Data contoh terisolasi. Ruang kerja Live tidak pernah bercampur dengan data DEMO.',
    'workspace.label': 'Workspace',
    'workspace.liveManual': 'Live · Editorial',
    'workspace.demoIsolated': 'DEMO Terisolasi',
    'notifications.title': 'Notifikasi',
    'notifications.empty': 'Belum ada notifikasi.',
    'notifications.markAll': 'Tandai semua dibaca',
    'search.title': 'Pencarian Workspace',
    'search.noResults': 'Tidak ada data yang cocok di ruang kerja ini.',
  },
};

export function t(locale: AppLocale, key: string): string {
  return TRANSLATIONS[locale]?.[key] ?? TRANSLATIONS.id[key] ?? key;
}
