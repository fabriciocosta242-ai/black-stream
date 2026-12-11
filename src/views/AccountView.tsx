import { useEffect, useRef, useState, type ChangeEvent, type CSSProperties } from 'react';
import {
  Camera,
  Check,
  Cloud,
  Image as ImageIcon,
  KeyRound,
  Lock,
  LogIn,
  LogOut,
  Mail,
  MessageSquare,
  Palette,
  Pencil,
  Shield,
  ShieldCheck,
  Sparkles,
  Trash2,
  User,
  UserPlus,
  Users,
} from 'lucide-react';
import { AppErrorBoundary } from '../components/AppErrorBoundary';
import { BannerEditorModal } from '../components/BannerEditorModal';
import { ImageCropModal } from '../components/ImageCropModal';
import { PresenceBadge, PresenceStatusSelector } from '../components/PresenceBadge';
import { ProfileChatPanel } from '../components/ProfileChatPanel';
import {
  ProfileFriendsPanel,
  type PresenceUpdateMap,
} from '../components/ProfileFriendsPanel';
import { ResolvedBannerDiv, ResolvedMediaImg } from '../components/ResolvedMedia';
import {
  deleteProfileMedia,
  requestPasswordReset,
  updateAccountProfile,
  updateRecoveredPassword,
  uploadMediaVariants,
  uploadProfileMedia,
} from '../lib/authClient';
import {
  validateImageFileFor4k,
  type Prepared4kMediaBundle,
} from '../lib/image4k';
import {
  buildProfileBannerOverlayStyle,
  DEFAULT_BANNER_TRANSFORM,
  DEFAULT_PROFILE_CUSTOMIZATION,
  DEFAULT_PROFILE_PRIVACY,
  sanitizeProfileCustomization,
  sanitizeProfilePrivacy,
} from '../lib/profilePresets';
import type {
  DirectMessage,
  FriendSummary,
  PresenceStatus,
  PrivacyAudience,
  ProfileBannerAppearance,
  ProfileBannerPresetId,
  ProfileBannerTransform,
  ProfileCustomizationConfig,
  JoinStreamResponse,
  ProfileElementStyle,
  ProfilePrivacyConfig,
  ProfileVisualThemeId,
  PublicStream,
  PublicUser,
  StreamMode,
} from '../shared/types';

export type ProfileSectionTab =
  | 'profile'
  | 'appearance'
  | 'friends'
  | 'chat'
  | 'privacy';

interface AccountViewProps {
  user: PublicUser | null;
  hasLocalCustomizations: boolean;
  passwordRecoveryMode?: boolean;
  requestedSection?: {
    section: ProfileSectionTab;
    peerId?: string | null;
    nonce: number;
  } | null;
  incomingRealtimeMessage?: DirectMessage | null;
  presenceUpdates?: PresenceUpdateMap;
  friendsRefreshKey?: number;
  streams?: PublicStream[];
  onWatchStream?: (
    roomName: string,
    prejoined?: JoinStreamResponse,
    streamMode?: StreamMode,
  ) => void;
  onFriendsChanged?: () => void;
  onChangePresenceStatus?: (status: PresenceStatus) => void;
  onToggleMutePeer?: (peerId: string) => void;
  onPasswordResetCompleted?: () => void;
  onRegister: (params: {
    name: string;
    email: string;
    password: string;
    keepSignedIn: boolean;
    importLocalPreferences: boolean;
  }) => Promise<void>;
  onLogin: (params: {
    email: string;
    password: string;
    keepSignedIn: boolean;
    importLocalPreferences: boolean;
  }) => Promise<void>;
  onGoogleAuth?: (params: {
    keepSignedIn: boolean;
    importLocalPreferences: boolean;
  }) => Promise<void>;
  externalAuthError?: string | null;
  onClearExternalAuthError?: () => void;
  onLogout: () => Promise<void>;
  onUserUpdated: (user: PublicUser) => void;
  onImportLocalPreferences: () => Promise<void>;
  onOpenPersonalization: () => void;
}

const PROFILE_ACCENT_SWATCHES = [
  '#22C55E',
  '#EF4444',
  '#3B82F6',
  '#A855F7',
  '#EC4899',
  '#F59E0B',
  '#06B6D4',
  '#F4F4F5',
];

const PROFILE_VISUAL_THEMES: {
  id: ProfileVisualThemeId;
  label: string;
  desc: string;
}[] = [
  { id: 'default', label: 'BLACK Padrão', desc: 'Escuro elegante com destaque da conta' },
  { id: 'holographic', label: 'Holográfico', desc: 'Reflexo prismático multicolorido' },
  { id: 'glassmorphism', label: 'Glassmorphism', desc: 'Camadas translúcidas com desfoque' },
  { id: 'cyberpunk', label: 'Cyberpunk', desc: 'Contraste neon futurista intenso' },
  { id: 'luxury-gold', label: 'Luxo Dourado', desc: 'Acabamento metálico quente premium' },
  { id: 'aurora', label: 'Aurora', desc: 'Brilho atmosférico suave' },
  { id: 'minimalist', label: 'Minimalista', desc: 'Limpo, discreto e focado no conteúdo' },
];

const BANNER_APPEARANCES: { id: ProfileBannerAppearance; label: string }[] = [
  { id: 'sharp', label: 'Nítido' },
  { id: 'vignette', label: 'Vinheta escura' },
  { id: 'ambient-glow', label: 'Brilho ambiente' },
  { id: 'luminous-frame', label: 'Moldura luminosa' },
  { id: 'soft-blur', label: 'Desfoque suave' },
];

const PROFILE_ELEMENT_STYLES: { id: ProfileElementStyle; label: string }[] = [
  { id: 'elevated-3d', label: 'Relevo 3D' },
  { id: 'frosted-glass', label: 'Vidro fosco' },
  { id: 'neon-outline', label: 'Contorno neon' },
  { id: 'flat-minimal', label: 'Minimalista plano' },
];

function buildProfileHeroThemeStyle(
  config: ProfileCustomizationConfig,
): CSSProperties {
  const accent = config.accentColor;
  const glowAlpha = config.lightingEnabled
    ? Math.max(0.12, (config.lightingIntensity / 100) * 0.48)
    : 0;
  const baseShadow = config.lightingEnabled
    ? `0 18px 42px rgba(0,0,0,0.68), 0 0 ${Math.round(18 + config.lightingIntensity * 0.3)}px ${accent}${Math.round(glowAlpha * 255)
        .toString(16)
        .padStart(2, '0')}`
    : '0 14px 30px rgba(0,0,0,0.55)';

  switch (config.visualTheme) {
    case 'holographic':
      return {
        borderColor: 'rgba(168, 85, 247, 0.55)',
        background:
          'linear-gradient(135deg, rgba(34,211,238,0.14) 0%, rgba(168,85,247,0.14) 45%, rgba(236,72,153,0.14) 100%), #090A10',
        boxShadow: baseShadow,
      };
    case 'glassmorphism':
      return {
        borderColor: 'rgba(255,255,255,0.2)',
        background: 'rgba(18, 20, 28, 0.62)',
        backdropFilter: 'blur(18px)',
        boxShadow: baseShadow,
      };
    case 'cyberpunk':
      return {
        borderColor: '#EC489999',
        background:
          'linear-gradient(145deg, rgba(6,182,212,0.15) 0%, rgba(9,7,18,0.96) 50%, rgba(236,72,153,0.18) 100%)',
        boxShadow: baseShadow,
      };
    case 'luxury-gold':
      return {
        borderColor: 'rgba(245, 158, 11, 0.55)',
        background:
          'linear-gradient(155deg, rgba(245,158,11,0.14) 0%, rgba(12,10,8,0.96) 55%, rgba(180,83,9,0.12) 100%)',
        boxShadow: baseShadow,
      };
    case 'aurora':
      return {
        borderColor: `${accent}77`,
        background:
          'radial-gradient(90% 80% at 15% 10%, rgba(16,185,129,0.18) 0%, transparent 60%), radial-gradient(80% 70% at 90% 90%, rgba(139,92,246,0.16) 0%, transparent 60%), #080A0E',
        boxShadow: baseShadow,
      };
    case 'minimalist':
      return {
        borderColor: 'rgba(255,255,255,0.1)',
        background: '#09090B',
        boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
      };
    case 'default':
    default:
      return {
        borderColor: `${accent}55`,
        background: `linear-gradient(180deg, rgba(13,15,14,0.94) 0%, rgba(8,9,10,0.98) 100%)`,
        boxShadow: baseShadow,
      };
  }
}

function getProfileElementClass(style: ProfileElementStyle): string {
  switch (style) {
    case 'frosted-glass':
      return 'backdrop-blur-md bg-white/[0.06] border-white/[0.16]';
    case 'neon-outline':
      return 'bg-[#07090C]/90 border-emerald-400/45 shadow-[0_0_16px_rgba(16,185,129,0.14)]';
    case 'flat-minimal':
      return 'bg-[#09090B] border-white/[0.08]';
    case 'elevated-3d':
    default:
      return 'bg-gradient-to-b from-white/[0.05] to-[#08090B] border-white/[0.12] shadow-[0_6px_0_rgba(0,0,0,0.45),0_12px_22px_rgba(0,0,0,0.5),inset_0_1px_0_rgba(255,255,255,0.14)]';
  }
}

export function AccountView({
  user,
  hasLocalCustomizations,
  passwordRecoveryMode = false,
  requestedSection = null,
  incomingRealtimeMessage = null,
  presenceUpdates,
  friendsRefreshKey = 0,
  streams = [],
  onWatchStream,
  onFriendsChanged,
  onChangePresenceStatus,
  onToggleMutePeer,
  onPasswordResetCompleted,
  onRegister,
  onLogin,
  onGoogleAuth,
  externalAuthError = null,
  onClearExternalAuthError,
  onLogout,
  onUserUpdated,
  onImportLocalPreferences,
  onOpenPersonalization,
}: AccountViewProps) {
  const [authMode, setAuthMode] = useState<'register' | 'login' | 'reset'>(
    'register',
  );
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [keepSignedIn, setKeepSignedIn] = useState(true);
  const [importLocal, setImportLocal] = useState(true);
  const [importLocalOnLogin, setImportLocalOnLogin] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [resetNotice, setResetNotice] = useState<string | null>(null);
  const [newRecoveryPassword, setNewRecoveryPassword] = useState('');
  const [confirmRecoveryPassword, setConfirmRecoveryPassword] = useState('');
  const [savingRecoveryPassword, setSavingRecoveryPassword] = useState(false);
  const [recoveryNotice, setRecoveryNotice] = useState<string | null>(null);

  const [activeSection, setActiveSection] =
    useState<ProfileSectionTab>('profile');
  const [chatTargetPeer, setChatTargetPeer] = useState<FriendSummary | null>(
    null,
  );
  const [requestedChatPeerId, setRequestedChatPeerId] = useState<string | null>(
    null,
  );
  const [requestedChatNonce, setRequestedChatNonce] = useState<number>(0);

  useEffect(() => {
    if (!requestedSection || !user) return;
    setActiveSection(requestedSection.section);
    if (requestedSection.section === 'chat') {
      const targetId = requestedSection.peerId ?? null;
      setRequestedChatPeerId(targetId);
      setRequestedChatNonce(requestedSection.nonce);
      if (targetId && chatTargetPeer?.id !== targetId) {
        setChatTargetPeer(null);
      }
    }
  }, [requestedSection?.nonce, requestedSection?.section, requestedSection?.peerId, user?.id]);

  // Profile core fields
  const [editName, setEditName] = useState(user?.name ?? '');
  const [editUsername, setEditUsername] = useState(user?.username ?? '');
  const [editBio, setEditBio] = useState(user?.bio ?? '');
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileNotice, setProfileNotice] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);

  // Avatar & Banner modal state
  const avatarFileInputRef = useRef<HTMLInputElement | null>(null);
  const [avatarCropSrc, setAvatarCropSrc] = useState<string | null>(null);
  const [avatarCropFile, setAvatarCropFile] = useState<File | null>(null);
  const [savingMedia, setSavingMedia] = useState(false);
  const [bannerModalOpen, setBannerModalOpen] = useState(false);

  useEffect(() => {
    return () => {
      if (avatarCropSrc && avatarCropSrc.startsWith('blob:')) {
        URL.revokeObjectURL(avatarCropSrc);
      }
    };
  }, [avatarCropSrc]);

  // Profile Customization (exclusive to Perfil)
  const [draftProfileCustom, setDraftProfileCustom] =
    useState<ProfileCustomizationConfig>(() =>
      sanitizeProfileCustomization(
        user?.profileCustomization,
        DEFAULT_PROFILE_CUSTOMIZATION,
      ),
    );
  const [savingAppearance, setSavingAppearance] = useState(false);

  // Privacy Settings
  const [draftPrivacy, setDraftPrivacy] = useState<ProfilePrivacyConfig>(() =>
    sanitizeProfilePrivacy(user?.privacy, DEFAULT_PROFILE_PRIVACY),
  );
  const [savingPrivacy, setSavingPrivacy] = useState(false);

  useEffect(() => {
    setEditName(user?.name ?? '');
    setEditUsername(user?.username ?? '');
    setEditBio(user?.bio ?? '');
    setDraftProfileCustom(
      sanitizeProfileCustomization(
        user?.profileCustomization,
        DEFAULT_PROFILE_CUSTOMIZATION,
      ),
    );
    setDraftPrivacy(
      sanitizeProfilePrivacy(user?.privacy, DEFAULT_PROFILE_PRIVACY),
    );
    if (!user) {
      setName('');
      setEmail('');
      setPassword('');
    }
  }, [user]);

  async function handleSubmitAuth(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setResetNotice(null);
    onClearExternalAuthError?.();
    setSubmitting(true);
    try {
      if (authMode === 'reset') {
        await requestPasswordReset(email.trim());
        setResetNotice(
          'Se este e-mail estiver cadastrado, enviamos um link seguro para redefinir sua senha.',
        );
      } else if (authMode === 'register') {
        await onRegister({
          name: name.trim(),
          email: email.trim(),
          password,
          keepSignedIn,
          importLocalPreferences: hasLocalCustomizations && importLocal,
        });
        setPassword('');
      } else {
        await onLogin({
          email: email.trim(),
          password,
          keepSignedIn,
          importLocalPreferences: hasLocalCustomizations && importLocalOnLogin,
        });
        setPassword('');
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível concluir a autenticação.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleGoogleAuthClick() {
    if (!onGoogleAuth || googleSubmitting || submitting) return;
    setErrorMsg(null);
    setResetNotice(null);
    onClearExternalAuthError?.();
    setGoogleSubmitting(true);
    try {
      await onGoogleAuth({
        keepSignedIn,
        importLocalPreferences:
          authMode === 'register' && hasLocalCustomizations && importLocal,
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível continuar com o Google.',
      );
    } finally {
      setGoogleSubmitting(false);
    }
  }

  async function handleSubmitRecoveredPassword(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setRecoveryNotice(null);
    if (newRecoveryPassword.length < 6) {
      setErrorMsg('A nova senha deve ter pelo menos 6 caracteres.');
      return;
    }
    if (newRecoveryPassword !== confirmRecoveryPassword) {
      setErrorMsg('A confirmação da senha não confere.');
      return;
    }
    setSavingRecoveryPassword(true);
    try {
      await updateRecoveredPassword(newRecoveryPassword);
      setNewRecoveryPassword('');
      setConfirmRecoveryPassword('');
      setRecoveryNotice('Senha redefinida com sucesso!');
      onPasswordResetCompleted?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível redefinir a senha.',
      );
    } finally {
      setSavingRecoveryPassword(false);
    }
  }

  function handleAvatarFileChosen(e: ChangeEvent<HTMLInputElement>) {
    setProfileError(null);
    setProfileNotice(null);
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const validationErr = validateImageFileFor4k(file);
    if (validationErr) {
      setProfileError(validationErr);
      return;
    }
    const nextUrl = URL.createObjectURL(file);
    setAvatarCropFile(file);
    setAvatarCropSrc((prev) => {
      if (prev && prev.startsWith('blob:')) {
        URL.revokeObjectURL(prev);
      }
      return nextUrl;
    });
  }

  async function handleSaveCroppedAvatarBundle(bundle: Prepared4kMediaBundle) {
    setSavingMedia(true);
    setProfileError(null);
    setProfileNotice(null);
    try {
      const result = await uploadMediaVariants({
        kind: 'avatar',
        fullBlob: bundle.fullBlob,
        originalBlob: bundle.originalBlob,
        mediumBlob: bundle.mediumBlob,
        thumbBlob: bundle.thumbBlob,
      });
      onUserUpdated(result.user);
      setAvatarCropFile(null);
      setAvatarCropSrc(null);
      setProfileNotice('Foto de perfil salva em alta resolução na sua conta.');
    } catch (err) {
      setProfileError(
        err instanceof Error
          ? err.message
          : 'Não foi possível salvar a foto de perfil.',
      );
    } finally {
      setSavingMedia(false);
    }
  }

  async function handleRemoveAvatar() {
    setSavingMedia(true);
    setProfileError(null);
    setProfileNotice(null);
    try {
      const updated = await deleteProfileMedia('avatar');
      onUserUpdated(updated);
      setAvatarCropFile(null);
      setAvatarCropSrc(null);
      setProfileNotice('Foto de perfil removida.');
    } catch (err) {
      setProfileError(
        err instanceof Error ? err.message : 'Erro ao remover a foto.',
      );
    } finally {
      setSavingMedia(false);
    }
  }

  async function handleSaveBannerPreset(presetId: ProfileBannerPresetId) {
    setSavingMedia(true);
    setProfileError(null);
    setProfileNotice(null);
    try {
      const result = await uploadProfileMedia({
        kind: 'banner',
        bannerPresetUrl: `preset:${presetId}`,
      });
      onUserUpdated(result.user);
      setBannerModalOpen(false);
      setProfileNotice('Banner de capa atualizado na sua conta.');
    } catch (err) {
      setProfileError(
        err instanceof Error ? err.message : 'Erro ao atualizar banner.',
      );
    } finally {
      setSavingMedia(false);
    }
  }

  async function handleSaveBannerBundle(
    bundle: Prepared4kMediaBundle,
    bannerTransform: ProfileBannerTransform,
  ) {
    setSavingMedia(true);
    setProfileError(null);
    setProfileNotice(null);
    try {
      const result = await uploadMediaVariants({
        kind: 'banner',
        fullBlob: bundle.fullBlob,
        originalBlob: bundle.originalBlob,
        mediumBlob: bundle.mediumBlob,
        thumbBlob: bundle.thumbBlob,
      });
      const nextCustom: ProfileCustomizationConfig = {
        ...result.user.profileCustomization,
        bannerTransform,
      };
      const updatedUser = await updateAccountProfile({
        profileCustomization: nextCustom,
      });
      setDraftProfileCustom(updatedUser.profileCustomization);
      onUserUpdated(updatedUser);
      setBannerModalOpen(false);
      setProfileNotice(
        'Foto de capa e enquadramento salvos em alta resolução na sua conta.',
      );
    } catch (err) {
      setProfileError(
        err instanceof Error ? err.message : 'Erro ao salvar foto de capa.',
      );
    } finally {
      setSavingMedia(false);
    }
  }

  async function handleSaveBannerTransform(
    bannerTransform: ProfileBannerTransform,
  ) {
    if (!user) return;
    setSavingMedia(true);
    setProfileError(null);
    setProfileNotice(null);
    try {
      const nextCustom: ProfileCustomizationConfig = {
        ...user.profileCustomization,
        bannerTransform,
      };
      const updatedUser = await updateAccountProfile({
        profileCustomization: nextCustom,
      });
      setDraftProfileCustom(updatedUser.profileCustomization);
      onUserUpdated(updatedUser);
      setBannerModalOpen(false);
      setProfileNotice('Enquadramento da foto de capa salvo na sua conta.');
    } catch (err) {
      setProfileError(
        err instanceof Error
          ? err.message
          : 'Erro ao salvar ajuste da foto de capa.',
      );
    } finally {
      setSavingMedia(false);
    }
  }

  async function handleRemoveBanner() {
    setSavingMedia(true);
    setProfileError(null);
    setProfileNotice(null);
    try {
      const updated = await deleteProfileMedia('banner');
      onUserUpdated(updated);
      setBannerModalOpen(false);
      setProfileNotice('Banner de capa removido.');
    } catch (err) {
      setProfileError(
        err instanceof Error ? err.message : 'Erro ao remover banner.',
      );
    } finally {
      setSavingMedia(false);
    }
  }

  async function handleSaveProfileDetails(e: React.FormEvent) {
    e.preventDefault();
    if (!editName.trim()) return;
    setProfileSaving(true);
    setProfileNotice(null);
    setProfileError(null);
    try {
      const updated = await updateAccountProfile({
        name: editName.trim(),
        username: editUsername.trim(),
        bio: editBio,
      });
      onUserUpdated(updated);
      setProfileNotice('Informações do perfil salvas com sucesso.');
    } catch (err) {
      setProfileError(
        err instanceof Error ? err.message : 'Erro ao atualizar perfil.',
      );
    } finally {
      setProfileSaving(false);
    }
  }

  async function handleSaveProfileAppearance() {
    setSavingAppearance(true);
    setProfileNotice(null);
    setProfileError(null);
    try {
      const preservedCustom: ProfileCustomizationConfig = {
        ...draftProfileCustom,
        bannerTransform:
          user?.profileCustomization?.bannerTransform ??
          draftProfileCustom.bannerTransform ??
          DEFAULT_BANNER_TRANSFORM,
      };
      const updated = await updateAccountProfile({
        profileCustomization: preservedCustom,
      });
      setDraftProfileCustom(updated.profileCustomization);
      onUserUpdated(updated);
      setProfileNotice('Aparência exclusiva do perfil salva na sua conta.');
    } catch (err) {
      setProfileError(
        err instanceof Error
          ? err.message
          : 'Erro ao salvar aparência do perfil.',
      );
    } finally {
      setSavingAppearance(false);
    }
  }

  async function handleResetProfileAppearance() {
    setSavingAppearance(true);
    setProfileNotice(null);
    setProfileError(null);
    try {
      const preservedCustom: ProfileCustomizationConfig = {
        ...DEFAULT_PROFILE_CUSTOMIZATION,
        bannerTransform:
          user?.profileCustomization?.bannerTransform ??
          DEFAULT_BANNER_TRANSFORM,
      };
      const updated = await updateAccountProfile({
        profileCustomization: preservedCustom,
      });
      onUserUpdated(updated);
      setDraftProfileCustom(updated.profileCustomization);
      setProfileNotice('Aparência do perfil restaurada para o padrão.');
    } catch (err) {
      setProfileError(
        err instanceof Error
          ? err.message
          : 'Erro ao restaurar aparência do perfil.',
      );
    } finally {
      setSavingAppearance(false);
    }
  }

  async function handleSavePrivacySettings(e: React.FormEvent) {
    e.preventDefault();
    setSavingPrivacy(true);
    setProfileNotice(null);
    setProfileError(null);
    try {
      const updated = await updateAccountProfile({
        privacy: draftPrivacy,
      });
      onUserUpdated(updated);
      setProfileNotice('Configurações de privacidade atualizadas.');
    } catch (err) {
      setProfileError(
        err instanceof Error ? err.message : 'Erro ao salvar privacidade.',
      );
    } finally {
      setSavingPrivacy(false);
    }
  }

  if (passwordRecoveryMode) {
    return (
      <main className="flex-1 px-4 sm:px-8 lg:px-10 py-8 sm:py-10 max-w-xl w-full mx-auto space-y-6">
        <header className="border-b border-white/[0.08] pb-5">
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Definir nova senha
          </h1>
          <p className="mt-1.5 text-sm text-[#A1A1AA]">
            Escolha uma nova senha para concluir a recuperação da sua conta BLACK STREAM.
          </p>
        </header>

        <form
          onSubmit={handleSubmitRecoveredPassword}
          className="bs-fx-panel bs-fx-border rounded-2xl border border-emerald-500/25 bg-[#091510]/90 p-5 sm:p-6 space-y-5"
        >
          <div className="space-y-1.5">
            <label
              htmlFor="recovery-new-password"
              className="block text-xs font-medium text-[#D4D4D8]"
            >
              Nova senha
            </label>
            <input
              id="recovery-new-password"
              type="password"
              required
              minLength={6}
              maxLength={128}
              value={newRecoveryPassword}
              onChange={(e) => setNewRecoveryPassword(e.target.value)}
              placeholder="Mínimo de 6 caracteres"
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-white/[0.12] bg-[#060807] text-sm text-white placeholder-[#52525B] focus:outline-none focus:border-emerald-400"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="recovery-confirm-password"
              className="block text-xs font-medium text-[#D4D4D8]"
            >
              Confirmar nova senha
            </label>
            <input
              id="recovery-confirm-password"
              type="password"
              required
              minLength={6}
              maxLength={128}
              value={confirmRecoveryPassword}
              onChange={(e) => setConfirmRecoveryPassword(e.target.value)}
              placeholder="Repita a nova senha"
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-white/[0.12] bg-[#060807] text-sm text-white placeholder-[#52525B] focus:outline-none focus:border-emerald-400"
            />
          </div>

          {errorMsg && (
            <p className="text-xs text-[#FCA5A5] bg-red-950/40 border border-red-500/30 rounded-xl px-3.5 py-2.5">
              {errorMsg}
            </p>
          )}

          {recoveryNotice && (
            <p className="text-xs text-emerald-300 bg-emerald-950/35 border border-emerald-500/35 rounded-xl px-3.5 py-2.5">
              {recoveryNotice}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            {onPasswordResetCompleted && (
              <button
                type="button"
                onClick={onPasswordResetCompleted}
                className="text-xs text-[#A1A1AA] hover:text-white cursor-pointer"
              >
                Voltar
              </button>
            )}
            <button
              type="submit"
              disabled={savingRecoveryPassword}
              className="bs-fx-btn min-h-[44px] px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-sm font-semibold text-white inline-flex items-center gap-2 cursor-pointer disabled:opacity-60 ml-auto"
            >
              <KeyRound className="w-4 h-4" />
              {savingRecoveryPassword ? 'Atualizando...' : 'Salvar nova senha'}
            </button>
          </div>
        </form>
      </main>
    );
  }

  if (user) {
    const safeStoredProfileCustom = sanitizeProfileCustomization(
      user.profileCustomization,
      DEFAULT_PROFILE_CUSTOMIZATION,
    );
    const activeHeroCustom =
      activeSection === 'appearance'
        ? draftProfileCustom
        : safeStoredProfileCustom;
    const elementCardClass = getProfileElementClass(activeHeroCustom.elementStyle);

    return (
      <main className="flex-1 px-4 sm:px-8 lg:px-10 py-8 sm:py-10 max-w-5xl w-full mx-auto space-y-7">
        <header className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.08] pb-5">
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white">
              Meu Perfil
            </h1>
            <p className="mt-1 text-sm text-[#A1A1AA]">
              Sua foto, banner, identidade visual, amigos, chat privado e privacidade vinculados à conta.
            </p>
          </div>

          <button
            type="button"
            onClick={() => void onLogout()}
            className="bs-fx-btn min-h-[42px] px-4 py-2 rounded-xl border border-white/[0.12] bg-[#140E10] hover:border-red-500/40 text-xs font-semibold text-[#E4E4E7] hover:text-white inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
          >
            <LogOut className="w-4 h-4 text-[#EF4444]" />
            Sair da conta
          </button>
        </header>

        {/* Hidden Avatar Picker Input */}
        <input
          ref={avatarFileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/avif"
          onChange={handleAvatarFileChosen}
          className="sr-only"
          aria-label="Escolher foto de perfil"
        />

        {/* Profile Hero Card (Full-Bleed Cover 100% Edge-to-Edge + Clickable Avatar w/ Camera Icon + Info) */}
        <section
          style={buildProfileHeroThemeStyle(activeHeroCustom)}
          className="bs-fx-panel bs-fx-border relative rounded-2xl border overflow-visible transition-all duration-200"
        >
          {/* Full-Card Cover Banner Layer (fills 100% width x 100% height across all 4 corners, zero black lower strip) */}
          <div
            data-profile-cover-container="full-card"
            className="absolute inset-0 z-0 rounded-[inherit] overflow-hidden pointer-events-none"
          >
            <ResolvedBannerDiv
              rawUrl={user.bannerUrl}
              fallbackAccent={activeHeroCustom.accentColor}
              bannerTransform={activeHeroCustom.bannerTransform}
              className={`absolute inset-0 w-full h-full transition-all duration-300 ${
                activeHeroCustom.bannerAppearance === 'soft-blur'
                  ? 'scale-[1.03] blur-[2px]'
                  : ''
              }`}
            />

            {/* Calibrated Banner Appearance & Readability Overlay */}
            <div
              className="absolute inset-0 pointer-events-none"
              style={buildProfileBannerOverlayStyle(
                activeHeroCustom.bannerAppearance,
                activeHeroCustom.bannerOverlayOpacity,
                activeHeroCustom.accentColor,
              )}
            />
          </div>

          {/* Direct Cover Banner Edit Button */}
          <div className="absolute top-3.5 right-3.5 z-20 flex items-center gap-2">
            <button
              type="button"
              onClick={() => setBannerModalOpen(true)}
              className="min-h-[36px] px-3.5 rounded-xl border border-white/25 bg-black/65 hover:bg-black/85 backdrop-blur-md text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer shadow-lg transition-colors"
            >
              <Pencil className="w-3.5 h-3.5" />
              Editar capa
            </button>
            {user.bannerUrl && (
              <button
                type="button"
                disabled={savingMedia}
                onClick={() => void handleRemoveBanner()}
                aria-label="Remover banner de capa"
                title="Remover banner"
                className="w-9 h-9 rounded-xl border border-white/20 bg-black/65 hover:bg-red-950/80 backdrop-blur-md text-[#FCA5A5] inline-flex items-center justify-center cursor-pointer shadow-lg transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Avatar + Identity Row positioned over full-bleed cover */}
          <div className="relative z-10 px-5 sm:px-7 pt-28 sm:pt-36 pb-6 space-y-4">
            <div className="flex flex-col items-start gap-4">
              <div className="flex flex-wrap items-end gap-4 sm:gap-5">
                {/* Clickable Avatar + Camera Badge */}
                <div className="relative group shrink-0">
                  <button
                    type="button"
                    onClick={() => avatarFileInputRef.current?.click()}
                    aria-label="Alterar foto de perfil"
                    className="relative block w-24 h-24 sm:w-28 sm:h-28 rounded-full overflow-hidden border-4 border-[#090B0A] bg-[#0B0E0D] cursor-pointer focus:outline-none focus:ring-2 focus:ring-emerald-400 shadow-2xl"
                    style={{
                      boxShadow: activeHeroCustom.lightingEnabled
                        ? `0 0 24px ${activeHeroCustom.accentColor}55`
                        : undefined,
                    }}
                  >
                    <ResolvedMediaImg
                      rawUrl={user.avatarUrl}
                      variant="medium"
                      fullSizeSrcSet
                      sizes="112px"
                      alt={user.name}
                      className="w-full h-full object-cover"
                      fallback={
                        <div
                          className="w-full h-full flex items-center justify-center font-display text-3xl font-bold text-white"
                          style={{
                            background: `radial-gradient(circle at 30% 25%, ${activeHeroCustom.accentColor}66 0%, #0E1311 75%)`,
                          }}
                        >
                          {(user.name || 'U').slice(0, 1).toUpperCase()}
                        </div>
                      }
                    />

                    <span className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center gap-1 text-[11px] font-semibold text-white">
                      <Camera className="w-5 h-5" />
                      <span>Trocar foto</span>
                    </span>
                  </button>

                  {/* Visible Camera Icon Badge directly on Avatar */}
                  <button
                    type="button"
                    onClick={() => avatarFileInputRef.current?.click()}
                    aria-label="Abrir seletor de foto de perfil"
                    title="Alterar foto de perfil"
                    style={{ backgroundColor: activeHeroCustom.accentColor }}
                    className="absolute bottom-0.5 right-0.5 w-9 h-9 rounded-full border-2 border-[#090B0A] text-white inline-flex items-center justify-center shadow-lg hover:scale-105 transition-transform cursor-pointer"
                  >
                    <Camera className="w-4 h-4" />
                  </button>
                </div>

                <div className="pb-1 space-y-1 drop-shadow-[0_1px_5px_rgba(0,0,0,0.88)]">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-display text-xl sm:text-2xl font-bold text-white">
                      {user.name}
                    </h2>
                    <span
                      style={{
                        borderColor: `${activeHeroCustom.accentColor}66`,
                        color: activeHeroCustom.accentColor,
                      }}
                      className="px-2.5 py-0.5 rounded-full border bg-black/55 backdrop-blur-sm text-[11px] font-semibold"
                    >
                      @{user.username}
                    </span>
                    <PresenceBadge status={user.presenceStatus} />
                  </div>
                  <p className="text-xs text-[#E4E4E7]">{user.email}</p>
                  {user.bio && (
                    <p className="text-xs sm:text-sm text-white/95 max-w-xl leading-relaxed pt-0.5">
                      {user.bio}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-start gap-2 w-full">
                {onChangePresenceStatus && (
                  <PresenceStatusSelector
                    status={user.presenceStatus}
                    onChange={onChangePresenceStatus}
                  />
                )}

                {user.avatarUrl && (
                  <button
                    type="button"
                    disabled={savingMedia}
                    onClick={() => void handleRemoveAvatar()}
                    className="min-h-[34px] px-3 rounded-xl border border-red-500/30 bg-red-950/30 hover:bg-red-950/55 text-xs font-medium text-[#FCA5A5] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Remover foto
                  </button>
                )}

                <span
                  className={`px-3 py-1.5 rounded-xl border text-xs inline-flex items-center gap-1.5 text-emerald-300 ${elementCardClass}`}
                >
                  <Cloud className="w-3.5 h-3.5" />
                  Salvo na conta
                </span>
              </div>
            </div>
          </div>
        </section>

        {(profileNotice || profileError) && (
          <div
            className={`rounded-xl border px-4 py-2.5 text-xs flex items-center gap-2 ${
              profileError
                ? 'border-red-500/35 bg-red-950/40 text-[#FCA5A5]'
                : 'border-emerald-500/35 bg-emerald-950/35 text-emerald-300'
            }`}
          >
            {!profileError && <Check className="w-4 h-4 shrink-0" />}
            <span>{profileError || profileNotice}</span>
          </div>
        )}

        {/* Sub-navigation inside Perfil */}
        <nav
          aria-label="Seções do Perfil"
          className="flex flex-wrap gap-2 p-1.5 rounded-2xl border border-white/[0.08] bg-[#090A0D]"
        >
          {(
            [
              { id: 'profile', label: 'Meu Perfil', icon: User },
              { id: 'appearance', label: 'Personalizar Perfil', icon: Sparkles },
              { id: 'friends', label: 'Amigos', icon: Users },
              { id: 'chat', label: 'Chat', icon: MessageSquare },
              { id: 'privacy', label: 'Privacidade', icon: Shield },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeSection === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveSection(tab.id)}
                className={`min-h-[40px] px-4 rounded-xl text-xs font-semibold inline-flex items-center gap-2 transition-all cursor-pointer ${
                  active
                    ? 'bg-emerald-600 text-white shadow-[0_6px_16px_rgba(16,185,129,0.28)]'
                    : 'text-[#A1A1AA] hover:text-white hover:bg-white/[0.04]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {tab.label}
              </button>
            );
          })}
        </nav>

        {/* SECTION 1: Meu Perfil (Nome, @usuario, Biografia, Foto/Capa shortcuts) */}
        {activeSection === 'profile' && (
          <div className="space-y-6">
            <form
              onSubmit={handleSaveProfileDetails}
              className="bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bg-[#0B0D0C]/90 p-5 sm:p-6 space-y-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-3.5">
                <div>
                  <h3 className="font-display text-base font-semibold text-white">
                    Informações do Perfil
                  </h3>
                  <p className="text-xs text-[#A1A1AA]">
                    Edite como você aparece no BLACK STREAM para amigos e espectadores.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => avatarFileInputRef.current?.click()}
                    className="min-h-[34px] px-3 rounded-lg border border-white/[0.12] bg-[#121016] hover:bg-white/[0.08] text-xs text-[#E4E4E7] inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Camera className="w-3.5 h-3.5 text-emerald-400" />
                    Foto de perfil
                  </button>
                  <button
                    type="button"
                    onClick={() => setBannerModalOpen(true)}
                    className="min-h-[34px] px-3 rounded-lg border border-white/[0.12] bg-[#121016] hover:bg-white/[0.08] text-xs text-[#E4E4E7] inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <ImageIcon className="w-3.5 h-3.5 text-emerald-400" />
                    Banner de capa
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label
                    htmlFor="profile-display-name"
                    className="block text-xs font-medium text-[#D4D4D8]"
                  >
                    Nome de exibição
                  </label>
                  <input
                    id="profile-display-name"
                    type="text"
                    required
                    minLength={2}
                    maxLength={40}
                    value={editName}
                    onChange={(e) => {
                      setEditName(e.target.value);
                      if (profileNotice) setProfileNotice(null);
                    }}
                    className="w-full min-h-[42px] px-3.5 rounded-xl border border-white/[0.12] bg-[#060807] text-sm text-white focus:outline-none focus:border-emerald-400"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="profile-username"
                    className="block text-xs font-medium text-[#D4D4D8]"
                  >
                    Nome de usuário (@usuario)
                  </label>
                  <div className="relative flex items-center">
                    <span className="absolute left-3.5 text-sm text-[#71717A] select-none">
                      @
                    </span>
                    <input
                      id="profile-username"
                      type="text"
                      required
                      minLength={3}
                      maxLength={24}
                      value={editUsername}
                      onChange={(e) => {
                        setEditUsername(
                          e.target.value.toLowerCase().replace(/[^a-z0-9_.]/g, ''),
                        );
                        if (profileNotice) setProfileNotice(null);
                      }}
                      className="w-full min-h-[42px] pl-8 pr-3.5 rounded-xl border border-white/[0.12] bg-[#060807] text-sm text-white focus:outline-none focus:border-emerald-400"
                    />
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="profile-bio"
                    className="block text-xs font-medium text-[#D4D4D8]"
                  >
                    Biografia
                  </label>
                  <span className="text-[11px] font-mono-tabular text-[#71717A]">
                    {editBio.length}/280
                  </span>
                </div>
                <textarea
                  id="profile-bio"
                  rows={3}
                  maxLength={280}
                  value={editBio}
                  onChange={(e) => {
                    setEditBio(e.target.value);
                    if (profileNotice) setProfileNotice(null);
                  }}
                  placeholder="Conte um pouco sobre suas lives, jogos favoritos ou horários..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-white/[0.12] bg-[#060807] text-sm text-white placeholder-[#52525B] focus:outline-none focus:border-emerald-400 resize-none"
                />
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={profileSaving}
                  className="bs-fx-btn min-h-[42px] px-6 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
                >
                  <Check className="w-4 h-4" />
                  {profileSaving ? 'Salvando...' : 'Salvar informações'}
                </button>
              </div>
            </form>

            {hasLocalCustomizations && (
              <section className="bs-fx-panel bs-fx-border rounded-2xl border border-emerald-500/30 bg-[#0A1812] p-5 flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1 max-w-xl">
                  <h3 className="text-sm font-semibold text-white">
                    Importar personalizações locais deste dispositivo
                  </h3>
                  <p className="text-xs text-[#A1A1AA]">
                    Existem ajustes de aparência do aplicativo salvos antes do login. Você pode trazê-los para a sua conta.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void onImportLocalPreferences()}
                  className="bs-fx-btn min-h-[40px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer whitespace-nowrap"
                >
                  Importar personalizações
                </button>
              </section>
            )}

            <section className="bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bg-[#0D0A0B] p-5 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <Palette className="w-5 h-5 text-[#D8B4FE]" />
                <div>
                  <h3 className="text-sm font-semibold text-white">
                    Aparência geral do aplicativo
                  </h3>
                  <p className="text-xs text-[#A1A1AA]">
                    Para alterar temas gerais, menu lateral, botões e 15 estilos do app inteiro, acesse a aba Personalização.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onOpenPersonalization}
                className="bs-fx-btn min-h-[40px] px-4 rounded-xl border border-purple-500/40 bg-purple-950/40 hover:bg-purple-900/50 text-xs font-semibold text-purple-200 cursor-pointer whitespace-nowrap"
              >
                Abrir Personalização
              </button>
            </section>
          </div>
        )}

        {/* SECTION 2: Personalizar Perfil (Exclusivo do Perfil) */}
        {activeSection === 'appearance' && (
          <section className="bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bg-[#0B0D0C]/90 p-5 sm:p-6 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-3.5">
              <div>
                <h3 className="font-display text-base font-semibold text-white">
                  Aparência Exclusiva do Perfil
                </h3>
                <p className="text-xs text-[#A1A1AA]">
                  Personalize o cartão do seu perfil acima sem alterar o visual geral do aplicativo.
                </p>
              </div>
              <button
                type="button"
                disabled={savingAppearance}
                onClick={() => void handleResetProfileAppearance()}
                className="text-xs text-[#A1A1AA] hover:text-white cursor-pointer"
              >
                Restaurar padrão do perfil
              </button>
            </div>

            {/* Cor do Perfil */}
            <div className="space-y-2.5">
              <span className="block text-xs font-semibold text-white">
                Cor do perfil
              </span>
              <div className="flex flex-wrap items-center gap-2.5">
                {PROFILE_ACCENT_SWATCHES.map((hex) => {
                  const selected = draftProfileCustom.accentColor === hex;
                  return (
                    <button
                      key={hex}
                      type="button"
                      onClick={() =>
                        setDraftProfileCustom((prev) => ({
                          ...prev,
                          accentColor: hex,
                        }))
                      }
                      aria-label={`Selecionar cor ${hex}`}
                      style={{ backgroundColor: hex }}
                      className={`w-8 h-8 rounded-full border-2 cursor-pointer transition-transform ${
                        selected
                          ? 'border-white scale-110 shadow-lg'
                          : 'border-white/20 hover:scale-105'
                      }`}
                    />
                  );
                })}
                <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-white/[0.12] bg-[#060807] text-xs text-[#D4D4D8] cursor-pointer">
                  <input
                    type="color"
                    value={draftProfileCustom.accentColor}
                    onChange={(e) =>
                      setDraftProfileCustom((prev) => ({
                        ...prev,
                        accentColor: e.target.value.toUpperCase(),
                      }))
                    }
                    className="w-5 h-5 bg-transparent border-0 p-0 cursor-pointer"
                  />
                  <span className="font-mono-tabular">
                    {draftProfileCustom.accentColor}
                  </span>
                </label>
              </div>
            </div>

            {/* Tema Visual do Perfil */}
            <div className="space-y-2.5">
              <span className="block text-xs font-semibold text-white">
                Tema visual do perfil
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                {PROFILE_VISUAL_THEMES.map((theme) => {
                  const active = draftProfileCustom.visualTheme === theme.id;
                  return (
                    <button
                      key={theme.id}
                      type="button"
                      onClick={() =>
                        setDraftProfileCustom((prev) => ({
                          ...prev,
                          visualTheme: theme.id,
                        }))
                      }
                      className={`rounded-xl border p-3 text-left transition-all cursor-pointer ${
                        active
                          ? 'border-emerald-400 bg-emerald-950/35 text-white'
                          : 'border-white/[0.08] bg-[#070908] hover:border-white/[0.2] text-[#D4D4D8]'
                      }`}
                    >
                      <span className="block text-xs font-semibold text-white">
                        {theme.label}
                      </span>
                      <span className="block text-[11px] text-[#A1A1AA] mt-0.5">
                        {theme.desc}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Iluminação + Aparência do Banner + Estilo dos Elementos */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <div className="rounded-xl border border-white/[0.08] bg-[#070908] p-4 space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <span className="block text-xs font-semibold text-white">
                      Efeitos de iluminação
                    </span>
                    <span className="block text-[11px] text-[#A1A1AA]">
                      Aura luminosa no avatar e cartão do perfil
                    </span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={draftProfileCustom.lightingEnabled}
                    onClick={() =>
                      setDraftProfileCustom((prev) => ({
                        ...prev,
                        lightingEnabled: !prev.lightingEnabled,
                      }))
                    }
                    className={`w-11 h-6 rounded-full p-0.5 transition-colors cursor-pointer ${
                      draftProfileCustom.lightingEnabled
                        ? 'bg-emerald-500'
                        : 'bg-zinc-700'
                    }`}
                  >
                    <span
                      className={`block w-5 h-5 rounded-full bg-white transition-transform ${
                        draftProfileCustom.lightingEnabled
                          ? 'translate-x-5'
                          : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                {draftProfileCustom.lightingEnabled && (
                  <div className="space-y-1.5">
                    <div className="flex justify-between text-xs text-[#D4D4D8]">
                      <span>Intensidade do brilho</span>
                      <span className="font-mono-tabular text-emerald-300">
                        {draftProfileCustom.lightingIntensity}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={draftProfileCustom.lightingIntensity}
                      onChange={(e) =>
                        setDraftProfileCustom((prev) => ({
                          ...prev,
                          lightingIntensity: Number(e.target.value),
                        }))
                      }
                      className="w-full accent-emerald-500 cursor-pointer"
                    />
                  </div>
                )}

                <div className="space-y-2 pt-2 border-t border-white/[0.06]">
                  <span className="block text-xs font-semibold text-white">
                    Estilo dos elementos do perfil
                  </span>
                  <div className="grid grid-cols-2 gap-2">
                    {PROFILE_ELEMENT_STYLES.map((el) => (
                      <button
                        key={el.id}
                        type="button"
                        onClick={() =>
                          setDraftProfileCustom((prev) => ({
                            ...prev,
                            elementStyle: el.id,
                          }))
                        }
                        className={`min-h-[36px] px-3 rounded-lg border text-xs font-medium cursor-pointer ${
                          draftProfileCustom.elementStyle === el.id
                            ? 'border-emerald-400 bg-emerald-600 text-white'
                            : 'border-white/[0.1] bg-[#0B0D0C] text-[#D4D4D8]'
                        }`}
                      >
                        {el.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-white/[0.08] bg-[#070908] p-4 space-y-4">
                <div className="space-y-2">
                  <span className="block text-xs font-semibold text-white">
                    Aparência do banner
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {BANNER_APPEARANCES.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() =>
                          setDraftProfileCustom((prev) => ({
                            ...prev,
                            bannerAppearance: opt.id,
                          }))
                        }
                        className={`min-h-[34px] px-3 rounded-lg border text-xs font-medium cursor-pointer ${
                          draftProfileCustom.bannerAppearance === opt.id
                            ? 'border-emerald-400 bg-emerald-600 text-white'
                            : 'border-white/[0.1] bg-[#0B0D0C] text-[#D4D4D8]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5 pt-2 border-t border-white/[0.06]">
                  <div className="flex justify-between text-xs text-[#D4D4D8]">
                    <span>Contraste / escurecimento da capa</span>
                    <span className="font-mono-tabular text-emerald-300">
                      {draftProfileCustom.bannerOverlayOpacity}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={80}
                    value={draftProfileCustom.bannerOverlayOpacity}
                    onChange={(e) =>
                      setDraftProfileCustom((prev) => ({
                        ...prev,
                        bannerOverlayOpacity: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-emerald-500 cursor-pointer"
                  />
                </div>
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                disabled={savingAppearance}
                onClick={() => void handleSaveProfileAppearance()}
                className="bs-fx-btn min-h-[42px] px-6 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
              >
                <Check className="w-4 h-4" />
                {savingAppearance ? 'Salvando...' : 'Salvar aparência do perfil'}
              </button>
            </div>
          </section>
        )}

        {/* SECTION 3: Amigos */}
        {activeSection === 'friends' && (
          <ProfileFriendsPanel
            key={user.id}
            presenceUpdates={presenceUpdates}
            refreshKey={friendsRefreshKey}
            streams={streams}
            onWatchStream={onWatchStream}
            onFriendsChanged={onFriendsChanged}
            onOpenChatWithFriend={(friend) => {
              setChatTargetPeer(friend);
              setRequestedChatPeerId(friend.id);
              setRequestedChatNonce((prev) => prev + 1);
              setActiveSection('chat');
            }}
          />
        )}

        {/* SECTION 4: Chat & Personalização Individual das Conversas */}
        {activeSection === 'chat' && (
          <AppErrorBoundary
            fallbackTitle="Não foi possível abrir o chat"
            resetLabel="Voltar para amigos"
            onResetToHome={() => setActiveSection('friends')}
          >
            <ProfileChatPanel
              user={user}
              initialPeer={chatTargetPeer}
              requestedPeerId={requestedChatPeerId}
              requestedNonce={requestedChatNonce}
              incomingRealtimeMessage={incomingRealtimeMessage}
              presenceUpdates={presenceUpdates}
              mutedPeerIds={user.notificationSettings?.mutedPeerIds ?? []}
              onToggleMutePeer={onToggleMutePeer}
              onSaveChatCustomization={async (next) => {
                const updated = await updateAccountProfile({
                  chatCustomization: next,
                });
                onUserUpdated(updated);
              }}
            />
          </AppErrorBoundary>
        )}

        {/* SECTION 5: Privacidade do Perfil */}
        {activeSection === 'privacy' && (
          <form
            onSubmit={handleSavePrivacySettings}
            className="bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bg-[#0B0D0C]/90 p-5 sm:p-6 space-y-5"
          >
            <div className="flex items-center gap-2.5 border-b border-white/[0.07] pb-3.5">
              <Lock className="w-4 h-4 text-emerald-400" />
              <div>
                <h3 className="font-display text-base font-semibold text-white">
                  Privacidade do Perfil
                </h3>
                <p className="text-xs text-[#A1A1AA]">
                  Controle quem pode ver seu perfil, sua lista de amigos e iniciar conversas com você.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
              <label className="rounded-xl border border-white/[0.08] bg-[#070908] p-4 space-y-2">
                <span className="block font-semibold text-white">
                  Visibilidade do perfil (bio e capa)
                </span>
                <select
                  value={draftPrivacy.profileVisibility}
                  onChange={(e) =>
                    setDraftPrivacy((prev) => ({
                      ...prev,
                      profileVisibility: e.target.value as PrivacyAudience,
                    }))
                  }
                  className="w-full min-h-[38px] px-3 rounded-lg border border-white/[0.12] bg-[#0B0D0C] text-white"
                >
                  <option value="everyone">Qualquer pessoa no BLACK STREAM</option>
                  <option value="friends">Somente amigos</option>
                  <option value="nobody">Privado (apenas eu)</option>
                </select>
              </label>

              <label className="rounded-xl border border-white/[0.08] bg-[#070908] p-4 space-y-2">
                <span className="block font-semibold text-white">
                  Quem pode enviar mensagens no chat
                </span>
                <select
                  value={draftPrivacy.allowDirectMessages}
                  onChange={(e) =>
                    setDraftPrivacy((prev) => ({
                      ...prev,
                      allowDirectMessages: e.target.value as PrivacyAudience,
                    }))
                  }
                  className="w-full min-h-[38px] px-3 rounded-lg border border-white/[0.12] bg-[#0B0D0C] text-white"
                >
                  <option value="everyone">Qualquer pessoa</option>
                  <option value="friends">Somente amigos</option>
                  <option value="nobody">Ninguém</option>
                </select>
              </label>

              <label className="rounded-xl border border-white/[0.08] bg-[#070908] p-4 space-y-2">
                <span className="block font-semibold text-white">
                  Quem pode ver minha lista de amigos
                </span>
                <select
                  value={draftPrivacy.friendsListVisibility}
                  onChange={(e) =>
                    setDraftPrivacy((prev) => ({
                      ...prev,
                      friendsListVisibility: e.target.value as PrivacyAudience,
                    }))
                  }
                  className="w-full min-h-[38px] px-3 rounded-lg border border-white/[0.12] bg-[#0B0D0C] text-white"
                >
                  <option value="everyone">Qualquer pessoa</option>
                  <option value="friends">Somente amigos</option>
                  <option value="nobody">Somente eu</option>
                </select>
              </label>

              <label className="rounded-xl border border-white/[0.08] bg-[#070908] p-4 space-y-2">
                <span className="block font-semibold text-white">
                  Solicitações de amizade
                </span>
                <select
                  value={draftPrivacy.allowFriendRequests}
                  onChange={(e) =>
                    setDraftPrivacy((prev) => ({
                      ...prev,
                      allowFriendRequests: e.target.value as
                        | 'everyone'
                        | 'nobody',
                    }))
                  }
                  className="w-full min-h-[38px] px-3 rounded-lg border border-white/[0.12] bg-[#0B0D0C] text-white"
                >
                  <option value="everyone">Aceitar novos pedidos</option>
                  <option value="nobody">Bloquear novos pedidos</option>
                </select>
              </label>
            </div>

            <label className="rounded-xl border border-white/[0.08] bg-[#070908] p-4 flex items-center justify-between gap-4 cursor-pointer">
              <div>
                <span className="block text-xs font-semibold text-white">
                  Mostrar status de atividade online
                </span>
                <span className="block text-[11px] text-[#A1A1AA]">
                  Permite que seus amigos vejam quando você esteve ativo recentemente.
                </span>
              </div>
              <input
                type="checkbox"
                checked={draftPrivacy.showActivityStatus}
                onChange={(e) =>
                  setDraftPrivacy((prev) => ({
                    ...prev,
                    showActivityStatus: e.target.checked,
                  }))
                }
                className="w-4 h-4 accent-emerald-500 cursor-pointer"
              />
            </label>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingPrivacy}
                className="bs-fx-btn min-h-[42px] px-6 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
              >
                <Check className="w-4 h-4" />
                {savingPrivacy ? 'Salvando...' : 'Salvar privacidade'}
              </button>
            </div>
          </form>
        )}

        {/* Interactive Avatar Crop Modal */}
        <ImageCropModal
          open={Boolean(avatarCropSrc)}
          title="Ajustar foto de perfil (até 4K)"
          subtitle="Arraste e dê zoom para enquadrar seu rosto ou avatar perfeitamente sem distorcer."
          imageSrc={avatarCropSrc}
          sourceFile={avatarCropFile}
          aspect="square"
          circularMask
          canRemove={Boolean(user.avatarUrl)}
          saving={savingMedia}
          onCancel={() => {
            setAvatarCropFile(null);
            setAvatarCropSrc(null);
          }}
          onRemove={() => void handleRemoveAvatar()}
          onSaveBundle={(bundle) => handleSaveCroppedAvatarBundle(bundle)}
        />

        {/* Interactive Cover Photo Editor Modal (Full pan/zoom/resize/preview + Black Stream presets) */}
        <BannerEditorModal
          open={bannerModalOpen}
          currentBannerUrl={user.bannerUrl}
          currentBannerTransform={activeHeroCustom.bannerTransform}
          previewUser={{
            name: user.name,
            username: user.username,
            avatarUrl: user.avatarUrl,
            accentColor: activeHeroCustom.accentColor,
            bannerAppearance: activeHeroCustom.bannerAppearance,
            bannerOverlayOpacity: activeHeroCustom.bannerOverlayOpacity,
          }}
          saving={savingMedia}
          onCancel={() => setBannerModalOpen(false)}
          onSavePreset={handleSaveBannerPreset}
          onSaveUploadedBundle={handleSaveBannerBundle}
          onSaveTransformOnly={handleSaveBannerTransform}
          onRemoveBanner={handleRemoveBanner}
        />
      </main>
    );
  }

  return (
    <main className="flex-1 px-4 sm:px-8 lg:px-10 py-8 sm:py-10 max-w-4xl w-full mx-auto space-y-8">
      <header className="border-b border-white/[0.08] pb-5">
        <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white">
          {authMode === 'register'
            ? 'Criar conta'
            : authMode === 'reset'
              ? 'Recuperar senha'
              : 'Entrar na conta'}
        </h1>
        <p className="mt-1.5 text-sm text-[#A1A1AA]">
          Crie sua conta para desbloquear foto de perfil, banner de capa, amigos, chat privado e sincronização online em qualquer dispositivo.
        </p>
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <form
          key={`auth-form-${authMode}`}
          id={`auth-form-${authMode}`}
          autoComplete={authMode === 'register' ? 'off' : 'on'}
          onSubmit={handleSubmitAuth}
          className="bs-fx-panel bs-fx-border lg:col-span-7 rounded-2xl border border-emerald-500/25 bg-[#091510]/90 p-5 sm:p-6 space-y-5"
        >
          {/* Mode Switcher */}
          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl border border-white/[0.08] bg-[#060907]">
            <button
              type="button"
              onClick={() => {
                setAuthMode('register');
                setName('');
                setEmail('');
                setPassword('');
                setErrorMsg(null);
                setResetNotice(null);
                onClearExternalAuthError?.();
              }}
              className={`min-h-[40px] rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                authMode === 'register'
                  ? 'bg-emerald-600 text-white'
                  : 'text-[#A1A1AA] hover:text-white'
              }`}
            >
              <UserPlus className="w-3.5 h-3.5" />
              Criar conta
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthMode('login');
                setName('');
                setPassword('');
                setErrorMsg(null);
                setResetNotice(null);
                onClearExternalAuthError?.();
              }}
              className={`min-h-[40px] rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                authMode === 'login' || authMode === 'reset'
                  ? 'bg-emerald-600 text-white'
                  : 'text-[#A1A1AA] hover:text-white'
              }`}
            >
              <LogIn className="w-3.5 h-3.5" />
              Já tenho conta
            </button>
          </div>

          {authMode !== 'reset' && onGoogleAuth && (
            <div className="space-y-4">
              <button
                type="button"
                disabled={submitting || googleSubmitting}
                onClick={() => void handleGoogleAuthClick()}
                className="w-full min-h-[46px] px-4 rounded-xl border border-zinc-700/90 bg-black hover:bg-zinc-900 hover:border-zinc-500 text-white text-sm font-semibold inline-flex items-center justify-center gap-3 transition-colors cursor-pointer disabled:opacity-60"
              >
                <svg
                  className="w-4 h-4 shrink-0"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                >
                  <path
                    fill="#4285F4"
                    d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3.01h3.87c2.26-2.08 3.56-5.15 3.56-8.66z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3.01c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.95H1.28v3.1A12 12 0 0 0 12 24z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.28 14.28A7.2 7.2 0 0 1 4.9 12c0-.79.14-1.56.38-2.28v-3.1H1.28A12 12 0 0 0 0 12c0 1.94.46 3.77 1.28 5.38l4-3.1z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.77c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.94 1.19 15.23 0 12 0A12 12 0 0 0 1.28 6.62l4 3.1c.95-2.84 3.6-4.95 6.72-4.95z"
                  />
                </svg>
                <span>
                  {googleSubmitting
                    ? 'Conectando com Google...'
                    : 'Continuar com Google'}
                </span>
              </button>

              <div className="flex items-center gap-3 text-[11px] uppercase tracking-wider text-[#71717A]">
                <span className="h-px flex-1 bg-white/[0.1]" />
                <span>ou continue com e-mail</span>
                <span className="h-px flex-1 bg-white/[0.1]" />
              </div>
            </div>
          )}

          {authMode === 'register' && (
            <div className="space-y-1.5">
              <label
                htmlFor="auth-register-name"
                className="block text-xs font-medium text-[#D4D4D8]"
              >
                Nome de exibição
              </label>
              <input
                id="auth-register-name"
                name="bs_register_display_name"
                type="text"
                autoComplete="off"
                required
                minLength={2}
                maxLength={40}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Seu nome de exibição"
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-white/[0.12] bg-[#060807] text-sm text-white placeholder-[#52525B] focus:outline-none focus:border-emerald-400"
              />
            </div>
          )}

          <div className="space-y-1.5">
            <label
              htmlFor={
                authMode === 'register'
                  ? 'auth-register-email'
                  : authMode === 'reset'
                    ? 'auth-reset-email'
                    : 'auth-login-email'
              }
              className="block text-xs font-medium text-[#D4D4D8]"
            >
              E-mail
            </label>
            <input
              id={
                authMode === 'register'
                  ? 'auth-register-email'
                  : authMode === 'reset'
                    ? 'auth-reset-email'
                    : 'auth-login-email'
              }
              name={authMode === 'register' ? 'bs_register_email' : 'email'}
              type="email"
              autoComplete={authMode === 'register' ? 'off' : 'username'}
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="voce@exemplo.com"
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-white/[0.12] bg-[#060807] text-sm text-white placeholder-[#52525B] focus:outline-none focus:border-emerald-400"
            />
          </div>

          {authMode !== 'reset' && (
            <>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor={
                      authMode === 'register'
                        ? 'auth-register-password'
                        : 'auth-login-password'
                    }
                    className="block text-xs font-medium text-[#D4D4D8]"
                  >
                    Senha
                  </label>
                  {authMode === 'login' && (
                    <button
                      type="button"
                      onClick={() => {
                        setAuthMode('reset');
                        setPassword('');
                        setErrorMsg(null);
                        setResetNotice(null);
                        onClearExternalAuthError?.();
                      }}
                      className="text-[11px] font-medium text-emerald-300 hover:text-emerald-200 hover:underline cursor-pointer"
                    >
                      Esqueci minha senha
                    </button>
                  )}
                </div>
                <input
                  id={
                    authMode === 'register'
                      ? 'auth-register-password'
                      : 'auth-login-password'
                  }
                  name={
                    authMode === 'register' ? 'bs_register_password' : 'password'
                  }
                  type="password"
                  autoComplete={
                    authMode === 'register' ? 'new-password' : 'current-password'
                  }
                  required
                  minLength={6}
                  maxLength={128}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Mínimo de 6 caracteres"
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-white/[0.12] bg-[#060807] text-sm text-white placeholder-[#52525B] focus:outline-none focus:border-emerald-400"
                />
              </div>

              <label
                htmlFor="auth-keep-signed-in"
                className="rounded-xl border border-white/[0.1] bg-[#060907] p-3.5 flex items-start gap-3 cursor-pointer"
              >
                <input
                  id="auth-keep-signed-in"
                  type="checkbox"
                  checked={keepSignedIn}
                  onChange={(e) => setKeepSignedIn(e.target.checked)}
                  className="mt-0.5 accent-emerald-500 w-4 h-4 shrink-0"
                />
                <span className="text-xs text-[#E4E4E7] leading-relaxed">
                  <strong className="block text-white">
                    Manter minha conta conectada neste dispositivo
                  </strong>
                  <span className="text-[11px] text-[#A1A1AA]">
                    {keepSignedIn
                      ? 'Sua sessão continuará ativa e renovada automaticamente neste navegador até você sair manualmente.'
                      : 'Quando desmarcada, a sessão vale apenas enquanto o navegador estiver aberto.'}
                  </span>
                </span>
              </label>
            </>
          )}

          {authMode === 'reset' && (
            <div className="rounded-xl border border-white/[0.1] bg-[#060907] p-3.5 text-xs text-[#A1A1AA] leading-relaxed flex items-center justify-between gap-3">
              <span>
                Enviaremos um link oficial do Supabase para redefinir sua senha com segurança.
              </span>
              <button
                type="button"
                onClick={() => {
                  setAuthMode('login');
                  setErrorMsg(null);
                  setResetNotice(null);
                  onClearExternalAuthError?.();
                }}
                className="text-emerald-300 hover:underline shrink-0 font-medium cursor-pointer"
              >
                Voltar para login
              </button>
            </div>
          )}

          {authMode === 'register' && hasLocalCustomizations && (
            <label className="rounded-xl border border-emerald-500/30 bg-emerald-950/30 p-3.5 flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={importLocal}
                onChange={(e) => setImportLocal(e.target.checked)}
                className="mt-0.5 accent-emerald-500 w-4 h-4 shrink-0"
              />
              <span className="text-xs text-[#E4E4E7] leading-relaxed">
                Importar minhas personalizações locais deste dispositivo para a nova conta.
              </span>
            </label>
          )}

          {authMode === 'login' && hasLocalCustomizations && (
            <label className="rounded-xl border border-white/[0.1] bg-[#060907] p-3.5 flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={importLocalOnLogin}
                onChange={(e) => setImportLocalOnLogin(e.target.checked)}
                className="mt-0.5 accent-emerald-500 w-4 h-4 shrink-0"
              />
              <span className="text-xs text-[#E4E4E7] leading-relaxed">
                Substituir as personalizações da conta pelas configurações locais deste dispositivo (opcional).
              </span>
            </label>
          )}

          {(errorMsg || externalAuthError) && (
            <p className="text-xs text-[#FCA5A5] bg-red-950/40 border border-red-500/30 rounded-xl px-3.5 py-2.5">
              {errorMsg || externalAuthError}
            </p>
          )}

          {resetNotice && (
            <p className="text-xs text-emerald-300 bg-emerald-950/35 border border-emerald-500/35 rounded-xl px-3.5 py-2.5">
              {resetNotice}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting || googleSubmitting}
            className="bs-fx-btn w-full min-h-[46px] px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-sm font-semibold text-white inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
          >
            {authMode === 'register' ? (
              <>
                <User className="w-4 h-4" />
                {submitting ? 'Criando conta...' : 'Criar conta e entrar'}
              </>
            ) : authMode === 'reset' ? (
              <>
                <Mail className="w-4 h-4" />
                {submitting ? 'Enviando link...' : 'Enviar link de recuperação'}
              </>
            ) : (
              <>
                <LogIn className="w-4 h-4" />
                {submitting ? 'Entrando...' : 'Entrar na conta'}
              </>
            )}
          </button>
        </form>

        <aside className="bs-fx-panel bs-fx-border lg:col-span-5 rounded-2xl border border-white/[0.08] bg-[#0D0A0B] p-5 space-y-4">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-300">
            <ShieldCheck className="w-4 h-4" />
            <span>Recursos exclusivos do Perfil</span>
          </div>
          <ul className="space-y-3 text-xs text-[#A1A1AA] leading-relaxed">
            <li>
              <strong className="text-white">Foto e Banner de Capa:</strong> envie e recorte suas imagens sem distorção ou escolha entre 10 banners do BLACK STREAM.
            </li>
            <li>
              <strong className="text-white">Amigos e Chat Privado:</strong> adicione pessoas por @usuario, converse e personalize o visual de cada conversa.
            </li>
            <li>
              <strong className="text-white">Visitante livre:</strong> transmissões, salas privadas e personalização visual do app continuam liberadas mesmo sem conta.
            </li>
          </ul>
        </aside>
      </div>
    </main>
  );
}
