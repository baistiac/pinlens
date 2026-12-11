import * as fs from 'fs';
import { LocalFsAdapter } from './localRefs';

export const nodeFsAdapter: LocalFsAdapter = {
  exists(absPath: string): boolean {
    try {
      return fs.existsSync(absPath);
    } catch {
      return false;
    }
  },
  isFile(absPath: string): boolean {
    try {
      return fs.statSync(absPath).isFile();
    } catch {
      return false;
    }
  },
  isDirectory(absPath: string): boolean {
    try {
      return fs.statSync(absPath).isDirectory();
    } catch {
      return false;
    }
  },
};
