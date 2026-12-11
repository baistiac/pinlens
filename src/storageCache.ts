import * as vscode from 'vscode';
import { CacheEntry, CacheStore } from './github';

const STORAGE_KEY = 'pinlens.cache.v1';
const MAX_PERSISTED_ENTRIES = 200;

/**
 * Hybrid in-memory + VS Code globalState cache store.
 * Keeps fast synchronous reads in memory while persisting across reloads.
 */
export class StorageCacheStore implements CacheStore {
  private readonly memory = new Map<string, CacheEntry<unknown>>();
  private persistTimer: NodeJS.Timeout | undefined;

  constructor(private readonly memento: vscode.Memento) {
    const saved = memento.get<Record<string, CacheEntry<unknown>>>(STORAGE_KEY);
    if (saved && typeof saved === 'object') {
      const now = Date.now();
      for (const [key, entry] of Object.entries(saved)) {
        if (entry && typeof entry.expiresAt === 'number' && entry.expiresAt > now) {
          this.memory.set(key, entry);
        }
      }
    }
  }

  get<T>(key: string): CacheEntry<T> | undefined {
    return this.memory.get(key) as CacheEntry<T> | undefined;
  }

  set<T>(key: string, entry: CacheEntry<T>): void {
    this.memory.set(key, entry);
    this.schedulePersist();
  }

  delete(key: string): void {
    this.memory.delete(key);
    this.schedulePersist();
  }

  async clear(): Promise<void> {
    this.memory.clear();
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = undefined;
    }
    await this.memento.update(STORAGE_KEY, {});
  }

  private schedulePersist(): void {
    if (this.persistTimer) {
      return;
    }
    this.persistTimer = setTimeout(() => {
      this.persistTimer = undefined;
      void this.persistNow();
    }, 500);
  }

  private async persistNow(): Promise<void> {
    const now = Date.now();
    const entries: Array<[string, CacheEntry<unknown>]> = [];
    for (const [key, entry] of this.memory.entries()) {
      if (entry.expiresAt > now) {
        entries.push([key, entry]);
      } else {
        this.memory.delete(key);
      }
    }

    // Keep most recently expiring entries if cache grows large
    if (entries.length > MAX_PERSISTED_ENTRIES) {
      entries.sort((a, b) => b[1].expiresAt - a[1].expiresAt);
      entries.length = MAX_PERSISTED_ENTRIES;
    }

    const obj: Record<string, CacheEntry<unknown>> = {};
    for (const [k, v] of entries) {
      obj[k] = v;
    }
    await this.memento.update(STORAGE_KEY, obj);
  }

  public dispose(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = undefined;
    }
  }
}
