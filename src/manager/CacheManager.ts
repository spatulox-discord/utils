// src/filesystem/CacheManager.ts
import path from 'path';
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { FileManager } from './FileManager';
import { Log } from '../utils/Log';

const ALGORITHM = 'aes-256-gcm';
const KEY_LENGTH = 32;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

/** Content of an encrypted cache file. Binary values are base64 encoded */
type EncryptedCache = {
    __encrypted: 1,
    iv: string,
    tag: string,
    data: string
}

/**
 * JSON caches stored in `<cwd>/<CACHE_FOLDER>/.utilscache`.
 *
 * When CACHE_ENCRYPTION_KEY is set (32 bytes, base64), the caches are encrypted at rest with
 * AES-256-GCM. Without it, they are stored as plain JSON.
 */
export class CacheManager {
    private static get cacheDir(): string {
        const env = process.env.CACHE_FOLDER ? process.env.CACHE_FOLDER : '';
        return path.join(process.cwd(), env, `.utilscache`);
    }

    private static cleanCacheId(key: string): string {
        return key.replace(/[^a-zA-Z0-9_-]/g, '_')
    }

    private static createFilePath(filename: string): string {
        return path.join(this.cacheDir, `${filename}.json`);
    }

    /**
     * Read on each call : the .env file may be loaded after this module
     * @returns null if there is no key. Throws if the key is invalid, to never fall back to plain JSON
     */
    private static get encryptionKey(): Buffer | null {
        const env = process.env.CACHE_ENCRYPTION_KEY?.trim();
        if (!env) return null;

        const key = Buffer.from(env, 'base64');
        if (key.length !== KEY_LENGTH) {
            throw new Error(`CACHE_ENCRYPTION_KEY must be ${KEY_LENGTH} bytes encoded in base64`);
        }
        return key;
    }

    private static isEncrypted(content: any): content is EncryptedCache {
        return content !== null && typeof content === 'object' && content.__encrypted === 1;
    }

    private static encrypt(data: any, key: Buffer): EncryptedCache {
        const iv = randomBytes(IV_LENGTH);
        const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_LENGTH });
        const encrypted = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
        return {
            __encrypted: 1,
            iv: iv.toString('base64'),
            tag: cipher.getAuthTag().toString('base64'),
            data: encrypted.toString('base64')
        };
    }

    /** Throws if the key is missing or wrong, or if the file has been altered */
    private static decrypt(content: EncryptedCache): any {
        const key = this.encryptionKey;
        if (!key) {
            throw new Error('the cache is encrypted but CACHE_ENCRYPTION_KEY is not set');
        }
        const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(content.iv, 'base64'), { authTagLength: TAG_LENGTH });
        decipher.setAuthTag(Buffer.from(content.tag, 'base64'));
        const decrypted = Buffer.concat([decipher.update(Buffer.from(content.data, 'base64')), decipher.final()]);
        return JSON.parse(decrypted.toString('utf8'));
    }

    /**
     * Read an existing cache file, decrypted if needed. A plain cache is encrypted right away when a key is set
     */
    private static async readFile<T>(cleanCacheId: string): Promise<T | false> {
        const content = await FileManager.readJsonFile(this.createFilePath(cleanCacheId));
        if (content === false) return false;

        try {
            if (this.isEncrypted(content)) {
                return this.decrypt(content) as T;
            }
            if (this.encryptionKey) {
                Log.info(`Encrypting plain cache: ${cleanCacheId}.json`);
                await this.writeFile(cleanCacheId, content);
            }
            return content as T;
        } catch (error) {
            Log.error(`Failed to read cache ${cleanCacheId}: ${error}`);
            return false;
        }
    }

    /**
     * Write a cache file, encrypted if a key is set.
     * An encrypted file which can't be decrypted is never overwritten : the caller failed to read it, so it
     * would replace the real data with its default values
     */
    private static async writeFile(cleanCacheId: string, data: any): Promise<boolean> {
        try {
            const filePath = this.createFilePath(cleanCacheId);
            if (await FileManager.fileExists(filePath)) {
                const existing = await FileManager.readJsonFile(filePath);
                if (this.isEncrypted(existing)) this.decrypt(existing);
            }

            const key = this.encryptionKey;
            return await FileManager.writeJsonFile(this.cacheDir, cleanCacheId, key ? this.encrypt(data, key) : data);
        } catch (error) {
            Log.error(`Refusing to write cache ${cleanCacheId}: ${error}`);
            return false;
        }
    }

    /**
     * New file with cache_id as name
     * @param cache_id - id which become the cache file name
     * @param initialData - optional initial data
     * @returns true if success, false otherwise
     */
    static async createCache(cache_id: string, initialData: any = {}): Promise<boolean> {
        if (!cache_id || typeof cache_id !== 'string' || cache_id.trim() === '') {
            Log.error('"Key" to create a cache must be a non-empty string');
            return false;
        }

        const cleanCacheId = this.cleanCacheId(cache_id)
        Log.info(`Creating cache file: ${cleanCacheId}.json`);

        return await this.writeFile(cleanCacheId, initialData);
    }

    /**
     * Read cache data or create empty one
     * @param cache_id
     * @param default_data default data with default key/value This will be send back if the cache doesn't exist and need to be created
     * @returns true if success, false otherwise
     */
    static async getOrCreateCache<T = any>(cache_id: string, default_data: T): Promise<T | false> {
        if (!cache_id || typeof cache_id !== 'string' || cache_id.trim() === '') {
            Log.error('"cache_id" to get or create a cache must be a non-empty string');
            return false;
        }

        const cleanCacheId = this.cleanCacheId(cache_id);
        const filePath = this.createFilePath(cleanCacheId)

        // Vérifie si le fichier existe déjà
        if (await FileManager.fileExists(filePath)) {
            Log.info(`Cache already exists: ${cleanCacheId}.json`);
            return this.readFile<T>(cleanCacheId);
        }

        // Crée le cache s'il n'existe pas
        Log.info(`Creating new cache file: ${this.cacheDir}/${cleanCacheId}.json`);
        const res = await this.writeFile(cleanCacheId, default_data);
        return res ? default_data : false
    }

    /**
     * Read cache data
     * @param cache_id - cache_id to read
     * @returns Json data, false otherwise
     */
    static async readCache<T = any>(cache_id: string): Promise<T | false> {
        if (!cache_id || typeof cache_id !== 'string') {
            Log.error('"Key" must be a string');
            return false;
        }

        const cleanCacheId = this.cleanCacheId(cache_id)
        const filePath = this.createFilePath(cleanCacheId)

        if (!(await FileManager.fileExists(filePath))) {
            Log.debug(`Cache not found: ${cleanCacheId}.json`);
            return false;
        }

        return await this.readFile<T>(cleanCacheId);
    }

    /**
     * Overwrite cache data with the new data
     * @param cache_id - ID of the cache
     * @param data - new data
     * @returns true if success, false otherwise
     */
    static async writeCache(cache_id: string, data: any): Promise<boolean> {
        if (!cache_id || typeof cache_id !== 'string') {
            Log.error('Cache ID must be a string');
            return false;
        }

        const cleanCacheId = this.cleanCacheId(cache_id);

        Log.info(`Writing to cache: ${cleanCacheId}.json`);

        return await this.writeFile(cleanCacheId, data);
    }

    /**
     * Update specific property of the cache
     * @param cache_id - ID of the cache
     * @param property - property to update, with key and value
     * @returns true if success, false otherwise
     */
    static async updateCacheProperty(cache_id: string, property: {key: string, value: any}): Promise<boolean> {
        const cacheData = await this.readCache(cache_id);
        if (cacheData === false) {
            Log.error(`Cache ${cache_id} not found`);
            return false;
        }

        (cacheData as any)[property.key] = property.value;
        return await this.writeCache(cache_id, cacheData);
    }

    /**
     * Reset an entire cache
     * @param cache_id - cache ID to reset
     * @returns true if success, false otherwise
     */
    static async resetCache(cache_id: string): Promise<boolean> {
        try {
            const cleanCacheId = cache_id.replace(/[^a-zA-Z0-9_-]/g, '_');
            await this.writeCache(cache_id, {});
            Log.info(`Reset cache: ${cleanCacheId}.json`);
            return true;
        } catch (error) {
            Log.error(`Failed to reset cache ${cache_id}: ${error}`);
            return false;
        }
    }

    /**
     * Delete an entire cache
     * @param cache_id - cache ID to delete
     * @returns true if success, false otherwise
     */
    static async deleteCache(cache_id: string): Promise<boolean> {
        try {
            const cleanCacheId = cache_id.replace(/[^a-zA-Z0-9_-]/g, '_');
            const filePath = this.createFilePath(cleanCacheId)
            if(await FileManager.deleteFile(filePath)){
                Log.info(`Deleted cache: ${cleanCacheId}.json`);
                return true;
            }
            return false
        } catch (error) {
            Log.error(`Failed to delete cache ${cache_id}: ${error}`);
            return false;
        }
    }

    /**
     * List every existing cache
     * @returns Array of cache_id, false otherwise
     */
    static async listCaches(): Promise<string[] | false> {
        return await FileManager.listJsonFiles(this.cacheDir);
    }

    /**
     * Clean cache data
     * @returns true if success, false otherwise
     */
    static async clearAllCaches(): Promise<boolean> {
        try {
            const caches = await this.listCaches();
            if (caches === false || caches.length === 0) {
                return true;
            }

            let success = true;
            for (const cache of caches) {
                const result = await this.deleteCache(cache.replace('.json', ''));
                if (!result) success = false;
            }
            return success;
        } catch (error) {
            Log.error(`Failed to clear caches: ${error}`);
            return false;
        }
    }
}