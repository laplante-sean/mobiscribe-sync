import type { MsyncApi } from '../shared/types';

declare global {
  interface Window {
    msync: MsyncApi;
  }
}
