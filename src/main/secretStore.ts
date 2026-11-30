import { safeStorage } from 'electron';
import { CortexError } from '../domain/errors';
import type { SecretStore } from '../ports';

/**
 * API keys are encrypted with the OS keychain via Electron's asynchronous safeStorage API (DPAPI on
 * Windows, Keychain on macOS, Secret Service / portal on Linux). Plaintext storage is never used.
 */
export class SafeStorageSecretStore implements SecretStore {
  async isAvailable(): Promise<boolean> {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) return false;
    // Without a keyring Linux falls back to a hard-coded password ("basic_text"): treat as unavailable.
    return process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text';
  }

  get backend(): string {
    if (process.platform === 'win32') return 'Windows DPAPI';
    if (process.platform === 'darwin') return 'macOS Keychain';
    return safeStorage.getSelectedStorageBackend();
  }

  async encrypt(plain: string): Promise<string> {
    if (!(await this.isAvailable())) throw new CortexError('SECRET_STORAGE_UNAVAILABLE', 'OS secure storage is unavailable, so the API key cannot be stored safely.');
    return (await safeStorage.encryptStringAsync(plain)).toString('base64');
  }

  async decrypt(cipher: string): Promise<string> {
    return (await safeStorage.decryptStringAsync(Buffer.from(cipher, 'base64'))).result;
  }
}
