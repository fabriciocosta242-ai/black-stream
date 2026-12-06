import { memo, useEffect, useId, useRef, useState } from 'react';
import type { AnimeThemeId } from '../lib/visualEffects';
import type { SidebarTab } from './Sidebar';

export interface AnimeCharacterSlot {
  id: string;
  name: string;
  avatarSrc: string;
  accentColor: string;
  glowColor: string;
  /** All 15 anime characters align identically on the right edge of each rectangle */
  portraitPosition: 'right-edge';
  /** Total loop duration in seconds (always includes ~2.0s calm rest pause at end) */
  cycleSeconds: number;
  /** 3D articulated full-body figure costume palette */
  outfit: {
    torso: string;
    torsoHighlight: string;
    trim: string;
    sleeves: string;
    pants: string;
    boots: string;
    skin: string;
    pattern?: 'checkered' | 'triangles' | 'suit' | 'kimono' | 'scarf' | 'hoodie';
    prop?: 'katana' | 'dual-katana' | 'hammer' | 'antlers' | 'straw-rim' | 'cursed-aura';
  };
}

/**
 * Cached official One Piece anime key visual poster fetched once per browser session
 * from public anime metadata APIs (AniList ID 21 / Jikan MAL ID 21) so the sidebar
 * displays a real existing One Piece anime visual (zero AI-generated pirates) with
 * automatic seamless fallback to the local authentic Straw Hat Crew asset.
 */
let cachedOfficialOnePiecePosterUrl: string | null = null;
let onePiecePosterFetchPromise: Promise<string | null> | null = null;

async function fetchOfficialOnePieceAnimePoster(): Promise<string | null> {
  if (cachedOfficialOnePiecePosterUrl) {
    return cachedOfficialOnePiecePosterUrl;
  }
  if (onePiecePosterFetchPromise) {
    return onePiecePosterFetchPromise;
  }
  onePiecePosterFetchPromise = (async () => {
    const candidates: string[] = [];
    try {
      const res = await fetch('https://graphql.anilist.co', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          query: '{ Media(id: 21, type: ANIME) { coverImage { extraLarge large } } }',
        }),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          data?: { Media?: { coverImage?: { extraLarge?: string; large?: string } } };
        };
        const cover = json?.data?.Media?.coverImage?.extraLarge || json?.data?.Media?.coverImage?.large;
        if (cover && /^https:\/\//.test(cover)) {
          candidates.push(cover);
        }
      }
    } catch {
      // Ignore network/CORS errors and try secondary source or local fallback
    }

    if (candidates.length === 0) {
      try {
        const res = await fetch('https://api.jikan.moe/v4/anime/21');
        if (res.ok) {
          const json = (await res.json()) as {
            data?: { images?: { jpg?: { large_image_url?: string } } };
          };
          const malPoster = json?.data?.images?.jpg?.large_image_url;
          if (malPoster && /^https:\/\//.test(malPoster)) {
            candidates.push(malPoster);
          }
        }
      } catch {
        // Ignore network errors and use local fallback
      }
    }

    for (const url of candidates) {
      const loaded = await new Promise<boolean>((resolve) => {
        const img = new Image();
        img.referrerPolicy = 'no-referrer';
        img.onload = () => resolve(img.naturalWidth > 120 && img.naturalHeight > 120);
        img.onerror = () => resolve(false);
        img.src = url;
      });
      if (loaded) {
        cachedOfficialOnePiecePosterUrl = url;
        return url;
      }
    }
    return null;
  })();

  return onePiecePosterFetchPromise;
}

export const ANIME_SIDEBAR_BACKGROUNDS: Record<AnimeThemeId, string> = {
  'one-piece': '/assets/anime/one-piece/sidebar.jpg',
  'chainsaw-man': '/assets/anime/chainsaw-man/sidebar.jpg',
  'demon-slayer': '/assets/anime/demon-slayer/sidebar.jpg',
  'jujutsu-kaisen': '/assets/anime/jujutsu-kaisen/sidebar.jpg',
  'black-clover': '/assets/anime/black-clover/sidebar.jpg',
  'vinland-saga': '/assets/anime/vinland-saga/sidebar.jpg',
  cyberpunk: '/assets/anime/cyberpunk/sidebar.jpg',
  'elfen-lied': '/assets/anime/elfen-lied/sidebar.jpg',
};

export const ANIME_CHARACTER_SLOTS: Record<
  AnimeThemeId,
  Record<SidebarTab, AnimeCharacterSlot>
> = {
  'one-piece': {
    home: {
      id: 'luffy',
      name: 'Luffy',
      avatarSrc: '/assets/anime/one-piece/luffy.jpg',
      accentColor: '#EF4444',
      glowColor: 'rgba(250, 204, 21, 0.58)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.2,
      outfit: {
        torso: '#DC2626',
        torsoHighlight: '#F87171',
        trim: '#FACC15',
        sleeves: '#DC2626',
        pants: '#1D4ED8',
        boots: '#92400E',
        skin: '#FDBA8C',
        prop: 'straw-rim',
      },
    },
    streams: {
      id: 'zoro',
      name: 'Zoro',
      avatarSrc: '/assets/anime/one-piece/zoro.jpg',
      accentColor: '#10B981',
      glowColor: 'rgba(16, 185, 129, 0.58)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.3,
      outfit: {
        torso: '#065F46',
        torsoHighlight: '#10B981',
        trim: '#34D399',
        sleeves: '#064E3B',
        pants: '#111827',
        boots: '#09090B',
        skin: '#F5C49E',
        prop: 'katana',
      },
    },
    personalization: {
      id: 'sanji',
      name: 'Sanji',
      avatarSrc: '/assets/anime/one-piece/sanji.jpg',
      accentColor: '#F59E0B',
      glowColor: 'rgba(249, 115, 22, 0.65)',
      portraitPosition: 'right-edge',
      cycleSeconds: 3.9,
      outfit: {
        torso: '#111318',
        torsoHighlight: '#3F3F46',
        trim: '#FACC15',
        sleeves: '#18181B',
        pants: '#09090B',
        boots: '#EA580C',
        skin: '#FAD2B0',
        pattern: 'suit',
      },
    },
    account: {
      id: 'usopp',
      name: 'Usopp',
      avatarSrc: '/assets/anime/one-piece/usopp.jpg',
      accentColor: '#84CC16',
      glowColor: 'rgba(132, 204, 22, 0.56)',
      portraitPosition: 'right-edge',
      cycleSeconds: 5.0,
      outfit: {
        torso: '#78350F',
        torsoHighlight: '#B45309',
        trim: '#FACC15',
        sleeves: '#F5C49E',
        pants: '#92400E',
        boots: '#451A03',
        skin: '#EAB68A',
        pattern: 'scarf',
      },
    },
    settings: {
      id: 'chopper',
      name: 'Chopper',
      avatarSrc: '/assets/anime/one-piece/chopper.jpg',
      accentColor: '#F472B6',
      glowColor: 'rgba(244, 114, 182, 0.58)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.2,
      outfit: {
        torso: '#A16207',
        torsoHighlight: '#CA8A04',
        trim: '#F472B6',
        sleeves: '#A16207',
        pants: '#991B1B',
        boots: '#292524',
        skin: '#B47B44',
        prop: 'antlers',
      },
    },
  },
  'chainsaw-man': {
    home: {
      id: 'denji',
      name: 'Denji (Chainsaw Man)',
      avatarSrc: '/assets/anime/chainsaw-man/denji.jpg',
      accentColor: '#EF4444',
      glowColor: 'rgba(239, 68, 68, 0.72)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.0,
      outfit: {
        torso: '#F8FAFC',
        torsoHighlight: '#FFFFFF',
        trim: '#DC2626',
        sleeves: '#E2E8F0',
        pants: '#09090B',
        boots: '#18181B',
        skin: '#F97316',
      },
    },
    streams: {
      id: 'power',
      name: 'Power',
      avatarSrc: '/assets/anime/chainsaw-man/power.jpg',
      accentColor: '#F43F5E',
      glowColor: 'rgba(244, 63, 94, 0.70)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.2,
      outfit: {
        torso: '#18181B',
        torsoHighlight: '#27272A',
        trim: '#F43F5E',
        sleeves: '#18181B',
        pants: '#09090B',
        boots: '#09090B',
        skin: '#FDE1CC',
      },
    },
    personalization: {
      id: 'aki',
      name: 'Aki Hayakawa',
      avatarSrc: '/assets/anime/chainsaw-man/aki.jpg',
      accentColor: '#3B82F6',
      glowColor: 'rgba(59, 130, 246, 0.68)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.4,
      outfit: {
        torso: '#09090B',
        torsoHighlight: '#18181B',
        trim: '#3B82F6',
        sleeves: '#09090B',
        pants: '#09090B',
        boots: '#09090B',
        skin: '#F5D0B5',
        prop: 'katana',
      },
    },
    account: {
      id: 'makima',
      name: 'Makima',
      avatarSrc: '/assets/anime/chainsaw-man/makima.jpg',
      accentColor: '#DC2626',
      glowColor: 'rgba(220, 38, 38, 0.74)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.5,
      outfit: {
        torso: '#F8FAFC',
        torsoHighlight: '#FFFFFF',
        trim: '#DC2626',
        sleeves: '#F1F5F9',
        pants: '#09090B',
        boots: '#09090B',
        skin: '#FDE2CC',
      },
    },
    settings: {
      id: 'kishibe',
      name: 'Kishibe',
      avatarSrc: '/assets/anime/chainsaw-man/kishibe.jpg',
      accentColor: '#A1A1AA',
      glowColor: 'rgba(220, 38, 38, 0.56)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.6,
      outfit: {
        torso: '#27272A',
        torsoHighlight: '#3F3F46',
        trim: '#DC2626',
        sleeves: '#18181B',
        pants: '#09090B',
        boots: '#09090B',
        skin: '#E6BA95',
      },
    },
  },
  'demon-slayer': {
    home: {
      id: 'tanjiro',
      name: 'Tanjiro',
      avatarSrc: '/assets/anime/demon-slayer/tanjiro.jpg',
      accentColor: '#06B6D4',
      glowColor: 'rgba(6, 182, 212, 0.65)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.4,
      outfit: {
        torso: '#059669',
        torsoHighlight: '#10B981',
        trim: '#111827',
        sleeves: '#047857',
        pants: '#111827',
        boots: '#E2E8F0',
        skin: '#FAD1B3',
        pattern: 'checkered',
        prop: 'katana',
      },
    },
    streams: {
      id: 'zenitsu',
      name: 'Zenitsu',
      avatarSrc: '/assets/anime/demon-slayer/zenitsu.jpg',
      accentColor: '#FACC15',
      glowColor: 'rgba(250, 204, 21, 0.72)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.1,
      outfit: {
        torso: '#F59E0B',
        torsoHighlight: '#FEF08A',
        trim: '#FFFFFF',
        sleeves: '#EAB308',
        pants: '#18181B',
        boots: '#E2E8F0',
        skin: '#FAD3B6',
        pattern: 'triangles',
        prop: 'katana',
      },
    },
    personalization: {
      id: 'shinobu',
      name: 'Shinobu',
      avatarSrc: '/assets/anime/demon-slayer/shinobu.jpg',
      accentColor: '#C084FC',
      glowColor: 'rgba(192, 132, 252, 0.68)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.4,
      outfit: {
        torso: '#F8FAFC',
        torsoHighlight: '#E9D5FF',
        trim: '#A855F7',
        sleeves: '#C084FC',
        pants: '#1E1B4B',
        boots: '#F8FAFC',
        skin: '#FDE7D8',
        pattern: 'kimono',
        prop: 'katana',
      },
    },
    account: {
      id: 'nezuko',
      name: 'Nezuko',
      avatarSrc: '/assets/anime/demon-slayer/nezuko.jpg',
      accentColor: '#F472B6',
      glowColor: 'rgba(244, 114, 182, 0.65)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.3,
      outfit: {
        torso: '#F472B6',
        torsoHighlight: '#FBCFE8',
        trim: '#EF4444',
        sleeves: '#18181B',
        pants: '#EC4899',
        boots: '#F8FAFC',
        skin: '#FDE1CC',
        pattern: 'kimono',
      },
    },
    settings: {
      id: 'inosuke',
      name: 'Inosuke',
      avatarSrc: '/assets/anime/demon-slayer/inosuke.jpg',
      accentColor: '#38BDF8',
      glowColor: 'rgba(56, 189, 248, 0.65)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.2,
      outfit: {
        torso: '#F5C49E',
        torsoHighlight: '#FDE1CC',
        trim: '#94A3B8',
        sleeves: '#F5C49E',
        pants: '#1E3A8A',
        boots: '#475569',
        skin: '#F5C49E',
        prop: 'dual-katana',
      },
    },
  },
  'jujutsu-kaisen': {
    home: {
      id: 'yuji',
      name: 'Yuji Itadori',
      avatarSrc: '/assets/anime/jujutsu-kaisen/yuji.jpg',
      accentColor: '#EF4444',
      glowColor: 'rgba(239, 68, 68, 0.65)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.2,
      outfit: {
        torso: '#1E293B',
        torsoHighlight: '#334155',
        trim: '#EF4444',
        sleeves: '#0F172A',
        pants: '#0F172A',
        boots: '#DC2626',
        skin: '#FAD2B2',
        pattern: 'hoodie',
      },
    },
    streams: {
      id: 'gojo',
      name: 'Satoru Gojo',
      avatarSrc: '/assets/anime/jujutsu-kaisen/gojo.jpg',
      accentColor: '#38BDF8',
      glowColor: 'rgba(56, 189, 248, 0.78)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.6,
      outfit: {
        torso: '#0F172A',
        torsoHighlight: '#334155',
        trim: '#38BDF8',
        sleeves: '#0B1120',
        pants: '#090D16',
        boots: '#05070B',
        skin: '#F8FAFC',
        prop: 'cursed-aura',
      },
    },
    personalization: {
      id: 'megumi',
      name: 'Megumi Fushiguro',
      avatarSrc: '/assets/anime/jujutsu-kaisen/megumi.jpg',
      accentColor: '#6366F1',
      glowColor: 'rgba(99, 102, 241, 0.65)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.5,
      outfit: {
        torso: '#1E1B4B',
        torsoHighlight: '#3730A3',
        trim: '#818CF8',
        sleeves: '#17153B',
        pants: '#0F172A',
        boots: '#09090B',
        skin: '#F8D4BA',
        prop: 'cursed-aura',
      },
    },
    account: {
      id: 'nobara',
      name: 'Nobara Kugisaki',
      avatarSrc: '/assets/anime/jujutsu-kaisen/nobara.jpg',
      accentColor: '#F97316',
      glowColor: 'rgba(249, 115, 22, 0.65)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.3,
      outfit: {
        torso: '#1E293B',
        torsoHighlight: '#334155',
        trim: '#F97316',
        sleeves: '#1E293B',
        pants: '#0F172A',
        boots: '#451A03',
        skin: '#FAD3B6',
        prop: 'hammer',
      },
    },
    settings: {
      id: 'sukuna',
      name: 'Sukuna',
      avatarSrc: '/assets/anime/jujutsu-kaisen/sukuna.jpg',
      accentColor: '#A855F7',
      glowColor: 'rgba(168, 85, 247, 0.74)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.4,
      outfit: {
        torso: '#E2E8F0',
        torsoHighlight: '#FFFFFF',
        trim: '#A855F7',
        sleeves: '#CBD5E1',
        pants: '#18181B',
        boots: '#09090B',
        skin: '#F5C4A0',
        pattern: 'kimono',
        prop: 'cursed-aura',
      },
    },
  },
  'black-clover': {
    home: {
      id: 'asta',
      name: 'Asta',
      avatarSrc: '/assets/anime/black-clover/asta.jpg',
      accentColor: '#EF4444',
      glowColor: 'rgba(239, 68, 68, 0.65)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.0,
      outfit: {
        torso: '#18181B',
        torsoHighlight: '#3F3F46',
        trim: '#D4AF37',
        sleeves: '#09090B',
        pants: '#18181B',
        boots: '#09090B',
        skin: '#F5C6A5',
        prop: 'katana',
      },
    },
    streams: {
      id: 'yuno',
      name: 'Yuno',
      avatarSrc: '/assets/anime/black-clover/yuno.jpg',
      accentColor: '#10B981',
      glowColor: 'rgba(16, 185, 129, 0.66)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.3,
      outfit: {
        torso: '#064E3B',
        torsoHighlight: '#10B981',
        trim: '#D4AF37',
        sleeves: '#0F172A',
        pants: '#09090B',
        boots: '#111827',
        skin: '#F6CCA8',
      },
    },
    personalization: {
      id: 'noelle',
      name: 'Noelle',
      avatarSrc: '/assets/anime/black-clover/noelle.jpg',
      accentColor: '#38BDF8',
      glowColor: 'rgba(56, 189, 248, 0.66)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.2,
      outfit: {
        torso: '#1E3A8A',
        torsoHighlight: '#38BDF8',
        trim: '#FACC15',
        sleeves: '#E2E8F0',
        pants: '#1E293B',
        boots: '#0F172A',
        skin: '#FCE0C8',
      },
    },
    account: {
      id: 'yami',
      name: 'Yami',
      avatarSrc: '/assets/anime/black-clover/yami.jpg',
      accentColor: '#A855F7',
      glowColor: 'rgba(168, 85, 247, 0.68)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.4,
      outfit: {
        torso: '#18181B',
        torsoHighlight: '#581C87',
        trim: '#D4AF37',
        sleeves: '#09090B',
        pants: '#09090B',
        boots: '#09090B',
        skin: '#E6AE82',
        prop: 'katana',
      },
    },
    settings: {
      id: 'mimosa',
      name: 'Mimosa',
      avatarSrc: '/assets/anime/black-clover/mimosa.jpg',
      accentColor: '#EAB308',
      glowColor: 'rgba(234, 179, 8, 0.62)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.5,
      outfit: {
        torso: '#FEF3C7',
        torsoHighlight: '#FFFFFF',
        trim: '#10B981',
        sleeves: '#FDE68A',
        pants: '#14532D',
        boots: '#78350F',
        skin: '#FDE2C8',
      },
    },
  },
  'vinland-saga': {
    home: {
      id: 'thorfinn',
      name: 'Thorfinn',
      avatarSrc: '/assets/anime/vinland-saga/thorfinn.jpg',
      accentColor: '#C89B54',
      glowColor: 'rgba(56, 189, 248, 0.56)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.1,
      outfit: {
        torso: '#3B281B',
        torsoHighlight: '#5C3F2C',
        trim: '#C89B54',
        sleeves: '#2A1C13',
        pants: '#1C1917',
        boots: '#292524',
        skin: '#F2C9A2',
      },
    },
    streams: {
      id: 'askeladd',
      name: 'Askeladd',
      avatarSrc: '/assets/anime/vinland-saga/askeladd.jpg',
      accentColor: '#D97706',
      glowColor: 'rgba(217, 119, 6, 0.62)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.3,
      outfit: {
        torso: '#1C1917',
        torsoHighlight: '#44403C',
        trim: '#D97706',
        sleeves: '#292524',
        pants: '#0C0A09',
        boots: '#1C1917',
        skin: '#EAC19A',
      },
    },
    personalization: {
      id: 'canute',
      name: 'Canute',
      avatarSrc: '/assets/anime/vinland-saga/canute.jpg',
      accentColor: '#38BDF8',
      glowColor: 'rgba(56, 189, 248, 0.62)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.5,
      outfit: {
        torso: '#1E293B',
        torsoHighlight: '#475569',
        trim: '#E2E8F0',
        sleeves: '#334155',
        pants: '#0F172A',
        boots: '#1E293B',
        skin: '#F7D7BE',
      },
    },
    account: {
      id: 'thors',
      name: 'Thors',
      avatarSrc: '/assets/anime/vinland-saga/thors.jpg',
      accentColor: '#84A98C',
      glowColor: 'rgba(132, 169, 140, 0.58)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.6,
      outfit: {
        torso: '#26211D',
        torsoHighlight: '#4A4038',
        trim: '#A89F91',
        sleeves: '#26211D',
        pants: '#171412',
        boots: '#1C1917',
        skin: '#DFB08A',
      },
    },
    settings: {
      id: 'thorkell',
      name: 'Thorkell',
      avatarSrc: '/assets/anime/vinland-saga/thorkell.jpg',
      accentColor: '#DC2626',
      glowColor: 'rgba(220, 38, 38, 0.64)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.2,
      outfit: {
        torso: '#27201C',
        torsoHighlight: '#443730',
        trim: '#DC2626',
        sleeves: '#27201C',
        pants: '#1C1917',
        boots: '#1C1917',
        skin: '#EDBF95',
      },
    },
  },
  cyberpunk: {
    home: {
      id: 'david',
      name: 'David Martinez',
      avatarSrc: '/assets/anime/cyberpunk/david.jpg',
      accentColor: '#FCEE0A',
      glowColor: 'rgba(252, 238, 10, 0.72)',
      portraitPosition: 'right-edge',
      cycleSeconds: 3.9,
      outfit: {
        torso: '#FCEE0A',
        torsoHighlight: '#FEF08A',
        trim: '#00F0FF',
        sleeves: '#EAB308',
        pants: '#18181B',
        boots: '#09090B',
        skin: '#E0AC82',
      },
    },
    streams: {
      id: 'lucy',
      name: 'Lucy',
      avatarSrc: '/assets/anime/cyberpunk/lucy.jpg',
      accentColor: '#00F0FF',
      glowColor: 'rgba(0, 240, 255, 0.72)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.2,
      outfit: {
        torso: '#F8FAFC',
        torsoHighlight: '#FFFFFF',
        trim: '#FF2A85',
        sleeves: '#0F172A',
        pants: '#09090B',
        boots: '#09090B',
        skin: '#F8D8C6',
      },
    },
    personalization: {
      id: 'rebecca',
      name: 'Rebecca',
      avatarSrc: '/assets/anime/cyberpunk/rebecca.jpg',
      accentColor: '#FF2A85',
      glowColor: 'rgba(255, 42, 133, 0.68)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.0,
      outfit: {
        torso: '#18181B',
        torsoHighlight: '#3F3F46',
        trim: '#FCEE0A',
        sleeves: '#F43F5E',
        pants: '#09090B',
        boots: '#18181B',
        skin: '#D6F5EE',
      },
    },
    account: {
      id: 'maine',
      name: 'Maine',
      avatarSrc: '/assets/anime/cyberpunk/maine.jpg',
      accentColor: '#F59E0B',
      glowColor: 'rgba(245, 158, 11, 0.66)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.4,
      outfit: {
        torso: '#27272A',
        torsoHighlight: '#52525B',
        trim: '#FCEE0A',
        sleeves: '#3F3F46',
        pants: '#09090B',
        boots: '#18181B',
        skin: '#8D5B3E',
      },
    },
    settings: {
      id: 'kiwi',
      name: 'Kiwi',
      avatarSrc: '/assets/anime/cyberpunk/kiwi.jpg',
      accentColor: '#38BDF8',
      glowColor: 'rgba(56, 189, 248, 0.66)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.5,
      outfit: {
        torso: '#0F172A',
        torsoHighlight: '#1E293B',
        trim: '#00F0FF',
        sleeves: '#0F172A',
        pants: '#09090B',
        boots: '#09090B',
        skin: '#F1D4C2',
      },
    },
  },
  'elfen-lied': {
    home: {
      id: 'lucy',
      name: 'Lucy',
      avatarSrc: '/assets/anime/elfen-lied/lucy.jpg',
      accentColor: '#BE123C',
      glowColor: 'rgba(190, 18, 60, 0.72)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.2,
      outfit: {
        torso: '#181014',
        torsoHighlight: '#3B1824',
        trim: '#BE123C',
        sleeves: '#0E090C',
        pants: '#090608',
        boots: '#070507',
        skin: '#F6E2E5',
      },
    },
    streams: {
      id: 'nana',
      name: 'Nana',
      avatarSrc: '/assets/anime/elfen-lied/nana.jpg',
      accentColor: '#EC4899',
      glowColor: 'rgba(236, 72, 153, 0.66)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.3,
      outfit: {
        torso: '#3F3F46',
        torsoHighlight: '#F4F4F5',
        trim: '#9F1239',
        sleeves: '#F8FAFC',
        pants: '#18181B',
        boots: '#09090B',
        skin: '#F9E4E8',
      },
    },
    personalization: {
      id: 'mayu',
      name: 'Mayu',
      avatarSrc: '/assets/anime/elfen-lied/mayu.jpg',
      accentColor: '#FB7185',
      glowColor: 'rgba(251, 113, 133, 0.62)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.5,
      outfit: {
        torso: '#451A22',
        torsoHighlight: '#F5F0F1',
        trim: '#FDA4AF',
        sleeves: '#38151C',
        pants: '#141014',
        boots: '#181214',
        skin: '#F8E3DF',
      },
    },
    account: {
      id: 'kouta',
      name: 'Kouta',
      avatarSrc: '/assets/anime/elfen-lied/kouta.jpg',
      accentColor: '#D4A373',
      glowColor: 'rgba(212, 163, 115, 0.56)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.4,
      outfit: {
        torso: '#6E4F35',
        torsoHighlight: '#E7E5E4',
        trim: '#A8A29E',
        sleeves: '#5C4029',
        pants: '#1C1917',
        boots: '#141210',
        skin: '#EBCAB0',
      },
    },
    settings: {
      id: 'mariko',
      name: 'Mariko',
      avatarSrc: '/assets/anime/elfen-lied/mariko.jpg',
      accentColor: '#DC2626',
      glowColor: 'rgba(220, 38, 38, 0.68)',
      portraitPosition: 'right-edge',
      cycleSeconds: 4.1,
      outfit: {
        torso: '#E7E2E4',
        torsoHighlight: '#FFFFFF',
        trim: '#BE123C',
        sleeves: '#D6CFD3',
        pants: '#181215',
        boots: '#0D090B',
        skin: '#F7E3E0',
      },
    },
  },
};

/**
 * Full-height thematic sidebar backdrop image + calibrated readability scrim.
 * Strictly sits at z-0 behind the 5 interactive 3D sidebar rectangles.
 */
export const AnimeSidebarBackdrop = memo(function AnimeSidebarBackdrop({
  theme,
}: {
  theme: AnimeThemeId;
}) {
  const [onePiecePosterSrc, setOnePiecePosterSrc] = useState<string>(
    () => cachedOfficialOnePiecePosterUrl ?? ANIME_SIDEBAR_BACKGROUNDS['one-piece'],
  );

  useEffect(() => {
    if (theme !== 'one-piece') return;
    let active = true;
    void fetchOfficialOnePieceAnimePoster().then((url) => {
      if (active && url) {
        setOnePiecePosterSrc(url);
      }
    });
    return () => {
      active = false;
    };
  }, [theme]);

  const isOnePiece = theme === 'one-piece';
  const isChainsawMan = theme === 'chainsaw-man';
  const isVinlandSaga = theme === 'vinland-saga';
  const isCyberpunk = theme === 'cyberpunk';
  const isElfenLied = theme === 'elfen-lied';
  const isJujutsu = theme === 'jujutsu-kaisen';
  const isDemonSlayer = theme === 'demon-slayer';
  const isBlackClover = theme === 'black-clover';
  const imgSrc = isOnePiece ? onePiecePosterSrc : ANIME_SIDEBAR_BACKGROUNDS[theme];

  const scrimGradient = isOnePiece
    ? 'linear-gradient(180deg, rgba(4, 14, 32, 0.84) 0%, rgba(4, 13, 29, 0.44) 36%, rgba(4, 12, 26, 0.14) 62%, rgba(3, 10, 22, 0.56) 100%)'
    : isChainsawMan
      ? 'linear-gradient(180deg, rgba(8, 4, 5, 0.82) 0%, rgba(10, 5, 6, 0.46) 36%, rgba(8, 4, 5, 0.08) 46%, rgba(8, 4, 5, 0.12) 82%, rgba(6, 3, 4, 0.64) 100%)'
      : isVinlandSaga
        ? 'linear-gradient(180deg, rgba(10, 12, 15, 0.86) 0%, rgba(12, 14, 18, 0.48) 38%, rgba(10, 12, 15, 0.08) 48%, rgba(10, 12, 15, 0.12) 84%, rgba(8, 10, 13, 0.68) 100%)'
        : isCyberpunk
          ? 'linear-gradient(180deg, rgba(7, 7, 10, 0.90) 0%, rgba(7, 7, 10, 0.52) 38%, rgba(7, 7, 10, 0.10) 50%, rgba(7, 7, 10, 0.16) 84%, rgba(5, 5, 8, 0.70) 100%)'
          : isElfenLied
            ? 'linear-gradient(180deg, rgba(7, 5, 7, 0.90) 0%, rgba(9, 5, 8, 0.56) 38%, rgba(8, 5, 7, 0.10) 52%, rgba(8, 5, 7, 0.16) 84%, rgba(6, 4, 6, 0.72) 100%)'
            : isJujutsu
              ? 'linear-gradient(180deg, rgba(10, 5, 22, 0.78) 0%, rgba(9, 4, 20, 0.54) 38%, rgba(8, 4, 18, 0.14) 58%, rgba(7, 3, 16, 0.22) 78%, rgba(6, 3, 14, 0.68) 100%)'
              : isBlackClover
                ? 'linear-gradient(180deg, rgba(8, 6, 6, 0.80) 0%, rgba(8, 6, 6, 0.50) 38%, rgba(8, 6, 6, 0.14) 58%, rgba(8, 6, 6, 0.22) 78%, rgba(6, 5, 5, 0.68) 100%)'
                : 'linear-gradient(180deg, rgba(8, 9, 24, 0.78) 0%, rgba(7, 8, 22, 0.52) 38%, rgba(6, 7, 18, 0.14) 58%, rgba(6, 7, 18, 0.22) 78%, rgba(5, 6, 16, 0.68) 100%)';

  return (
    <div
      aria-hidden="true"
      data-testid={`anime-sidebar-bg-${theme}`}
      className="bs-anime-sidebar-stage absolute inset-0 pointer-events-none select-none overflow-hidden z-0"
    >
      {isOnePiece ? (
        <div
          data-framing="zoom-out-crew"
          className="absolute inset-x-0 top-[30%] bottom-0 overflow-hidden pointer-events-none"
          style={{
            WebkitMaskImage:
              'linear-gradient(to bottom, transparent 0%, rgba(0,0,0,0.8) 12%, black 22%, black 100%)',
            maskImage:
              'linear-gradient(to bottom, transparent 0%, rgba(0,0,0,0.8) 12%, black 22%, black 100%)',
          }}
        >
          {/* Soft ambient blurred fill from the same image so zoom-out blends seamlessly without hard edges */}
          <img
            src={imgSrc}
            alt=""
            loading="eager"
            decoding="async"
            draggable={false}
            referrerPolicy="no-referrer"
            className="absolute inset-0 w-full h-full object-cover object-center opacity-30 blur-md scale-110"
          />
          {/* Zoomed-out, uncropped framing of the original Straw Hat Crew artwork showing all faces cleanly */}
          <div
            className="absolute inset-x-1.5 top-[15%] bottom-[14%] flex items-center justify-center pointer-events-none"
            style={{
              WebkitMaskImage:
                'linear-gradient(to bottom, transparent 0%, black 7%, black 93%, transparent 100%)',
              maskImage:
                'linear-gradient(to bottom, transparent 0%, black 7%, black 93%, transparent 100%)',
            }}
          >
            <img
              src={imgSrc}
              alt=""
              loading="eager"
              decoding="async"
              draggable={false}
              referrerPolicy="no-referrer"
              onError={() => {
                if (onePiecePosterSrc !== ANIME_SIDEBAR_BACKGROUNDS['one-piece']) {
                  setOnePiecePosterSrc(ANIME_SIDEBAR_BACKGROUNDS['one-piece']);
                }
              }}
              className="bs-anime-sidebar-img bs-anime-sidebar-img-one-piece max-w-full max-h-full w-auto h-auto object-contain object-center opacity-95 drop-shadow-[0_6px_18px_rgba(2,6,23,0.72)]"
            />
          </div>
        </div>
      ) : isChainsawMan || isVinlandSaga || isCyberpunk || isElfenLied ? (
        <div
          data-framing="faces-below-menu"
          data-no-blur="true"
          className={`absolute inset-0 ${
            isCyberpunk
              ? 'bg-[#07070a]'
              : isElfenLied
                ? 'bg-[#070507]'
                : isVinlandSaga
                  ? 'bg-[#0a0c0f]'
                  : 'bg-[#080506]'
          } overflow-hidden pointer-events-none`}
        >
          {/* Full-width unblurred key visual positioned so dark atmospheric sky sits behind menus and focal artwork stays cleanly visible below Configurações */}
          <img
            src={imgSrc}
            alt=""
            loading="eager"
            decoding="async"
            draggable={false}
            referrerPolicy="no-referrer"
            style={
              isVinlandSaga || isCyberpunk || isElfenLied
                ? {
                    WebkitMaskImage:
                      'linear-gradient(to bottom, transparent 0%, rgba(0,0,0,0.88) 12%, black 22%, black 100%)',
                    maskImage:
                      'linear-gradient(to bottom, transparent 0%, rgba(0,0,0,0.88) 12%, black 22%, black 100%)',
                  }
                : undefined
            }
            className={`bs-anime-sidebar-img bs-anime-sidebar-img-${theme} absolute inset-x-0 top-0 h-full w-full object-cover ${
              isElfenLied ? 'object-bottom md:top-[220px]' : 'object-[50%_46%]'
            } ${
              isCyberpunk
                ? 'md:top-[252px]'
                : isVinlandSaga
                  ? 'md:top-[262px]'
                  : isElfenLied
                    ? ''
                    : 'md:top-[246px]'
            } md:h-auto md:max-w-none md:object-contain opacity-95 drop-shadow-[0_6px_18px_rgba(8,4,5,0.85)]`}
          />
        </div>
      ) : isJujutsu || isDemonSlayer || isBlackClover ? (
        <div
          data-framing="faces-below-menu"
          className="absolute inset-0 overflow-hidden pointer-events-none"
        >
          {/* Upper atmospheric continuation behind the header and 5 menu items */}
          <img
            src={imgSrc}
            alt=""
            loading="eager"
            decoding="async"
            draggable={false}
            referrerPolicy="no-referrer"
            className="absolute inset-0 w-full h-full object-cover object-top opacity-45 blur-[1.5px] scale-105"
          />
          {/* Dedicated unobstructed showcase window below the 5 menu items keeping all character faces fully visible & uncropped */}
          <div
            className={`absolute inset-x-0 ${
              isBlackClover
                ? 'top-[42%] bottom-[7%]'
                : `top-[43%] ${isDemonSlayer ? 'bottom-[8%]' : 'bottom-[9%]'}`
            } overflow-hidden pointer-events-none`}
            style={{
              WebkitMaskImage:
                'linear-gradient(to bottom, transparent 0%, rgba(0,0,0,0.86) 11%, black 22%, black 88%, transparent 100%)',
              maskImage:
                'linear-gradient(to bottom, transparent 0%, rgba(0,0,0,0.86) 11%, black 22%, black 88%, transparent 100%)',
            }}
          >
            <img
              src={imgSrc}
              alt=""
              loading="eager"
              decoding="async"
              draggable={false}
              referrerPolicy="no-referrer"
              className={`bs-anime-sidebar-img bs-anime-sidebar-img-${theme} w-full h-auto max-w-none ${
                isBlackClover ? '-translate-y-[25%]' : '-translate-y-[22%]'
              } opacity-95 ${
                isBlackClover
                  ? 'drop-shadow-[0_6px_18px_rgba(8,6,5,0.78)]'
                  : isDemonSlayer
                    ? 'drop-shadow-[0_6px_18px_rgba(6,7,20,0.78)]'
                    : 'drop-shadow-[0_6px_18px_rgba(6,3,16,0.78)]'
              }`}
            />
          </div>
        </div>
      ) : (
        <img
          src={imgSrc}
          alt=""
          loading="eager"
          decoding="async"
          draggable={false}
          referrerPolicy="no-referrer"
          className="bs-anime-sidebar-img absolute inset-0 w-full h-full object-cover object-center opacity-85"
        />
      )}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{ backgroundImage: scrimGradient }}
      />
      <div className={`bs-anime-sidebar-aura bs-anime-sidebar-aura-${theme}`} />
    </div>
  );
});

/**
 * 3D Volumetric Articulated Full-Body Mini-Character fixed on the far-right edge
 * of each sidebar rectangle, rising subtly off the card surface with floor contact
 * shadow, full-body animation (head, torso, arms, legs), and authentic portrait face.
 */
export const Articulated3DCharacterFigure = memo(function Articulated3DCharacterFigure({
  slot,
}: {
  slot: AnimeCharacterSlot;
}) {
  const uid = useId().replace(/:/g, '');
  const headClipId = `bs-head-clip-${slot.id}-${uid}`;
  const torsoGradId = `bs-torso-grad-${slot.id}-${uid}`;
  const glossGradId = `bs-gloss-grad-${slot.id}-${uid}`;
  const shadowGradId = `bs-shadow-grad-${slot.id}-${uid}`;

  const { outfit } = slot;

  return (
    <span
      data-testid={`anime-3d-char-${slot.id}`}
      data-3d-popout="true"
      className="bs-anime-popout-stage bs-anime-fx pointer-events-none select-none absolute right-[3px] bottom-[1px] w-[42px] h-[58px] z-20 overflow-visible"
    >
      <svg
        viewBox="0 0 56 76"
        className="w-full h-full overflow-visible"
        fill="none"
      >
        <defs>
          <clipPath id={headClipId}>
            <circle cx="28" cy="21" r="14.2" />
          </clipPath>
          <linearGradient id={torsoGradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={outfit.torsoHighlight} />
            <stop offset="55%" stopColor={outfit.torso} />
            <stop offset="100%" stopColor="#05070C" />
          </linearGradient>
          <radialGradient id={glossGradId} cx="32%" cy="24%" r="72%">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.46" />
            <stop offset="45%" stopColor="#FFFFFF" stopOpacity="0.06" />
            <stop offset="82%" stopColor="#000000" stopOpacity="0.16" />
            <stop offset="100%" stopColor="#000000" stopOpacity="0.52" />
          </radialGradient>
          <radialGradient id={shadowGradId} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#000000" stopOpacity="0.88" />
            <stop offset="65%" stopColor="#000000" stopOpacity="0.38" />
            <stop offset="100%" stopColor="#000000" stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* 3D Contact Shadow cast onto the rectangle surface */}
        <ellipse
          cx="28"
          cy="71"
          rx="16.5"
          ry="4.2"
          fill={`url(#${shadowGradId})`}
          className={`bs-3d-shadow bs-3d-shadow-${slot.id}`}
        />

        {/* Subtle 3D volumetric energy halo behind figure */}
        <circle
          cx="28"
          cy="28"
          r="19"
          fill={slot.glowColor.replace(/[\d.]+\)$/, '0.18)')}
          className={`bs-3d-aura bs-3d-aura-${slot.id}`}
        />

        {/* Full-Body Articulated 3D Rig */}
        <g className={`bs-3d-body bs-3d-body-${slot.id}`}>
          {/* Back Arm */}
          <g className={`bs-3d-arm-back bs-3d-arm-back-${slot.id}`}>
            <path
              d="M34 39 L43 47"
              stroke={outfit.sleeves}
              strokeWidth="5.4"
              strokeLinecap="round"
            />
            <circle cx="43.5" cy="47.5" r="2.7" fill={outfit.skin} stroke="#090D16" strokeWidth="0.8" />
          </g>

          {/* Back Leg */}
          <g className={`bs-3d-leg-back bs-3d-leg-back-${slot.id}`}>
            <path
              d="M31.5 53 L35 66"
              stroke={outfit.pants}
              strokeWidth="5.8"
              strokeLinecap="round"
            />
            <ellipse cx="35.5" cy="67.5" rx="4.2" ry="2.6" fill={outfit.boots} stroke="#020617" strokeWidth="0.9" />
          </g>

          {/* Front Leg (leads kicks, lunges, hops) */}
          <g className={`bs-3d-leg-front bs-3d-leg-front-${slot.id}`}>
            <path
              d="M24.5 53 L20.5 66"
              stroke={outfit.pants}
              strokeWidth="6"
              strokeLinecap="round"
            />
            <ellipse cx="19.5" cy="67.5" rx="4.5" ry="2.7" fill={outfit.boots} stroke={slot.id === 'sanji' ? '#FDE047' : '#020617'} strokeWidth="1" />
          </g>

          {/* 3D Volumetric Torso & Iconic Outfit Details */}
          <g className={`bs-3d-torso bs-3d-torso-${slot.id}`}>
            <rect
              x="19.5"
              y="35"
              width="17"
              height="19.5"
              rx="6.2"
              fill={`url(#${torsoGradId})`}
              stroke="rgba(255,255,255,0.22)"
              strokeWidth="0.8"
            />
            {outfit.pattern === 'checkered' && (
              <g opacity="0.88">
                <rect x="21" y="37" width="4.5" height="4.5" fill="#090D16" />
                <rect x="30" y="37" width="4.5" height="4.5" fill="#090D16" />
                <rect x="25.5" y="41.5" width="4.5" height="4.5" fill="#090D16" />
                <rect x="21" y="46" width="4.5" height="4.5" fill="#090D16" />
                <rect x="30" y="46" width="4.5" height="4.5" fill="#090D16" />
              </g>
            )}
            {outfit.pattern === 'triangles' && (
              <g fill="#FEF9C3" opacity="0.92">
                <polygon points="24,38 26.5,42 21.5,42" />
                <polygon points="32,39 34.5,43 29.5,43" />
                <polygon points="28,45 30.5,49 25.5,49" />
              </g>
            )}
            {outfit.pattern === 'suit' && (
              <g>
                <polygon points="28,36 25,43 31,43" fill="#F8FAFC" opacity="0.92" />
                <line x1="28" y1="38" x2="28" y2="48" stroke={outfit.trim} strokeWidth="1.6" strokeLinecap="round" />
              </g>
            )}
            {outfit.pattern === 'hoodie' && (
              <path d="M21 36 Q28 42 35 36" stroke={outfit.trim} strokeWidth="3.2" strokeLinecap="round" />
            )}
            {outfit.pattern === 'scarf' && (
              <path d="M20 37 Q28 41.5 36 37" stroke={outfit.trim} strokeWidth="3" strokeLinecap="round" />
            )}
            {outfit.pattern === 'kimono' && (
              <g>
                <path d="M21 36 L34 49" stroke={outfit.trim} strokeWidth="2.2" strokeLinecap="round" />
                <rect x="20" y="46" width="16" height="3.2" rx="1" fill={outfit.trim} />
              </g>
            )}
            {!outfit.pattern && (
              <rect x="20" y="48.5" width="16" height="3" rx="1.2" fill={outfit.trim} />
            )}
          </g>

          {/* Front Leading Action Arm (directed leftward toward the animation stage) */}
          <g className={`bs-3d-arm-front bs-3d-arm-front-${slot.id}`}>
            <path
              d="M21 39 L10.5 44.5"
              stroke={outfit.sleeves}
              strokeWidth="5.6"
              strokeLinecap="round"
            />
            <circle cx="9.8" cy="45" r="2.9" fill={outfit.skin} stroke="#090D16" strokeWidth="0.9" />
            {/* Signature Character Prop held by leading arm */}
            {outfit.prop === 'katana' && (
              <path d="M10 45 L1 35" stroke={slot.accentColor} strokeWidth="2.2" strokeLinecap="round" />
            )}
            {outfit.prop === 'dual-katana' && (
              <>
                <path d="M10 45 L1 34" stroke="#E0F2FE" strokeWidth="2" strokeLinecap="round" />
                <path d="M43 47 L51 35" stroke="#E0F2FE" strokeWidth="1.8" strokeLinecap="round" />
              </>
            )}
            {outfit.prop === 'hammer' && (
              <>
                <line x1="10" y1="45" x2="3.5" y2="35" stroke="#A16207" strokeWidth="2" strokeLinecap="round" />
                <rect x="0.5" y="31.5" width="7.5" height="4.2" rx="1.2" transform="rotate(-24 4 33)" fill="#27272A" stroke="#FDA4AF" strokeWidth="0.8" />
              </>
            )}
          </g>

          {/* 3D Sculpted Pop-Out Head Medallion with Real Character Portrait & Rim Lighting */}
          <g className={`bs-3d-head bs-3d-head-${slot.id}`}>
            {/* Optional Iconic Top Accents (Straw-Hat Brim / Chopper Antlers) */}
            {outfit.prop === 'antlers' && (
              <g stroke="#78350F" strokeWidth="2" strokeLinecap="round">
                <path d="M16 11 L11 4 M12.5 7 L9 8.5" />
                <path d="M40 11 L45 4 M43.5 7 L47 8.5" />
              </g>
            )}
            {outfit.prop === 'straw-rim' && (
              <ellipse cx="28" cy="10.5" rx="17" ry="4.5" fill="#FACC15" stroke="#78350F" strokeWidth="1.3" />
            )}

            {/* 3D Extruded Head Rim Backing */}
            <circle cx="28" cy="22.4" r="15.2" fill="#030712" opacity="0.85" />
            <circle cx="28" cy="21" r="15.2" fill="#090D16" stroke={slot.accentColor} strokeWidth="1.7" />

            {/* Authentic Character Face Portrait seamlessly clipped into 3D sphere */}
            <image
              href={slot.avatarSrc}
              x="13.5"
              y="6.5"
              width="29"
              height="29"
              preserveAspectRatio="xMidYMin slice"
              clipPath={`url(#${headClipId})`}
            />

            {/* Expressive Comedic Dread Tint ONLY on Usopp during ghost scare */}
            {slot.id === 'usopp' && (
              <circle
                cx="28"
                cy="21"
                r="14.2"
                fill="rgba(30, 58, 138, 0.68)"
                className="bs-anim-usopp-dread"
              />
            )}

            {/* 3D Spherical Specular Gloss & Rim Shadow for true volumetric pop-out depth */}
            <circle cx="28" cy="21" r="14.2" fill={`url(#${glossGradId})`} />
            <path
              d="M17 14 A13 13 0 0 1 35 10"
              stroke="rgba(255,255,255,0.65)"
              strokeWidth="1.3"
              strokeLinecap="round"
            />
          </g>
        </g>
      </svg>
    </span>
  );
});

/**
 * Individual character signature attack/action FX layer strictly contained inside
 * the right-hand animation corridor (`right-[44px] w-[74px]`), ALWAYS projecting
 * RIGHT-TO-LEFT (`data-anim-direction="left"`) so section text on the left is 100% clear.
 */
export function CharacterSignatureFx({
  charId,
}: {
  charId: string;
}) {
  switch (charId) {
    /* ==================== ONE PIECE (All 5 right-to-left, ~2s calm pause) ==================== */
    case 'luffy':
      return (
        <svg
          viewBox="0 0 84 48"
          data-anim-direction="left"
          className="bs-anime-fx bs-anime-fx-luffy pointer-events-none absolute right-[44px] top-0 h-full w-[74px]"
          fill="none"
        >
          {/* Gomu Gomu rubber arm stretching leftward from right-aligned Luffy + snapping back */}
          <g className="bs-anim-luffy-arm">
            <line x1="82" y1="24" x2="23" y2="24" stroke="#FDBA8C" strokeWidth="6.4" strokeLinecap="round" />
            <line x1="82" y1="22.5" x2="25" y2="22.5" stroke="#FED7AA" strokeWidth="2" strokeLinecap="round" opacity="0.85" />
            <line x1="74" y1="15.5" x2="32" y2="15.5" stroke="#FFFFFF" strokeWidth="1.2" strokeLinecap="round" opacity="0.68" />
            <line x1="70" y1="32.5" x2="28" y2="32.5" stroke="#FACC15" strokeWidth="1.2" strokeLinecap="round" opacity="0.68" />
            <rect x="12" y="17" width="13.5" height="14" rx="4.5" fill="#FDBA8C" stroke="#7C2D12" strokeWidth="1.15" />
            <line x1="20" y1="19" x2="20" y2="29" stroke="#9A3412" strokeWidth="0.95" opacity="0.72" />
          </g>
          <g className="bs-anim-luffy-impact">
            <circle cx="11" cy="24" r="7.5" stroke="#FEF08A" strokeWidth="1.8" opacity="0.92" />
            <path d="M11 12 L11 17 M11 31 L11 36 M21 15 L17 19 M21 33 L17 29" stroke="#FFFFFF" strokeWidth="1.5" strokeLinecap="round" />
          </g>
        </svg>
      );

    case 'zoro':
      return (
        <svg
          viewBox="0 0 84 48"
          data-anim-direction="left"
          className="bs-anime-fx bs-anime-fx-zoro pointer-events-none absolute right-[44px] top-0 h-full w-[74px]"
          fill="none"
        >
          {/* Three-Sword Santoryu crossing emerald/silver katana slashes projected LEFTWARD */}
          <g className="bs-anim-zoro-slash-1">
            <path d="M80 40 Q48 23 10 8" stroke="#10B981" strokeWidth="5.4" strokeLinecap="round" opacity="0.48" />
            <path d="M80 40 Q48 23 10 8" stroke="#ECFDF5" strokeWidth="2" strokeLinecap="round" />
          </g>
          <g className="bs-anim-zoro-slash-2">
            <path d="M78 10 Q45 24 8 38" stroke="#34D399" strokeWidth="5" strokeLinecap="round" opacity="0.48" />
            <path d="M78 10 Q45 24 8 38" stroke="#FFFFFF" strokeWidth="1.8" strokeLinecap="round" />
          </g>
          <g className="bs-anim-zoro-slash-3">
            <path d="M82 25 Q46 19 6 25" stroke="#059669" strokeWidth="4.6" strokeLinecap="round" opacity="0.52" />
            <path d="M82 25 Q46 19 6 25" stroke="#A7F3D0" strokeWidth="1.6" strokeLinecap="round" />
          </g>
        </svg>
      );

    case 'sanji':
      return (
        <svg
          viewBox="0 0 84 48"
          data-anim-direction="left"
          className="bs-anime-fx bs-anime-fx-sanji pointer-events-none absolute right-[44px] top-0 h-full w-[74px]"
          fill="none"
        >
          {/* Blazing Diable Jambe fire trail aura during rapid kick flurry */}
          <g className="bs-anim-sanji-fire-trail">
            <path d="M84 12 C62 8, 38 7, 14 11" stroke="#EA580C" strokeWidth="5.5" strokeLinecap="round" opacity="0.48" />
            <path d="M84 24 C60 22, 36 26, 10 24" stroke="#F97316" strokeWidth="6.5" strokeLinecap="round" opacity="0.52" />
            <path d="M84 36 C62 40, 38 41, 14 37" stroke="#EA580C" strokeWidth="5.5" strokeLinecap="round" opacity="0.48" />
            <path d="M82 17 C56 14, 34 15, 16 14" stroke="#FDE047" strokeWidth="1.6" strokeLinecap="round" opacity="0.75" />
            <path d="M82 31 C56 34, 34 33, 16 34" stroke="#FDE047" strokeWidth="1.6" strokeLinecap="round" opacity="0.75" />
          </g>
          {/* Rapid High Fire Kick */}
          <g className="bs-anim-sanji-kick-high">
            <path d="M83 30 C64 21, 42 12, 13 8" stroke="#EA580C" strokeWidth="7.5" strokeLinecap="round" opacity="0.62" />
            <path d="M81 28 C62 20, 42 12, 15 8" stroke="#FACC15" strokeWidth="3.1" strokeLinecap="round" />
            <path d="M83 27 L53 18 L24 10" stroke="#0F1117" strokeWidth="6.2" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M25 10 L15 7 C12.5 6.8, 12.5 10.8, 15.5 12 L24 13.2 Z" fill="#09090B" stroke="#FDE047" strokeWidth="1.05" />
            <circle cx="11.5" cy="8.5" r="5" stroke="#FB923C" strokeWidth="1.6" opacity="0.95" />
          </g>
          {/* Rapid Mid Fire Kick */}
          <g className="bs-anim-sanji-kick-mid">
            <path d="M83 24 L11 24" stroke="#EA580C" strokeWidth="8.2" strokeLinecap="round" opacity="0.64" />
            <path d="M81 24 L13 24" stroke="#FACC15" strokeWidth="3.3" strokeLinecap="round" />
            <path d="M83 24 L52 24 L22 24" stroke="#0F1117" strokeWidth="6.2" strokeLinecap="round" />
            <path d="M23 21.2 L12.5 22 C10 22.4, 10 26.2, 13 26.6 L23 26.8 Z" fill="#09090B" stroke="#FDE047" strokeWidth="1.05" />
            <circle cx="9.5" cy="24" r="5.5" stroke="#F97316" strokeWidth="1.7" opacity="0.98" />
          </g>
          {/* Rapid Low Fire Kick */}
          <g className="bs-anim-sanji-kick-low">
            <path d="M83 18 C64 27, 42 36, 13 40" stroke="#EA580C" strokeWidth="7.5" strokeLinecap="round" opacity="0.62" />
            <path d="M81 20 C62 28, 42 36, 15 40" stroke="#FACC15" strokeWidth="3.1" strokeLinecap="round" />
            <path d="M83 21 L53 30 L24 38" stroke="#0F1117" strokeWidth="6.2" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M24 35.8 L14.5 37.8 C12 38.6, 12.8 42, 15.8 41.6 L25 39.6 Z" fill="#09090B" stroke="#FDE047" strokeWidth="1.05" />
            <circle cx="11.5" cy="39.5" r="5" stroke="#FB923C" strokeWidth="1.6" opacity="0.95" />
          </g>
          {/* Rapid impact burst sparks */}
          <g className="bs-anim-sanji-impact">
            <circle cx="14" cy="11" r="1.8" fill="#FEF08A" />
            <circle cx="8.5" cy="24" r="2.2" fill="#FFFFFF" />
            <circle cx="14" cy="37" r="1.8" fill="#FB923C" />
            <circle cx="24" cy="15" r="1.3" fill="#FDE047" />
            <circle cx="24" cy="33" r="1.3" fill="#F97316" />
          </g>
        </svg>
      );

    case 'usopp':
      return (
        <svg
          viewBox="0 0 84 48"
          data-anim-direction="left"
          className="bs-anime-fx bs-anime-fx-usopp pointer-events-none absolute right-[44px] top-0 h-full w-[74px]"
          fill="none"
        >
          {/* Comedic One Piece Ghost creeping from left toward right-aligned Usopp */}
          <g className="bs-anim-usopp-ghost-move">
            <g className="bs-anim-usopp-ghost-bob">
              <ellipse cx="18" cy="24" rx="13" ry="15" fill="rgba(196, 181, 253, 0.24)" />
              <path d="M3 20 Q5 18 7 20" stroke="#C4B5FD" strokeWidth="1.1" strokeLinecap="round" opacity="0.72" />
              <path d="M2 28 Q4.5 26 6.5 28" stroke="#BAE6FD" strokeWidth="1.1" strokeLinecap="round" opacity="0.68" />
              <path
                d="M11 23 C11 13.5, 25 13.5, 25 23 L25 34.5 Q22.5 31.8 20.5 34.5 Q18 31.8 15.5 34.5 Q13.2 31.8 11 34.5 Z"
                fill="#F8FAFC"
                stroke="#93C5FD"
                strokeWidth="1.25"
                strokeLinejoin="round"
              />
              <path d="M24 23.5 Q29 21.5 29.5 24 Q28.5 26.2 24.5 26" fill="#F8FAFC" stroke="#93C5FD" strokeWidth="1.1" strokeLinecap="round" />
              <path d="M11.5 24.5 Q8.5 23 8 25.2 Q8.5 27 11.5 26.8" fill="#F8FAFC" stroke="#93C5FD" strokeWidth="1.1" strokeLinecap="round" />
              <ellipse cx="16.2" cy="21.5" rx="1.65" ry="2.2" fill="#1E1B4B" />
              <ellipse cx="21.4" cy="21.5" rx="1.65" ry="2.2" fill="#1E1B4B" />
              <circle cx="16.6" cy="20.7" r="0.55" fill="#E0F2FE" />
              <circle cx="21.8" cy="20.7" r="0.55" fill="#E0F2FE" />
              <ellipse cx="18.9" cy="26.2" rx="1.5" ry="2.1" fill="#312E81" />
              <circle cx="13.8" cy="24.2" r="1.1" fill="#DDD6FE" opacity="0.85" />
              <circle cx="23.4" cy="24.2" r="1.1" fill="#DDD6FE" opacity="0.85" />
            </g>
          </g>
          {/* Startle shock burst ("!") */}
          <g className="bs-anim-usopp-shock">
            <path d="M77 6 L77 15" stroke="#FACC15" strokeWidth="2.5" strokeLinecap="round" />
            <circle cx="77" cy="19" r="1.4" fill="#FEF08A" />
            <path d="M70 8 L73 12 M68 15 L72 16 M82 8 L80 12" stroke="#F87171" strokeWidth="1.4" strokeLinecap="round" />
          </g>
          {/* Panic sweat-drop & trembling fear arcs */}
          <g className="bs-anim-usopp-fear">
            <path
              d="M79 22 C79 22, 82.5 26.2, 82.5 28.4 C82.5 30.3, 81 31.6, 79 31.6 C77 31.6, 75.5 30.3, 75.5 28.4 C75.5 26.2, 79 22, 79 22 Z"
              fill="#38BDF8"
              stroke="#E0F2FE"
              strokeWidth="0.9"
            />
            <path d="M72 28 Q70 33 72 38" stroke="#BAE6FD" strokeWidth="1.2" strokeLinecap="round" opacity="0.85" />
            <path d="M75 34 Q73.5 38 75 42" stroke="#A78BFA" strokeWidth="1.1" strokeLinecap="round" opacity="0.8" />
          </g>
        </svg>
      );

    case 'chopper':
      return (
        <svg
          viewBox="0 0 84 48"
          data-anim-direction="left"
          className="bs-anime-fx bs-anime-fx-chopper pointer-events-none absolute right-[44px] top-0 h-full w-[74px]"
          fill="none"
        >
          {/* Joyful musical notes & cute sakura-star sparkles dancing leftward during Chopper's dance */}
          <g className="bs-anim-chopper-note-1">
            <path d="M56 19 L56 10 L64 8.5 L64 17.5" stroke="#F9A8D4" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            <circle cx="54.2" cy="19.5" r="2.2" fill="#F472B6" />
            <circle cx="62.2" cy="18" r="2.2" fill="#F472B6" />
          </g>
          <g className="bs-anim-chopper-note-2">
            <path d="M30 30 L32.2 25.5 L34.5 30 L39 32.2 L34.5 34.5 L32.2 39 L30 34.5 L25.5 32.2 Z" fill="#FDE047" opacity="0.95" />
          </g>
          <g className="bs-anim-chopper-note-3">
            <circle cx="20" cy="14" r="2.4" fill="#93C5FD" />
            <circle cx="44" cy="36" r="1.9" fill="#F9A8D4" />
            <circle cx="69" cy="29" r="1.7" fill="#FDE047" opacity="0.9" />
          </g>
        </svg>
      );

    /* ==================== DEMON SLAYER (All 5 right-to-left, ~2s calm pause) ==================== */
    case 'tanjiro':
      return (
        <svg
          viewBox="0 0 84 48"
          data-anim-direction="left"
          className="bs-anime-fx bs-anime-fx-tanjiro pointer-events-none absolute right-[44px] top-0 h-full w-[74px]"
          fill="none"
        >
          {/* Water Breathing sweeping ukiyo-e cyan dragon wave + dark nichirin blade surging LEFTWARD */}
          <g className="bs-anim-tanjiro-water">
            <path d="M82 34 C64 14, 42 10, 10 24" stroke="#0284C7" strokeWidth="8.5" strokeLinecap="round" opacity="0.52" />
            <path d="M80 33 C62 15, 40 12, 11 24" stroke="#22D3EE" strokeWidth="3.8" strokeLinecap="round" />
            <path d="M76 31 C58 17, 38 15, 13 24" stroke="#E0F2FE" strokeWidth="1.5" strokeLinecap="round" />
            {/* Stylized ukiyo-e water curl & foam droplets */}
            <path d="M16 20 C11 16, 8 22, 13 26" stroke="#A5F3FC" strokeWidth="1.8" strokeLinecap="round" />
            <circle cx="52" cy="12" r="2.1" fill="#E0F2FE" />
            <circle cx="32" cy="13" r="1.8" fill="#67E8F9" />
            <circle cx="20" cy="31" r="2" fill="#BAE6FD" />
            <path d="M78 37 Q44 22 12 16" stroke="#0F172A" strokeWidth="2.4" strokeLinecap="round" />
            <path d="M78 37 Q44 22 12 16" stroke="#38BDF8" strokeWidth="0.95" strokeLinecap="round" opacity="0.92" />
          </g>
        </svg>
      );

    case 'nezuko':
      return (
        <svg
          viewBox="0 0 84 48"
          data-anim-direction="left"
          className="bs-anime-fx bs-anime-fx-nezuko pointer-events-none absolute right-[44px] top-0 h-full w-[74px]"
          fill="none"
        >
          {/* Pink Blood Demon Art delicate flame-sparks & sakura petals floating LEFTWARD */}
          <g className="bs-anim-nezuko-petal-1">
            <path d="M68 15 C65 11, 60 13, 62 18 C64 21, 70 19, 68 15 Z" fill="#F9A8D4" />
            <circle cx="56" cy="14" r="1.6" fill="#F43F5E" opacity="0.85" />
          </g>
          <g className="bs-anim-nezuko-petal-2">
            <path d="M50 31 C47 27, 42 29, 44 34 C46 37, 52 35, 50 31 Z" fill="#F472B6" />
            <path d="M36 22 L38 18 L40 22 L44 24 L40 26 L38 30 L36 26 L32 24 Z" fill="#FBCFE8" opacity="0.92" />
          </g>
          <g className="bs-anim-nezuko-petal-3">
            <path d="M24 16 C21 12, 16 14, 18 19 C20 22, 26 20, 24 16 Z" fill="#FBCFE8" />
            <circle cx="22" cy="34" r="2" fill="#FDA4AF" opacity="0.9" />
            <circle cx="64" cy="34" r="1.5" fill="#FDE047" opacity="0.82" />
          </g>
        </svg>
      );

    case 'zenitsu':
      return (
        <svg
          viewBox="0 0 84 48"
          data-anim-direction="left"
          className="bs-anime-fx bs-anime-fx-zenitsu pointer-events-none absolute right-[44px] top-0 h-full w-[74px]"
          fill="none"
        >
          {/* Thunderclap & Flash jagged golden lightning bolt blasting LEFTWARD */}
          <g className="bs-anim-zenitsu-bolt">
            <polyline
              points="82,24 64,13 58,25 38,11 32,24 8,16"
              stroke="#EAB308"
              strokeWidth="6.8"
              strokeLinejoin="round"
              strokeLinecap="round"
              opacity="0.52"
            />
            <polyline
              points="82,24 64,13 58,25 38,11 32,24 8,16"
              stroke="#FEF08A"
              strokeWidth="2.5"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            <polyline
              points="74,33 54,26 48,35 20,26"
              stroke="#FACC15"
              strokeWidth="1.5"
              strokeLinejoin="round"
              strokeLinecap="round"
              opacity="0.9"
            />
            <circle cx="10" cy="17" r="4.5" stroke="#FEF9C3" strokeWidth="1.5" opacity="0.9" />
          </g>
        </svg>
      );

    case 'inosuke':
      return (
        <svg
          viewBox="0 0 84 48"
          data-anim-direction="left"
          className="bs-anime-fx bs-anime-fx-inosuke pointer-events-none absolute right-[44px] top-0 h-full w-[74px]"
          fill="none"
        >
          {/* Dual serrated-blade ferocious X-slash cutting LEFTWARD */}
          <g className="bs-anim-inosuke-x1">
            <path d="M78 10 L64 16 L66 19 L48 25 L50 28 L12 39" stroke="#38BDF8" strokeWidth="5.5" strokeLinecap="round" opacity="0.5" />
            <path d="M78 10 L64 16 L66 19 L48 25 L50 28 L12 39" stroke="#E0F2FE" strokeWidth="2.1" strokeLinecap="round" />
          </g>
          <g className="bs-anim-inosuke-x2">
            <path d="M78 38 L62 31 L64 28 L44 21 L46 18 L11 8" stroke="#60A5FA" strokeWidth="5.5" strokeLinecap="round" opacity="0.5" />
            <path d="M78 38 L62 31 L64 28 L44 21 L46 18 L11 8" stroke="#FFFFFF" strokeWidth="2.1" strokeLinecap="round" />
          </g>
          <circle cx="42" cy="24" r="6.5" className="bs-anim-inosuke-clash" stroke="#BAE6FD" strokeWidth="1.9" />
        </svg>
      );

    case 'muzan':
      return (
        <svg
          viewBox="0 0 84 48"
          data-anim-direction="left"
          className="bs-anime-fx bs-anime-fx-muzan pointer-events-none absolute right-[44px] top-0 h-full w-[74px]"
          fill="none"
        >
          {/* Sinister crimson blood-demon whip tendrils & shockwave pulsing LEFTWARD */}
          <g className="bs-anim-muzan-ring-1">
            <path d="M82 24 C62 12, 40 16, 12 12" stroke="#991B1B" strokeWidth="5" strokeLinecap="round" opacity="0.65" />
            <path d="M82 24 C62 12, 40 16, 12 12" stroke="#EF4444" strokeWidth="1.8" strokeLinecap="round" />
            <path d="M82 24 C60 36, 38 32, 10 36" stroke="#991B1B" strokeWidth="5" strokeLinecap="round" opacity="0.65" />
            <path d="M82 24 C60 36, 38 32, 10 36" stroke="#F87171" strokeWidth="1.7" strokeLinecap="round" />
          </g>
          <g className="bs-anim-muzan-ring-2">
            <path d="M72 10 Q56 24 72 38" stroke="#DC2626" strokeWidth="3.2" strokeLinecap="round" opacity="0.88" />
            <path d="M52 12 Q36 24 52 36" stroke="#EF4444" strokeWidth="2.4" strokeLinecap="round" opacity="0.72" />
            <path d="M32 14 Q18 24 32 34" stroke="#FCA5A5" strokeWidth="1.8" strokeLinecap="round" opacity="0.6" />
          </g>
        </svg>
      );

    /* ==================== JUJUTSU KAISEN (All 5 right-to-left, ~2s calm pause) ==================== */
    case 'yuji':
      return (
        <svg
          viewBox="0 0 84 48"
          data-anim-direction="left"
          className="bs-anime-fx bs-anime-fx-yuji pointer-events-none absolute right-[44px] top-0 h-full w-[74px]"
          fill="none"
        >
          {/* Divergent Fist cyan cursed surge blasting LEFTWARD -> crimson-black Black Flash */}
          <g className="bs-anim-yuji-strike">
            <path d="M82 24 L24 24" stroke="#38BDF8" strokeWidth="6.4" strokeLinecap="round" opacity="0.54" />
            <path d="M78 24 L22 24" stroke="#E0F2FE" strokeWidth="2.2" strokeLinecap="round" />
            <circle cx="20" cy="24" r="7" fill="rgba(14, 165, 233, 0.36)" stroke="#7DD3FC" strokeWidth="1.5" />
          </g>
          <g className="bs-anim-yuji-blackflash">
            <polyline points="30,11 19,21 27,27 11,37" stroke="#09090B" strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round" />
            <polyline points="30,11 19,21 27,27 11,37" stroke="#EF4444" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
            <polyline points="10,11 20,22 9,28 21,36" stroke="#EF4444" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
          </g>
        </svg>
      );

    case 'megumi':
      return (
        <svg
          viewBox="0 0 84 48"
          data-anim-direction="left"
          className="bs-anime-fx bs-anime-fx-megumi pointer-events-none absolute right-[44px] top-0 h-full w-[74px]"
          fill="none"
        >
          {/* Ten Shadows dark ink pool spreading LEFTWARD + rising wolf shikigami facing left */}
          <ellipse cx="42" cy="42" rx="28" ry="5" fill="#05050A" stroke="#6366F1" strokeWidth="1.15" opacity="0.92" className="bs-anim-megumi-pool" />
          <g className="bs-anim-megumi-wolf">
            <path
              d="M58 42 L53 26 L46 13 L41 21 L32 20 L27 12 L22 23 L16 26 L22 31 L20 42 Z"
              fill="#090913"
              stroke="#818CF8"
              strokeWidth="1.35"
              strokeLinejoin="round"
            />
            <polygon points="31,24 25,25 29,27.5" fill="#E0E7FF" />
            <polygon points="39,24 35,25 38,27" fill="#A5B4FC" />
          </g>
        </svg>
      );

    case 'nobara':
      return (
        <svg
          viewBox="0 0 84 48"
          data-anim-direction="left"
          className="bs-anime-fx bs-anime-fx-nobara pointer-events-none absolute right-[44px] top-0 h-full w-[74px]"
          fill="none"
        >
          {/* Cursed nails firing swiftly LEFTWARD into crimson Resonance impact */}
          <g className="bs-anim-nobara-hammer">
            <line x1="76" y1="36" x2="66" y2="16" stroke="#A16207" strokeWidth="2.5" strokeLinecap="round" />
            <rect x="59" y="11" width="11.5" height="5.5" rx="1.4" transform="rotate(-22 65 14)" fill="#27272A" stroke="#FDA4AF" strokeWidth="0.95" />
          </g>
          <g className="bs-anim-nobara-nails">
            <line x1="62" y1="18" x2="46" y2="18" stroke="#E4E4E7" strokeWidth="1.9" strokeLinecap="round" />
            <line x1="62" y1="16" x2="62" y2="20" stroke="#F43F5E" strokeWidth="2.1" />
            <line x1="66" y1="28" x2="50" y2="28" stroke="#E4E4E7" strokeWidth="1.9" strokeLinecap="round" />
            <line x1="66" y1="26" x2="66" y2="30" stroke="#F43F5E" strokeWidth="2.1" />
          </g>
          <g className="bs-anim-nobara-impact">
            <path d="M14 14 L16 21 L23 23 L16 25 L14 32 L12 25 L5 23 L12 21 Z" fill="#FB7185" />
            <circle cx="14" cy="23" r="3" fill="#FFF1F2" />
          </g>
        </svg>
      );

    case 'gojo':
      return (
        <svg
          viewBox="0 0 84 48"
          data-anim-direction="left"
          className="bs-anime-fx bs-anime-fx-gojo pointer-events-none absolute right-[44px] top-0 h-full w-[74px]"
          fill="none"
        >
          <defs>
            <radialGradient id="bsGojoPurpleOrb" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#FFFFFF" stopOpacity="1" />
              <stop offset="32%" stopColor="#E879F9" stopOpacity="0.96" />
              <stop offset="68%" stopColor="#9333EA" stopOpacity="0.82" />
              <stop offset="100%" stopColor="#581C87" stopOpacity="0" />
            </radialGradient>
          </defs>
          {/* Blue + Crimson convergence merging right in front of Gojo -> blasting LEFTWARD as Hollow Purple */}
          <circle cx="70" cy="16" r="3.4" fill="#38BDF8" className="bs-anim-gojo-blue" />
          <circle cx="70" cy="30" r="3.4" fill="#EF4444" className="bs-anim-gojo-red" />
          <path d="M74 23 L12 23" stroke="#A855F7" strokeWidth="10" strokeLinecap="round" opacity="0.34" className="bs-anim-gojo-beam" />
          <path d="M74 23 L12 23" stroke="#F0ABFC" strokeWidth="2.5" strokeLinecap="round" className="bs-anim-gojo-beam" />
          <g className="bs-anim-gojo-purple">
            <circle cx="66" cy="23" r="13.5" fill="url(#bsGojoPurpleOrb)" />
            <circle cx="66" cy="23" r="9" stroke="#F5D0FE" strokeWidth="1.4" opacity="0.92" />
            <circle cx="66" cy="23" r="4.8" fill="#FFFFFF" />
            <path d="M55 16 Q66 10 77 16 M55 30 Q66 36 77 30" stroke="#C084FC" strokeWidth="1.2" opacity="0.85" />
          </g>
        </svg>
      );

    case 'sukuna':
      return (
        <svg
          viewBox="0 0 84 48"
          data-anim-direction="left"
          className="bs-anime-fx bs-anime-fx-sukuna pointer-events-none absolute right-[44px] top-0 h-full w-[74px]"
          fill="none"
        >
          {/* Malevolent crimson cursed wave + razor-sharp red Dismantle slash marks slicing LEFTWARD */}
          <g className="bs-anim-sukuna-aura">
            <path d="M80 10 Q60 24 80 38" stroke="#DC2626" strokeWidth="4.2" strokeLinecap="round" opacity="0.72" />
            <path d="M62 12 Q44 24 62 36" stroke="#EF4444" strokeWidth="3" strokeLinecap="round" opacity="0.58" />
          </g>
          <g className="bs-anim-sukuna-slashes">
            <line x1="74" y1="10" x2="14" y2="21" stroke="#EF4444" strokeWidth="2.1" strokeLinecap="round" />
            <line x1="70" y1="36" x2="12" y2="23" stroke="#FCA5A5" strokeWidth="1.8" strokeLinecap="round" />
            <line x1="56" y1="8" x2="26" y2="40" stroke="#DC2626" strokeWidth="2" strokeLinecap="round" />
          </g>
        </svg>
      );

    default:
      return null;
  }
}

const ONE_PIECE_REF_OBJECT_POSITIONS: Record<string, string> = {
  luffy: '50% 22%',
  zoro: '50% 22%',
  sanji: '50% 22%',
  usopp: '50% 22%',
  chopper: '50% 22%',
};

const JUJUTSU_REF_OBJECT_POSITIONS: Record<string, string> = {
  yuji: '50% 20%',
  gojo: '50% 20%',
  megumi: '50% 20%',
  nobara: '50% 20%',
  sukuna: '52% 20%',
};

const DEMON_SLAYER_REF_OBJECT_POSITIONS: Record<string, string> = {
  tanjiro: '56% 12%',
  zenitsu: '56% 12%',
  shinobu: '56% 18%',
  nezuko: '54% 18%',
  inosuke: '50% 18%',
};

const BLACK_CLOVER_REF_OBJECT_POSITIONS: Record<string, string> = {
  asta: '54% 22%',
  yuno: '54% 22%',
  noelle: '54% 22%',
  yami: '54% 22%',
  mimosa: '54% 22%',
};

const CHAINSAW_MAN_REF_OBJECT_POSITIONS: Record<string, string> = {
  denji: '59% 12%',
  power: '58% 10%',
  aki: '58% 12%',
  makima: '58% 10%',
  kishibe: '58% 12%',
};

const VINLAND_SAGA_REF_OBJECT_POSITIONS: Record<string, string> = {
  thorfinn: '54% 22%',
  askeladd: '54% 22%',
  canute: '54% 22%',
  thors: '54% 22%',
  thorkell: '54% 22%',
};

const CYBERPUNK_REF_OBJECT_POSITIONS: Record<string, string> = {
  david: '50% 22%',
  lucy: '50% 22%',
  rebecca: '50% 22%',
  maine: '50% 22%',
  kiwi: '50% 22%',
};

const ELFEN_LIED_REF_OBJECT_POSITIONS: Record<string, string> = {
  lucy: '50% 22%',
  nana: '50% 22%',
  mayu: '50% 22%',
  kouta: '50% 22%',
  mariko: '50% 22%',
};

/**
 * Character-matched 3D edge-framed breathing & elemental accents for Kimetsu no Yaiba.
 * Positioned strictly along the outer/lower perimeter of the right-hand 3D character frame
 * so they enhance 3D depth without covering any character's face or any left menu label.
 */
function DemonSlayer3DPerimeterFx({ charId }: { charId: string }) {
  switch (charId) {
    case 'tanjiro':
      return (
        <svg
          viewBox="0 0 120 56"
          data-ds-3d-fx="tanjiro-water"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-ds-fx-water-wave">
            <path
              d="M118 52 C92 50, 56 54, 18 44 C10 42, 8 36, 16 35"
              stroke="#06B6D4"
              strokeWidth="4.2"
              strokeLinecap="round"
              opacity="0.65"
            />
            <path
              d="M116 50 C88 48, 54 52, 20 43"
              stroke="#CFFAFE"
              strokeWidth="1.5"
              strokeLinecap="round"
              opacity="0.92"
            />
            <circle cx="24" cy="36" r="1.7" fill="#E0F2FE" />
            <circle cx="38" cy="48" r="1.5" fill="#67E8F9" />
            <circle cx="14" cy="46" r="1.3" fill="#38BDF8" />
          </g>
        </svg>
      );

    case 'zenitsu':
      return (
        <svg
          viewBox="0 0 120 56"
          data-ds-3d-fx="zenitsu-thunder"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-ds-fx-thunder-spark">
            <polyline
              points="16,48 28,39 24,44 38,34"
              stroke="#EAB308"
              strokeWidth="3.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity="0.58"
            />
            <polyline
              points="16,48 28,39 24,44 38,34"
              stroke="#FEF9C3"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <polyline
              points="96,49 106,42 103,47 115,38"
              stroke="#FACC15"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity="0.92"
            />
            <circle cx="22" cy="14" r="1.6" fill="#FEF08A" />
            <circle cx="110" cy="11" r="1.4" fill="#FDE047" />
          </g>
        </svg>
      );

    case 'shinobu':
      return (
        <svg
          viewBox="0 0 120 56"
          data-ds-3d-fx="shinobu-butterflies"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-ds-fx-butterfly-1">
            <path d="M24 17 C19 11, 14 15, 19 20 C16 23, 21 26, 24 21 Z" fill="#E9D5FF" stroke="#9333EA" strokeWidth="0.9" />
            <path d="M24 17 C29 11, 34 15, 29 20 C32 23, 27 26, 24 21 Z" fill="#C084FC" stroke="#7E22CE" strokeWidth="0.9" />
            <circle cx="24" cy="19" r="1" fill="#FFFFFF" />
          </g>
          <g className="bs-ds-fx-butterfly-2">
            <path d="M18 42 C14 38, 11 41, 15 44 C13 46, 16 48, 18 45 Z" fill="#BAE6FD" stroke="#7E22CE" strokeWidth="0.8" />
            <path d="M18 42 C22 38, 25 41, 21 44 C23 46, 20 48, 18 45 Z" fill="#E879F9" stroke="#7E22CE" strokeWidth="0.8" />
            <circle cx="110" cy="45" r="1.6" fill="#E879F9" opacity="0.88" />
            <circle cx="34" cy="46" r="1.3" fill="#DDD6FE" opacity="0.85" />
          </g>
        </svg>
      );

    case 'nezuko':
      return (
        <svg
          viewBox="0 0 120 56"
          data-ds-3d-fx="nezuko-petals"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-ds-fx-nezuko-petal">
            <path d="M20 42 C16 37, 22 34, 24 39 C26 42, 22 45, 20 42 Z" fill="#F472B6" stroke="#FBCFE8" strokeWidth="0.7" />
            <path d="M30 14 C27 10, 32 8, 34 12 C35 15, 32 17, 30 14 Z" fill="#FDA4AF" />
            <path d="M108 45 C105 40, 110 38, 112 42 C113 45, 110 47, 108 45 Z" fill="#FB7185" />
            <circle cx="18" cy="24" r="1.5" fill="#FBCFE8" opacity="0.9" />
            <circle cx="112" cy="14" r="1.3" fill="#F43F5E" opacity="0.88" />
          </g>
        </svg>
      );

    case 'inosuke':
      return (
        <svg
          viewBox="0 0 120 56"
          data-ds-3d-fx="inosuke-blades"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-ds-fx-inosuke-glint">
            <path d="M14 44 L24 36 L22 39 L34 31" stroke="#38BDF8" strokeWidth="3.2" strokeLinecap="round" opacity="0.62" />
            <path d="M14 44 L24 36 L22 39 L34 31" stroke="#E0F2FE" strokeWidth="1.2" strokeLinecap="round" />
            <path d="M102 48 L112 40 L116 34" stroke="#7DD3FC" strokeWidth="2.1" strokeLinecap="round" opacity="0.88" />
            <circle cx="18" cy="12" r="1.5" fill="#BAE6FD" />
            <circle cx="110" cy="46" r="1.4" fill="#E0F2FE" />
          </g>
        </svg>
      );

    default:
      return null;
  }
}

/**
 * Character-matched 3D edge-framed magical accents for Black Clover.
 * Positioned strictly along the outer/lower perimeter of the right-hand 3D character card
 * so Anti-Magic, Wind, Water, Dark Magic, and Floral Light animate smoothly without ever
 * covering character faces or left menu text.
 */
function BlackClover3DPerimeterFx({ charId }: { charId: string }) {
  switch (charId) {
    case 'asta':
      return (
        <svg
          viewBox="0 0 120 56"
          data-bc-3d-fx="asta-antimagic"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-bc-fx-antimagic">
            {/* Dark crimson-black Anti-Magic arcs + broadsword slash glint along bottom edge */}
            <path
              d="M118 50 C88 53, 52 46, 16 51"
              stroke="#090305"
              strokeWidth="5.4"
              strokeLinecap="round"
              opacity="0.72"
            />
            <path
              d="M116 49 C88 52, 52 45, 18 50"
              stroke="#EF4444"
              strokeWidth="2.4"
              strokeLinecap="round"
              opacity="0.92"
            />
            <polyline
              points="16,44 26,37 23,42 35,34"
              stroke="#DC2626"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <polyline
              points="16,44 26,37 23,42 35,34"
              stroke="#FCA5A5"
              strokeWidth="0.9"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle cx="110" cy="12" r="1.6" fill="#EF4444" />
            <circle cx="24" cy="14" r="1.4" fill="#FCA5A5" opacity="0.86" />
          </g>
        </svg>
      );

    case 'yuno':
      return (
        <svg
          viewBox="0 0 120 56"
          data-bc-3d-fx="yuno-wind"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-bc-fx-wind">
            {/* Emerald Wind Magic Zephyr currents + four-leaf mana sparks */}
            <path
              d="M118 48 C90 42, 62 54, 18 44 C11 42, 12 36, 20 36"
              stroke="#10B981"
              strokeWidth="3.6"
              strokeLinecap="round"
              opacity="0.68"
            />
            <path
              d="M116 47 C90 41, 62 52, 20 43"
              stroke="#A7F3D0"
              strokeWidth="1.3"
              strokeLinecap="round"
              opacity="0.95"
            />
            <path
              d="M104 12 C110 15, 114 21, 111 26"
              stroke="#34D399"
              strokeWidth="1.8"
              strokeLinecap="round"
              opacity="0.85"
            />
            <circle cx="22" cy="15" r="1.6" fill="#6EE7B7" />
            <circle cx="108" cy="44" r="1.5" fill="#D1FAE5" />
          </g>
        </svg>
      );

    case 'noelle':
      return (
        <svg
          viewBox="0 0 120 56"
          data-bc-3d-fx="noelle-water"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-bc-fx-water">
            {/* Royal Sapphire Sea-Dragon Water Magic crest & glistening droplets */}
            <path
              d="M118 51 C92 48, 56 54, 18 44 C10 41, 10 35, 18 35"
              stroke="#0284C7"
              strokeWidth="4.2"
              strokeLinecap="round"
              opacity="0.66"
            />
            <path
              d="M116 49 C88 47, 56 52, 20 43"
              stroke="#BAE6FD"
              strokeWidth="1.5"
              strokeLinecap="round"
              opacity="0.94"
            />
            <circle cx="24" cy="36" r="1.7" fill="#E0F2FE" />
            <circle cx="36" cy="49" r="1.5" fill="#38BDF8" />
            <circle cx="110" cy="13" r="1.6" fill="#7DD3FC" />
          </g>
        </svg>
      );

    case 'yami':
      return (
        <svg
          viewBox="0 0 120 56"
          data-bc-3d-fx="yami-dark"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-bc-fx-darkslash">
            {/* Dark Cloaked Dimension Slash violet-obsidian rift & dark mana motes */}
            <path
              d="M14 48 L36 39 L31 44 L50 36"
              stroke="#3B0764"
              strokeWidth="4.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity="0.78"
            />
            <path
              d="M14 48 L36 39 L31 44 L50 36"
              stroke="#C084FC"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M96 49 C104 46, 112 41, 116 34"
              stroke="#A855F7"
              strokeWidth="2.4"
              strokeLinecap="round"
              opacity="0.88"
            />
            <circle cx="18" cy="14" r="1.6" fill="#D8B4FE" />
            <circle cx="111" cy="46" r="1.5" fill="#A855F7" />
          </g>
        </svg>
      );

    case 'mimosa':
      return (
        <svg
          viewBox="0 0 120 56"
          data-bc-3d-fx="mimosa-flora"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-bc-fx-flora">
            {/* Golden-Emerald Magic Flower petals & healing mana motes */}
            <path d="M20 42 C16 37, 22 34, 24 39 C26 42, 22 45, 20 42 Z" fill="#FDE047" stroke="#84CC16" strokeWidth="0.7" />
            <path d="M30 14 C27 10, 32 8, 34 12 C35 15, 32 17, 30 14 Z" fill="#86EFAC" />
            <path d="M107 45 C104 40, 109 38, 111 42 C112 45, 109 47, 107 45 Z" fill="#FACC15" />
            <circle cx="18" cy="24" r="1.5" fill="#FEF08A" opacity="0.92" />
            <circle cx="112" cy="14" r="1.4" fill="#4ADE80" opacity="0.9" />
          </g>
        </svg>
      );

    default:
      return null;
  }
}

/**
 * Character-matched 3D edge-framed accents for Chainsaw Man.
 * Strictly confined along the outer/lower perimeter of the right-hand 3D stage so
 * Chainsaw sparks, Blood Devil crimson pulses, Fox/Curse blue streaks, Makima's control rings,
 * and Kishibe's cold steel sheen animate in 3D without ever covering character faces or menu text.
 */
function ChainsawMan3DPerimeterFx({ charId }: { charId: string }) {
  switch (charId) {
    case 'denji':
      return (
        <svg
          viewBox="0 0 120 56"
          data-csm-3d-fx="denji-chainsaw"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-csm-fx-chainsaw">
            {/* Chainsaw metal blade spark arc & crimson friction trail along lower-right rim */}
            <path
              d="M118 49 L92 49 L85 45 L78 49 L62 49 L56 46 L48 50 L20 50"
              stroke="#DC2626"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity="0.92"
            />
            <polyline
              points="16,46 27,39 24,43 36,36"
              stroke="#F97316"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <polyline
              points="16,46 27,39 24,43 36,36"
              stroke="#FEF3C7"
              strokeWidth="0.85"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle cx="110" cy="12" r="1.5" fill="#F97316" />
            <circle cx="104" cy="46" r="1.3" fill="#FCA5A5" />
          </g>
        </svg>
      );

    case 'power':
      return (
        <svg
          viewBox="0 0 120 56"
          data-csm-3d-fx="power-blood"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-csm-fx-blood">
            {/* Jagged Blood Devil crimson spikes along bottom-left & outer-right perimeter */}
            <path d="M16 49 L25 36 L27 45 L35 39 L33 50 Z" fill="#E11D48" opacity="0.85" />
            <path d="M104 49 L112 37 L115 49 Z" fill="#F43F5E" opacity="0.82" />
            <path
              d="M116 49 C88 53, 56 47, 18 51"
              stroke="#FB7185"
              strokeWidth="1.5"
              strokeLinecap="round"
              opacity="0.75"
            />
            <circle cx="22" cy="14" r="1.4" fill="#FDA4AF" opacity="0.88" />
          </g>
        </svg>
      );

    case 'aki':
      return (
        <svg
          viewBox="0 0 120 56"
          data-csm-3d-fx="aki-curse"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-csm-fx-curse">
            {/* Sharp electric-blue Curse / Fox Devil slash streak along bottom & right edge */}
            <path
              d="M118 48 C94 52, 62 46, 20 50"
              stroke="#2563EB"
              strokeWidth="3.2"
              strokeLinecap="round"
              opacity="0.72"
            />
            <path
              d="M116 47 C94 50, 64 45, 24 49"
              stroke="#93C5FD"
              strokeWidth="1.2"
              strokeLinecap="round"
            />
            <path d="M18 42 L31 35" stroke="#60A5FA" strokeWidth="1.8" strokeLinecap="round" opacity="0.9" />
            <circle cx="111" cy="14" r="1.4" fill="#BFDBFE" />
          </g>
        </svg>
      );

    case 'makima':
      return (
        <svg
          viewBox="0 0 120 56"
          data-csm-3d-fx="makima-control"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-csm-fx-control">
            {/* Concentric crimson-gold Control Devil eye rings strictly at lower-right corner */}
            <circle cx="108" cy="44" r="7.5" stroke="#DC2626" strokeWidth="1.3" opacity="0.85" />
            <circle cx="108" cy="44" r="4.4" stroke="#F59E0B" strokeWidth="1.1" opacity="0.9" />
            <circle cx="108" cy="44" r="1.8" fill="#FEF08A" />
            <path
              d="M16 49 C48 47, 74 51, 98 48"
              stroke="#DC2626"
              strokeWidth="1.6"
              strokeLinecap="round"
              opacity="0.78"
            />
          </g>
        </svg>
      );

    case 'kishibe':
      return (
        <svg
          viewBox="0 0 120 56"
          data-csm-3d-fx="kishibe-hunter"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-csm-fx-hunter">
            {/* Cold steel devil-hunter blade glint & muted crimson chain embers along rim */}
            <path d="M16 48 L36 42" stroke="#E4E4E7" strokeWidth="1.8" strokeLinecap="round" opacity="0.85" />
            <path d="M98 48 L115 39" stroke="#DC2626" strokeWidth="2.0" strokeLinecap="round" opacity="0.82" />
            <path d="M100 47 L115 40" stroke="#F4F4F5" strokeWidth="0.9" strokeLinecap="round" />
            <circle cx="20" cy="14" r="1.3" fill="#D4D4D8" opacity="0.78" />
            <circle cx="111" cy="47" r="1.4" fill="#EF4444" opacity="0.88" />
          </g>
        </svg>
      );

    default:
      return null;
  }
}

/**
 * Character-matched 3D Nordic/historical perimeter accents for the 5 Vinland Saga menu items.
 * Strictly confined along the lower/outer edges around the right-aligned portrait so faces and left menu text remain 100% crisp.
 */
function VinlandSaga3DPerimeterFx({ charId }: { charId: string }) {
  switch (charId) {
    case 'thorfinn':
      return (
        <svg
          viewBox="0 0 120 56"
          data-vs-3d-fx="thorfinn-daggers"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-vs-fx-daggers">
            {/* Twin crossed forged-steel dagger glints + icy North Sea breeze along lower edge */}
            <path d="M16 49 L38 41" stroke="#CBD5E1" strokeWidth="2.1" strokeLinecap="round" opacity="0.88" />
            <path d="M22 40 L39 48" stroke="#94A3B8" strokeWidth="1.4" strokeLinecap="round" opacity="0.78" />
            <path
              d="M116 48 C90 52, 64 46, 36 50"
              stroke="#38BDF8"
              strokeWidth="1.5"
              strokeLinecap="round"
              opacity="0.72"
            />
            <circle cx="110" cy="13" r="1.4" fill="#E2E8F0" opacity="0.85" />
          </g>
        </svg>
      );

    case 'askeladd':
      return (
        <svg
          viewBox="0 0 120 56"
          data-vs-3d-fx="askeladd-ashen"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-vs-fx-ashen">
            {/* Weathered bronze sword gleam & tactical warm firelight sparks along perimeter */}
            <path d="M16 48 L40 44" stroke="#D97706" strokeWidth="2.2" strokeLinecap="round" opacity="0.84" />
            <path d="M18 47 L38 44" stroke="#FEF3C7" strokeWidth="0.9" strokeLinecap="round" />
            <path
              d="M115 47 C94 50, 72 46, 48 49"
              stroke="#C89B54"
              strokeWidth="1.4"
              strokeLinecap="round"
              opacity="0.76"
            />
            <circle cx="22" cy="15" r="1.3" fill="#FBBF24" opacity="0.85" />
            <circle cx="108" cy="44" r="1.5" fill="#F59E0B" opacity="0.88" />
          </g>
        </svg>
      );

    case 'canute':
      return (
        <svg
          viewBox="0 0 120 56"
          data-vs-3d-fx="canute-frost"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-vs-fx-frost">
            {/* Arctic Nordic frost wave & royal silver-blue drift along lower rim */}
            <path
              d="M118 48 C94 52, 64 46, 18 50"
              stroke="#38BDF8"
              strokeWidth="2.6"
              strokeLinecap="round"
              opacity="0.70"
            />
            <path
              d="M116 47 C92 50, 64 45, 22 49"
              stroke="#E0F2FE"
              strokeWidth="1.05"
              strokeLinecap="round"
            />
            <circle cx="20" cy="14" r="1.4" fill="#BAE6FD" opacity="0.88" />
            <circle cx="111" cy="16" r="1.2" fill="#F8FAFC" opacity="0.82" />
          </g>
        </svg>
      );

    case 'thors':
      return (
        <svg
          viewBox="0 0 120 56"
          data-vs-3d-fx="thors-wind"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-vs-fx-wind">
            {/* Calm Nordic fjord wind currents & tempered iron resolve accent */}
            <path
              d="M116 47 C90 44, 62 51, 18 48"
              stroke="#84A98C"
              strokeWidth="2.2"
              strokeLinecap="round"
              opacity="0.78"
            />
            <path
              d="M112 50 C88 48, 58 53, 24 50"
              stroke="#CBD5E1"
              strokeWidth="1.0"
              strokeLinecap="round"
              opacity="0.72"
            />
            <circle cx="109" cy="14" r="1.3" fill="#D1FAE5" opacity="0.82" />
          </g>
        </svg>
      );

    case 'thorkell':
      return (
        <svg
          viewBox="0 0 120 56"
          data-vs-3d-fx="thorkell-axe"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-vs-fx-axe">
            {/* Heavy battle-axe crimson shockwave arc & forged steel sparks at outer perimeter */}
            <path
              d="M16 49 L34 39 L30 47 L46 43"
              stroke="#DC2626"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity="0.88"
            />
            <path
              d="M18 48 L33 40"
              stroke="#FECACA"
              strokeWidth="0.95"
              strokeLinecap="round"
            />
            <path d="M98 48 L115 39" stroke="#C89B54" strokeWidth="1.9" strokeLinecap="round" opacity="0.84" />
            <circle cx="110" cy="14" r="1.5" fill="#F97316" opacity="0.9" />
            <circle cx="24" cy="15" r="1.3" fill="#EF4444" opacity="0.85" />
          </g>
        </svg>
      );

    default:
      return null;
  }
}

/**
 * Character-matched 3D Cyberpunk: Edgerunners perimeter accents strictly along outer/lower rim
 * so character faces stay 100% crisp and unobstructed while harmonizing with the existing yellow/cyan 3D style.
 */
function Cyberpunk3DPerimeterFx({ charId }: { charId: string }) {
  switch (charId) {
    case 'david':
      return (
        <svg
          viewBox="0 0 120 56"
          data-cp-3d-fx="david-sandevistan"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-cp-fx-sandevistan">
            <path d="M16 49 L44 43 L40 48 L66 44" stroke="#FCEE0A" strokeWidth="2.1" strokeLinecap="round" opacity="0.88" />
            <path d="M18 51 L48 47" stroke="#00F0FF" strokeWidth="1.2" strokeLinecap="round" opacity="0.82" />
            <circle cx="110" cy="12" r="1.4" fill="#FCEE0A" opacity="0.9" />
          </g>
        </svg>
      );
    case 'lucy':
      return (
        <svg
          viewBox="0 0 120 56"
          data-cp-3d-fx="lucy-netrun"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-cp-fx-netrun">
            <path d="M18 48 L38 48 L44 43 L114 43" stroke="#00F0FF" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" opacity="0.82" />
            <circle cx="38" cy="48" r="1.6" fill="#FF2A85" opacity="0.88" />
            <circle cx="110" cy="43" r="1.4" fill="#CFFAFE" opacity="0.9" />
          </g>
        </svg>
      );
    case 'rebecca':
      return (
        <svg
          viewBox="0 0 120 56"
          data-cp-3d-fx="rebecca-sparks"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-cp-fx-sparks">
            <path d="M16 47 L36 41" stroke="#FF2A85" strokeWidth="2.2" strokeLinecap="round" opacity="0.88" />
            <path d="M96 49 L115 41" stroke="#FCEE0A" strokeWidth="2.0" strokeLinecap="round" opacity="0.86" />
            <circle cx="22" cy="14" r="1.5" fill="#FF2A85" opacity="0.88" />
            <circle cx="111" cy="15" r="1.4" fill="#2DD4BF" opacity="0.86" />
          </g>
        </svg>
      );
    case 'maine':
      return (
        <svg
          viewBox="0 0 120 56"
          data-cp-3d-fx="maine-chrome"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-cp-fx-chrome">
            <path d="M18 49 L62 49 L68 45 L114 45" stroke="#F59E0B" strokeWidth="2.1" strokeLinecap="round" opacity="0.84" />
            <path d="M20 51 L56 51" stroke="#FCEE0A" strokeWidth="1.0" strokeLinecap="round" opacity="0.78" />
          </g>
        </svg>
      );
    case 'kiwi':
      return (
        <svg
          viewBox="0 0 120 56"
          data-cp-3d-fx="kiwi-grid"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-cp-fx-grid">
            <path d="M16 47 L46 47 L52 50 L114 50" stroke="#00F0FF" strokeWidth="1.7" strokeLinecap="round" opacity="0.82" />
            <path d="M96 12 L114 12" stroke="#F97316" strokeWidth="1.5" strokeLinecap="round" opacity="0.85" />
          </g>
        </svg>
      );
    default:
      return null;
  }
}

/**
 * Character-matched subtle Elfen Lied perimeter accents strictly along outer/lower rim
 * (translucent crimson vector shimmer & drifting dark-rose petal flecks) — never covering faces or menu text.
 */
function ElfenLied3DPerimeterFx({ charId }: { charId: string }) {
  switch (charId) {
    case 'lucy':
      return (
        <svg
          viewBox="0 0 120 56"
          data-el-3d-fx="lucy-vectors"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-vs-fx-axe">
            <path d="M18 50 C42 46, 72 52, 114 44" stroke="#BE123C" strokeWidth="1.8" strokeLinecap="round" opacity="0.82" />
            <path d="M22 52 C48 49, 76 53, 112 48" stroke="#FECDD3" strokeWidth="0.9" strokeLinecap="round" opacity="0.62" />
            <circle cx="110" cy="13" r="1.3" fill="#FDA4AF" opacity="0.82" />
          </g>
        </svg>
      );
    case 'nana':
      return (
        <svg
          viewBox="0 0 120 56"
          data-el-3d-fx="nana-rose"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-vs-fx-sea">
            <path d="M18 49 C46 47, 82 51, 114 46" stroke="#EC4899" strokeWidth="1.6" strokeLinecap="round" opacity="0.78" />
            <circle cx="111" cy="14" r="1.2" fill="#F9A8D4" opacity="0.8" />
          </g>
        </svg>
      );
    case 'mayu':
      return (
        <svg
          viewBox="0 0 120 56"
          data-el-3d-fx="mayu-tide"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-vs-fx-sea">
            <path d="M20 50 C50 48, 84 52, 114 48" stroke="#FB7185" strokeWidth="1.5" strokeLinecap="round" opacity="0.72" />
            <circle cx="108" cy="13" r="1.1" fill="#FFE4E6" opacity="0.76" />
          </g>
        </svg>
      );
    case 'kouta':
      return (
        <svg
          viewBox="0 0 120 56"
          data-el-3d-fx="kouta-ember"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-vs-fx-sea">
            <path d="M20 50 C52 48, 86 51, 114 48" stroke="#D4A373" strokeWidth="1.5" strokeLinecap="round" opacity="0.72" />
            <circle cx="110" cy="14" r="1.1" fill="#FDE68A" opacity="0.72" />
          </g>
        </svg>
      );
    case 'mariko':
      return (
        <svg
          viewBox="0 0 120 56"
          data-el-3d-fx="mariko-crimson"
          className="bs-anime-fx pointer-events-none absolute inset-0 w-full h-full z-[2]"
          fill="none"
        >
          <g className="bs-vs-fx-axe">
            <path d="M18 49 C44 45, 76 51, 114 43" stroke="#DC2626" strokeWidth="1.9" strokeLinecap="round" opacity="0.82" />
            <path d="M22 52 L64 49" stroke="#FDE047" strokeWidth="0.9" strokeLinecap="round" opacity="0.62" />
          </g>
        </svg>
      );
    default:
      return null;
  }
}

/**
 * Character scene inside each 3D sidebar menu rectangle.
 * - One Piece & Jujutsu Kaisen: render ONLY the authentic reference characters extracted from
 *   the user's reference artwork on the right side of each block with subtle breathing motion.
 * - Demon Slayer, Black Clover, Chainsaw Man, Vinland Saga & Cyberpunk: render the 5 authentic
 *   characters inside a pixel-locked stage with decoupled 3D lighting, glow pulse, and
 *   character-matched perimeter accents that never cover faces or left menu text.
 */
export const AnimeSidebarItemStage = memo(function AnimeSidebarItemStage({
  theme,
  tabId,
  compact = false,
}: {
  theme: AnimeThemeId;
  tabId: SidebarTab;
  compact?: boolean;
}) {
  const slot = ANIME_CHARACTER_SLOTS[theme][tabId];
  const stageRef = useRef<HTMLSpanElement | null>(null);
  const [inViewport, setInViewport] = useState(true);
  const isRefArtTheme = theme === 'one-piece' || theme === 'jujutsu-kaisen';
  const isDemonSlayer = theme === 'demon-slayer';
  const isBlackClover = theme === 'black-clover';
  const isChainsawMan = theme === 'chainsaw-man';
  const isVinlandSaga = theme === 'vinland-saga';
  const isCyberpunk = theme === 'cyberpunk';
  const isElfenLied = theme === 'elfen-lied';
  const useFullFaceContain = isBlackClover;
  const useHdSharpStage = isVinlandSaga || isChainsawMan || isCyberpunk || isElfenLied;
  const refObjectPos =
    theme === 'one-piece'
      ? (ONE_PIECE_REF_OBJECT_POSITIONS[slot.id] ?? '50% 22%')
      : isDemonSlayer
        ? (DEMON_SLAYER_REF_OBJECT_POSITIONS[slot.id] ?? '50% 26%')
        : isBlackClover
          ? (BLACK_CLOVER_REF_OBJECT_POSITIONS[slot.id] ?? '50% 30%')
          : isChainsawMan
            ? (CHAINSAW_MAN_REF_OBJECT_POSITIONS[slot.id] ?? '50% 26%')
            : isVinlandSaga
              ? (VINLAND_SAGA_REF_OBJECT_POSITIONS[slot.id] ?? '52% 26%')
              : isCyberpunk
                ? (CYBERPUNK_REF_OBJECT_POSITIONS[slot.id] ?? '50% 22%')
                : isElfenLied
                  ? (ELFEN_LIED_REF_OBJECT_POSITIONS[slot.id] ?? '50% 22%')
                  : (JUJUTSU_REF_OBJECT_POSITIONS[slot.id] ?? '54% 24%');

  useEffect(() => {
    if (compact || typeof IntersectionObserver === 'undefined') return;
    const node = stageRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) {
          setInViewport(entry.isIntersecting);
        }
      },
      { threshold: 0.05 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [compact]);

  if (compact) {
    return (
      <span
        aria-hidden="true"
        data-testid={`anime-item-${theme}-${slot.id}`}
        data-portrait-align="right"
        data-reference-character="true"
        className="bs-anime-item-stage pointer-events-none select-none absolute inset-0 overflow-hidden rounded-[inherit] z-0"
      >
        <img
          src={slot.avatarSrc}
          srcSet={
            theme === 'one-piece'
              ? `${slot.avatarSrc.replace(/\.jpg$/, '@1x.png')} 114w, ${slot.avatarSrc.replace(/\.jpg$/, '@2x.png')} 228w, ${slot.avatarSrc.replace(/\.jpg$/, '@3x.png')} 342w`
              : isElfenLied
                ? `${slot.avatarSrc.replace(/\.jpg$/, '@1x.png')} 1x, ${slot.avatarSrc.replace(/\.jpg$/, '@2x.png')} 2x, ${slot.avatarSrc.replace(/\.jpg$/, '@3x.png')} 3x`
                : undefined
          }
          sizes={theme === 'one-piece' ? '44px' : undefined}
          alt=""
          loading="eager"
          decoding="sync"
          draggable={false}
          referrerPolicy="no-referrer"
          style={{ objectPosition: refObjectPos }}
          className="absolute right-0 inset-y-0 w-[44px] h-full object-cover opacity-95"
        />
        <span
          className="absolute inset-0"
          style={{
            background:
              'linear-gradient(90deg, rgba(6, 10, 18, 0.94) 0%, rgba(6, 10, 18, 0.72) 56%, rgba(6, 10, 18, 0.1) 100%)',
          }}
        />
      </span>
    );
  }

  /* One Piece & Jujutsu Kaisen: Authentic extracted reference characters locked at 1:1 native sharpness with decoupled 3D rim/glow motion */
  if (isRefArtTheme) {
    const isJujutsu = theme === 'jujutsu-kaisen';
    const refEdgeFade = isJujutsu
      ? 'linear-gradient(90deg, rgba(8, 5, 18, 0.98) 0%, rgba(8, 5, 18, 0.74) 42%, rgba(8, 5, 18, 0) 100%)'
      : 'linear-gradient(90deg, rgba(6, 9, 16, 0.96) 0%, rgba(6, 9, 16, 0.58) 46%, rgba(6, 9, 16, 0) 100%)';
    const onePieceSrcSet = !isJujutsu
      ? `${slot.avatarSrc.replace(/\.jpg$/, '@1x.png')} 114w, ${slot.avatarSrc.replace(/\.jpg$/, '@2x.png')} 228w, ${slot.avatarSrc.replace(/\.jpg$/, '@3x.png')} 342w, ${slot.avatarSrc} 1152w`
      : undefined;

    return (
      <span
        ref={stageRef}
        aria-hidden="true"
        data-testid={`anime-item-${theme}-${slot.id}`}
        data-anime-character={slot.name}
        data-portrait-align="right"
        data-reference-character="true"
        data-character-source="user-reference"
        data-stage-visible={inViewport ? 'true' : 'false'}
        className="bs-anime-item-wrapper bs-anime-fx pointer-events-none select-none absolute inset-0 overflow-hidden rounded-[inherit] z-0"
      >
        {/* Solid dark left text shield so Personalização / Configurações stay 100% sharp and legible */}
        <span
          className="absolute inset-0 z-0"
          style={{
            background: isJujutsu
              ? 'linear-gradient(90deg, rgba(8, 5, 18, 0.96) 0%, rgba(8, 5, 18, 0.94) 51%, rgba(12, 6, 26, 0.62) 65%, rgba(12, 6, 26, 0.12) 100%)'
              : 'linear-gradient(90deg, rgba(6, 9, 16, 0.96) 0%, rgba(6, 9, 16, 0.94) 52%, rgba(6, 11, 22, 0.58) 66%, rgba(6, 11, 22, 0.10) 100%)',
          }}
        />

        {/* Right-aligned reference character artwork (unmasked, unfiltered, pixel-locked with 1x/2x/3x Lanczos3 PNGs on One Piece for zero downscale/motion blur) */}
        <span
          className={`${!isJujutsu ? 'bs-op-ref-stage ' : ''}absolute right-0 inset-y-0 ${isJujutsu ? 'w-[116px]' : 'w-[114px]'} overflow-hidden rounded-r-[inherit] z-[1]`}
        >
          <img
            src={slot.avatarSrc}
            srcSet={onePieceSrcSet}
            sizes={!isJujutsu ? '114px' : undefined}
            alt=""
            loading="eager"
            decoding="sync"
            draggable={false}
            referrerPolicy="no-referrer"
            style={{ objectPosition: refObjectPos }}
            className="bs-op-ref-char-img w-full h-full object-cover opacity-100"
          />
          {/* Static left-edge feather overlay replacing CSS mask-image so Chromium never allocates an offscreen mask render surface */}
          <span
            className={`absolute inset-y-0 left-0 ${isJujutsu ? 'w-[30px]' : 'w-[22px]'} pointer-events-none z-[1]`}
            style={{ background: refEdgeFade }}
          />
        </span>

        {/* Decoupled 3D rim glow pulse (isolated layer animating opacity strictly along bottom rim — never warps or blurs portrait pixels) */}
        <span
          className="bs-op-ref-rim-pulse absolute right-0 bottom-0 h-[10px] w-[114px] pointer-events-none z-[2]"
          style={{
            background: `radial-gradient(82% 100% at 70% 100%, ${slot.glowColor.replace(/[\d.]+\)$/, '0.42)')} 0%, transparent 78%)`,
          }}
        />

        {/* Subtle inner rim highlight harmonizing the artwork with the 3D button bevel (zero overlaid FX covering characters or menu text) */}
        <span
          className="absolute inset-0 rounded-[inherit] z-[3]"
          style={{
            boxShadow: isJujutsu
              ? `inset 0 1px 0 rgba(216, 180, 254, 0.28), inset -1px 0 0 ${slot.accentColor}66`
              : `inset 0 1px 0 rgba(254, 240, 138, 0.28), inset -1px 0 0 ${slot.accentColor}66`,
          }}
        />
      </span>
    );
  }

  /* Kimetsu no Yaiba, Black Clover, Chainsaw Man & Vinland Saga:
     Authentic extracted reference characters locked at 1:1 native sharpness, paired with decoupled 3D lighting,
     volumetric glow pulse, and character-matched 3D SVG perimeter FX that never distort or soften faces. */
  const leftEdgeFeather = isChainsawMan
    ? 'linear-gradient(90deg, rgba(10, 5, 6, 0.99) 0%, rgba(10, 5, 6, 0.76) 40%, rgba(10, 5, 6, 0) 100%)'
    : isVinlandSaga
      ? 'linear-gradient(90deg, rgba(13, 12, 11, 0.99) 0%, rgba(13, 12, 11, 0.76) 40%, rgba(13, 12, 11, 0) 100%)'
      : isCyberpunk
        ? 'linear-gradient(90deg, rgba(7, 7, 10, 0.99) 0%, rgba(7, 7, 10, 0.76) 40%, rgba(7, 7, 10, 0) 100%)'
        : isElfenLied
          ? 'linear-gradient(90deg, rgba(8, 5, 7, 0.99) 0%, rgba(8, 5, 7, 0.78) 40%, rgba(8, 5, 7, 0) 100%)'
          : isBlackClover
            ? 'linear-gradient(90deg, rgba(10, 7, 6, 0.99) 0%, rgba(10, 7, 6, 0.72) 42%, rgba(10, 7, 6, 0) 100%)'
            : 'linear-gradient(90deg, rgba(6, 8, 20, 0.99) 0%, rgba(6, 8, 20, 0.74) 44%, rgba(6, 8, 20, 0) 100%)';

  const depthPulseClass = useHdSharpStage
    ? 'bs-vs-hd-3d-depth-pulse'
    : useFullFaceContain
      ? 'bs-bc-3d-depth-pulse'
      : 'bs-ds-3d-depth-pulse';

  return (
    <span
      ref={stageRef}
      aria-hidden="true"
      data-testid={`anime-item-${theme}-${slot.id}`}
      data-anime-character={slot.name}
      data-portrait-align="right"
      data-reference-character="true"
      data-character-source="user-reference"
      data-3d-ref-stage="true"
      data-stage-visible={inViewport ? 'true' : 'false'}
      className="bs-anime-item-wrapper bs-anime-fx pointer-events-none select-none absolute inset-0 overflow-hidden rounded-[inherit] z-0"
    >
      {/* Solid dark left text shield keeping all menu labels sharp and unobstructed */}
      <span
        className="absolute inset-0 z-0"
        style={{
          background: isChainsawMan
            ? `linear-gradient(90deg, rgba(10, 5, 6, 0.97) 0%, rgba(10, 5, 6, 0.94) 50%, rgba(16, 6, 8, 0.64) 64%, ${slot.glowColor.replace(/[\d.]+\)$/, '0.20)')} 100%)`
            : isVinlandSaga
              ? `linear-gradient(90deg, rgba(13, 12, 11, 0.97) 0%, rgba(15, 13, 12, 0.94) 50%, rgba(22, 18, 14, 0.64) 64%, ${slot.glowColor.replace(/[\d.]+\)$/, '0.18)')} 100%)`
              : isCyberpunk
                ? `linear-gradient(90deg, rgba(7, 7, 10, 0.97) 0%, rgba(9, 9, 13, 0.94) 50%, rgba(12, 12, 18, 0.64) 64%, ${slot.glowColor.replace(/[\d.]+\)$/, '0.18)')} 100%)`
                : isElfenLied
                  ? `linear-gradient(90deg, rgba(8, 5, 7, 0.97) 0%, rgba(10, 6, 9, 0.94) 50%, rgba(18, 7, 11, 0.64) 64%, ${slot.glowColor.replace(/[\d.]+\)$/, '0.18)')} 100%)`
                  : isBlackClover
                    ? `linear-gradient(90deg, rgba(10, 7, 6, 0.96) 0%, rgba(10, 7, 6, 0.94) 50%, rgba(12, 9, 8, 0.62) 64%, ${slot.glowColor.replace(/[\d.]+\)$/, '0.18)')} 100%)`
                    : `linear-gradient(90deg, rgba(6, 8, 20, 0.96) 0%, rgba(6, 8, 20, 0.94) 50%, rgba(8, 10, 24, 0.62) 64%, ${slot.glowColor.replace(/[\d.]+\)$/, '0.18)')} 100%)`,
        }}
      />

      {/* Right-aligned Portrait Stage (zero mask-image offscreen buffer, zero 3D transform warp on <img>) */}
      <span
        data-full-face-contain={useFullFaceContain ? 'true' : undefined}
        data-hd-sharp={useHdSharpStage ? 'true' : undefined}
        className={`${
          useHdSharpStage ? 'bs-vs-hd-3d-stage' : 'bs-ds-3d-stage'
        } absolute right-0 inset-y-0 ${
          useHdSharpStage ? 'w-[122px]' : 'w-[118px]'
        } overflow-hidden rounded-r-[inherit] z-[1] ${
          isChainsawMan
            ? 'bg-[#0b0607]'
            : isVinlandSaga
              ? 'bg-[#0e0d0c]'
              : isCyberpunk
                ? 'bg-[#07070a]'
                : isElfenLied
                  ? 'bg-[#080507]'
                  : isBlackClover
                    ? 'bg-[#0b0809]'
                    : ''
        }`}
      >
        <span
          className={`${
            useHdSharpStage
              ? 'bs-vs-hd-3d-card'
              : (useFullFaceContain ? 'bs-bc-asta-3d-card' : 'bs-ds-3d-char-card')
          } block relative w-full h-full`}
        >
          <img
            src={slot.avatarSrc}
            srcSet={
              isElfenLied
                ? `${slot.avatarSrc.replace(/\.jpg$/, '@1x.png')} 1x, ${slot.avatarSrc.replace(/\.jpg$/, '@2x.png')} 2x, ${slot.avatarSrc.replace(/\.jpg$/, '@3x.png')} 3x`
                : undefined
            }
            alt=""
            loading="eager"
            decoding="sync"
            draggable={false}
            referrerPolicy="no-referrer"
            style={
              useFullFaceContain
                ? { objectPosition: 'right center' }
                : { objectPosition: refObjectPos }
            }
            className={`w-full h-full opacity-100 ${
              useHdSharpStage
                ? 'bs-vs-hd-portrait-img object-cover'
                : (useFullFaceContain ? 'object-contain' : 'object-cover')
            }`}
          />
        </span>

        {/* Static left-edge feather overlay replacing CSS mask-image for 100% native pixel sharpness */}
        <span
          className="absolute inset-y-0 left-0 w-[28px] pointer-events-none z-[1]"
          style={{ background: leftEdgeFeather }}
        />

        {/* Decoupled volumetric 3D rim & traveling specular highlight on sibling overlay layer (never transforms the portrait <img>) */}
        {!useHdSharpStage && (
          <>
            <span className="bs-ds-3d-gloss absolute inset-0 pointer-events-none z-[1]" />
            <span
              className="absolute inset-0 pointer-events-none z-[1]"
              style={{
                background:
                  'linear-gradient(180deg, rgba(255,255,255,0.12) 0%, transparent 22%, transparent 76%, rgba(2,6,23,0.42) 100%)',
              }}
            />
          </>
        )}

        {/* Character-matched elemental 3D perimeter accents (never covering character face or menu text) */}
        {isChainsawMan ? (
          <ChainsawMan3DPerimeterFx charId={slot.id} />
        ) : isVinlandSaga ? (
          <VinlandSaga3DPerimeterFx charId={slot.id} />
        ) : isCyberpunk ? (
          <Cyberpunk3DPerimeterFx charId={slot.id} />
        ) : isElfenLied ? (
          <ElfenLied3DPerimeterFx charId={slot.id} />
        ) : isBlackClover ? (
          <BlackClover3DPerimeterFx charId={slot.id} />
        ) : (
          <DemonSlayer3DPerimeterFx charId={slot.id} />
        )}
      </span>

      {/* Grounded 3D volumetric glow pulse & crisp bevel edge (decoupled from portrait bitmap) */}
      <span
        className={`${depthPulseClass} absolute right-0 bottom-0 h-[14px] w-[118px] pointer-events-none z-[2]`}
        style={{
          background: `radial-gradient(82% 100% at 70% 100%, ${slot.glowColor.replace(/[\d.]+\)$/, '0.46)')} 0%, transparent 78%)`,
        }}
      />
      <span
        className="absolute inset-0 rounded-[inherit] z-[3]"
        style={{
          boxShadow: isChainsawMan
            ? `inset 0 1px 0 rgba(254, 202, 202, 0.28), inset -2px 0 0 ${slot.accentColor}99, inset 0 -1px 0 rgba(8, 4, 5, 0.72)`
            : isVinlandSaga
              ? `inset 0 1px 0 rgba(229, 201, 146, 0.34), inset -2px 0 0 ${slot.accentColor}88, inset 0 -1px 0 rgba(10, 11, 13, 0.76)`
              : isCyberpunk
                ? `inset 0 1px 0 rgba(252, 238, 10, 0.36), inset -2px 0 0 ${slot.accentColor}99, inset 0 -1px 0 rgba(0, 240, 255, 0.32)`
                : isElfenLied
                  ? `inset 0 1px 0 rgba(255, 228, 230, 0.28), inset -2px 0 0 ${slot.accentColor}99, inset 0 -1px 0 rgba(7, 4, 6, 0.78)`
                  : isBlackClover
                    ? `inset 0 1px 0 rgba(254, 243, 199, 0.34), inset -2px 0 0 ${slot.accentColor}88, inset 0 -1px 0 rgba(8, 6, 5, 0.68)`
                    : `inset 0 1px 0 rgba(165, 243, 252, 0.34), inset -2px 0 0 ${slot.accentColor}80, inset 0 -1px 0 rgba(2, 6, 23, 0.65)`,
        }}
      />
    </span>
  );
});

export const ONE_PIECE_MAIN_BACKDROP_SRC =
  '/assets/anime/one-piece/main-backdrop-wide.jpg';

export const CHAINSAW_MAN_MAIN_BACKDROP_SRC =
  '/assets/anime/chainsaw-man/main-backdrop-wide.jpg';

export const DEMON_SLAYER_MAIN_BACKDROP_SRC =
  '/assets/anime/demon-slayer/main-backdrop-wide.jpg';

export const JUJUTSU_KAISEN_MAIN_BACKDROP_SRC =
  '/assets/anime/jujutsu-kaisen/main-backdrop-wide.jpg';

export const BLACK_CLOVER_MAIN_BACKDROP_SRC =
  '/assets/anime/black-clover/main-backdrop-wide.jpg';

export const VINLAND_SAGA_MAIN_BACKDROP_SRC =
  '/assets/anime/vinland-saga/main-backdrop-wide.jpg';

export const CYBERPUNK_MAIN_BACKDROP_SRC =
  '/assets/anime/cyberpunk/main-backdrop-wide.jpg';

export const ELFEN_LIED_MAIN_BACKDROP_SRC =
  '/assets/anime/elfen-lied/main-backdrop-wide.jpg';

/**
 * Full-viewport atmospheric main-panel backdrop for One Piece, Chainsaw Man, Demon Slayer,
 * Jujutsu Kaisen, Black Clover, Vinland Saga, Cyberpunk: Edgerunners, and Elfen Lied.
 */
export const AnimeMainBackdrop = memo(function AnimeMainBackdrop({
  theme,
  sidebarOffset = false,
}: {
  theme: AnimeThemeId;
  sidebarOffset?: boolean;
}) {
  const wideSrc =
    theme === 'one-piece'
      ? ONE_PIECE_MAIN_BACKDROP_SRC
      : theme === 'chainsaw-man'
        ? CHAINSAW_MAN_MAIN_BACKDROP_SRC
        : theme === 'demon-slayer'
          ? DEMON_SLAYER_MAIN_BACKDROP_SRC
          : theme === 'black-clover'
            ? BLACK_CLOVER_MAIN_BACKDROP_SRC
            : theme === 'vinland-saga'
              ? VINLAND_SAGA_MAIN_BACKDROP_SRC
              : theme === 'cyberpunk'
                ? CYBERPUNK_MAIN_BACKDROP_SRC
                : theme === 'elfen-lied'
                  ? ELFEN_LIED_MAIN_BACKDROP_SRC
                  : JUJUTSU_KAISEN_MAIN_BACKDROP_SRC;

  const scrim =
    theme === 'one-piece'
      ? 'linear-gradient(180deg, rgba(4, 8, 18, 0.42) 0%, rgba(4, 8, 18, 0.28) 48%, rgba(4, 8, 18, 0.48) 100%)'
      : theme === 'chainsaw-man'
        ? 'linear-gradient(180deg, rgba(8, 5, 7, 0.36) 0%, rgba(8, 5, 7, 0.18) 48%, rgba(7, 4, 6, 0.46) 100%)'
        : theme === 'demon-slayer'
          ? 'linear-gradient(180deg, rgba(7, 10, 26, 0.44) 0%, rgba(7, 10, 26, 0.28) 46%, rgba(8, 8, 22, 0.54) 100%)'
          : theme === 'black-clover'
            ? 'linear-gradient(180deg, rgba(10, 7, 6, 0.34) 0%, rgba(10, 7, 6, 0.16) 48%, rgba(8, 5, 5, 0.44) 100%)'
            : theme === 'vinland-saga'
              ? 'linear-gradient(180deg, rgba(8, 11, 16, 0.36) 0%, rgba(8, 11, 16, 0.16) 48%, rgba(7, 10, 14, 0.48) 100%)'
              : theme === 'cyberpunk'
                ? 'linear-gradient(180deg, rgba(6, 7, 11, 0.42) 0%, rgba(6, 7, 11, 0.24) 48%, rgba(5, 6, 10, 0.50) 100%)'
                : theme === 'elfen-lied'
                  ? 'linear-gradient(180deg, rgba(7, 5, 7, 0.42) 0%, rgba(7, 5, 7, 0.22) 48%, rgba(6, 4, 6, 0.54) 100%)'
                  : 'linear-gradient(180deg, rgba(6, 4, 16, 0.44) 0%, rgba(6, 4, 16, 0.26) 48%, rgba(6, 4, 16, 0.50) 100%)';

  const bgFallback =
    theme === 'one-piece'
      ? 'bg-[#040916]'
      : theme === 'chainsaw-man'
        ? 'bg-[#08060a]'
        : theme === 'demon-slayer'
          ? 'bg-[#070a1c]'
          : theme === 'black-clover'
            ? 'bg-[#0b0706]'
            : theme === 'vinland-saga'
              ? 'bg-[#090d14]'
              : theme === 'cyberpunk'
                ? 'bg-[#07070a]'
                : theme === 'elfen-lied'
                  ? 'bg-[#070507]'
                  : 'bg-[#060310]';

  return (
    <div
      aria-hidden="true"
      data-testid={`anime-main-backdrop-${theme}`}
      data-backdrop-mode="widescreen-cover"
      className={`bs-anime-main-stage bs-anime-main-${theme} fixed inset-y-0 right-0 left-0 ${
        sidebarOffset ? 'md:left-[284px]' : 'md:left-0'
      } transition-[left] duration-200 pointer-events-none select-none z-0 overflow-hidden ${bgFallback}`}
    >
      {/* Single clean widescreen 16:9 composition adapted from the user's reference image */}
      <img
        src={wideSrc}
        alt=""
        loading="eager"
        decoding="async"
        draggable={false}
        referrerPolicy="no-referrer"
        data-framing="widescreen-full"
        data-image-source="reconstructed-widescreen"
        className="absolute inset-0 w-full h-full object-cover object-center select-none pointer-events-none"
      />

      {/* Calibrated translucent readability scrim keeping cards, buttons, and typography crisp */}
      <div
        className="absolute inset-0 z-[1] pointer-events-none"
        style={{ background: scrim }}
      />
    </div>
  );
});
