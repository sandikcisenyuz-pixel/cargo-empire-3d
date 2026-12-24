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
// ADMOB CONFIGURATION (Official Google iOS Test Unit IDs by default)
// Replace with your production AdMob iOS Unit IDs and set useTestAds: false
// before releasing to the App Store! Also update GADApplicationIdentifier in
// ios/App/App/Info.plist with your real AdMob App ID.
// =====================================================================
export const ADMOB_CONFIG = {
  useTestAds: true,
  ios: {
    rewardedAdId: 'ca-app-pub-3940256099942544/1712485313',
    interstitialAdId: 'ca-app-pub-3940256099942544/4411468910',
  },
  minInterstitialIntervalMs: 90_000,
};

const state = {
  initialized: false,
  adMobReady: false,
  rewardedReady: false,
  rewardedLoading: false,
  interstitialReady: false,
  interstitialLoading: false,
  lastInterstitialAt: 0,
  npa: false,
  lifecycleHooks: { onBackground: null, onForeground: null },
};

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
  if (!state.adMobReady || state.interstitialReady || state.interstitialLoading) return;
  state.interstitialLoading = true;
  try {
    await AdMob.prepareInterstitial({
      adId: ADMOB_CONFIG.ios.interstitialAdId,
      isTesting: ADMOB_CONFIG.useTestAds,
      npa: state.npa,
    });
    state.interstitialReady = true;
  } catch (err) {
    console.warn('[AdMob] Interstitial preload failed:', err);
    state.interstitialReady = false;
  } finally {
    state.interstitialLoading = false;
  }
}

export async function initNativeBridge() {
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
      } else {
        state.lifecycleHooks.onBackground?.();
      }
    });
  } catch {}

  // 3. App Tracking Transparency (iOS 14+) + AdMob initialization
  try {
    if (Capacitor.getPlatform() === 'ios') {
      try {
        const status = await AdMob.trackingAuthorizationStatus();
        if (status?.status === 'notDetermined') {
          await AdMob.requestTrackingAuthorization();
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

    // Preload both formats in the background so first tap is snappy
    preloadRewarded();
    preloadInterstitial();
  } catch (err) {
    console.warn('[AdMob] Init failed:', err);
    state.adMobReady = false;
  }

  return { adMobReady: state.adMobReady };
}

export async function hideSplashScreen() {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await SplashScreen.hide();
  } catch {}
}

export async function setNativeAdMuted(muted) {
  if (!state.adMobReady) return;
  try {
    await AdMob.setApplicationMuted({ muted: Boolean(muted) });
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
  const handles = [];

  const cleanup = async () => {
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
    await AdMob.showRewardVideoAd();
    // Note: on iOS, showRewardVideoAd resolves when reward is granted, while
    // Dismissed fires once the fullscreen ad overlay closes. Add a safety fallback
    // in case Dismissed does not fire.
    setTimeout(() => {
      if (!settled) finish(earned, earned ? null : 'dismissed');
    }, 1500);
  } catch (err) {
    await finish(false, 'unfilled', err);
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

  if (!state.interstitialReady) {
    preloadInterstitial();
    onComplete?.();
    return;
  }

  let settled = false;
  const handles = [];

  const cleanup = async () => {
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
    await AdMob.showInterstitial();
    setTimeout(() => {
      if (!settled) finish();
    }, 1500);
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
