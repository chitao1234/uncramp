import type { UncrampApi } from './shared/types';

declare global {
  interface Window {
    uncramp: UncrampApi;
  }
}

export {};
