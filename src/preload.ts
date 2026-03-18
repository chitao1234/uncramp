import { contextBridge, ipcRenderer } from 'electron';

import type { RuntimeState, UncrampApi } from './shared/types';

const api: UncrampApi = {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  updateSettings: (input) => ipcRenderer.invoke('settings:update', input),
  completeOnboarding: (input) => ipcRenderer.invoke('onboarding:complete', input),
  changePin: (currentPin, nextPin) =>
    ipcRenderer.invoke('protection:changePin', currentPin, nextPin),
  resetPin: () => ipcRenderer.invoke('protection:resetPin'),
  getRuntimeSnapshot: () => ipcRenderer.invoke('runtime:getSnapshot'),
  subscribeRuntime: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, runtime: RuntimeState) => {
      listener(runtime);
    };
    ipcRenderer.on('runtime:changed', wrapped);
    return () => {
      ipcRenderer.removeListener('runtime:changed', wrapped);
    };
  },
  pauseProtection: (minutes) => ipcRenderer.invoke('protection:pause', minutes),
  resumeProtection: () => ipcRenderer.invoke('protection:resume'),
  postponeBreak: () => ipcRenderer.invoke('protection:postpone'),
  getViolationChallenge: () => ipcRenderer.invoke('protection:createChallenge'),
  verifyPin: (pin) => ipcRenderer.invoke('protection:verifyPin', pin),
  emergencyUnlock: (verification, reason) =>
    ipcRenderer.invoke('protection:emergencyUnlock', verification, reason),
  requestQuit: (verification) => ipcRenderer.invoke('protection:quit', verification),
  forceBreak: (kind) => ipcRenderer.invoke('test:forceBreak', kind),
  endBreakNow: () => ipcRenderer.invoke('test:endBreakNow'),
  resetPostponeBudget: () => ipcRenderer.invoke('test:resetPostponeBudget'),
  getHistoryToday: () => ipcRenderer.invoke('history:listToday'),
  getCapabilities: () => ipcRenderer.invoke('system:getCapabilities'),
};

contextBridge.exposeInMainWorld('uncramp', api);
