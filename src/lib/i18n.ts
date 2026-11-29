import type { AppLocale } from '../../shared/domain';

export const TRANSLATIONS: Record<AppLocale, Record<string, string>> = {
  en: {
    'nav.overview': 'Overview',
    'nav.content': 'Content Studio',
    'nav.assets': 'Asset Library',
    'nav.publishing': 'Publishing',
    'nav.calendar': 'Calendar',
    'nav.analytics': 'Analytics',
    'nav.comments': 'Comments',
    'nav.intelligence': 'Intelligence',
    'nav.channelIdentity': 'Channel Identity',
    'nav.connections': 'Connected Accounts',
    'nav.settings': 'Settings',
    'action.newProject': 'New Project',
    'action.searchPlaceholder': 'Search projects, ideas, assets, sources...',
    'action.signOut': 'Sign out',
    'action.switchLive': 'Switch to Live Account',
    'demo.banner':
      'DEMO WORKSPACE — Isolated sample records and synthetic DEMO analytics. Live workspaces are never mixed with DEMO data.',
    'workspace.label': 'Workspace',
    'workspace.liveManual': 'Live · Manual-First',
    'workspace.demoIsolated': 'DEMO Isolated Workspace',
    'notifications.title': 'Notifications',
    'notifications.empty': 'No notifications yet.',
    'notifications.markAll': 'Mark all read',
    'search.title': 'Global Workspace Search',
    'search.noResults': 'No matching records found in this workspace.',
  },
  id: {
    'nav.overview': 'Ringkasan',
    'nav.content': 'Studio Konten',
    'nav.assets': 'Pustaka Aset',
    'nav.publishing': 'Publikasi',
    'nav.calendar': 'Kalender Editorial',
    'nav.analytics': 'Analitik',
    'nav.comments': 'Komentar',
    'nav.intelligence': 'Inteligensi',
    'nav.channelIdentity': 'Identitas Kanal',
    'nav.connections': 'Akun Terhubung',
    'nav.settings': 'Pengaturan',
    'action.newProject': 'Proyek Baru',
    'action.searchPlaceholder': 'Cari proyek, ide, aset, sumber riset...',
    'action.signOut': 'Keluar',
    'action.switchLive': 'Beralih ke Akun Live',
    'demo.banner':
      'RUANG KERJA DEMO — Data contoh terisolasi dan analitik DEMO sintetis. Ruang kerja Live tidak pernah bercampur dengan data DEMO.',
    'workspace.label': 'Ruang Kerja',
    'workspace.liveManual': 'Live · Manual-First',
    'workspace.demoIsolated': 'Ruang Kerja DEMO Terisolasi',
    'notifications.title': 'Notifikasi',
    'notifications.empty': 'Belum ada notifikasi.',
    'notifications.markAll': 'Tandai semua dibaca',
    'search.title': 'Pencarian Global Ruang Kerja',
    'search.noResults': 'Tidak ada data yang cocok di ruang kerja ini.',
  },
};

export function t(locale: AppLocale, key: string): string {
  return TRANSLATIONS[locale]?.[key] ?? TRANSLATIONS.en[key] ?? key;
}
