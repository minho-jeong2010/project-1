import type {CustomPlaylist, LinkHistoryEntry, TrackMetadata} from '../types';

const DB_NAME = 'sona-encrypted-vault-db';
const DB_VERSION = 1;
const STORE_KEYSTORE = 'keystore';
const STORE_RECORDS = 'vault_records';
const STORE_AUDIO = 'audio_blobs';

interface EncryptedPayload {
  id: string;
  iv: Uint8Array;
  ciphertext: ArrayBuffer;
}

interface KeystoreConfig {
  id: 'master';
  mode: 'device' | 'passcode';
  deviceKey?: CryptoKey;
  salt?: Uint8Array;
  verifier?: {iv: Uint8Array; ciphertext: ArrayBuffer};
}

export interface ThemePreferences {
  mode: 'dark' | 'light';
  accentColor: string;
  customBgColor?: string | null;
}

export interface VaultSnapshot {
  tracks: TrackMetadata[];
  playlists: CustomPlaylist[];
  history: LinkHistoryEntry[];
  themePrefs?: ThemePreferences | null;
}

export interface VaultSecurityInfo {
  mode: 'device' | 'passcode';
  isLocked: boolean;
  algorithm: 'AES-256-GCM';
  encryptedRecordsCount: number;
  encryptedAudioBytes: number;
}

const VERIFIER_TEXT = 'SONA_VAULT_VERIFIED_V1';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_KEYSTORE)) {
        db.createObjectStore(STORE_KEYSTORE, {keyPath: 'id'});
      }
      if (!db.objectStoreNames.contains(STORE_RECORDS)) {
        db.createObjectStore(STORE_RECORDS, {keyPath: 'id'});
      }
      if (!db.objectStoreNames.contains(STORE_AUDIO)) {
        db.createObjectStore(STORE_AUDIO, {keyPath: 'id'});
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

function idbGet<T>(db: IDBDatabase, storeName: string, key: string): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

function idbPut<T>(db: IDBDatabase, storeName: string, value: T): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).put(value);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

function idbDelete(db: IDBDatabase, storeName: string, key: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).delete(key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

function idbGetAll<T>(db: IDBDatabase, storeName: string): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve((req.result || []) as T[]);
    req.onerror = () => reject(req.error);
  });
}

function idbClear(db: IDBDatabase, storeName: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).clear();
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

async function encryptBuffer(key: CryptoKey, data: BufferSource): Promise<{iv: Uint8Array; ciphertext: ArrayBuffer}> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({name: 'AES-GCM', iv}, key, data);
  return {iv, ciphertext};
}

async function decryptBuffer(key: CryptoKey, iv: Uint8Array, ciphertext: ArrayBuffer): Promise<ArrayBuffer> {
  return crypto.subtle.decrypt({name: 'AES-GCM', iv: iv as BufferSource}, key, ciphertext);
}

async function derivePasscodeKey(passcode: string, salt: Uint8Array): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(passcode), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations: 150_000,
      hash: 'SHA-256',
    },
    baseKey,
    {name: 'AES-GCM', length: 256},
    false,
    ['encrypt', 'decrypt'],
  );
}

class EncryptedVaultService {
  private activeKey: CryptoKey | null = null;
  private mode: 'device' | 'passcode' = 'device';

  async init(): Promise<{requiresPasscode: boolean}> {
    const db = await openDatabase();
    let cfg = await idbGet<KeystoreConfig>(db, STORE_KEYSTORE, 'master');

    if (!cfg) {
      // Create a non-extractable AES-256-GCM key stored in IndexedDB keystore
      const deviceKey = await crypto.subtle.generateKey(
        {name: 'AES-GCM', length: 256},
        false,
        ['encrypt', 'decrypt'],
      );
      cfg = {
        id: 'master',
        mode: 'device',
        deviceKey,
      };
      await idbPut(db, STORE_KEYSTORE, cfg);
      this.activeKey = deviceKey;
      this.mode = 'device';
      return {requiresPasscode: false};
    }

    this.mode = cfg.mode;
    if (cfg.mode === 'device' && cfg.deviceKey) {
      this.activeKey = cfg.deviceKey;
      return {requiresPasscode: false};
    }

    this.activeKey = null;
    return {requiresPasscode: true};
  }

  isUnlocked(): boolean {
    return this.activeKey !== null;
  }

  getMode(): 'device' | 'passcode' {
    return this.mode;
  }

  lock(): void {
    if (this.mode === 'passcode') {
      this.activeKey = null;
    }
  }

  async unlockWithPasscode(passcode: string): Promise<boolean> {
    const db = await openDatabase();
    const cfg = await idbGet<KeystoreConfig>(db, STORE_KEYSTORE, 'master');
    if (!cfg || cfg.mode !== 'passcode' || !cfg.salt || !cfg.verifier) {
      return false;
    }
    try {
      const candidateKey = await derivePasscodeKey(passcode, cfg.salt);
      const plainBuf = await decryptBuffer(candidateKey, cfg.verifier.iv, cfg.verifier.ciphertext);
      const decoded = new TextDecoder().decode(plainBuf);
      if (decoded !== VERIFIER_TEXT) {
        return false;
      }
      this.activeKey = candidateKey;
      this.mode = 'passcode';
      return true;
    } catch {
      return false;
    }
  }

  async enablePasscodeLock(newPasscode: string): Promise<void> {
    if (!this.activeKey) {
      throw new Error('보관함이 잠겨 있습니다.');
    }
    if (newPasscode.length < 4) {
      throw new Error('암호는 최소 4자 이상이어야 합니다.');
    }

    const db = await openDatabase();
    const oldKey = this.activeKey;

    // Decrypt all existing records and audio blobs with current key
    const rawRecords = await idbGetAll<EncryptedPayload>(db, STORE_RECORDS);
    const rawAudios = await idbGetAll<EncryptedPayload>(db, STORE_AUDIO);

    const plainRecords: Array<{id: string; data: ArrayBuffer}> = [];
    for (const rec of rawRecords) {
      const data = await decryptBuffer(oldKey, rec.iv, rec.ciphertext);
      plainRecords.push({id: rec.id, data});
    }

    const plainAudios: Array<{id: string; data: ArrayBuffer}> = [];
    for (const aud of rawAudios) {
      const data = await decryptBuffer(oldKey, aud.iv, aud.ciphertext);
      plainAudios.push({id: aud.id, data});
    }

    const salt = crypto.getRandomValues(new Uint8Array(16));
    const newKey = await derivePasscodeKey(newPasscode, salt);
    const verifier = await encryptBuffer(newKey, new TextEncoder().encode(VERIFIER_TEXT));

    for (const rec of plainRecords) {
      const enc = await encryptBuffer(newKey, rec.data);
      await idbPut<EncryptedPayload>(db, STORE_RECORDS, {id: rec.id, ...enc});
    }
    for (const aud of plainAudios) {
      const enc = await encryptBuffer(newKey, aud.data);
      await idbPut<EncryptedPayload>(db, STORE_AUDIO, {id: aud.id, ...enc});
    }

    await idbPut<KeystoreConfig>(db, STORE_KEYSTORE, {
      id: 'master',
      mode: 'passcode',
      salt,
      verifier,
    });

    this.activeKey = newKey;
    this.mode = 'passcode';
  }

  async disablePasscodeLock(): Promise<void> {
    if (!this.activeKey) {
      throw new Error('먼저 보관함 잠금을 해제해주세요.');
    }
    const db = await openDatabase();
    const oldKey = this.activeKey;

    const rawRecords = await idbGetAll<EncryptedPayload>(db, STORE_RECORDS);
    const rawAudios = await idbGetAll<EncryptedPayload>(db, STORE_AUDIO);

    const plainRecords: Array<{id: string; data: ArrayBuffer}> = [];
    for (const rec of rawRecords) {
      plainRecords.push({id: rec.id, data: await decryptBuffer(oldKey, rec.iv, rec.ciphertext)});
    }
    const plainAudios: Array<{id: string; data: ArrayBuffer}> = [];
    for (const aud of rawAudios) {
      plainAudios.push({id: aud.id, data: await decryptBuffer(oldKey, aud.iv, aud.ciphertext)});
    }

    const deviceKey = await crypto.subtle.generateKey(
      {name: 'AES-GCM', length: 256},
      false,
      ['encrypt', 'decrypt'],
    );

    for (const rec of plainRecords) {
      const enc = await encryptBuffer(deviceKey, rec.data);
      await idbPut<EncryptedPayload>(db, STORE_RECORDS, {id: rec.id, ...enc});
    }
    for (const aud of plainAudios) {
      const enc = await encryptBuffer(deviceKey, aud.data);
      await idbPut<EncryptedPayload>(db, STORE_AUDIO, {id: aud.id, ...enc});
    }

    await idbPut<KeystoreConfig>(db, STORE_KEYSTORE, {
      id: 'master',
      mode: 'device',
      deviceKey,
    });

    this.activeKey = deviceKey;
    this.mode = 'device';
  }

  private async saveEncryptedJson<T>(recordId: string, value: T): Promise<void> {
    if (!this.activeKey) throw new Error('Vault is locked');
    const db = await openDatabase();
    const encoded = new TextEncoder().encode(JSON.stringify(value));
    const enc = await encryptBuffer(this.activeKey, encoded);
    await idbPut<EncryptedPayload>(db, STORE_RECORDS, {id: recordId, ...enc});
  }

  private async loadEncryptedJson<T>(recordId: string, fallback: T): Promise<T> {
    if (!this.activeKey) return fallback;
    const db = await openDatabase();
    const rec = await idbGet<EncryptedPayload>(db, STORE_RECORDS, recordId);
    if (!rec) return fallback;
    try {
      const plain = await decryptBuffer(this.activeKey, rec.iv, rec.ciphertext);
      return JSON.parse(new TextDecoder().decode(plain)) as T;
    } catch {
      return fallback;
    }
  }

  async loadSnapshot(): Promise<VaultSnapshot> {
    const [tracks, playlists, history, themePrefs] = await Promise.all([
      this.loadEncryptedJson<TrackMetadata[]>('tracks', []),
      this.loadEncryptedJson<CustomPlaylist[]>('playlists', []),
      this.loadEncryptedJson<LinkHistoryEntry[]>('history', []),
      this.loadEncryptedJson<ThemePreferences | null>('theme_prefs', null),
    ]);
    return {tracks, playlists, history, themePrefs};
  }

  async saveThemePrefs(prefs: ThemePreferences): Promise<void> {
    await this.saveEncryptedJson('theme_prefs', prefs);
  }

  async saveTracks(tracks: TrackMetadata[]): Promise<void> {
    await this.saveEncryptedJson('tracks', tracks);
  }

  async savePlaylists(playlists: CustomPlaylist[]): Promise<void> {
    await this.saveEncryptedJson('playlists', playlists);
  }

  async saveHistory(history: LinkHistoryEntry[]): Promise<void> {
    await this.saveEncryptedJson('history', history);
  }

  async saveEncryptedAudio(trackId: string, mp3Bytes: ArrayBuffer): Promise<void> {
    if (!this.activeKey) throw new Error('Vault is locked');
    const db = await openDatabase();
    const enc = await encryptBuffer(this.activeKey, mp3Bytes);
    await idbPut<EncryptedPayload>(db, STORE_AUDIO, {id: trackId, ...enc});
  }

  async loadDecryptedAudioBlob(trackId: string): Promise<Blob | null> {
    if (!this.activeKey) return null;
    try {
      const db = await openDatabase();
      const rec = await idbGet<EncryptedPayload>(db, STORE_AUDIO, trackId);
      if (!rec) return null;
      const plain = await decryptBuffer(this.activeKey, rec.iv, rec.ciphertext);
      return new Blob([plain], {type: 'audio/mpeg'});
    } catch {
      return null;
    }
  }

  async deleteAudio(trackId: string): Promise<void> {
    const db = await openDatabase();
    await idbDelete(db, STORE_AUDIO, trackId);
  }

  async getSecurityInfo(): Promise<VaultSecurityInfo> {
    const db = await openDatabase();
    const records = await idbGetAll<EncryptedPayload>(db, STORE_RECORDS);
    const audios = await idbGetAll<EncryptedPayload>(db, STORE_AUDIO);
    const encryptedAudioBytes = audios.reduce((sum, item) => sum + item.ciphertext.byteLength, 0);
    return {
      mode: this.mode,
      isLocked: !this.isUnlocked(),
      algorithm: 'AES-256-GCM',
      encryptedRecordsCount: records.length + audios.length,
      encryptedAudioBytes,
    };
  }

  async clearAllVaultData(): Promise<void> {
    const db = await openDatabase();
    await Promise.all([
      idbClear(db, STORE_RECORDS),
      idbClear(db, STORE_AUDIO),
      idbClear(db, STORE_KEYSTORE),
    ]);
    await this.init();
  }
}

export const cryptoVault = new EncryptedVaultService();
