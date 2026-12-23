// Runs inside the sandbox; the host inlines this function into the preset document.
function installMusicDance({ version, apiVersion, frameSchema, knownControls }) {
    const subscriptions = {
        frame: new Set(), track: new Set(), lyrics: new Set(), state: new Set()
    };
    const latest = {};
    const send = (action, payload) => {
        window.parent.postMessage({ type: 'MUSIC_DANCE_BRIDGE', action, payload }, '*');
    };
    const subscribe = (type, callback) => {
        if (typeof callback !== 'function') return () => {};
        // Keep separate subscriptions even if the same callback is registered twice.
        const handler = (value) => {
            try { callback(value); } catch (err) { console.warn('Visualizer SDK callback error:', err); }
        };
        subscriptions[type].add(handler);
        if (Object.hasOwn(latest, type)) handler(latest[type]);
        return () => { subscriptions[type].delete(handler); };
    };

    window.addEventListener('message', (event) => {
        if (event.source !== window.parent || event.data?.type !== 'MUSIC_DANCE_DATA') return;
        const { topic, value } = event.data;
        if (!Object.hasOwn(subscriptions, topic)) return;
        if (topic !== 'frame') latest[topic] = value;
        for (const callback of subscriptions[topic]) callback(value);
    });

    const sendAction = (method, args = []) => send('CONTROLS_ACTION', { method, args });
    class PlayerBar {
        constructor() {
            this.sdk = window.$musicDance;
            this.controls = null;
            this._unsubscribers = [];
        }

        /** 返回以控件名称为键、DOM 元素为值的登记表；省略未实现的控件。 */
        build() {
            throw new Error('PlayerBar 子类必须实现 build()');
        }

        mount() {
            this.controls = this.build() || {};
            send('REGISTER_PLAYER_BAR', { controls: knownControls.filter(key => this.controls[key]) });
            this._unsubscribers.push(
                this.sdk.onStateChange((state) => {
                    if (!state) return;
                    try { this.onPlayStateChange(!!state.isPlaying); } catch (err) { console.warn(err); }
                    this.onVolumeChange(state.volume);
                }),
                this.sdk.onFrame(({ playback }) => {
                    if (playback) this.onProgress(playback.currentTime, playback.duration);
                }),
                this.sdk.onTrackChange(track => this.onTrackChange(track))
            );
            return this;
        }

        destroy() {
            for (const unsubscribe of this._unsubscribers) unsubscribe();
            this._unsubscribers = [];
        }

        play() { this.sdk.controls.play(); }
        pause() { this.sdk.controls.pause(); }
        togglePlay() { this.sdk.controls.togglePlay(); }
        next() { this.sdk.controls.next(); }
        prev() { this.sdk.controls.prev(); }
        seek(time) { this.sdk.controls.seek(time); }
        setVolume(volume) { this.sdk.controls.setVolume(volume); }
        openSettings() { this.sdk.ui.openSettings(); }

        onPlayStateChange(isPlaying) {}
        onProgress(currentTime, duration) {}
        onVolumeChange(volume) {}
        onTrackChange(track) {}
    }

    window.$musicDance = {
        version,
        apiVersion,
        capabilities: Object.freeze({
            frame: true, trackChange: true, lyricsUpdate: true, stateChange: true,
            controls: true, nativeUI: true, settingsButton: true, playerBar: true, frameSchema
        }),
        PlayerBar,
        onFrame: (callback) => subscribe('frame', callback),
        onTrackChange: (callback) => subscribe('track', callback),
        onLyricsUpdate: (callback) => subscribe('lyrics', callback),
        onStateChange: (callback) => subscribe('state', callback),
        controls: {
            play: () => sendAction('play'),
            pause: () => sendAction('pause'),
            togglePlay: () => sendAction('togglePlay'),
            next: () => sendAction('next'),
            prev: () => sendAction('prev'),
            seek: (time) => sendAction('seek', [time]),
            setVolume: (volume) => sendAction('setVolume', [volume])
        },
        ui: {
            registerSettingsButton: () => send('REGISTER_SETTINGS_BUTTON'),
            openSettings: () => sendAction('openSettings'),
            setNativeUI: (configuration) => send('SET_NATIVE_UI', configuration)
        }
    };

    let activityQueued = false;
    const forwardActivity = () => {
        if (activityQueued) return;
        activityQueued = true;
        requestAnimationFrame(() => {
            activityQueued = false;
            send('USER_ACTIVITY');
        });
    };
    for (const event of ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart']) {
        document.addEventListener(event, forwardActivity, { capture: true, passive: true });
    }
    window.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' || event.key === 'F11') {
            event.preventDefault();
            send('HOST_SHORTCUT', { key: event.key, repeat: event.repeat });
        }
    });
    window.addEventListener('load', () => {
        window.dispatchEvent(new Event('musicdance-ready'));
        send('READY');
    }, { once: true });
}
