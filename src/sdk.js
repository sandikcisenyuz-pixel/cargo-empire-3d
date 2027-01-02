// Unified Platform SDK wrapper:
// - On iOS/Android Capacitor native builds: uses AdMob + Capacitor native plugins (StatusBar, Haptics, App, SplashScreen).
// - On CrazyGames web builds: uses CrazyGames SDK v3 with Basic Launch ad toggle & Cloud Save.
// - On local web dev: safe localhost fallback.
const IS_CAPACITOR_NATIVE = Boolean(window.Capacitor?.isNativePlatform?.());

// Basic Launch mode (web only): hides [AD] buttons on CrazyGames Basic Launch.
// Native Capacitor iOS uses AdMob and controls adsAvailable dynamically after AdMob.initialize().
const BASIC_LAUNCH_HIDE_ADS =
  !IS_CAPACITOR_NATIVE && true && !new URLSearchParams(location.search).has('full');

const muteListeners = new Set();
const adsAvailabilityListeners = new Set();
const privacyOptionsListeners = new Set();

let nativeBridge = null;

export const CrazySDK = {
  initialized: false,
  isNative: IS_CAPACITOR_NATIVE,
  environment: IS_CAPACITOR_NATIVE ? 'capacitor' : 'local', // 'capacitor' | 'crazygames' | 'local' | 'disabled'
  platformMuted: false,
  hasAdblock: false,
  adsAvailable: IS_CAPACITOR_NATIVE ? false : !BASIC_LAUNCH_HIDE_ADS,
  privacyOptionsRequired: false,
  _loadingStarted: false,
  _loadingStopped: false,
  _gameplayActive: false,
  _lastHappytime: 0,
  _dataModuleAvailable: !IS_CAPACITOR_NATIVE,
  hapticsEnabled: true,
  _adHooks: { onPause: null, onResume: null },
  _appHooks: { onBackground: null, onForeground: null },

  setAdLifecycleHooks({ onPause, onResume }) {
    this._adHooks.onPause = onPause || null;
    this._adHooks.onResume = onResume || null;
  },

  setAppLifecycleHooks({ onBackground, onForeground }) {
    this._appHooks.onBackground = onBackground || null;
    this._appHooks.onForeground = onForeground || null;
    if (nativeBridge) {
      nativeBridge.setAppLifecycleHooks(this._appHooks);
    }
  },

  setHapticsEnabled(enabled) {
    this.hapticsEnabled = Boolean(enabled);
  },

  hapticSelection() {
    if (!this.hapticsEnabled) return;
    if (IS_CAPACITOR_NATIVE) {
      nativeBridge?.hapticSelection?.();
      return;
    }
    try {
      if (navigator?.userActivation?.hasBeenActive !== false) navigator?.vibrate?.(6);
    } catch {}
  },

  hapticImpact(style = 'light') {
    if (!this.hapticsEnabled) return;
    if (IS_CAPACITOR_NATIVE) {
      nativeBridge?.hapticImpact?.(style);
      return;
    }
    try {
      if (navigator?.userActivation?.hasBeenActive !== false) {
        const ms = style === 'heavy' ? 18 : style === 'medium' ? 12 : 8;
        navigator?.vibrate?.(ms);
      }
    } catch {}
  },

  hapticNotify(type = 'success') {
    if (!this.hapticsEnabled) return;
    if (IS_CAPACITOR_NATIVE) {
      nativeBridge?.hapticNotify?.(type);
      return;
    }
    try {
      if (navigator?.userActivation?.hasBeenActive !== false) {
        if (type === 'error') navigator?.vibrate?.([14, 35, 18]);
        else if (type === 'warning') navigator?.vibrate?.([10, 30, 10]);
        else navigator?.vibrate?.([8, 25, 12]);
      }
    } catch {}
  },

  hapticVibrate(duration = 18) {
    if (!this.hapticsEnabled) return;
    if (IS_CAPACITOR_NATIVE) {
      nativeBridge?.hapticVibrate?.(duration);
      return;
    }
    try {
      if (navigator?.userActivation?.hasBeenActive !== false) {
        navigator?.vibrate?.(Math.max(6, Math.min(60, Math.round(Number(duration) || 18))));
      }
    } catch {}
  },

  syncAdAudioMuted(muted) {
    nativeBridge?.setNativeAdMuted?.(muted);
  },

  onPlatformMuteChange(fn) {
    muteListeners.add(fn);
    fn(this.platformMuted);
    return () => muteListeners.delete(fn);
  },

  adDiagnosticLabel() {
    const d = nativeBridge?.getAdDiagnostics?.();
    if (!d) return this.initialized ? 'BRIDGE' : 'START';
    if (d.consent === 'pending' && /^UMP (INFO|FORM) -?[0-9]+$/.test(d.initError)) return d.initError;
    if (d.consent === 'pending') return d.initError === 'UMP timeout' ? 'UMP TIMEOUT' : d.initError ? 'UMP ERROR' : 'UMP WAIT';
    if (d.consent === 'blocked') return 'UMP BLOCKED';
    if (!d.ready) return d.initError ? 'SDK ERROR' : 'ATT / SDK';
    return 'R ' + (d.rewarded.status || '-') + ' ' + (d.rewarded.code ?? '') + ' / I ' + (d.interstitial.status || '-');
  },

  adStartupStatus() {
    if (!this.isNative) return 'web';
    if (this.adsAvailable) return 'ready';
    const info = nativeBridge?.getAdDiagnostics?.();
    if (!info) return this.initialized ? 'bridge' : 'starting';
    if (info.consent === 'blocked') return 'blocked';
    if (info.initializing) return 'starting';
    return info.consent === 'pending' ? 'consentRetry' : 'sdkRetry';
  },

  onAdsAvailabilityChange(fn) {
    adsAvailabilityListeners.add(fn);
    fn(this.adsAvailable);
    return () => adsAvailabilityListeners.delete(fn);
  },

  onPrivacyOptionsChange(fn) {
    privacyOptionsListeners.add(fn);
    fn(this.privacyOptionsRequired);
    return () => privacyOptionsListeners.delete(fn);
  },

  _setPrivacyOptionsRequired(req) {
    const next = Boolean(req);
    if (this.privacyOptionsRequired === next) return;
    this.privacyOptionsRequired = next;
    privacyOptionsListeners.forEach((fn) => {
      try { fn(next); } catch {}
    });
  },

  async showPrivacyOptions() {
    if (!IS_CAPACITOR_NATIVE || !nativeBridge?.showAdPrivacyOptions) return false;
    return await nativeBridge.showAdPrivacyOptions();
  },

  async waitForAdsReady(timeoutMs = 2400) {
    if (!IS_CAPACITOR_NATIVE || !nativeBridge?.waitForAdMobInit) {
      return this.adsAvailable;
    }
    return await nativeBridge.waitForAdMobInit(timeoutMs);
  },

  _setPlatformMuted(muted) {
    const next = Boolean(muted);
    if (this.platformMuted === next) return;
    this.platformMuted = next;
    muteListeners.forEach((fn) => {
      try { fn(next); } catch {}
    });
  },

  _setAdsAvailable(avail) {
    const next = Boolean(avail);
    if (this.adsAvailable === next) return;
    this.adsAvailable = next;
    adsAvailabilityListeners.forEach((fn) => {
      try { fn(next); } catch {}
    });
  },

  async init() {
    if (this.initialized) return;

    // 1. Native Capacitor (iOS / Android) path
    if (IS_CAPACITOR_NATIVE) {
      try {
        nativeBridge = await import('./capacitor-bridge.js');
        nativeBridge.setAppLifecycleHooks(this._appHooks);
        const res = await Promise.race([
          nativeBridge.initNativeBridge({
            onAdMobReady: (ready) => this._setAdsAvailable(Boolean(ready)),
            onPrivacyOptionsChange: (req) => this._setPrivacyOptionsRequired(Boolean(req)),
          }),
          new Promise((resolve) => setTimeout(() => resolve({ adMobReady: false, privacyOptionsRequired: false }), 2500)),
        ]);
        this.initialized = true;
        this.environment = 'capacitor';
        if (res?.adMobReady) this._setAdsAvailable(true);
        if (res?.privacyOptionsRequired) this._setPrivacyOptionsRequired(true);
      } catch (err) {
        console.warn('[SDK] Capacitor bridge init failed:', err);
        this.initialized = true;
        this.environment = 'capacitor';
        this._setAdsAvailable(false);
      }
      return;
    }

    // 2. Web / CrazyGames SDK v3 path
    if (window.CrazyGames && window.CrazyGames.SDK) {
      try {
        await Promise.race([
          window.CrazyGames.SDK.init(),
          new Promise((_, reject) => setTimeout(() => reject(new Error('SDK init timeout')), 5000)),
        ]);
        this.initialized = true;
        try {
          this.environment = window.CrazyGames.SDK.environment || 'crazygames';
        } catch {
          this.environment = 'crazygames';
        }

        if (this._loadingStarted && !this._loadingStopped && this.environment !== 'disabled') {
          try { window.CrazyGames.SDK.game.loadingStart(); } catch {}
        }

        try {
          const settings = window.CrazyGames.SDK.game?.settings;
          if (settings && typeof settings.muteAudio === 'boolean') {
            this._setPlatformMuted(settings.muteAudio);
          }
          window.CrazyGames.SDK.game?.addSettingsChangeListener?.((newSettings) => {
            if (newSettings && typeof newSettings.muteAudio === 'boolean') {
              this._setPlatformMuted(newSettings.muteAudio);
            }
          });
        } catch {}

        try {
          if (window.CrazyGames.SDK.ad?.hasAdblock) {
            window.CrazyGames.SDK.ad.hasAdblock()
              .then((detected) => { this.hasAdblock = Boolean(detected); })
              .catch(() => {});
          }
        } catch {}
      } catch {
        this.initialized = false;
        this.environment = 'local';
      }
    }
  },

  loadingStart() {
    if (this._loadingStarted) return;
    this._loadingStarted = true;
    if (!IS_CAPACITOR_NATIVE && this.initialized && this.environment !== 'disabled') {
      try { window.CrazyGames.SDK.game.loadingStart(); } catch {}
    }
  },

  loadingStop() {
    if (this._loadingStopped) return;
    this._loadingStopped = true;
    if (IS_CAPACITOR_NATIVE) {
      nativeBridge?.hideSplashScreen?.();
      return;
    }
    if (this.initialized && this.environment !== 'disabled') {
      try { window.CrazyGames.SDK.game.loadingStop(); } catch {}
    }
  },

  gameplayStart() {
    if (this._gameplayActive) return;
    this._gameplayActive = true;
    if (!IS_CAPACITOR_NATIVE && this.initialized && this.environment !== 'disabled') {
      try { window.CrazyGames.SDK.game.gameplayStart(); } catch {}
    }
  },

  gameplayStop() {
    if (!this._gameplayActive) return;
    this._gameplayActive = false;
    if (!IS_CAPACITOR_NATIVE && this.initialized && this.environment !== 'disabled') {
      try { window.CrazyGames.SDK.game.gameplayStop(); } catch {}
    }
  },

  happytime() {
    const now = Date.now();
    if (now - this._lastHappytime < 20000) return;
    this._lastHappytime = now;
    if (IS_CAPACITOR_NATIVE) {
      if (this.hapticsEnabled) nativeBridge?.hapticNotify?.('success');
      return;
    }
    if (this.initialized && this.environment !== 'disabled') {
      try { window.CrazyGames.SDK.game.happytime(); } catch {}
    }
  },

  _requestAd(type, { placement = 'restart', onLoadingStart, onLoadingEnd, onReward, onError, onComplete } = {}) {
    if (!this.adsAvailable) {
      onError?.('adsDisabled', null);
      onComplete?.();
      return;
    }

    // Native Capacitor AdMob path
    if (IS_CAPACITOR_NATIVE) {
      if (!nativeBridge) {
        onError?.('adsDisabled', null);
        onComplete?.();
        return;
      }
      if (type === 'midgame') {
        nativeBridge.showNativeInterstitialAd({
          placement,
          onPause: () => {
            this._adHooks.onPause?.();
            this.gameplayStop();
          },
          onResume: () => {
            this._adHooks.onResume?.();
          },
          onComplete,
        });
      } else {
        nativeBridge.showNativeRewardedAd({
          placement,
          onLoadingStart,
          onLoadingEnd,
          onPause: () => {
            this._adHooks.onPause?.();
            this.gameplayStop();
          },
          onResume: () => {
            this._adHooks.onResume?.();
          },
          onReward,
          onError,
          onComplete,
        });
      }
      return;
    }

    // CrazyGames SDK v3 path
    const canUseSdk = this.initialized && this.environment !== 'disabled' && window.CrazyGames?.SDK?.ad;
    if (canUseSdk) {
      let settled = false;
      const finish = (cb) => {
        if (settled) return;
        settled = true;
        this._adHooks.onResume?.();
        cb?.();
        onComplete?.();
      };

      this._adHooks.onPause?.();
      this.gameplayStop();

      try {
        window.CrazyGames.SDK.ad.requestAd(type, {
          adStarted: () => {
            this._adHooks.onPause?.();
          },
          adFinished: () => {
            finish(() => onReward?.());
          },
          adError: (err) => {
            const code = typeof err === 'string' ? err : (err?.code || err?.message || 'other');
            if (code === 'adsDisabled') {
              this._setAdsAvailable(false);
            }
            const reason = code === 'adblock' || this.hasAdblock
              ? 'adblock'
              : code === 'adsDisabled'
                ? 'adsDisabled'
                : code === 'unfilled'
                  ? 'unfilled'
                  : 'other';
            finish(() => onError?.(reason, err));
          },
        });
      } catch (err) {
        finish(() => onError?.('other', err));
      }
      return;
    }

    // Local web dev fallback (never used on native Capacitor!)
    const isLocalHost =
      !IS_CAPACITOR_NATIVE &&
      (location.hostname === 'localhost' || location.hostname === '127.0.0.1' || location.protocol === 'file:');
    if (type === 'midgame') {
      onComplete?.();
      return;
    }
    if (isLocalHost) {
      this._adHooks.onPause?.();
      setTimeout(() => {
        this._adHooks.onResume?.();
        onReward?.();
        onComplete?.();
      }, 250);
    } else {
      this._setAdsAvailable(false);
      onError?.('adsDisabled', null);
      onComplete?.();
    }
  },

  requestRewardedAd(onReward, onError, opts = {}) {
    this._requestAd('rewarded', { ...opts, onReward, onError });
  },

  requestMidgameAd(onComplete, opts = {}) {
    this._requestAd('midgame', { ...opts, onComplete });
  },

  // Unified storage: uses localStorage on iOS/Capacitor & web, plus CrazyGames Cloud Save when on CrazyGames.
  storage: {
    getItem(key) {
      if (!IS_CAPACITOR_NATIVE && CrazySDK.initialized && CrazySDK.environment !== 'disabled' && CrazySDK._dataModuleAvailable && window.CrazyGames?.SDK?.data) {
        try {
          const val = window.CrazyGames.SDK.data.getItem(key);
          if (val !== null && val !== undefined) return val;
        } catch (err) {
          const code = typeof err === 'string' ? err : err?.code;
          if (code === 'dataModuleDisabled') CrazySDK._dataModuleAvailable = false;
        }
      }
      try {
        return localStorage.getItem(key);
      } catch {
        return null;
      }
    },

    setItem(key, value) {
      const str = String(value);
      try {
        localStorage.setItem(key, str);
      } catch {}
      if (!IS_CAPACITOR_NATIVE && CrazySDK.initialized && CrazySDK.environment !== 'disabled' && CrazySDK._dataModuleAvailable && window.CrazyGames?.SDK?.data) {
        try {
          window.CrazyGames.SDK.data.setItem(key, str);
        } catch (err) {
          const code = typeof err === 'string' ? err : err?.code;
          if (code === 'dataModuleDisabled') CrazySDK._dataModuleAvailable = false;
        }
      }
    },

    removeItem(key) {
      try {
        localStorage.removeItem(key);
      } catch {}
      if (!IS_CAPACITOR_NATIVE && CrazySDK.initialized && CrazySDK.environment !== 'disabled' && CrazySDK._dataModuleAvailable && window.CrazyGames?.SDK?.data) {
        try {
          window.CrazyGames.SDK.data.removeItem(key);
        } catch (err) {
          const code = typeof err === 'string' ? err : err?.code;
          if (code === 'dataModuleDisabled') CrazySDK._dataModuleAvailable = false;
        }
      }
    },
  },
};
