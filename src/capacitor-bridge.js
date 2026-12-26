// Native Capacitor bridge for iOS (AdMob, StatusBar, SplashScreen, Haptics, App Lifecycle).
// Bundled into www/src/capacitor-bridge.js by `npm run build:web`.
import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';
import { StatusBar } from '@capacitor/status-bar';
import { SplashScreen } from '@capacitor/splash-screen';
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';
import {
  AdMob,
  RewardAdPluginEvents,
  InterstitialAdPluginEvents,
} from '@capacitor-community/admob';

// =====================================================================
// ADMOB CONFIGURATION (Production iOS AdMob Unit IDs for Cargo Empire 3D)
// =====================================================================
export const ADMOB_CONFIG = {
  useTestAds: false,
  ios: {
    rewardedAdId: 'ca-app-pub-4162460203428290/4862001206',
    interstitialAdId: 'ca-app-pub-4162460203428290/5179208743',
  },
  minInterstitialIntervalMs: 90_000,
};

const state = {
  initialized: false,
  adMobInitStarted: false,
  adMobReady: false,
  rewardedReady: false,
  rewardedLoading: false,
  interstitialReady: false,
  interstitialLoading: false,
  interstitialLoadedAt: 0,
  lastInterstitialAt: 0,
  lastSentMuted: null,
  npa: false,
  onAdMobReady: null,
  lifecycleHooks: { onBackground: null, onForeground: null },
};

const INTERSTITIAL_MAX_AGE_MS = 55 * 60 * 1000; // AdMob interstitials expire after 60m

export function isNativeIOS() {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios';
}

export function isNativePlatform() {
  return Capacitor.isNativePlatform();
}

export function setAppLifecycleHooks({ onBackground, onForeground } = {}) {
  state.lifecycleHooks.onBackground = onBackground || null;
  state.lifecycleHooks.onForeground = onForeground || null;
}

async function preloadRewarded() {
  if (!state.adMobReady || state.rewardedReady || state.rewardedLoading) return;
  state.rewardedLoading = true;
  try {
    await AdMob.prepareRewardVideoAd({
      adId: ADMOB_CONFIG.ios.rewardedAdId,
      isTesting: ADMOB_CONFIG.useTestAds,
      npa: state.npa,
    });
    state.rewardedReady = true;
  } catch (err) {
    console.warn('[AdMob] Rewarded preload failed:', err);
    state.rewardedReady = false;
  } finally {
    state.rewardedLoading = false;
  }
}

async function preloadInterstitial() {
  if (!state.adMobReady || state.interstitialLoading) return;
  if (state.interstitialReady && Date.now() - state.interstitialLoadedAt < INTERSTITIAL_MAX_AGE_MS) return;
  state.interstitialLoading = true;
  state.interstitialReady = false;
  try {
    await AdMob.prepareInterstitial({
      adId: ADMOB_CONFIG.ios.interstitialAdId,
      isTesting: ADMOB_CONFIG.useTestAds,
      npa: state.npa,
    });
    state.interstitialReady = true;
    state.interstitialLoadedAt = Date.now();
  } catch (err) {
    console.warn('[AdMob] Interstitial preload failed:', err);
    state.interstitialReady = false;
  } finally {
    state.interstitialLoading = false;
  }
}

async function initAdMobAsync() {
  if (state.adMobInitStarted || !Capacitor.isNativePlatform()) return;
  state.adMobInitStarted = true;
  try {
    // Wait until app is active and splash transition has settled so iOS 15+ never drops ATT prompt
    await new Promise((resolve) => setTimeout(resolve, 900));
    if (Capacitor.getPlatform() === 'ios') {
      try {
        const appState = await App.getState().catch(() => ({ isActive: true }));
        if (appState?.isActive !== false) {
          const status = await AdMob.trackingAuthorizationStatus();
          if (status?.status === 'notDetermined') {
            await AdMob.requestTrackingAuthorization();
          }
        }
        const finalStatus = await AdMob.trackingAuthorizationStatus();
        state.npa = finalStatus?.status !== 'authorized';
      } catch {
        state.npa = true;
      }
    }

    await AdMob.initialize({
      initializeForTesting: ADMOB_CONFIG.useTestAds,
    });
    state.adMobReady = true;
    if (state.lastSentMuted !== null) {
      AdMob.setApplicationMuted({ muted: Boolean(state.lastSentMuted) }).catch(() => {});
    }
    state.onAdMobReady?.(true);

    // Preload both formats in the background so first tap is snappy
    preloadRewarded();
    preloadInterstitial();
  } catch (err) {
    console.warn('[AdMob] Init failed:', err);
    state.adMobReady = false;
    state.onAdMobReady?.(false);
  }
}

export async function initNativeBridge({ onAdMobReady } = {}) {
  if (onAdMobReady) state.onAdMobReady = onAdMobReady;
  if (state.initialized) return { adMobReady: state.adMobReady };
  state.initialized = true;

  if (!Capacitor.isNativePlatform()) {
    return { adMobReady: false };
  }

  // 1. Fullscreen landscape status bar
  try {
    await StatusBar.hide();
  } catch {}

  // 2. App foreground/background lifecycle (reliable save & audio suspend on iOS)
  try {
    await App.addListener('appStateChange', ({ isActive }) => {
      if (isActive) {
        StatusBar.hide().catch(() => {});
        state.lifecycleHooks.onForeground?.();
        if (state.adMobReady && !state.rewardedReady) preloadRewarded();
        if (state.adMobReady && (!state.interstitialReady || Date.now() - state.interstitialLoadedAt >= INTERSTITIAL_MAX_AGE_MS)) {
          preloadInterstitial();
        }
      } else {
        state.lifecycleHooks.onBackground?.();
      }
    });
  } catch {}

  // 3. Kick off ATT + AdMob initialization asynchronously after first frame (never stalls splash/loading!)
  initAdMobAsync();

  return { adMobReady: state.adMobReady };
}

export async function hideSplashScreen() {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await SplashScreen.hide();
  } catch {}
}

export async function setNativeAdMuted(muted) {
  const next = Boolean(muted);
  if (state.lastSentMuted === next) return;
  state.lastSentMuted = next;
  if (!state.adMobReady) return;
  try {
    await AdMob.setApplicationMuted({ muted: next });
  } catch {}
}

export async function showNativeRewardedAd({ onPause, onResume, onReward, onError, onComplete } = {}) {
  if (!state.adMobReady) {
    onError?.('adsDisabled', null);
    onComplete?.();
    return;
  }

  // Ensure a rewarded ad is loaded before showing
  if (!state.rewardedReady) {
    await preloadRewarded();
  }
  if (!state.rewardedReady) {
    onError?.('unfilled', null);
    onComplete?.();
    return;
  }

  let earned = false;
  let settled = false;
  let safetyTimer = null;
  const handles = [];

  const cleanup = async () => {
    if (safetyTimer) {
      clearTimeout(safetyTimer);
      safetyTimer = null;
    }
    for (const h of handles) {
      try {
        await h.remove();
      } catch {}
    }
    handles.length = 0;
  };

  const finish = async (didEarn, errReason = null, rawErr = null) => {
    if (settled) return;
    settled = true;
    state.rewardedReady = false;
    await cleanup();
    onResume?.();
    if (didEarn) {
      onReward?.();
    } else {
      onError?.(errReason || 'dismissed', rawErr);
    }
    onComplete?.();
    // Preload next rewarded ad right away
    setTimeout(() => preloadRewarded(), 600);
  };

  try {
    handles.push(
      await AdMob.addListener(RewardAdPluginEvents.Rewarded, () => {
        earned = true;
      })
    );
    handles.push(
      await AdMob.addListener(RewardAdPluginEvents.Dismissed, () => {
        finish(earned, earned ? null : 'dismissed');
      })
    );
    handles.push(
      await AdMob.addListener(RewardAdPluginEvents.FailedToShow, (err) => {
        finish(false, 'unfilled', err);
      })
    );

    onPause?.();
    // Long safety fallback only (90s) in case iOS drops Dismissed; never unpause early during end-card!
    safetyTimer = setTimeout(() => {
      if (!settled) finish(earned, earned ? null : 'dismissed');
    }, 90_000);

    const res = await AdMob.showRewardVideoAd();
    if (res && (res.amount !== undefined || res.type !== undefined)) {
      earned = true;
    }
  } catch (err) {
    const code = String(err?.code || err?.message || '');
    const wasCancelled = code.includes('REWARDED_AD_CANCELLED') || code.includes('dismissed');
    await finish(earned, earned ? null : (wasCancelled ? 'dismissed' : 'unfilled'), err);
  }
}

export async function showNativeInterstitialAd({ onPause, onResume, onComplete } = {}) {
  if (!state.adMobReady) {
    onComplete?.();
    return;
  }

  const now = Date.now();
  if (now - state.lastInterstitialAt < ADMOB_CONFIG.minInterstitialIntervalMs) {
    onComplete?.();
    return;
  }

  if (!state.interstitialReady || now - state.interstitialLoadedAt >= INTERSTITIAL_MAX_AGE_MS) {
    preloadInterstitial();
    onComplete?.();
    return;
  }

  let settled = false;
  let safetyTimer = null;
  const handles = [];

  const cleanup = async () => {
    if (safetyTimer) {
      clearTimeout(safetyTimer);
      safetyTimer = null;
    }
    for (const h of handles) {
      try {
        await h.remove();
      } catch {}
    }
    handles.length = 0;
  };

  const finish = async () => {
    if (settled) return;
    settled = true;
    state.interstitialReady = false;
    state.lastInterstitialAt = Date.now();
    await cleanup();
    onResume?.();
    onComplete?.();
    setTimeout(() => preloadInterstitial(), 1000);
  };

  try {
    handles.push(
      await AdMob.addListener(InterstitialAdPluginEvents.Dismissed, () => {
        finish();
      })
    );
    handles.push(
      await AdMob.addListener(InterstitialAdPluginEvents.FailedToShow, () => {
        finish();
      })
    );

    onPause?.();
    // showInterstitial() resolves immediately on ad.present() on iOS; wait for Dismissed event (60s safety net)
    safetyTimer = setTimeout(() => {
      if (!settled) finish();
    }, 60_000);
    await AdMob.showInterstitial();
  } catch {
    await finish();
  }
}

export function hapticImpact(style = 'light') {
  if (!Capacitor.isNativePlatform()) return;
  const map = {
    light: ImpactStyle.Light,
    medium: ImpactStyle.Medium,
    heavy: ImpactStyle.Heavy,
  };
  Haptics.impact({ style: map[style] || ImpactStyle.Light }).catch(() => {});
}

export function hapticNotify(type = 'success') {
  if (!Capacitor.isNativePlatform()) return;
  const map = {
    success: NotificationType.Success,
    warning: NotificationType.Warning,
    error: NotificationType.Error,
  };
  Haptics.notification({ type: map[type] || NotificationType.Success }).catch(() => {});
}
