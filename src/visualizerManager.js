import { desktop } from './desktop.js';
import sdkScript from './visualizerSdk.js?raw';

export const MUSIC_DANCE_SDK_VERSION = '2.1.0';
export const MUSIC_DANCE_API_VERSION = 2;
export const MUSIC_DANCE_FRAME_SCHEMA = 1;

/** 预设自定义播放栏必须实现（申报）的核心控件 */
export const REQUIRED_PLAYER_CONTROLS = ['playPause', 'prev', 'next', 'seek', 'settings'];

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
const SDK_OPTIONS = JSON.stringify({
    version: MUSIC_DANCE_SDK_VERSION,
    apiVersion: MUSIC_DANCE_API_VERSION,
    frameSchema: MUSIC_DANCE_FRAME_SCHEMA,
    knownControls: KNOWN_PLAYER_CONTROLS
});

function presetDocument(html, baseUrl) {
    const base = document.createElement('base');
    if (baseUrl) base.setAttribute('href', baseUrl);
    return '<!doctype html><meta charset="utf-8">'
        + (baseUrl ? base.outerHTML : '')
        + `<script>${sdkScript}\ninstallMusicDance(${SDK_OPTIONS});</script>`
        + html.replace(/^\s*<!doctype[^>]*>/i, '');
}

export class VisualizerManager {
    constructor(options) {
        this.container = options.container;
        this.onNativeUIChange = options.onNativeUIChange;
        this.onControlsAction = options.onControlsAction;
        this.onNativeUIError = options.onNativeUIError;
        this.onLoadError = options.onLoadError;
        this.onUserActivity = options.onUserActivity;

        this.iframe = null;
        this.loadToken = null;
        this.ready = false;
        this.visualizerNativeUI = null;
        this.declaredControls = new Set();
        this.lastMissingReport = '';
        this.latest = {};

        window.addEventListener('message', event => this.handleMessage(event));
    }

    handleMessage(event) {
        if (!this.iframe || event.source !== this.iframe.contentWindow || event.origin !== 'null') return;
        if (event.data?.type !== 'MUSIC_DANCE_BRIDGE') return;
        const { action, payload } = event.data;
        switch (action) {
            case 'READY':
                if (this.ready) return;
                this.ready = true;
                this.applyVisualizerNativeUI();
                for (const [topic, value] of Object.entries(this.latest)) this.send(topic, value);
                break;
            case 'SET_NATIVE_UI':
                this.visualizerNativeUI = payload && typeof payload === 'object' ? payload : {};
                this.applyVisualizerNativeUI();
                break;
            case 'CONTROLS_ACTION':
                if (typeof payload?.method === 'string' && Array.isArray(payload.args)) {
                    this.onControlsAction(payload.method, payload.args);
                }
                break;
            case 'REGISTER_SETTINGS_BUTTON':
                this.declaredControls.add('settings');
                this.applyVisualizerNativeUI();
                break;
            case 'REGISTER_PLAYER_BAR':
                if (Array.isArray(payload?.controls)) {
                    for (const key of payload.controls) {
                        if (KNOWN_PLAYER_CONTROLS.includes(key)) this.declaredControls.add(key);
                    }
                    this.applyVisualizerNativeUI();
                }
                break;
            case 'USER_ACTIVITY':
                this.onUserActivity();
                break;
            case 'HOST_SHORTCUT':
                if (payload?.key === 'Escape' || payload?.key === 'F11') {
                    document.dispatchEvent(new KeyboardEvent('keydown', {
                        key: payload.key, repeat: !!payload.repeat, bubbles: true
                    }));
                }
                break;
        }
    }

    setNativeUI(config = {}) {
        const missingControls = config.controls === false
            ? REQUIRED_PLAYER_CONTROLS.filter(key => !this.declaredControls.has(key))
            : [];
        this.onNativeUIChange({
            controls: config.controls !== false,
            lyrics: config.lyrics !== false,
            progressBar: config.progressBar !== false,
            coverArt: config.coverArt !== false,
            missingControls
        });

        if (!this.ready) return;
        const signature = missingControls.join(',');
        if (signature === this.lastMissingReport) return;
        this.lastMissingReport = signature;
        if (missingControls.length) {
            const names = missingControls.map(key => PLAYER_CONTROL_LABELS[key]).join('、');
            this.onNativeUIError(`自定义播放栏缺少控件：${names}；已启用兜底控制栏`);
        }
    }

    resetNativeUI() {
        this.setNativeUI();
    }

    applyVisualizerNativeUI() {
        this.setNativeUI(this.visualizerNativeUI || {});
    }

    async loadVisualizer(item) {
        const token = Symbol('visualizer-load');
        this.loadToken = token;
        this.iframe?.remove();
        this.iframe = null;
        this.ready = false;
        this.declaredControls.clear();
        this.lastMissingReport = '';
        this.visualizerNativeUI = item?.nativeUI;
        this.resetNativeUI();
        if (!item || item.id === 'radial') return true;

        try {
            const { html, baseUrl } = item.entryPath
                ? await desktop.readVisualizer(item.entryPath)
                : { html: item.htmlContent };
            if (this.loadToken !== token) return null;
            if (!html?.trim()) throw new Error('预设文件为空');

            const frame = document.createElement('iframe');
            frame.id = 'visualizer-sandbox';
            frame.title = item.name || '音乐可视化效果';
            frame.setAttribute('sandbox', 'allow-scripts');
            frame.style.cssText = `
                position: absolute;
                inset: 0;
                width: 100%;
                height: 100%;
                border: none;
                z-index: 1;
                background: transparent;
            `;
            frame.srcdoc = presetDocument(html, baseUrl);
            this.iframe = frame;
            this.container.appendChild(frame);
            return true;
        } catch (err) {
            if (this.loadToken !== token) return null;
            console.error('加载可视化效果失败:', err);
            this.onLoadError('加载可视化效果失败');
            return false;
        }
    }

    send(topic, value) {
        if (!this.ready) return;
        // An opaque sandbox has no target origin that can be specified here.
        this.iframe.contentWindow.postMessage({ type: 'MUSIC_DANCE_DATA', topic, value }, '*');
    }

    notifyFrame(frame) {
        this.send('frame', frame);
    }

    notifyTrackChange(track) {
        this.latest.track = track;
        this.send('track', track);
    }

    notifyLyricsUpdate(lyrics) {
        this.latest.lyrics = lyrics;
        this.send('lyrics', lyrics);
    }

    notifyStateChange(state) {
        this.latest.state = state;
        this.send('state', state);
    }
}
