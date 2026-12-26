import type { NocturneApi } from '@shared/ipc';

declare global {
  interface Window {
    readonly nocturne: NocturneApi;
  }
}
