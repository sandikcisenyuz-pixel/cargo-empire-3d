// Native Capacitor bridge for iOS (AdMob + UMP Consent, StatusBar, SplashScreen, Haptics, App Lifecycle).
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
  AdmobConsentStatus,
} from '@capacitor-community/admob';

// =====================================================================
// ADMOB CONFIGURATION (Production iOS AdMob Unit IDs for Cargo Empire 3D)
// =====================================================================
export const ADMOB_CONFIG = {
  useTestAds: true,
  ios: {
    debtRescueAdId: 'ca-app-pub-3940256099942544/1712485313',
    milestoneAdId: 'ca-app-pub-3940256099942544/4411468910',
    rewardedAdId: 'ca-app-pub-3940256099942544/1712485313',
    interstitialAdId: 'ca-app-pub-3940256099942544/4411468910',
  },
  minRestartInterstitialIntervalMs: 90_000,   // Explicit Restart / New Run / Franchise breaks
  minMilestoneInterstitialIntervalMs: 210_000, // Natural mid-session breaks (3.5 min)
  minGapAfterRewardedMs: 75_000,              // Never show interstitial right after a rewarded ad
};

const AD_PACING_STORAGE_KEY = 'cargo_empire_ad_pacing_v1';
const INTERSTITIAL_MAX_AGE_MS = 55 * 60 * 1000; // AdMob interstitials expire after 60m

function loadAdPacing() {
  try {
    const raw = localStorage.getItem(AD_PACING_STORAGE_KEY);
    if (!raw) return { lastInterstitialAt: 0, lastRewardedAt: 0 };
    const parsed = JSON.parse(raw);
    const now = Date.now();
    // Guard against clock jumps into the future
    const lastInterstitialAt = Number(parsed?.lastInterstitialAt) || 0;
    const lastRewardedAt = Number(parsed?.lastRewardedAt) || 0;
    return {
      lastInterstitialAt: lastInterstitialAt > now ? 0 : Math.max(0, lastInterstitialAt),
      lastRewardedAt: lastRewardedAt > now ? 0 : Math.max(0, lastRewardedAt),
    };
  } catch {
    return { lastInterstitialAt: 0, lastRewardedAt: 0 };
  }
}

function saveAdPacing(lastInterstitialAt, lastRewardedAt) {
  try {
    localStorage.setItem(
      AD_PACING_STORAGE_KEY,
      JSON.stringify({
        lastInterstitialAt: Math.max(0, Math.round(lastInterstitialAt || 0)),
        lastRewardedAt: Math.max(0, Math.round(lastRewardedAt || 0)),
      })
    );
  } catch {}
}

const initialPacing = loadAdPacing();

const state = {
  initialized: false,
  adMobInitInFlight: false,
  adMobInitSettled: false,
  adMobReady: false,
  canRequestAds: true,
  privacyOptionsRequired: false,
  showingAd: false,
  rewardedReady: false,
  rewardedLoading: false,
  rewardedRetryAttempt: 0,
  rewardedRetryTimer: null,
  lastRewardedError: null,
  lastInitError: null,
  interstitialReady: false,
  interstitialLoading: false,
  interstitialLoadedAt: 0,
  interstitialRetryAttempt: 0,
  interstitialRetryTimer: null,
  initRetryAttempt: 0,
  initRetryTimer: null,
  lastInterstitialAt: initialPacing.lastInterstitialAt,
  lastRewardedAt: initialPacing.lastRewardedAt,
  lastSentMuted: null,
  npa: false,
  onAdMobReady: null,
  onPrivacyOptionsChange: null,
  initSettledWaiters: [],
  lifecycleHooks: { onBackground: null, onForeground: null },
  hapticSelectionReady: false,
  hapticSelectionWarming: false,
  lastHapticAt: 0,
};

function notifyInitSettled() {
  state.adMobInitSettled = true;
  if (state.initSettledWaiters.length > 0) {
    const waiters = state.initSettledWaiters.splice(0);
    waiters.forEach((resolve) => {
      try {
        resolve(state.adMobReady);
      } catch {}
    });
  }
}

export function waitForAdMobInit(timeoutMs = 2400) {
  if (!Capacitor.isNativePlatform() || state.adMobInitSettled) {
    return Promise.resolve(state.adMobReady);
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = (ready) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(Boolean(ready));
    };
    const timer = setTimeout(() => finish(state.adMobReady), Math.max(200, timeoutMs));
    state.initSettledWaiters.push(finish);
  });
}

export function isNativeIOS() {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios';
}

export function isNativePlatform() {
  return Capacitor.isNativePlatform();
}

export function isRewardedAdReady() {
  return Boolean(state.adMobReady && state.rewardedReady);
}

export function setAppLifecycleHooks({ onBackground, onForeground } = {}) {
  state.lifecycleHooks.onBackground = onBackground || null;
  state.lifecycleHooks.onForeground = onForeground || null;
}

function clearRetryTimer(key) {
  if (state[key]) {
    clearTimeout(state[key]);
    state[key] = null;
  }
}

function scheduleRewardedRetry() {
  clearRetryTimer('rewardedRetryTimer');
  if (!state.adMobReady || state.rewardedReady || state.rewardedLoading) return;
  const delay = Math.min(60_000, 4_000 * Math.pow(2, state.rewardedRetryAttempt));
  state.rewardedRetryAttempt = Math.min(5, state.rewardedRetryAttempt + 1);
  state.rewardedRetryTimer = setTimeout(() => {
    state.rewardedRetryTimer = null;
    preloadRewarded();
  }, delay);
}

function scheduleInterstitialRetry() {
  clearRetryTimer('interstitialRetryTimer');
  if (!state.adMobReady || state.interstitialLoading) return;
  const delay = Math.min(60_000, 5_000 * Math.pow(2, state.interstitialRetryAttempt));
  state.interstitialRetryAttempt = Math.min(5, state.interstitialRetryAttempt + 1);
  state.interstitialRetryTimer = setTimeout(() => {
    state.interstitialRetryTimer = null;
    preloadInterstitial();
  }, delay);
}

function scheduleInitRetry() {
  clearRetryTimer('initRetryTimer');
  if (state.adMobReady || state.adMobInitInFlight || !state.canRequestAds) return;
  const delay = Math.min(60_000, 8_000 * Math.pow(2, state.initRetryAttempt));
  state.initRetryAttempt = Math.min(4, state.initRetryAttempt + 1);
  state.initRetryTimer = setTimeout(() => {
    state.initRetryTimer = null;
    initAdMobAsync(0);
  }, delay);
}

async function preloadRewarded(adId = ADMOB_CONFIG.ios.rewardedAdId) {
  if (!state.adMobReady || !state.canRequestAds || state.rewardedReady || state.rewardedLoading) return;
  clearRetryTimer('rewardedRetryTimer');
  state.rewardedLoading = true;
  try {
    await AdMob.prepareRewardVideoAd({
      adId,
      isTesting: false, // Use explicit iOS demo IDs above. Plugin auto-selection overrides the interstitial ID.
      npa: state.npa,
    });
    state.rewardedUnit = adId;
    state.rewardedReady = true; reportTest("Rewarded");
    state.rewardedRetryAttempt = 0;
    state.lastRewardedError = null;
  } catch (err) {
    reportTest('Rewarded',err);
    state.lastRewardedError = err;
    state.rewardedReady = false;
    scheduleRewardedRetry();
  } finally {
    state.rewardedLoading = false;
  }
}

async function preloadInterstitial(adId = ADMOB_CONFIG.ios.milestoneAdId) {
  if (!state.adMobReady || !state.canRequestAds || state.interstitialLoading) return;
  if (state.interstitialReady && Date.now() - state.interstitialLoadedAt < INTERSTITIAL_MAX_AGE_MS) return;
  clearRetryTimer('interstitialRetryTimer');
  state.interstitialLoading = true;
  state.interstitialReady = false;
  try {
    await AdMob.prepareInterstitial({
      adId,
      isTesting: false, // Use explicit iOS demo IDs above. Plugin auto-selection overrides the interstitial ID.
      npa: state.npa,
    });
    state.interstitialUnit = adId;
    state.interstitialReady = true; reportTest("Interstitial");
    state.interstitialLoadedAt = Date.now();
    state.interstitialRetryAttempt = 0;
  } catch (err) {
    reportTest('Interstitial',err);
    state.interstitialReady = false;
    scheduleInterstitialRetry();
  } finally {
    state.interstitialLoading = false;
  }
}

function setPrivacyOptionsRequired(req) {
  const next = Boolean(req);
  if (state.privacyOptionsRequired === next) return;
  state.privacyOptionsRequired = next;
  state.onPrivacyOptionsChange?.(next);
}

async function runConsentFlow() {
  try {
    let consentInfo = await Promise.race([
      AdMob.requestConsentInfo({ tagForUnderAgeOfConsent: false }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('UMP timeout')), 6000)),
    ]);

    if (
      consentInfo?.isConsentFormAvailable &&
      consentInfo?.status === AdmobConsentStatus.REQUIRED
    ) {
      consentInfo = await AdMob.showConsentForm();
    }

    const privacyReq = consentInfo?.privacyOptionsRequirementStatus === 'REQUIRED';
    setPrivacyOptionsRequired(privacyReq);

    if (typeof consentInfo?.canRequestAds === 'boolean') {
      state.canRequestAds = consentInfo.canRequestAds;
    } else {
      state.canRequestAds = true;
    }
  } catch (err) {
    // Graceful fallback if offline or no UMP message configured yet in AdMob console
    console.warn('[AdMob] UMP consent check skipped/failed:', err);
    state.canRequestAds = true;
  }
}

async function runATTFlow() {
  if (Capacitor.getPlatform() !== 'ios') return;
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

async function startAdMobSDK() {
  if (state.adMobReady || !state.canRequestAds) return;
  await AdMob.initialize({
    initializeForTesting: ADMOB_CONFIG.useTestAds,
  });
  state.adMobReady = true;
  state.initRetryAttempt = 0;
  clearRetryTimer('initRetryTimer');
  if (state.lastSentMuted !== null) {
    AdMob.setApplicationMuted({ muted: Boolean(state.lastSentMuted) }).catch(() => {});
  }
  state.onAdMobReady?.(true);

  // Preload both formats in the background so first tap is snappy
  preloadRewarded();
  preloadInterstitial();
}

async function initAdMobAsync(initialDelayMs = 900) {
  if (state.adMobInitInFlight || state.adMobReady || !Capacitor.isNativePlatform()) return;
  state.adMobInitInFlight = true;
  try {
    // Wait until app is active and splash transition has settled so iOS 15+ never drops UMP/ATT prompts
    if (initialDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, initialDelayMs));
    }

    // 1. Google UMP (GDPR / EEA / UK) consent flow first
    await runConsentFlow();

    // 2. Apple App Tracking Transparency (ATT) prompt on iOS
    await runATTFlow();

    // 3. Only initialize Google Mobile Ads SDK if UMP permits requesting ads
    if (!state.canRequestAds) { reportTest("Consent","Ads not permitted");
      state.adMobReady = false;
      state.onAdMobReady?.(false);
      notifyInitSettled();
      return;
    }

    await startAdMobSDK();
    notifyInitSettled();
  } catch (err) {
    console.warn('[AdMob] Init failed (will retry when online/foreground):', err);
    state.lastInitError = err; reportTest("Init",err);
    state.adMobReady = false;
    state.onAdMobReady?.(false);
    notifyInitSettled();
    scheduleInitRetry();
  } finally {
    state.adMobInitInFlight = false;
  }
}

export async function showAdPrivacyOptions() {
  if (!Capacitor.isNativePlatform()) return false;
  try {
    await AdMob.showPrivacyOptionsForm();
    const consentInfo = await AdMob.requestConsentInfo({ tagForUnderAgeOfConsent: false }).catch(() => null);
    if (consentInfo) {
      setPrivacyOptionsRequired(consentInfo.privacyOptionsRequirementStatus === 'REQUIRED');
      if (typeof consentInfo.canRequestAds === 'boolean') {
        state.canRequestAds = consentInfo.canRequestAds;
      }
    }
    if (state.canRequestAds && !state.adMobReady) {
      await startAdMobSDK();
    } else if (!state.canRequestAds) {
      state.adMobReady = false;
      state.rewardedReady = false;
      state.interstitialReady = false;
      state.onAdMobReady?.(false);
    } else if (state.adMobReady) {
      // Refresh cached ads with updated consent signals
      state.rewardedReady = false;
      state.interstitialReady = false;
      preloadRewarded();
      preloadInterstitial();
    }
    return true;
  } catch (err) {
    console.warn('[AdMob] Privacy options form failed:', err);
    return false;
  }
}

function handleConnectivityOrResume() {
  if (!Capacitor.isNativePlatform()) return;
  if (!state.adMobReady && !state.adMobInitInFlight && state.canRequestAds) {
    state.initRetryAttempt = 0;
    initAdMobAsync(0);
    return;
  }
  if (state.adMobReady && state.canRequestAds) {
    if (!state.rewardedReady) {
      state.rewardedRetryAttempt = 0;
      preloadRewarded();
    }
    if (
      !state.interstitialReady ||
      Date.now() - state.interstitialLoadedAt >= INTERSTITIAL_MAX_AGE_MS
    ) {
      state.interstitialRetryAttempt = 0;
      preloadInterstitial();
    }
  }
}

export async function initNativeBridge({ onAdMobReady, onPrivacyOptionsChange } = {}) {
  if (onAdMobReady) state.onAdMobReady = onAdMobReady;
  if (onPrivacyOptionsChange) state.onPrivacyOptionsChange = onPrivacyOptionsChange;
  if (state.initialized) {
    return {
      adMobReady: state.adMobReady,
      privacyOptionsRequired: state.privacyOptionsRequired,
    };
  }
  state.initialized = true;

  if (!Capacitor.isNativePlatform()) {
    notifyInitSettled();
    return { adMobReady: false, privacyOptionsRequired: false };
  }

  // 1. Fullscreen landscape status bar
  try {
    await StatusBar.hide();
  } catch {}

  // 2. App foreground/background lifecycle (reliable save, audio suspend & ad recovery on iOS)
  try {
    await App.addListener('appStateChange', ({ isActive }) => {
      if (isActive) {
        StatusBar.hide().catch(() => {});
        prepareHapticSelection();
        state.lifecycleHooks.onForeground?.();
        handleConnectivityOrResume();
      } else {
        releaseHapticSelection();
        state.lifecycleHooks.onBackground?.();
      }
    });
  } catch {}

  // 3. Re-initialize / preload automatically when device regains connectivity
  try {
    window.addEventListener('online', () => {
      handleConnectivityOrResume();
    });
  } catch {}

  // Pre-warm iOS UISelectionFeedbackGenerator so ultra-light micro-ticks fire immediately
  prepareHapticSelection();

  // 4. Kick off UMP + ATT + AdMob initialization asynchronously after first frame (never stalls splash/loading!)
  initAdMobAsync(900);

  return {
    adMobReady: state.adMobReady,
    privacyOptionsRequired: state.privacyOptionsRequired,
  };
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

export async function showNativeRewardedAd({
  placement = 'reward',
  onLoadingStart,
  onLoadingEnd,
  onPause,
  onResume,
  onReward,
  onError,
  onComplete,
} = {}) {
  if (state.showingAd) {
    onError?.('busy', null);
    onComplete?.();
    return;
  }

  if (!state.adMobReady) {
    if (!state.adMobInitInFlight && state.canRequestAds) {
      onLoadingStart?.();
      await initAdMobAsync(0);
      onLoadingEnd?.();
    }
    if (!state.adMobReady) {
      onError?.('adsDisabled', state.lastInitError || { message: 'adMobReady=false, canRequestAds=' + state.canRequestAds });
      onComplete?.();
      return;
    }
  }

  // The native SDK caches one ad per format. Never show an ad for another placement.
  const unit = placement === 'debtRescue' ? ADMOB_CONFIG.ios.debtRescueAdId : ADMOB_CONFIG.ios.rewardedAdId;
  if (state.rewardedUnit !== unit) state.rewardedReady = false;
  if (!state.rewardedReady) {
    onLoadingStart?.();
    try {
      await Promise.race([
        preloadRewarded(unit),
        new Promise((resolve) => setTimeout(resolve, 7500)),
      ]);
    } finally {
      onLoadingEnd?.();
    }
  }
  if (!state.rewardedReady || state.rewardedUnit !== unit || !state.canRequestAds || state.showingAd) {
    onError?.('unfilled', state.lastRewardedError || { message: 'preloadRewarded timed out or returned no error' });
    onComplete?.();
    return;
  }

  state.showingAd = true;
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
    state.showingAd = false;
    state.rewardedReady = false;
    if (didEarn) {
      state.lastRewardedAt = Date.now();
      saveAdPacing(state.lastInterstitialAt, state.lastRewardedAt);
    }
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
      await AdMob.addListener(RewardAdPluginEvents.FailedToShow, (err) => { reportTest("Rewarded",err || "Show failed");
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

export async function showNativeInterstitialAd({
  placement = 'restart',
  onPause,
  onResume,
  onComplete,
} = {}) {
  if (!state.adMobReady || !state.canRequestAds || state.showingAd) {
    onComplete?.();
    return;
  }

  const now = Date.now();
  const minInterval =
    placement === 'milestone'
      ? ADMOB_CONFIG.minMilestoneInterstitialIntervalMs
      : ADMOB_CONFIG.minRestartInterstitialIntervalMs;

  if (now - state.lastInterstitialAt < minInterval) {
    onComplete?.();
    return;
  }

  // Respect players who just voluntarily watched a rewarded ad!
  if (now - state.lastRewardedAt < ADMOB_CONFIG.minGapAfterRewardedMs) {
    onComplete?.();
    return;
  }

  const unit = placement === 'milestone' ? ADMOB_CONFIG.ios.milestoneAdId : ADMOB_CONFIG.ios.interstitialAdId;
  if (state.interstitialUnit !== unit) {
    state.interstitialReady = false;
    // Only wait on explicit restarts. Never interrupt gameplay with a delayed milestone.
    if (placement !== 'milestone') {
      state.showingAd = true;
      try {
        await Promise.race([preloadInterstitial(unit), new Promise(resolve => setTimeout(resolve, 1500))]);
      } finally {
        state.showingAd = false;
      }
      if (!state.interstitialReady || state.interstitialUnit !== unit || !state.canRequestAds) {
        onComplete?.();
        return;
      }
    }
  }
  if (!state.interstitialReady || now - state.interstitialLoadedAt >= INTERSTITIAL_MAX_AGE_MS) {
    preloadInterstitial(unit);
    onComplete?.();
    return;
  }

  state.showingAd = true;
  let didShow = false;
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

  const finish = async (wasDisplayed = false) => {
    if (settled) return;
    settled = true;
    state.showingAd = false;
    state.interstitialReady = false;
    if (wasDisplayed || didShow) {
      state.lastInterstitialAt = Date.now();
      saveAdPacing(state.lastInterstitialAt, state.lastRewardedAt);
    }
    await cleanup();
    onResume?.();
    onComplete?.();
    setTimeout(() => preloadInterstitial(), 1000);
  };

  try {
    handles.push(
      await AdMob.addListener(InterstitialAdPluginEvents.Showed, () => {
        didShow = true;
      })
    );
    handles.push(
      await AdMob.addListener(InterstitialAdPluginEvents.Dismissed, () => {
        finish(true);
      })
    );
    handles.push(
      await AdMob.addListener(InterstitialAdPluginEvents.FailedToShow, (err) => { reportTest("Interstitial",err || "Show failed");
        finish(false);
      })
    );

    onPause?.();
    // showInterstitial() resolves immediately on ad.present() on iOS; wait for Dismissed event (60s safety net)
    safetyTimer = setTimeout(() => {
      if (!settled) finish(didShow);
    }, 60_000);
    await AdMob.showInterstitial();
    didShow = true;
  } catch {
    await finish(false);
  }
}

function prepareHapticSelection() {
  if (!Capacitor.isNativePlatform() || state.hapticSelectionReady || state.hapticSelectionWarming) return;
  state.hapticSelectionWarming = true;
  Haptics.selectionStart()
    .then(() => {
      state.hapticSelectionReady = true;
    })
    .catch(() => {
      state.hapticSelectionReady = false;
    })
    .finally(() => {
      state.hapticSelectionWarming = false;
    });
}

function releaseHapticSelection() {
  if (!Capacitor.isNativePlatform() || !state.hapticSelectionReady) return;
  state.hapticSelectionReady = false;
  Haptics.selectionEnd().catch(() => {});
}

export function hapticSelection() {
  if (!Capacitor.isNativePlatform()) return;
  const now = performance.now();
  if (now - state.lastHapticAt < 40) return;
  state.lastHapticAt = now;
  if (!state.hapticSelectionReady) {
    // On iOS, UISelectionFeedbackGenerator requires selectionStart() before selectionChanged().
    Haptics.selectionStart()
      .then(() => {
        state.hapticSelectionReady = true;
        return Haptics.selectionChanged();
      })
      .catch(() => {});
    return;
  }
  Haptics.selectionChanged().catch(() => {});
}

export function hapticImpact(style = 'light') {
  if (!Capacitor.isNativePlatform()) return;
  const now = performance.now();
  if (now - state.lastHapticAt < 45) return;
  state.lastHapticAt = now;
  const map = {
    light: ImpactStyle.Light,
    medium: ImpactStyle.Medium,
    heavy: ImpactStyle.Heavy,
  };
  Haptics.impact({ style: map[style] || ImpactStyle.Light }).catch(() => {});
}

export function hapticNotify(type = 'success') {
  if (!Capacitor.isNativePlatform()) return;
  const now = performance.now();
  if (now - state.lastHapticAt < 65) return;
  state.lastHapticAt = now;
  const map = {
    success: NotificationType.Success,
    warning: NotificationType.Warning,
    error: NotificationType.Error,
  };
  Haptics.notification({ type: map[type] || NotificationType.Success }).catch(() => {});
}

export function hapticVibrate(duration = 18) {
  if (!Capacitor.isNativePlatform()) return;
  const now = performance.now();
  if (now - state.lastHapticAt < 80) return;
  state.lastHapticAt = now;
  const clamped = Math.max(8, Math.min(80, Math.round(Number(duration) || 18)));
  Haptics.vibrate({ duration: clamped }).catch(() => {});
}

const testStatus = {Rewarded:'waiting',Interstitial:'waiting'};
function reportTest(k,err) {
  testStatus[k]=err ? String(err.code??'')+' '+String(err.message||err).slice(0,150) : 'ready';
  let el=document.getElementById('ad-test-status');
  if(!el){
    el=document.createElement('button');
    el.id='ad-test-status';
    el.style.cssText='position:fixed;bottom:6%;left:25%;max-width:50%;z-index:2147483647;background:#101931ee;color:white;font:11px system-ui;border:1px solid #ffc444;border-radius:8px;padding:5px;white-space:pre-wrap';
    el.onclick=()=>{el.dataset.small=el.dataset.small?'':'1';renderTest(el)};
    document.body.append(el);
  }
  renderTest(el);
}
function renderTest(el){
  el.textContent='TEST ADS'+(el.dataset.small?'':' | '+Object.entries(testStatus).map(([k,v])=>k+' '+v).join(' | '));
}
