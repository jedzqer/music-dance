/**
 * Visualizer SDK Host bridge and runtime manager.
 * The SDK contract is additive-only within major version 2.
 */

export const MUSIC_DANCE_SDK_VERSION = '2.1.0';
export const MUSIC_DANCE_API_VERSION = 2;
export const MUSIC_DANCE_FRAME_SCHEMA = 1;

/** 预设自定义播放栏必须实现（申报）的核心控件 */
export const REQUIRED_PLAYER_CONTROLS = ['playPause', 'prev', 'next', 'seek', 'settings'];

/** 控件键名 → 中文名（用于缺失提示与兜底栏） */
export const PLAYER_CONTROL_LABELS = {
    playPause: '播放/暂停',
    prev: '上一曲',
    next: '下一曲',
    seek: '进度条',
    settings: '设置',
    volume: '音量',
    mode: '播放模式',
    playlist: '播放列表'
};

const KNOWN_PLAYER_CONTROLS = Object.keys(PLAYER_CONTROL_LABELS);

/** iframe 内视为“用户活动”的事件，用于重置兜底栏自动隐藏计时器 */
const PRESET_ACTIVITY_EVENTS = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart'];

export class VisualizerManager {
    constructor(options = {}) {
        this.container = options.container;
        this.onNativeUIChange = options.onNativeUIChange || (() => {});
        this.onControlsAction = options.onControlsAction || (() => {});
        this.onNativeUIError = options.onNativeUIError || (() => {});
        this.onUserActivity = options.onUserActivity || (() => {});

        this.iframe = null;
        this.currentVizId = 'radial';
        this.customVisualizers = []; // list of registered templates
        this.frameCallbacks = new Set();
        this.trackChangeCallbacks = new Set();
        this.lyricsCallbacks = new Set();
        this.stateCallbacks = new Set();
        
        this.currentTrack = null;
        this.currentLyrics = null;
        this.currentState = null;
        this._loadToken = null;
        this.visualizerNativeUI = null;
        this._loadingVisualizer = false;
        /** 预设通过 PlayerBar.build() 申报的已实现控件键集合 */
        this.declaredControls = new Set();
        this._lastMissingReport = '';

        this.nativeUIState = {
            controls: true,
            lyrics: true,
            progressBar: true,
            coverArt: true,
            missingControls: []
        };

        this._setupHostListener();
    }

    _setupHostListener() {
        window.addEventListener('message', (event) => {
            if (!event.data || event.data.type !== 'MUSIC_DANCE_BRIDGE') return;
            if (!this.iframe || event.source !== this.iframe.contentWindow) return;
            const { action, payload } = event.data;

            switch (action) {
                case 'SET_NATIVE_UI':
                    this.setNativeUI(payload && typeof payload === 'object' ? payload : {});
                    break;
                case 'CONTROLS_ACTION':
                    if (payload && typeof payload.method === 'string' && Array.isArray(payload.args)) {
                        this.onControlsAction(payload.method, payload.args);
                    }
                    break;
                case 'REGISTER_SETTINGS_BUTTON':
                    this.registerSettingsButton();
                    break;
                case 'REGISTER_PLAYER_BAR':
                    this.registerPlayerBar(payload && Array.isArray(payload.controls) ? payload.controls : []);
                    break;
                case 'USER_ACTIVITY':
                    this.onUserActivity();
                    break;
            }
        });
    }

    registerSettingsButton() {
        // 兼容旧 API：单独注册设置按钮等同于申报了 settings 控件
        this.declaredControls.add('settings');
        if (this.visualizerNativeUI?.controls === false) {
            this.applyVisualizerNativeUI();
        }
    }

    /**
     * 预设的 PlayerBar 子类 mount() 时上报已实现的控件键集合。
     */
    registerPlayerBar(controlKeys = []) {
        for (const key of controlKeys) {
            if (KNOWN_PLAYER_CONTROLS.includes(key)) this.declaredControls.add(key);
        }
        this.applyVisualizerNativeUI();
    }

    /**
     * 返回预设接管播放栏后仍然缺失的必需控件（键名数组）。
     * 未接管播放栏（controls 保持可见）时无需兜底，返回空数组。
     */
    getMissingControls() {
        if (this.visualizerNativeUI?.controls !== false) return [];
        return REQUIRED_PLAYER_CONTROLS.filter((key) => !this.declaredControls.has(key));
    }

    setNativeUI(uiConfig = {}) {
        const missingControls = uiConfig.controls === false ? this.getMissingControls() : [];

        this.nativeUIState = {
            controls: uiConfig.controls !== false,
            lyrics: uiConfig.lyrics !== false,
            progressBar: uiConfig.progressBar !== false,
            coverArt: uiConfig.coverArt !== false,
            missingControls
        };
        this.onNativeUIChange(this.nativeUIState);
        this._reportMissingControls(missingControls);
    }

    _reportMissingControls(missingControls) {
        if (this._loadingVisualizer) return;
        const signature = missingControls.join(',');
        if (signature === this._lastMissingReport) return;
        this._lastMissingReport = signature;
        if (!missingControls.length) return;
        const names = missingControls.map((key) => PLAYER_CONTROL_LABELS[key] || key).join('、');
        this.onNativeUIError(`自定义播放栏缺少控件：${names}；已启用兜底控制栏`);
    }

    resetNativeUI() {
        this.setNativeUI({
            controls: true,
            lyrics: true,
            progressBar: true,
            coverArt: true
        });
    }

    applyVisualizerNativeUI() {
        if (this.visualizerNativeUI) {
            this.setNativeUI(this.visualizerNativeUI);
        } else {
            this.resetNativeUI();
        }
    }

    /**
     * Mounts and loads a visualizer by ID or raw HTML/URL
     */
    async loadVisualizer(vizItem) {
        if (!vizItem || !vizItem.id) vizItem = { id: 'radial' };
        this.currentVizId = vizItem.id;
        this.declaredControls.clear();
        this._lastMissingReport = '';
        this.visualizerNativeUI = vizItem.nativeUI && typeof vizItem.nativeUI === 'object'
            ? { ...vizItem.nativeUI }
            : null;
        this._loadingVisualizer = true;
        this.applyVisualizerNativeUI();
        this._loadingVisualizer = false;

        if (vizItem.id === 'radial') {
            // Built-in canvas mode
            if (this.iframe) {
                this.iframe.style.display = 'none';
                this.iframe.src = 'about:blank';
            }
            return;
        }

        if (!this.iframe) {
            this.iframe = document.createElement('iframe');
            this.iframe.id = 'visualizer-sandbox';
            this.iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin');
            this.iframe.style.cssText = `
                position: absolute;
                top: 0;
                left: 0;
                width: 100%;
                height: 100%;
                border: none;
                z-index: 1;
                background: transparent;
            `;
            this.container.appendChild(this.iframe);
        }

        this.iframe.style.display = 'block';

        return new Promise((resolve) => {
            const loadToken = Symbol('visualizer-load');
            this._loadToken = loadToken;
            this.iframe.onload = () => {
                if (this._loadToken !== loadToken) return resolve();
                try {
                    this._injectSDK(this.iframe.contentWindow);
                    // Existing preset pages may register after the SDK is available.
                    const FrameEvent = this.iframe.contentWindow.Event;
                    this.iframe.contentWindow.dispatchEvent(new FrameEvent('musicdance-ready'));
                    if (this.visualizerNativeUI?.controls === false) {
                        // 预设可能在 musicdance-ready 回调后异步注册 PlayerBar，
                        // 延后一拍再判定缺失控件，给注册留出窗口。
                        setTimeout(() => {
                            if (this._loadToken !== loadToken) return;
                            this.applyVisualizerNativeUI();
                        }, 0);
                    }
                    // Sync initial state
                    if (this.currentTrack) {
                        this.notifyTrackChange(this.currentTrack);
                    }
                    if (this.currentLyrics) {
                        this.notifyLyricsUpdate(this.currentLyrics);
                    }
                    if (this.currentState) {
                        this.notifyStateChange(this.currentState);
                    }
                } catch (e) {
                    console.warn('SDK injection error:', e);
                }
                resolve();
            };

            if (vizItem.entryUrl) {
                this.iframe.removeAttribute('srcdoc');
                this.iframe.src = vizItem.entryUrl;
            } else if (vizItem.htmlContent) {
                this.iframe.removeAttribute('src');
                this.iframe.srcdoc = vizItem.htmlContent;
            } else {
                this.iframe.style.display = 'none';
                resolve();
            }
        });
    }

    _injectSDK(targetWindow) {
        if (!targetWindow) return;

        const frameHandlers = [];
        const trackHandlers = [];
        const lyricsHandlers = [];
        const stateHandlers = [];

        const subscribe = (handlers, cb, replay) => {
            if (typeof cb !== 'function') return () => {};
            handlers.push(cb);
            if (replay !== undefined) {
                try { cb(replay); } catch (err) { console.warn('Visualizer SDK callback error:', err); }
            }
            return () => {
                const index = handlers.indexOf(cb);
                if (index >= 0) handlers.splice(index, 1);
            };
        };

        const capabilities = Object.freeze({
            frame: true,
            trackChange: true,
            lyricsUpdate: true,
            stateChange: true,
            controls: true,
            nativeUI: true,
            settingsButton: true,
            playerBar: true,
            frameSchema: MUSIC_DANCE_FRAME_SCHEMA
        });

        const manager = this;

        // iframe 内的鼠标/键盘活动不会冒泡到父页，由宿主直接监听并转发，
        // 用于重置兜底控制栏的自动隐藏计时器。不依赖预设自行上报。
        try {
            const presetDoc = targetWindow.document;
            const forwardActivity = () => {
                if (manager.iframe?.contentWindow !== targetWindow) return;
                manager.onUserActivity();
            };
            for (const evt of PRESET_ACTIVITY_EVENTS) {
                presetDoc.addEventListener(evt, forwardActivity, { capture: true, passive: true });
            }
        } catch (e) {
            console.warn('Preset activity forwarding unavailable:', e);
        }

        /**
         * 自定义播放栏基类。预设继承它并重写 build() 申报已实现的控件，
         * 宿主为未申报的必需控件显示兜底控制栏。
         *
         * 注意：SDK 在 iframe 加载完成后才注入，因此 `extends $musicDance.PlayerBar`
         * 不能写在脚本顶层，必须放在 musicdance-ready 回调 / initVisualizer() 内。
         */
        class PlayerBar {
            constructor() {
                this.sdk = targetWindow.$musicDance;
                this.controls = null;
                this._unsubscribers = [];
            }

            /**
             * 【必须重写】返回本预设已实现的控件登记表。
             * 键名固定；未实现的控件请省略该键（或置 null）。
             * 必需控件：playPause / prev / next / seek / settings
             * 可选控件：volume / mode / playlist
             * @returns {{playPause?:Element, prev?:Element, next?:Element,
             *            seek?:Element, settings?:Element,
             *            volume?:Element, mode?:Element, playlist?:Element}}
             */
            build() {
                throw new Error('PlayerBar 子类必须实现 build()');
            }

            /** 申报控件并接管状态同步。请在预设初始化时调用一次。 */
            mount() {
                const map = this.build() || {};
                this.controls = map;
                const declared = KNOWN_PLAYER_CONTROLS.filter((key) => map[key]);

                if (manager.iframe?.contentWindow === targetWindow) {
                    manager.registerPlayerBar(declared);
                }

                this._unsubscribers.push(
                    this.sdk.onStateChange((state) => {
                        if (!state) return;
                        try { this.onPlayStateChange(!!state.isPlaying); } catch (e) { console.warn(e); }
                        try { this.onVolumeChange(state.volume); } catch (e) { console.warn(e); }
                    })
                );
                this._unsubscribers.push(
                    this.sdk.onFrame((frame) => {
                        const pb = frame && frame.playback;
                        if (!pb) return;
                        try { this.onProgress(pb.currentTime, pb.duration); } catch (e) { console.warn(e); }
                    })
                );
                this._unsubscribers.push(
                    this.sdk.onTrackChange((track) => {
                        try { this.onTrackChange(track); } catch (e) { console.warn(e); }
                    })
                );
                return this;
            }

            /** 取消所有订阅。预设一般无需调用（切换预设时 iframe 会被整体卸载）。 */
            destroy() {
                for (const un of this._unsubscribers) {
                    try { un(); } catch (_) {}
                }
                this._unsubscribers = [];
            }

            // ── 便捷转发，子类直接调用，无需自己接 sdk.controls ──
            play() { this.sdk.controls.play(); }
            pause() { this.sdk.controls.pause(); }
            togglePlay() { this.sdk.controls.togglePlay(); }
            next() { this.sdk.controls.next(); }
            prev() { this.sdk.controls.prev(); }
            seek(time) { this.sdk.controls.seek(time); }
            setVolume(volume) { this.sdk.controls.setVolume(volume); }
            openSettings() { this.sdk.ui.openSettings(); }

            // ── 可选钩子，子类按需重写 ──
            /** @param {boolean} isPlaying */
            onPlayStateChange(isPlaying) {}
            /** @param {number} currentTime @param {number} duration */
            onProgress(currentTime, duration) {}
            /** @param {number} volume 0.0 ~ 1.0 */
            onVolumeChange(volume) {}
            /** @param {Object} track */
            onTrackChange(track) {}
        }

        targetWindow.$musicDance = {
            version: MUSIC_DANCE_SDK_VERSION,
            apiVersion: MUSIC_DANCE_API_VERSION,
            capabilities,
            PlayerBar,
            onFrame: (cb) => subscribe(frameHandlers, cb),
            onTrackChange: (cb) => subscribe(trackHandlers, cb, targetWindow.$musicDance._lastTrack),
            onLyricsUpdate: (cb) => subscribe(lyricsHandlers, cb, targetWindow.$musicDance._lastLyrics),
            onStateChange: (cb) => subscribe(stateHandlers, cb, targetWindow.$musicDance._lastState),
            controls: {
                play: () => targetWindow.$musicDance._sendAction('play'),
                pause: () => targetWindow.$musicDance._sendAction('pause'),
                togglePlay: () => targetWindow.$musicDance._sendAction('togglePlay'),
                next: () => targetWindow.$musicDance._sendAction('next'),
                prev: () => targetWindow.$musicDance._sendAction('prev'),
                seek: (time) => targetWindow.$musicDance._sendAction('seek', [time]),
                setVolume: (vol) => targetWindow.$musicDance._sendAction('setVolume', [vol])
            },
            ui: {
                registerSettingsButton: () => {
                    if (this.iframe?.contentWindow !== targetWindow) return;
                    this.registerSettingsButton();
                },
                openSettings: () => {
                    if (this.iframe?.contentWindow !== targetWindow) return;
                    this.onControlsAction('openSettings', []);
                },
                setNativeUI: (cfg) => {
                    if (this.iframe?.contentWindow !== targetWindow) return;
                    this.visualizerNativeUI = cfg && typeof cfg === 'object' ? { ...cfg } : {};
                    this.applyVisualizerNativeUI();
                }
            },
            _sendAction: (method, args = []) => {
                if (this.iframe?.contentWindow !== targetWindow) return;
                this.onControlsAction(method, args);
            }
        };

        // Cache dispatchers on window
        targetWindow.__mdDispatchFrame = (frameData) => {
            for (let i = 0; i < frameHandlers.length; i++) {
                try { frameHandlers[i](frameData); } catch (err) {
                    console.warn('Visualizer frame callback error:', err);
                }
            }
        };
        targetWindow.__mdDispatchTrack = (trackData) => {
            targetWindow.$musicDance._lastTrack = trackData;
            for (let i = 0; i < trackHandlers.length; i++) {
                try { trackHandlers[i](trackData); } catch (err) {
                    console.warn('Visualizer track callback error:', err);
                }
            }
        };
        targetWindow.__mdDispatchLyrics = (lyricsData) => {
            targetWindow.$musicDance._lastLyrics = lyricsData;
            for (let i = 0; i < lyricsHandlers.length; i++) {
                try { lyricsHandlers[i](lyricsData); } catch (err) {
                    console.warn('Visualizer lyrics callback error:', err);
                }
            }
        };
        targetWindow.__mdDispatchState = (stateData) => {
            targetWindow.$musicDance._lastState = stateData;
            for (let i = 0; i < stateHandlers.length; i++) {
                try { stateHandlers[i](stateData); } catch (err) {
                    console.warn('Visualizer state callback error:', err);
                }
            }
        };
    }

    notifyFrame(frameData) {
        try {
            const dispatch = this.iframe?.contentWindow?.__mdDispatchFrame;
            if (typeof dispatch === 'function') dispatch(frameData);
        } catch (_) {}
    }

    notifyTrackChange(trackData) {
        this.currentTrack = trackData;
        try {
            const dispatch = this.iframe?.contentWindow?.__mdDispatchTrack;
            if (typeof dispatch === 'function') dispatch(trackData);
        } catch (_) {}
    }

    notifyLyricsUpdate(lyricsData) {
        this.currentLyrics = lyricsData;
        try {
            const dispatch = this.iframe?.contentWindow?.__mdDispatchLyrics;
            if (typeof dispatch === 'function') dispatch(lyricsData);
        } catch (_) {}
    }

    notifyStateChange(stateData) {
        this.currentState = stateData;
        try {
            const dispatch = this.iframe?.contentWindow?.__mdDispatchState;
            if (typeof dispatch === 'function') dispatch(stateData);
        } catch (_) {}
    }
}
