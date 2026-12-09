import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { z } from 'zod';
import type { PortableSaveBundle } from '../types';

const DATABASE_NAME = 'veradusk-local-vault';
const DATABASE_VERSION = 1;
const KDF_ITERATIONS = 310_000;
const VERIFIER_ID = 'vault-verifier';
const utf8 = new TextEncoder();
const decoder = new TextDecoder();

interface EncryptedRecord {
  id: string;
  iv: string;
  ciphertext: string;
  updatedAt: string;
}

interface VaultDatabase extends DBSchema {
  records: {
    key: string;
    value: EncryptedRecord;
  };
  metadata: {
    key: string;
    value: string;
  };
}

const bundleSchema = z.object({
  format: z.literal('veradusk-portable-save'),
  version: z.literal(1),
  exportedAt: z.string(),
  kdf: z.literal('PBKDF2-SHA-256'),
  iterations: z.number().int().min(100_000).max(1_000_000),
  salt: z.string().min(1),
  iv: z.string().min(1),
  ciphertext: z.string().min(1),
});

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function serialize(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item instanceof ArrayBuffer) {
      return { __veraduskArrayBuffer: bytesToBase64(new Uint8Array(item)) };
    }
    return item;
  });
}

function deserialize<T>(value: string): T {
  return JSON.parse(value, (_key, item: unknown) => {
    if (
      typeof item === 'object' &&
      item !== null &&
      '__veraduskArrayBuffer' in item &&
      typeof item.__veraduskArrayBuffer === 'string'
    ) {
      return base64ToBytes(item.__veraduskArrayBuffer).buffer;
    }
    return item;
  }) as T;
}

async function deriveKey(
  passphrase: string,
  salt: Uint8Array,
  iterations = KDF_ITERATIONS,
): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    'raw',
    utf8.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function encryptBytes(key: CryptoKey, plaintext: Uint8Array): Promise<{ iv: string; ciphertext: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  return { iv: bytesToBase64(iv), ciphertext: bytesToBase64(new Uint8Array(encrypted)) };
}

async function decryptBytes(key: CryptoKey, iv: string, ciphertext: string): Promise<Uint8Array> {
  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64ToBytes(iv) },
    key,
    base64ToBytes(ciphertext),
  );
  return new Uint8Array(decrypted);
}

class CryptoVault {
  private databasePromise: Promise<IDBPDatabase<VaultDatabase>> | undefined;
  private key: CryptoKey | undefined;

  private database(): Promise<IDBPDatabase<VaultDatabase>> {
    this.databasePromise ??= openDB<VaultDatabase>(DATABASE_NAME, DATABASE_VERSION, {
      upgrade(database) {
        database.createObjectStore('records');
        database.createObjectStore('metadata');
      },
    });
    return this.databasePromise;
  }

  async isInitialized(): Promise<boolean> {
    const database = await this.database();
    return (await database.get('metadata', 'salt')) !== undefined;
  }

  async create(passphrase: string): Promise<void> {
    this.validatePassphrase(passphrase);
    if (await this.isInitialized()) {
      throw new Error('A local vault already exists. Unlock it instead.');
    }
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await deriveKey(passphrase, salt);
    const encryptedVerifier = await encryptBytes(key, utf8.encode('veradusk-vault-ok'));
    const database = await this.database();
    const transaction = database.transaction(['metadata', 'records'], 'readwrite');
    await Promise.all([
      transaction.objectStore('metadata').put(bytesToBase64(salt), 'salt'),
      transaction.objectStore('metadata').put(
        JSON.stringify({ ...encryptedVerifier, id: VERIFIER_ID, updatedAt: new Date().toISOString() }),
        'verifier',
      ),
      transaction.done,
    ]);
    this.key = key;
  }

  async unlock(passphrase: string): Promise<void> {
    this.validatePassphrase(passphrase);
    const database = await this.database();
    const encodedSalt = await database.get('metadata', 'salt');
    const encodedVerifier = await database.get('metadata', 'verifier');
    if (!encodedSalt || !encodedVerifier) {
      throw new Error('No local vault exists yet.');
    }
    const salt = base64ToBytes(encodedSalt);
    const key = await deriveKey(passphrase, salt);
    try {
      const verifier = JSON.parse(encodedVerifier) as EncryptedRecord;
      const plaintext = await decryptBytes(key, verifier.iv, verifier.ciphertext);
      if (decoder.decode(plaintext) !== 'veradusk-vault-ok') {
        throw new Error('Invalid vault passphrase.');
      }
    } catch {
      throw new Error('Unable to unlock the vault. Check your passphrase.');
    }
    this.key = key;
  }

  lock(): void {
    this.key = undefined;
  }

  async set<T>(id: string, value: T): Promise<void> {
    const key = this.requireKey();
    const { iv, ciphertext } = await encryptBytes(key, utf8.encode(serialize(value)));
    const database = await this.database();
    await database.put('records', { id, iv, ciphertext, updatedAt: new Date().toISOString() }, id);
  }

  async get<T>(id: string): Promise<T | undefined> {
    const key = this.requireKey();
    const database = await this.database();
    const record = await database.get('records', id);
    if (!record) return undefined;
    const plaintext = await decryptBytes(key, record.iv, record.ciphertext);
    return deserialize<T>(decoder.decode(plaintext));
  }

  async remove(id: string): Promise<void> {
    this.requireKey();
    const database = await this.database();
    await database.delete('records', id);
  }

  async exportBundle(passphrase: string): Promise<PortableSaveBundle> {
    this.validatePassphrase(passphrase);
    const key = this.requireKey();
    const database = await this.database();
    const records = (await database.getAll('records')).filter((record) => record.id !== VERIFIER_ID);
    const data: Record<string, unknown> = {};
    for (const record of records) {
      data[record.id] = deserialize(
        decoder.decode(await decryptBytes(key, record.iv, record.ciphertext)),
      );
    }
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const exportKey = await deriveKey(passphrase, salt);
    const encrypted = await encryptBytes(exportKey, utf8.encode(serialize(data)));
    return {
      format: 'veradusk-portable-save',
      version: 1,
      exportedAt: new Date().toISOString(),
      kdf: 'PBKDF2-SHA-256',
      iterations: KDF_ITERATIONS,
      salt: bytesToBase64(salt),
      ...encrypted,
    };
  }

  async importBundle(input: unknown, passphrase: string): Promise<void> {
    this.validatePassphrase(passphrase);
    const bundle = bundleSchema.parse(input);
    const exportKey = await deriveKey(
      passphrase,
      base64ToBytes(bundle.salt),
      bundle.iterations,
    );
    let imported: unknown;
    try {
      imported = deserialize(
        decoder.decode(await decryptBytes(exportKey, bundle.iv, bundle.ciphertext)),
      );
    } catch {
      throw new Error('Unable to import save. Check the export passphrase and file.');
    }
    if (typeof imported !== 'object' || imported === null || Array.isArray(imported)) {
      throw new Error('The portable save does not contain a valid record set.');
    }
    for (const [id, value] of Object.entries(imported)) {
      if (id.length === 0 || id === VERIFIER_ID) {
        throw new Error('The portable save contains an invalid record identifier.');
      }
      await this.set(id, value);
    }
  }

  private requireKey(): CryptoKey {
    if (!this.key) throw new Error('Unlock the local vault to access encrypted data.');
    return this.key;
  }

  private validatePassphrase(passphrase: string): void {
    if (passphrase.trim().length < 8) throw new Error('Use a passphrase with at least 8 characters.');
    if (!globalThis.crypto?.subtle) {
      throw new Error('Web Crypto is unavailable. Use HTTPS or localhost in a supported browser.');
    }
  }
}

export const cryptoVault = new CryptoVault();
