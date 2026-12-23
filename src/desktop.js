import { Channel, invoke, isTauri } from '@tauri-apps/api/core';
import { confirm, open } from '@tauri-apps/plugin-dialog';

let settingsWrites = Promise.resolve();

export const desktop = isTauri() ? {
    selectFolder: () => open({ title: '选择音乐文件夹', directory: true }),
    scanFolder: async (folderPath) => {
        const tracks = await invoke('scan_folder', { folderPath });
        return tracks.sort((a, b) => a.name.localeCompare(b.name));
    },
    readAudio: (filePath, headerOnly = false) => invoke(headerOnly ? 'read_audio_header' : 'read_audio', { filePath }),
    readLrc: (filePath) => invoke('read_lrc', { filePath }),
    getSettings: () => settingsWrites.then(() => invoke('get_settings')),
    saveSettings(settings) {
        const write = settingsWrites.then(() => invoke('save_settings', { settings }));
        settingsWrites = write.catch(() => {});
        return write;
    },
    listVisualizers: () => invoke('list_presets'),
    async readVisualizer(entryPath) {
        const { html, assetUrl } = await invoke('read_preset', { entryPath });
        const encodedPath = entryPath.split('/').map(encodeURIComponent).join('/');
        return { html, baseUrl: new URL(encodedPath, assetUrl).href };
    },
    async importVisualizer() {
        const filePath = await open({
            title: '导入自定义可视化文件',
            filters: [{ name: '可视化包与网页', extensions: ['zip', 'html', 'htm'] }]
        });
        return filePath ? invoke('import_preset', { filePath }) : null;
    },
    confirm: (message) => confirm(message, { title: 'MusicDance' }),
    deleteVisualizer: (id) => invoke('delete_preset', { id }),
    openVisualizersFolder: () => invoke('open_presets_folder'),
    openExternal: (url) => invoke('open_external', { url }),
    supportsNativeMonitor: navigator.userAgent.includes('Windows'),
    startMonitor(onSamples) {
        const samples = new Channel(onSamples);
        return invoke('start_monitor', { samples });
    },
    stopMonitor: () => invoke('stop_monitor')
} : null;
