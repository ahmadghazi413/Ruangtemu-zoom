import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  HelpCircle,
  Info,
  Mail,
  Plus,
  Video,
} from 'lucide-react';
import { tr, type AppLang } from '../utils/i18n';
import { ZiiYouLogo } from './ZiiYouLogo';

export type InfoPageKey = 'about' | 'faq' | 'contact';

export const INFO_PAGE_HASH: Record<InfoPageKey, string> = {
  about: '#tentang',
  faq: '#faq',
  contact: '#support',
};

export function parseInfoPageFromHash(hash: string): InfoPageKey | null {
  const clean = hash.trim().toLowerCase();
  if (clean === '#tentang' || clean === '#about') return 'about';
  if (clean === '#faq') return 'faq';
  if (clean === '#support' || clean === '#kontak' || clean === '#contact') return 'contact';
  return null;
}

interface InfoSubPageProps {
  page: InfoPageKey;
  lang: AppLang;
  onNavigate: (page: InfoPageKey | null) => void;
  onStartNewMeeting: () => void;
  onJoinMeeting: () => void;
  onCopyText: (value: string) => Promise<boolean>;
}

export const InfoSubPage: React.FC<InfoSubPageProps> = ({
  page,
  lang,
  onNavigate,
  onStartNewMeeting,
  onJoinMeeting,
  onCopyText,
}) => {
  const [openFaqIdx, setOpenFaqIdx] = useState<number | null>(0);
  const [emailCopied, setEmailCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopyEmail = async () => {
    if (await onCopyText('supportziiyou@gmail.com')) {
      setEmailCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setEmailCopied(false);
        copyTimerRef.current = null;
      }, 2000);
    }
  };

  const highlights = [
    {
      title: tr(lang, 'Langsung Pakai', 'Instant Access'),
      desc: tr(
        lang,
        'Cukup buka link di HP, laptop, atau komputer tanpa instalasi yang rumit.',
        'Simply open the link on your phone, laptop, or desktop with no complicated installation.',
      ),
    },
    {
      title: tr(lang, 'Suara & Video Jernih', 'Crystal-Clear Audio & Video'),
      desc: tr(
        lang,
        'Koneksi stabil untuk diskusi kecil hingga rapat skala besar.',
        'Stable connection for small catch-ups to large team meetings.',
      ),
    },
    {
      title: tr(lang, 'Kolaborasi Lengkap', 'Complete Collaboration'),
      desc: tr(
        lang,
        'Berbagi layar, presentasi materi (PDF/Word/Excel/PPT/gambar), coret-coret anotasi bersama, chat real-time, dan kunci sandi ruang rapat.',
        'Screen sharing, document presentations (PDF/Word/Excel/PPT/images), live annotations, real-time chat, and password-protected rooms.',
      ),
    },
    {
      title: tr(lang, 'Rekaman Rapat hingga 60 Menit', 'Up to 60-Minute Recordings'),
      desc: tr(
        lang,
        'Tersimpan sementara 24 jam di browser dan dapat diunduh langsung dalam format MP4/WebM (atau diunggah ke Google Drive).',
        'Saved temporarily for 24 hours in your browser and downloadable as MP4/WebM (or uploaded to Google Drive).',
      ),
    },
    {
      title: tr(lang, 'Praktis & Fleksibel', 'Simple & Flexible'),
      desc: tr(
        lang,
        'Bisa langsung gabung sebagai tamu, atau login Google untuk menjadwalkan rapat dan menyimpan catatan.',
        'Join instantly as a guest, or sign in with Google to schedule meetings and save notes.',
      ),
    },
  ];

  const faqs = [
    {
      q: tr(
        lang,
        'Apakah harus menginstal aplikasi untuk memakai ZiiYou!?',
        'Do I need to install an app to use ZiiYou!?',
      ),
      a: tr(
        lang,
        'Tidak perlu. Anda bisa langsung membuka ZiiYou! lewat browser di HP maupun komputer.',
        'No installation required. You can open ZiiYou! directly in your mobile or desktop browser.',
      ),
    },
    {
      q: tr(
        lang,
        'Apakah harus login untuk ikut rapat?',
        'Do I have to sign in to join a meeting?',
      ),
      a: tr(
        lang,
        'Tidak wajib. Anda cukup mengisi nama lalu gabung menggunakan kode rapat. Login Google diperlukan bila Anda ingin menjadwalkan rapat atau menyimpan riwayat/catatan rapat.',
        'Not required. Just enter your name and join with the room code. Sign in with Google when you want to schedule meetings or save meeting history and notes.',
      ),
    },
    {
      q: tr(
        lang,
        'Berapa lama durasi maksimal rekaman rapat?',
        'What is the maximum meeting recording duration?',
      ),
      a: tr(
        lang,
        'Setiap sesi rekaman mendukung durasi hingga 60 menit dan tersimpan sementara selama 24 jam di perangkat Anda sebelum otomatis dibersihkan.',
        'Each recording session supports up to 60 minutes and is kept temporarily for 24 hours on your device before being automatically cleaned up.',
      ),
    },
    {
      q: tr(
        lang,
        'Bagaimana jika suara peserta tidak terdengar?',
        'What should I do if I cannot hear other participants?',
      ),
      a: tr(
        lang,
        'Pastikan izin mikrofon/speaker di browser aktif, lalu tekan tombol Aktifkan Suara bila muncul di layar rapat.',
        'Make sure microphone and audio permissions are enabled in your browser, then tap the Enable Audio button if it appears in the meeting room.',
      ),
    },
    {
      q: tr(
        lang,
        'Apakah ruang rapat bisa dikunci agar aman?',
        'Can I lock a meeting room for privacy?',
      ),
      a: tr(
        lang,
        'Bisa. Saat membuat atau menjadwalkan rapat, Anda dapat menambahkan kata sandi ruang rapat.',
        'Yes. When starting or scheduling a meeting, you can add a room password.',
      ),
    },
  ];

  const tabs: Array<{
    key: InfoPageKey;
    label: string;
    icon: React.ReactNode;
    activeClass: string;
  }> = [
    {
      key: 'about',
      label: tr(lang, 'Tentang ZiiYou!', 'About ZiiYou!'),
      icon: <Info className="w-3.5 h-3.5 text-[#6D5CE7] dark:text-[#A78BFA]" />,
      activeClass: 'bg-white dark:bg-zinc-800 text-[#6D5CE7] dark:text-[#A78BFA] shadow-xs border border-slate-200 dark:border-zinc-700',
    },
    {
      key: 'faq',
      label: 'FAQ',
      icon: <HelpCircle className="w-3.5 h-3.5 text-[#10B981]" />,
      activeClass: 'bg-white dark:bg-zinc-800 text-[#10B981] shadow-xs border border-slate-200 dark:border-zinc-700',
    },
    {
      key: 'contact',
      label: tr(lang, 'Kontak Support', 'Contact Support'),
      icon: <Mail className="w-3.5 h-3.5 text-[#EA580C]" />,
      activeClass: 'bg-white dark:bg-zinc-800 text-[#EA580C] shadow-xs border border-slate-200 dark:border-zinc-700',
    },
  ];

  return (
    <div className="w-full max-w-[920px] mx-auto px-3 sm:px-6 py-5 sm:py-8 space-y-5">
      {/* Top Sub-page Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => onNavigate(null)}
          className="h-9 px-3 rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800 text-xs font-semibold text-slate-700 dark:text-zinc-200 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>{tr(lang, 'Kembali ke Beranda', 'Back to Home')}</span>
        </button>

        <nav
          aria-label={tr(lang, 'Navigasi sub-halaman', 'Sub-page navigation')}
          className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-zinc-900/90 border border-slate-200 dark:border-zinc-800"
        >
          {tabs.map((tab) => {
            const active = page === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => onNavigate(tab.key)}
                aria-current={active ? 'page' : undefined}
                className={`h-8 px-2.5 sm:px-3 rounded-lg text-[11px] sm:text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? tab.activeClass
                    : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-slate-100 border border-transparent'
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      {/* ABOUT SUB-PAGE */}
      {page === 'about' && (
        <article className="space-y-5">
          <section className="rounded-2xl bg-gradient-to-br from-[#6D5CE7]/10 via-white to-[#2BB8B3]/10 dark:from-[#6D5CE7]/20 dark:via-zinc-900 dark:to-[#2BB8B3]/15 border border-slate-200 dark:border-zinc-800 p-5 sm:p-8 space-y-4">
            <div className="inline-flex items-center gap-2.5">
              <ZiiYouLogo className="w-9 h-9" showWordmark size="md" />
            </div>
            <h1 className="text-xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white leading-tight">
              {tr(
                lang,
                'Bertemu Lebih Mudah, Kolaborasi Tanpa Ribet.',
                'Meet Smarter, Collaborate Effortlessly.',
              )}
            </h1>
            <p className="text-sm sm:text-base text-slate-600 dark:text-zinc-300 leading-relaxed max-w-[680px]">
              {tr(
                lang,
                'ZiiYou! adalah platform rapat online modern yang dirancang agar Anda bisa langsung terhubung kapan saja dan di mana saja — cukup melalui browser tanpa perlu instalasi yang rumit.',
                'ZiiYou! is a modern online meeting platform designed so you can connect anytime, anywhere — right from your browser with no complicated installation.',
              )}
            </p>
            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={onStartNewMeeting}
                className="h-10 px-4 rounded-xl bg-[#EA580C] hover:bg-[#DC4A09] text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 shadow-sm transition-colors cursor-pointer"
              >
                <Video className="w-4 h-4" />
                <span>{tr(lang, 'Mulai Rapat Baru', 'Start New Meeting')}</span>
              </button>
              <button
                type="button"
                onClick={onJoinMeeting}
                className="h-10 px-4 rounded-xl bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800 border border-slate-300 dark:border-zinc-700 text-slate-800 dark:text-slate-100 text-xs sm:text-sm font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4 text-[#0D9488]" />
                <span>{tr(lang, 'Gabung Ruang', 'Join Room')}</span>
              </button>
            </div>
          </section>

          <section className="space-y-3">
            <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100">
              {tr(lang, 'Keunggulan Utama ZiiYou!', 'Key Highlights of ZiiYou!')}
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {highlights.map((item) => (
                <div
                  key={item.title}
                  className="rounded-2xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 p-4 flex items-start gap-3 shadow-xs"
                >
                  <CheckCircle2 className="w-5 h-5 text-[#10B981] shrink-0 mt-0.5" />
                  <div className="space-y-1 min-w-0">
                    <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                      {item.title}
                    </h3>
                    <p className="text-xs sm:text-[13px] text-slate-600 dark:text-zinc-300 leading-relaxed">
                      {item.desc}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </article>
      )}

      {/* FAQ SUB-PAGE */}
      {page === 'faq' && (
        <article className="space-y-4">
          <div className="rounded-2xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 p-5 sm:p-6 space-y-1.5">
            <div className="inline-flex items-center gap-2 text-[#10B981] text-xs font-semibold">
              <HelpCircle className="w-4 h-4" />
              <span>{tr(lang, 'Pusat Bantuan', 'Help Center')}</span>
            </div>
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              {tr(lang, 'FAQ — Pertanyaan Umum', 'FAQ — Frequently Asked Questions')}
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-zinc-300">
              {tr(
                lang,
                'Jawaban cepat seputar penggunaan ruang rapat, akun, audio/video, dan rekaman di ZiiYou!.',
                'Quick answers about meeting rooms, accounts, audio/video, and recordings on ZiiYou!.',
              )}
            </p>
          </div>

          <div className="space-y-2.5">
            {faqs.map((faq, idx) => {
              const isOpen = openFaqIdx === idx;
              return (
                <div
                  key={faq.q}
                  className="rounded-2xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden shadow-xs"
                >
                  <button
                    type="button"
                    onClick={() => setOpenFaqIdx(isOpen ? null : idx)}
                    aria-expanded={isOpen}
                    className="w-full px-4 sm:px-5 py-4 flex items-center justify-between gap-3 text-left text-sm font-semibold text-slate-900 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-zinc-800/70 transition-colors cursor-pointer"
                  >
                    <span>{faq.q}</span>
                    <ChevronDown
                      className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${
                        isOpen ? 'rotate-180 text-[#6D5CE7]' : ''
                      }`}
                    />
                  </button>
                  {isOpen && (
                    <div className="px-4 sm:px-5 pb-4 pt-2 text-xs sm:text-sm text-slate-600 dark:text-zinc-300 leading-relaxed border-t border-slate-100 dark:border-zinc-800">
                      {faq.a}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="rounded-2xl bg-slate-100/80 dark:bg-zinc-900/70 border border-slate-200 dark:border-zinc-800 p-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs sm:text-sm text-slate-600 dark:text-zinc-300">
              {tr(
                lang,
                'Belum menemukan jawaban yang Anda cari?',
                'Still looking for an answer?',
              )}
            </p>
            <button
              type="button"
              onClick={() => onNavigate('contact')}
              className="h-9 px-3.5 rounded-lg bg-[#6D5CE7] hover:bg-[#5B46E5] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Mail className="w-3.5 h-3.5" />
              <span>{tr(lang, 'Hubungi Support', 'Contact Support')}</span>
            </button>
          </div>
        </article>
      )}

      {/* CONTACT SUPPORT SUB-PAGE */}
      {page === 'contact' && (
        <article className="max-w-[640px] mx-auto space-y-4">
          <div className="rounded-2xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 p-5 sm:p-7 space-y-5 shadow-xs">
            <div className="space-y-2">
              <div className="inline-flex items-center gap-2 text-[#EA580C] text-xs font-semibold">
                <Mail className="w-4 h-4" />
                <span>{tr(lang, 'Kontak Support', 'Contact Support')}</span>
              </div>
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                {tr(
                  lang,
                  'Butuh bantuan atau punya pertanyaan seputar ZiiYou!?',
                  'Need help or have questions about ZiiYou!?',
                )}
              </h1>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-zinc-300 leading-relaxed">
                {tr(
                  lang,
                  'Tim dukungan kami siap membantu kendala teknis, masukan fitur, atau kerja sama melalui email resmi di bawah ini.',
                  'Our support team is ready to help with technical issues, feature feedback, or partnerships via our official email below.',
                )}
              </p>
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 p-3.5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-lg bg-[#EA580C]/10 text-[#EA580C] flex items-center justify-center shrink-0">
                  <Mail className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                    {tr(lang, 'Email Dukungan Resmi', 'Official Support Email')}
                  </p>
                  <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                    supportziiyou@gmail.com
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleCopyEmail()}
                className="h-8 px-3 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 text-[11px] font-semibold text-slate-700 dark:text-zinc-200 inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
              >
                {emailCopied ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-[#10B981]" />
                    <span>{tr(lang, 'Tersalin', 'Copied')}</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>{tr(lang, 'Salin Email', 'Copy Email')}</span>
                  </>
                )}
              </button>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5">
              <a
                href={`mailto:supportziiyou@gmail.com?subject=${encodeURIComponent(
                  tr(lang, 'Bantuan ZiiYou!', 'ZiiYou! Support'),
                )}`}
                className="flex-1 h-11 rounded-xl bg-[#6D5CE7] hover:bg-[#5B46E5] text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
              >
                <Mail className="w-4 h-4" />
                <span>{tr(lang, 'Kirim Email ke Support', 'Email Support')}</span>
              </a>
              <button
                type="button"
                onClick={() => onNavigate('faq')}
                className="h-11 px-4 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800 text-slate-700 dark:text-zinc-200 text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <HelpCircle className="w-4 h-4 text-[#10B981]" />
                <span>{tr(lang, 'Lihat FAQ', 'View FAQ')}</span>
              </button>
            </div>
          </div>
        </article>
      )}
    </div>
  );
};
